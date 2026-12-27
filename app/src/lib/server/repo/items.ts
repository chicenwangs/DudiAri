// Items. ALL scoping here: only rows in calendars owned by `me` (P2 adds grants via access.ts).
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, handle } from '../db';
import { blocks, calendars, items, users } from '../schema';
import { newId } from '../crypto';
import { notFound, bad } from '../http';
import { zDate, zIsoZ, zStatus, zTime, zTitle, zType, zId } from '../validate';
import * as calendarsRepo from './calendars';
import * as itemTypesRepo from './itemtypes';
import { level, need } from './shares';
import { itemIdsOn } from './blocks';
import { addDays, diffDays, isoPlus, localToUtc, nowUtcIso, todayLocal, DEFAULT_TZ } from '$lib/time';
import {
	baseItemId,
	endsBeforeFirst,
	expandRRule,
	formatRRule,
	nextFromCompletion,
	parseExdates,
	parseRRule,
	qualifiesFromCompletion,
	hasDateUpTo,
	moveSeries,
	retargetRRule,
	splitOccId,
	withUntil,
} from '$lib/rrule';
import { nextStatus, type ItemDTO, type PageRef, type Status } from '$lib/types';

export type ItemRow = typeof items.$inferSelect & {
	seriesId?: string;
	occurrenceDate?: string;
	seriesDate?: string;
	/** card 09 C9: the done copy the completion created, for the route's undo journal (never a DTO field) */
	doneCopyId?: string;
};

const live = isNull(items.deletedAt);

/** calendar ids `me` owns */
export function myCalendarIds(meId: string): string[] {
	return db()
		.select({ id: calendars.id })
		.from(calendars)
		.where(eq(calendars.ownerId, meId))
		.all()
		.map((r) => r.id);
}

export function toDTO(r: ItemRow, counts?: { done: number; total: number }): ItemDTO {
	const dto: ItemDTO = {
		id: r.id,
		title: r.title,
		type: r.type,
		status: r.status,
		date: r.date,
		time: r.time,
		endDate: r.endDate,
		parentId: r.parentId,
		private: r.private,
		stepsDone: counts?.done ?? 0,
		stepsTotal: counts?.total ?? 0,
		editable: true,
	};
	if (r.pageId) dto.pageId = r.pageId;
	if (r.rrule) {
		dto.rrule = r.rrule;
		dto.seriesId = r.seriesId ?? baseItemId(r.id);
		dto.occurrenceDate = r.occurrenceDate ?? r.date ?? undefined;
		dto.seriesDate = r.seriesDate ?? r.date ?? undefined;
		dto.exdates = parseExdates(r.exdates); // card 07: the ICS feed writes one EXDATE per stored date
	}
	// card 09: a from-completion series shows only its stored date, everywhere
	if (r.repeatFromCompletion) dto.repeatFromCompletion = true;
	return dto;
}

/** rows per calendar (items, blocks): a runaway script or abuse can't grow the DB without end */
export const ROW_CAP = 50_000;
export function checkCap(table: typeof items | typeof blocks, calendarId: string): void {
	const n = db()
		.select({ n: sql<number>`count(*)` })
		.from(table)
		.where(eq(table.calendarId, calendarId))
		.get()?.n;
	if ((n ?? 0) >= ROW_CAP)
		bad(`limit reached (${ROW_CAP} per account). Empty the trash or contact the admin.`);
}

function stepCounts(ids: string[]): Map<string, { done: number; total: number }> {
	const m = new Map<string, { done: number; total: number }>();
	// chunks: SQLite caps bound variables (32766)
	for (let i = 0; i < ids.length; i += 500)
		for (const [k, v] of stepCountsChunk(ids.slice(i, i + 500))) m.set(k, v);
	return m;
}
function stepCountsChunk(ids: string[]): Map<string, { done: number; total: number }> {
	const m = new Map<string, { done: number; total: number }>();
	if (!ids.length) return m;
	const rows = db()
		.select({
			parent: items.parentId,
			total: sql<number>`count(*)`,
			done: sql<number>`sum(case when ${items.status} = 'done' then 1 else 0 end)`,
		})
		.from(items)
		.where(and(inArray(items.parentId, ids), live))
		.groupBy(items.parentId)
		.all();
	for (const r of rows) if (r.parent) m.set(r.parent, { done: r.done ?? 0, total: r.total });
	return m;
}

export function withCounts(rows: ItemRow[]): ItemDTO[] {
	const c = stepCounts([...new Set(rows.map((r) => baseItemId(r.id)))]);
	return rows.map((r) => toDTO(r, c.get(baseItemId(r.id))));
}

/** the linked page as `meId` may see it: no title once it is in Trash or out of reach */
export function pageRef(meId: string, id: string): PageRef {
	const p = handle().sqlite.prepare('SELECT owner_id, title, icon, deleted_at FROM pages WHERE id = ?').get(id) as { owner_id: string; title: string; icon: string | null; deleted_at: string | null } | undefined; // prettier-ignore
	if (p && level('page', meId, id)) return { id, title: p.title, icon: p.icon };
	return { id, gone: p?.deleted_at && p.owner_id === meId ? 'trash' : 'unavailable' };
}

/** one item as the item routes answer it: with its page */
export function one(meId: string, r: ItemRow): ItemDTO {
	const dto = withCounts([r])[0] as ItemDTO;
	if (r.pageId) dto.page = pageRef(meId, r.pageId);
	return dto;
}

/** notes of a set of items in one query (ICS DESCRIPTION, D-V4-37: never one query per series) */
export function notesFor(ids: string[]): Map<string, string | null> {
	const m = new Map<string, string | null>();
	const uniq = [...new Set(ids)];
	for (let i = 0; i < uniq.length; i += 500)
		for (const r of db()
			.select({ id: items.id, notes: items.notes })
			.from(items)
			.where(inArray(items.id, uniq.slice(i, i + 500)))
			.all())
			m.set(r.id, r.notes);
	return m;
}

/** items overlapping [from, to) local dates, including expanded occurrences of repeating items (#72).
 *  Card 09 C4 (D-V4-10): a from-completion series is one row on its stored date — no future ghosts. */
export function inRange(calendarId: string, from: string, to: string): ItemRow[] {
	const plain = db()
		.select()
		.from(items)
		.where(
			and(
				eq(items.calendarId, calendarId),
				live,
				or(isNull(items.rrule), eq(items.repeatFromCompletion, true)),
				isNotNull(items.date),
				lt(items.date, to),
				gte(sql`COALESCE(${items.endDate}, ${items.date})`, from),
			),
		)
		.all();
	const repeating = db()
		.select()
		.from(items)
		.where(
			and(
				eq(items.calendarId, calendarId),
				live,
				isNotNull(items.rrule),
				eq(items.repeatFromCompletion, false),
				isNotNull(items.date),
				lt(items.date, to),
			),
		)
		.all();
	const expanded: ItemRow[] = [...plain];
	for (const r of repeating) {
		if (!r.date || !r.rrule) continue;
		const span = r.endDate ? diffDays(r.date, r.endDate) : 0;
		const occs = expandRRule(r.date, r.rrule, parseExdates(r.exdates), from, to, span);
		for (const occ of occs) {
			expanded.push({
				...r,
				id: `${r.id}@${occ}`,
				seriesId: r.id,
				occurrenceDate: occ,
				seriesDate: r.date,
				date: occ,
				endDate: span > 0 ? addDays(occ, span) : null,
			});
		}
	}
	return expanded.sort((a, b) => {
		const da = a.date ?? '';
		const dbDate = b.date ?? '';
		if (da !== dbDate) return da < dbDate ? -1 : 1;
		const ta = a.time;
		const tb = b.time;
		if ((ta === null) !== (tb === null)) return ta === null ? -1 : 1;
		if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
		return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
	});
}

export function getOwn(meId: string, rawId: string): ItemRow | undefined {
	const { id } = splitOccId(rawId);
	const cals = myCalendarIds(meId);
	if (!cals.length) return undefined;
	return db()
		.select()
		.from(items)
		.where(and(eq(items.id, id), inArray(items.calendarId, cals), live))
		.get();
}

/** "Keep secret" on the item itself or, for a step, on its item (also one in Trash) */
export function isSecret(x: Pick<ItemRow, 'private' | 'parentId'>): boolean {
	if (x.private || !x.parentId) return x.private;
	return !!db().select({ p: items.private }).from(items).where(eq(items.id, x.parentId)).get()?.p;
}

export function mustOwn(meId: string, rawId: string): ItemRow {
	return getOwn(meId, rawId) ?? notFound();
}

function checkParent(meId: string, parentId: string | null | undefined, selfId?: string) {
	if (!parentId) return;
	if (parentId === selfId) bad('item cannot be its own parent');
	const p = getOwn(meId, parentId);
	if (!p) bad('parent not found', 'bad_parent');
	if (p?.parentId) bad('steps cannot have steps');
}

function checkDates(date: string | null, endDate: string | null) {
	if (endDate && !date) bad('end date needs a date');
	if (endDate && date && endDate < date) bad('end date before date');
}

/** a repeat whose end leaves no date: the row would vanish from every calendar (#709) */
export function checkRuleEnd(date: string | null, rrule: string | null | undefined) {
	if (date && endsBeforeFirst(date, rrule))
		bad('repeat end leaves no date: pick a later end date', 'bad_repeat_end');
}

const zRRule = z
	.string()
	.max(200)
	.refine((s) => parseRRule(s) !== null, 'invalid repeat rule')
	.transform((s) => {
		const parsed = parseRRule(s);
		return parsed ? formatRRule(parsed) : s;
	});

// ---------- create ----------
export const itemCreateSchema = z
	.object({
		title: zTitle,
		type: zType.default(null),
		status: zStatus.default('todo'),
		date: zDate.nullable().default(null),
		time: zTime.nullable().default(null),
		endDate: zDate.nullable().default(null),
		parentId: zId('itm').nullable().default(null),
		notes: z.string().max(20_000).nullable().default(null),
		private: z.boolean().default(false),
		rrule: zRRule.nullable().default(null),
		pageId: zId('pg').nullable().default(null),
	})
	.strict();
export type ItemCreate = z.infer<typeof itemCreateSchema>;

/** `carried` = the page link a copy takes over from its source, which may be out of reach by now */
export function create(meId: string, input: ItemCreate, carried?: string | null): ItemRow {
	itemTypesRepo.mustHave(meId, input.type);
	if (input.pageId) need('page', meId, input.pageId);
	checkDates(input.date, input.endDate);
	if (input.time && !input.date) bad('time needs a date');
	if (input.rrule && !input.date) bad('repeat needs a date');
	checkRuleEnd(input.date, input.rrule);
	if (input.rrule && input.parentId) bad('steps cannot repeat');
	checkParent(meId, input.parentId);
	const cal = calendarsRepo.defaultFor(meId);
	checkCap(items, cal.id);
	const now = nowUtcIso();
	const id = newId('itm');
	db()
		.insert(items)
		.values({
			id,
			calendarId: cal.id,
			title: input.title,
			type: input.type,
			status: input.status,
			date: input.date,
			time: input.time,
			endDate: input.endDate === input.date ? null : input.endDate,
			parentId: input.parentId,
			notes: input.notes,
			private: input.private,
			rrule: input.rrule ?? null,
			pageId: carried === undefined ? input.pageId : carried,
			startedAt: input.status !== 'todo' ? now : null,
			completedAt: input.status === 'done' ? now : null,
			createdAt: now,
			updatedAt: now,
			createdBy: meId,
			updatedBy: meId,
		})
		.run();
	return mustOwn(meId, id);
}

// ---------- an item and its planner blocks (4.2: every block belongs to an item) ----------
// Writes that only follow another row leave updated_at alone: a queued offline edit of that row must still win.

/** an item of its own for a block that has none (unlinked, or its item was purged or never imported) */
export function itemFor(b: typeof blocks.$inferSelect): string {
	const id = newId('itm');
	db()
		.insert(items)
		.values({
			id,
			calendarId: b.calendarId,
			title: b.label.slice(0, 300) || 'Block',
			type: b.type,
			status: b.status,
			createdAt: b.createdAt,
			updatedAt: b.updatedAt,
			createdBy: b.updatedBy,
			updatedBy: b.updatedBy,
			deletedAt: b.deletedAt,
			deletedBatch: b.deletedBatch,
		})
		.run();
	db().update(blocks).set({ itemId: id }).where(eq(blocks.id, b.id)).run();
	return id;
}

export function adoptOrphans(): void {
	for (const b of db().select().from(blocks).where(isNull(blocks.itemId)).all()) itemFor(b);
}

/** the rows a change to one of an item or its blocks can reach, for the undo journal (unchanged ones drop out) */
export function familyTargets(itemId: string | null) {
	if (!itemId) return [];
	const ids = (t: typeof items | typeof blocks, col: typeof items.parentId | typeof blocks.itemId) =>
		db().select({ id: t.id }).from(t).where(eq(col, itemId)).all();
	return [
		{ t: 'items' as const, id: itemId, opt: true },
		...ids(items, items.parentId).map((r) => ({ t: 'items' as const, id: r.id, opt: true })),
		...ids(blocks, blocks.itemId).map((r) => ({ t: 'blocks' as const, id: r.id, opt: true })),
	];
}

/** the item's title is the truth: blocks that carried the old one follow, blocks with their own text keep it */
export function followTitle(itemId: string, from: string, to: string): void {
	db()
		.update(blocks)
		.set({ label: to })
		.where(and(eq(blocks.itemId, itemId), eq(blocks.label, from)))
		.run();
}

export function followType(itemId: string, from: string | null, to: string | null): void {
	db()
		.update(blocks)
		.set({ type: to })
		.where(and(eq(blocks.itemId, itemId), from === null ? isNull(blocks.type) : eq(blocks.type, from)))
		.run();
}

/** ticking the item ticks its open blocks; a repeating block's dates are ticked one by one */
function tickBlocks(meId: string, itemId: string): void {
	db()
		.update(blocks)
		.set({ status: 'done', updatedBy: meId })
		.where(
			and(
				eq(blocks.itemId, itemId),
				isNull(blocks.deletedAt),
				isNull(blocks.rrule),
				sql`${blocks.status} <> 'done'`,
			),
		)
		.run();
}

/** an item with one block shows one tick: that block takes any status, unless it repeats.
 *  With more, only an untick reaches them: a thing that is not done has open blocks again. */
function untickBlocks(meId: string, itemId: string, from: string, status: Status): void {
	const rows = db()
		.select({ id: blocks.id, rrule: blocks.rrule })
		.from(blocks)
		.where(and(eq(blocks.itemId, itemId), isNull(blocks.deletedAt)))
		.all();
	const ids = rows.filter((b) => !b.rrule).map((b) => b.id);
	if (!ids.length || (rows.length > 1 && from !== 'done')) return;
	db()
		.update(blocks)
		.set({ status: rows.length > 1 ? 'todo' : status, updatedBy: meId })
		.where(inArray(blocks.id, ids))
		.run();
}

/** after a block's tick: done when all are (never while one repeats), doing when one is started, else to do.
 *  A repeating item keeps its own status: its dates are ticked on the item. */
export function statusFromBlocks(meId: string, itemId: string): void {
	const cur = db()
		.select()
		.from(items)
		.where(and(eq(items.id, itemId), live))
		.get();
	if (!cur || cur.rrule) return;
	const rows = db()
		.select({ status: blocks.status, rrule: blocks.rrule })
		.from(blocks)
		.where(and(eq(blocks.itemId, itemId), isNull(blocks.deletedAt)))
		.all();
	if (!rows.length) return;
	const status = rows.every((b) => !b.rrule && b.status === 'done')
		? 'done'
		: rows.some((b) => b.status !== 'todo')
			? 'doing'
			: 'todo';
	if (status === cur.status) return;
	db()
		.update(items)
		.set({ status, ...statusStamps(cur, status, nowUtcIso()), updatedBy: meId })
		.where(eq(items.id, itemId))
		.run();
}

/** after a block came, left or changed item: only a done item with an open block, or an open item whose
 *  blocks are all done, is put right. Any other status is the user's own. */
export function settleStatus(meId: string, itemId: string): void {
	const cur = db()
		.select({ status: items.status })
		.from(items)
		.where(and(eq(items.id, itemId), live))
		.get();
	const rows = db()
		.select({ status: blocks.status, rrule: blocks.rrule })
		.from(blocks)
		.where(and(eq(blocks.itemId, itemId), isNull(blocks.deletedAt)))
		.all();
	const wrong =
		cur?.status === 'done'
			? rows.some((b) => !b.rrule && b.status !== 'done')
			: rows.length > 0 && rows.every((b) => !b.rrule && b.status === 'done');
	if (wrong) statusFromBlocks(meId, itemId);
}

/** the last block of an item without a date is gone: the item goes with it, in the same Trash batch.
 *  A step stays (it is part of its parent's list), and so does an item whose step has its own day or block:
 *  that step is still on the calendar. */
export function dropIfEmpty(itemId: string, batch: string, now: string): void {
	const cur = db()
		.select()
		.from(items)
		.where(and(eq(items.id, itemId), live))
		.get();
	if (!cur || cur.date || cur.parentId) return;
	const left = db()
		.select({ id: blocks.id })
		.from(blocks)
		.where(and(eq(blocks.itemId, itemId), isNull(blocks.deletedAt)))
		.get();
	if (left) return;
	const placed = db()
		.select({ id: items.id })
		.from(items)
		.leftJoin(blocks, and(eq(blocks.itemId, items.id), isNull(blocks.deletedAt)))
		.where(and(eq(items.parentId, itemId), live, or(isNotNull(items.date), isNotNull(blocks.id))))
		.get();
	if (placed) return;
	db()
		.update(items)
		.set({ deletedAt: now, deletedBatch: batch, updatedAt: now })
		.where(and(or(eq(items.id, itemId), eq(items.parentId, itemId)), live))
		.run();
}

// ---------- ICS import (card 11, D-V4-12 / D-V4-29) ----------
/** one imported planner row; title/date/time/rule come from the parser, never from the client */
export interface IcsRow {
	uid: string;
	title: string;
	type: string | null;
	date: string;
	time: string | null;
	endDate: string | null;
	rrule: string | null;
	exdates: string[];
}

/** live rows of `calendarId` carrying one of these UIDs (trashed rows never match, D-V4-29) */
export function icsIds(calendarId: string, uids: readonly string[]): Map<string, string> {
	const m = new Map<string, string>();
	const uniq = [...new Set(uids.filter(Boolean))];
	for (let i = 0; i < uniq.length; i += 500)
		for (const r of db()
			.select({ id: items.id, uid: items.icsUid })
			.from(items)
			.where(and(eq(items.calendarId, calendarId), live, inArray(items.icsUid, uniq.slice(i, i + 500))))
			.all())
			if (r.uid) m.set(r.uid, r.id);
	return m;
}

/** checkCap for a batch: refuse when `adding` new rows would pass ROW_CAP */
export function checkCapFor(calendarId: string, adding: number): void {
	if (adding <= 0) return;
	const n = db()
		.select({ n: sql<number>`count(*)` })
		.from(items)
		.where(eq(items.calendarId, calendarId))
		.get()?.n;
	if ((n ?? 0) + adding > ROW_CAP)
		bad(`limit reached (${ROW_CAP} per account). Empty the trash or contact the admin.`);
}

/** insert one imported row: source stays NULL, no reminders, todo status (C7) */
export function insertFromIcs(calendarId: string, meId: string, x: IcsRow): string {
	const v = itemCreateSchema.parse({
		title: x.title,
		type: x.type,
		date: x.date,
		time: x.time,
		endDate: x.endDate,
		rrule: x.rrule,
	});
	const now = nowUtcIso();
	const id = newId('itm');
	db()
		.insert(items)
		.values({
			id,
			calendarId,
			title: v.title,
			type: v.type,
			status: 'todo',
			date: v.date,
			time: v.time,
			endDate: v.endDate && v.date && v.endDate > v.date ? v.endDate : null,
			rrule: v.rrule,
			exdates: x.exdates.length ? x.exdates : null,
			icsUid: x.uid,
			createdAt: now,
			updatedAt: now,
			createdBy: meId,
			updatedBy: meId,
		})
		.run();
	return id;
}

/** refresh title/time/rule (+exdates) of a live imported row in my calendar; never its date (C9, #753) */
export function updateFromIcs(
	calendarId: string,
	meId: string,
	id: string,
	x: Pick<IcsRow, 'title' | 'time' | 'rrule' | 'exdates'>,
): void {
	const cur = db()
		.select({
			title: items.title,
			date: items.date,
			parentId: items.parentId,
			rrule: items.rrule,
			exdates: items.exdates,
			repeatFromCompletion: items.repeatFromCompletion,
		})
		.from(items)
		.where(and(eq(items.id, id), eq(items.calendarId, calendarId), live))
		.get();
	if (!cur) return;
	const scheduled = cur.date !== null;
	const time = scheduled ? x.time : null;
	// #709: the row keeps its date, so a file rule that ends before it would hide it: keep the row's own
	const hides = scheduled && endsBeforeFirst(cur.date as string, x.rrule);
	const rrule = hides ? cur.rrule : scheduled && !cur.parentId ? x.rrule : null;
	const exdates = hides ? cur.exdates : rrule && x.exdates.length ? x.exdates : null;
	const repeatFromCompletion = cur.repeatFromCompletion && qualifiesFromCompletion(rrule);
	db()
		.update(items)
		.set({
			title: x.title,
			time,
			rrule,
			exdates,
			repeatFromCompletion,
			updatedAt: nowUtcIso(),
			updatedBy: meId,
		})
		.where(and(eq(items.id, id), eq(items.calendarId, calendarId), live))
		.run();
	if (x.title !== cur.title) followTitle(id, cur.title, x.title);
	if (cur.rrule && !rrule) settleStatus(meId, id);
}

/** Alt-drag copy (D-09 allowlist): title, type, time, span length, notes, "Keep secret". Never status, audit, steps. */
export function duplicateTo(meId: string, id: string, date: string | null): ItemRow {
	const src = mustOwn(meId, id);
	return create(
		meId,
		itemCreateSchema.parse({
			title: src.title,
			type: src.type,
			date,
			time: date ? src.time : null,
			endDate: date && src.date && src.endDate ? addDays(date, diffDays(src.date, src.endDate)) : null,
			private: isSecret(src),
			notes: src.notes,
			// the link travels like the notes, as far as the page can still be opened
			pageId: src.pageId && level('page', meId, src.pageId) ? src.pageId : null,
		}),
	);
}

// ---------- patch (owner) ----------
export const itemPatchSchema = z
	.object({
		title: zTitle,
		type: zType,
		status: zStatus,
		date: zDate.nullable(),
		time: zTime.nullable(),
		endDate: zDate.nullable(),
		parentId: zId('itm').nullable(),
		notes: z.string().max(20_000).nullable(),
		private: z.boolean(),
		rrule: zRRule.nullable(),
		pageId: zId('pg').nullable(),
		/** card 09 C1: the next date counts from completion (only for a qualifying daily/monthly rule) */
		repeatFromCompletion: z.boolean(),
		/** card 09 MUST 2: the series date the client saw, so a replayed completion no-ops.
		 *  Optional: an API caller that omits it still completes (older clients); every UI path sends it. */
		seenDate: zDate,
		/** repeating edit scope (#72): 'this' detaches one date, 'following' splits the series, 'all' updates the series */
		scope: z.enum(['this', 'following', 'all']),
		/** #105 offline edit timestamp (UTC Z): if server's updatedAt >= editedAt, server wins */
		editedAt: zIsoZ,
	})
	.partial()
	.strict();
export type ItemPatch = z.infer<typeof itemPatchSchema>;

function statusStamps(prev: ItemRow, s: Status, now: string) {
	if (s === prev.status) return {};
	if (s === 'todo') return { startedAt: null, completedAt: null };
	if (s === 'doing') return { startedAt: prev.startedAt ?? now, completedAt: null };
	return { startedAt: prev.startedAt ?? now, completedAt: now };
}

/** #296: the rule really generates `occDate` (detached dates count: they are still the rule's dates) */
export function isOccurrence(cur: ItemRow, occDate: string): boolean {
	if (!cur.rrule || !cur.date) return false;
	// card 09 C4 (D-V4-10): a from-completion series exists only on its stored date
	if (cur.repeatFromCompletion) return occDate === cur.date;
	const span = cur.endDate ? diffDays(cur.date, cur.endDate) : 0;
	return expandRRule(cur.date, cur.rrule, [], occDate, addDays(occDate, 1), span).includes(occDate);
}

/** card 09 MUST 2: a from-completion done tick whose seen date is no longer the series' date = an old replay */
export function isStaleCompletion(
	cur: ItemRow,
	status: Status | undefined,
	seenDate: string | undefined,
): boolean {
	return (
		!!cur.rrule &&
		!!cur.date &&
		cur.repeatFromCompletion &&
		status === 'done' &&
		seenDate !== undefined &&
		seenDate !== cur.date
	);
}

/** no updated_at: one date leaving is not a change of the series, a queued edit of another date must still win */
function addExdate(cur: ItemRow, occDate: string): void {
	const ex = parseExdates(cur.exdates);
	if (!ex.includes(occDate)) {
		ex.push(occDate);
		ex.sort();
	}
	db().update(items).set({ exdates: ex }).where(eq(items.id, cur.id)).run();
}

const linkOf = (cur: ItemRow, p: ItemPatch) => (p.pageId === undefined ? cur.pageId : p.pageId);

function detachOccurrence(meId: string, cur: ItemRow, occDate: string, p: ItemPatch): ItemRow {
	const span = cur.date && cur.endDate ? diffDays(cur.date, cur.endDate) : 0;
	const date = p.date !== undefined ? p.date : occDate;
	let endDate = p.endDate !== undefined ? p.endDate : date && span > 0 ? addDays(date, span) : null;
	if (date === null || endDate === date) endDate = null;
	return handle().sqlite.transaction(() => {
		addExdate(cur, occDate);
		const made = create(
			meId,
			itemCreateSchema.parse({
				title: p.title ?? cur.title,
				type: p.type !== undefined ? p.type : cur.type,
				status: p.status ?? cur.status,
				date,
				time: p.time !== undefined ? p.time : date === null ? null : cur.time,
				endDate,
				notes: p.notes !== undefined ? p.notes : cur.notes,
				private: p.private !== undefined ? p.private : cur.private,
				rrule: null,
			}),
			linkOf(cur, p),
		);
		// O-11 (card 09 C15): finishing one occurrence leaves the series at todo; the copy keeps done.
		// Only an incoming `status: done` finishes — a title/time edit of an already-done occurrence does not.
		if (p.status === 'done')
			db()
				.update(items)
				.set({ status: 'todo', startedAt: null, completedAt: null })
				.where(eq(items.id, cur.id))
				.run();
		return made;
	})();
}

/** is the row this edit of one date would make there already (also in Trash)? = the same edit sent again */
function hasRowFor(cur: ItemRow, occDate: string, p: ItemPatch): boolean {
	const date = p.date !== undefined ? p.date : occDate;
	return db()
		.select()
		.from(items)
		.where(and(eq(items.calendarId, cur.calendarId), isNull(items.rrule)))
		.all()
		.some(
			(r) =>
				r.date === date &&
				r.title === (p.title ?? cur.title) &&
				r.status === (p.status ?? cur.status) &&
				r.time === (p.time !== undefined ? p.time : cur.time) &&
				r.notes === (p.notes !== undefined ? p.notes : cur.notes),
		);
}

/** owner timezone for the "today" of a completion (patch only receives the owner id) */
function timezoneOf(meId: string): string {
	return db().select({ tz: users.timezone }).from(users).where(eq(users.id, meId)).get()?.tz ?? DEFAULT_TZ;
}

/**
 * Card 09 C5/C6 (D-V4-10, D-V4-27, O-11): finishing a from-completion series files a done copy dated today
 * and moves the series to today + interval. `doneCopyId` lets the route journal the copy in the same entry.
 */
function completeFromCompletion(meId: string, cur: ItemRow, now: string): ItemRow {
	const from = cur.date;
	if (!from || !cur.rrule) return cur;
	const today = todayLocal(timezoneOf(meId));
	const next = nextFromCompletion(today, cur.rrule);
	if (!next) return cur;
	const span = cur.endDate ? diffDays(from, cur.endDate) : 0;
	return handle().sqlite.transaction(() => {
		const copy = create(
			meId,
			itemCreateSchema.parse({
				title: cur.title,
				type: cur.type,
				status: 'done',
				date: today,
				time: cur.time,
				endDate: span > 0 ? addDays(today, span) : null,
				notes: cur.notes,
				private: cur.private,
				rrule: null,
			}),
			cur.pageId,
		);
		db()
			.update(items)
			.set({
				date: next,
				// C6: an existing end_date shifts by the same delta
				endDate: cur.endDate ? addDays(cur.endDate, diffDays(from, next)) : null,
				status: 'todo',
				startedAt: null,
				completedAt: null,
				updatedAt: now,
				updatedBy: meId,
			})
			.where(eq(items.id, cur.id))
			.run();
		return { ...mustOwn(meId, cur.id), doneCopyId: copy.id };
	})();
}

export function patch(meId: string, rawId: string, p: ItemPatch): ItemRow {
	const { id, occDate } = splitOccId(rawId);
	const cur = mustOwn(meId, id);
	// #158/#163: that date was already detached into its own row; editing it again would make a second copy.
	// A queued "all" / "following" is about the series: the offline screen still showed the date as part of it
	const wide = !!p.editedAt && !!p.scope && p.scope !== 'this';
	if (occDate && !wide && !cur.repeatFromCompletion && parseExdates(cur.exdates).includes(occDate))
		notFound();
	if (occDate && cur.rrule && !isOccurrence(cur, occDate)) notFound(); // #296: a made-up @date is not an occurrence
	const { scope, editedAt, seenDate, ...fields } = p;
	// #105 offline edit made before the server copy last changed: the server wins
	if (editedAt && cur.updatedAt > editedAt) return cur;
	if (fields.type !== undefined) itemTypesRepo.mustHave(meId, fields.type);
	// only a new link is checked: saving a row whose page is gone meanwhile still works
	if (fields.pageId && fields.pageId !== cur.pageId) need('page', meId, fields.pageId);

	// Card 09 C5/C6 (D-V4-10, D-V4-27): a from-completion series has one occurrence and no edit scope.
	// A tick to done files the done copy and moves the series; any other edit changes the whole row.
	// A replay (offline retry, two devices) carries the date it saw: it only completes the row still on
	// that date, so a second copy is never filed and the series never moves twice.
	if (cur.rrule && cur.date && cur.repeatFromCompletion && fields.status === 'done') {
		if (isStaleCompletion(cur, fields.status, seenDate)) return mustOwn(meId, id); // refreshed row, no change
		return completeFromCompletion(meId, cur, nowUtcIso());
	}

	// Repeating occurrence handling (#72):
	// - Ticking status (only `status` changed, no `scope`) detaches that single occurrence date.
	// - `scope === 'this'` (or dragging an occurrence date on the calendar without scope) detaches that date.
	// - `scope === 'following'` truncates the existing series before `occDate` and starts a new series at `occDate`.
	if (cur.rrule && cur.date && !cur.repeatFromCompletion) {
		const targetOcc = occDate ?? cur.date;
		const keys = Object.keys(fields);
		const onlyStatus = keys.length === 1 && keys[0] === 'status';
		const draggedOcc = !scope && occDate !== null && fields.date !== undefined && fields.rrule === undefined;
		const effScope = scope ?? (onlyStatus || draggedOcc ? 'this' : 'all');

		if (effScope === 'this') {
			// a queued edit of the first date (no @date) sent again: it has its row already
			if (
				editedAt &&
				!occDate &&
				parseExdates(cur.exdates).includes(targetOcc) &&
				hasRowFor(cur, targetOcc, fields)
			)
				return cur;
			return detachOccurrence(meId, cur, targetOcc, fields);
		}
		if (effScope === 'following' && targetOcc > cur.date) {
			const now = nowUtcIso();
			const span = cur.endDate ? diffDays(cur.date, cur.endDate) : 0;
			const newDate = fields.date !== undefined ? fields.date : targetOcc;
			let newEnd =
				fields.endDate !== undefined ? fields.endDate : newDate && span > 0 ? addDays(newDate, span) : null;
			if (newDate === null || newEnd === newDate) newEnd = null;
			// #596: cut before the earlier of the two, or the old and new halves overlap on the days between
			const cut = addDays(newDate && newDate < targetOcc ? newDate : targetOcc, -1);
			// review: a new date at/before the series start = the whole series moves (the all path below)
			// (no date left before it = the whole series too: never an old part without any date)
			if (hasDateUpTo(cur.date, cur.rrule, parseExdates(cur.exdates), cut)) {
				// #155: the new half keeps what is left of a COUNT and the dates the user already deleted (#694)
				let newRule = fields.rrule !== undefined ? fields.rrule : (cur.rrule as string);
				let newStart = newDate;
				let newEx: string[] = [];
				if (fields.rrule === undefined && newDate) {
					const earliest = newDate < targetOcc ? newDate : targetOcc;
					const ex = parseExdates(cur.exdates);
					const m = moveSeries(cur.rrule, cur.date, earliest, targetOcc, newDate, newDate, ex, true);
					newRule = m.rrule;
					newStart = m.start;
					newEx = m.exdates;
					if (newEnd && newStart) newEnd = addDays(newEnd, diffDays(newDate, newStart));
				}
				// a date with a row of its own stays out of the new half, also when the half starts on it
				if (newStart && parseExdates(cur.exdates).includes(targetOcc)) newEx = [...newEx, newStart];
				return handle().sqlite.transaction(() => {
					db()
						.update(items)
						.set({
							rrule: withUntil(cur.rrule as string, cut),
							updatedAt: now,
							updatedBy: meId,
						})
						.where(eq(items.id, cur.id))
						.run();
					const made = create(
						meId,
						itemCreateSchema.parse({
							title: fields.title ?? cur.title,
							type: fields.type !== undefined ? fields.type : cur.type,
							status: fields.status ?? cur.status,
							date: newStart,
							time: fields.time !== undefined ? fields.time : newDate === null ? null : cur.time,
							endDate: newEnd,
							notes: fields.notes !== undefined ? fields.notes : cur.notes,
							private: fields.private !== undefined ? fields.private : cur.private,
							rrule: newDate === null ? null : newRule,
						}),
						linkOf(cur, fields),
					);
					if (!newEx.length || !made.rrule) return made;
					db().update(items).set({ exdates: newEx }).where(eq(items.id, made.id)).run();
					return mustOwn(meId, made.id);
				})();
			}
		}
	}

	const series = !!cur.rrule && !!cur.date && !cur.repeatFromCompletion;
	// #694: an edit of all items made on a later date gives that date's days: move the series by as much
	// ("following" that falls through to here moves the series start to the new date itself)
	const occ = (series && occDate) || cur.date;
	const later = scope === 'following' && fields.date !== undefined && fields.date !== occDate; // a new date
	const back = series && occDate && !later ? diffDays(occDate, cur.date as string) : 0;
	const shifted = (d: string | null) => d && addDays(d, back);
	let date = fields.date !== undefined ? shifted(fields.date) : cur.date;
	let endDate = fields.endDate !== undefined ? shifted(fields.endDate) : cur.endDate;
	let exdates: string[] | undefined;
	// #296: "Does not repeat" must not put the series back on a date it already detached into its own row
	// (card 09: old EXDATEs are dormant while the series counts from completion)
	if (series && cur.rrule && cur.date && fields.rrule === null && fields.date === undefined) {
		const ex = parseExdates(cur.exdates);
		if (ex.includes(cur.date)) {
			const span = cur.endDate ? diffDays(cur.date, cur.endDate) : 0;
			const next = expandRRule(cur.date, cur.rrule, ex, cur.date, addDays(cur.date, 36_600), span)[0];
			if (!next) return bad('every date of this series was edited on its own; delete the series instead', 'series_empty'); // prettier-ignore
			date = next;
			endDate = span > 0 ? addDays(next, span) : null;
		}
	}
	// moving date without explicit endDate keeps the span
	if (fields.date !== undefined && fields.endDate === undefined && cur.date && cur.endDate && fields.date) {
		endDate = addDays(date as string, diffDays(cur.date, cur.endDate));
	}
	let rrule = fields.rrule !== undefined ? fields.rrule : date === null ? null : cur.rrule;
	// #164: moving a whole series' date moves its weekday / day of month, deleted dates and end too
	const to = fields.date;
	// counted from completion there is one date: the rule follows it, so turning the flag off keeps it
	if (cur.repeatFromCompletion && fields.rrule === undefined && rrule && cur.date && to)
		rrule = retargetRRule(rrule, cur.date, to);
	if (series && fields.rrule === undefined && rrule && cur.date && occ && to && to !== occ) {
		const ex = parseExdates(cur.exdates);
		const moveEnd = !!(occDate || scope);
		const m = moveSeries(rrule, cur.date, cur.date, occ, to, date as string, ex, moveEnd);
		if (endDate) endDate = addDays(endDate, diffDays(date as string, m.start));
		date = m.start;
		rrule = m.rrule;
		exdates = m.exdates;
	}
	if (date === null) endDate = null;
	if (endDate === date) endDate = null;
	const time = fields.time !== undefined ? fields.time : date === null ? null : cur.time;
	checkDates(date, endDate);
	if (time && !date) bad('time needs a date');
	if (rrule && !date) bad('repeat needs a date');
	// an old row with a rule that gives no date can still be edited in its other fields
	if (date !== cur.date || rrule !== cur.rrule) checkRuleEnd(date, rrule);
	if (fields.parentId !== undefined) checkParent(meId, fields.parentId, id);
	// a step leaving its item (on its own, or to another one) takes "Keep secret" with it
	if (fields.parentId !== undefined && fields.parentId !== cur.parentId && fields.private === undefined)
		fields.private = isSecret(cur);
	if (fields.parentId && steps(meId, id).length) bad('an item with steps cannot become a step');
	if ((fields.parentId ?? cur.parentId) && rrule) bad('steps cannot repeat');
	const now = nowUtcIso();
	// card 09 C1 (O-9): a rule that stops qualifying drops the flag in the same edit
	const repeatFromCompletion =
		(fields.repeatFromCompletion ?? cur.repeatFromCompletion) && qualifiesFromCompletion(rrule);
	db()
		.update(items)
		.set({
			...fields,
			date,
			time,
			endDate,
			rrule,
			repeatFromCompletion,
			...(rrule === null ? { exdates: null } : exdates ? { exdates } : {}),
			...(fields.status ? statusStamps(cur, fields.status, now) : {}),
			updatedAt: now,
			updatedBy: meId,
		})
		.where(eq(items.id, id))
		.run();
	if (fields.title !== undefined && fields.title !== cur.title) followTitle(id, cur.title, fields.title);
	if (fields.type !== undefined && fields.type !== cur.type) followType(id, cur.type, fields.type);
	if (fields.status && !rrule) {
		if (fields.status === 'done') tickBlocks(meId, id);
		else if (fields.status !== cur.status) untickBlocks(meId, id, cur.status, fields.status);
	}
	if (cur.rrule && !rrule) settleStatus(meId, id);
	return mustOwn(meId, id);
}

/** FR-H3/H4: todo -> doing -> done -> todo. On a repeating item (#72), detaches that occurrence date.
 *  `seenDate` (card 09 MUST 2): the series date the tick saw; a from-completion replay on a moved row no-ops. */
export function cycle(meId: string, rawId: string, seenDate?: string): ItemRow {
	const cur = mustOwn(meId, rawId);
	const status = nextStatus(cur.status);
	return patch(meId, rawId, seenDate ? { status, seenDate } : { status });
}

/** Card 03 C8: Skip one occurrence = exactly one EXDATE (no new row, the series is otherwise unchanged). */
export function skip(meId: string, rawId: string): ItemRow {
	const { id, occDate } = splitOccId(rawId);
	const cur = mustOwn(meId, id);
	if (!occDate || !cur.rrule || !cur.date) return notFound();
	if (parseExdates(cur.exdates).includes(occDate)) return notFound(); // already skipped / edited apart
	if (!isOccurrence(cur, occDate)) return notFound(); // a made-up @date is not an occurrence (#296)
	addExdate(cur, occDate);
	return mustOwn(meId, id);
}

// ---------- delete / trash (FR-I5) ----------
/** rows a delete of this item touches (for the undo journal): it, its live steps, their live blocks */
export function deleteSet(meId: string, id: string): { t: 'items' | 'blocks'; id: string }[] {
	const cur = mustOwn(meId, id);
	const ids = [cur.id, ...steps(meId, cur.id).map((s) => s.id)];
	const bl = db()
		.select({ id: blocks.id })
		.from(blocks)
		.where(and(inArray(blocks.itemId, ids), isNull(blocks.deletedAt)))
		.all();
	return [
		...ids.map((i) => ({ t: 'items' as const, id: i })),
		...bl.map((b) => ({ t: 'blocks' as const, id: b.id })),
	];
}

export function softDelete(
	meId: string,
	rawId: string,
	scope?: 'this' | 'following' | 'all',
): { batch: string } {
	const { id, occDate } = splitOccId(rawId);
	const cur = mustOwn(meId, id);
	const batch = newId('del');
	const now = nowUtcIso();
	if (cur.rrule && cur.date) {
		const targetOcc = occDate ?? cur.date;
		if (scope === 'this') {
			addExdate(cur, targetOcc);
			return { batch };
		}
		const before = addDays(targetOcc, -1);
		if (scope === 'following' && hasDateUpTo(cur.date, cur.rrule, parseExdates(cur.exdates), before)) {
			db()
				.update(items)
				.set({
					rrule: withUntil(cur.rrule, before),
					updatedAt: now,
					updatedBy: meId,
				})
				.where(eq(items.id, cur.id))
				.run();
			return { batch };
		}
	}
	handle().sqlite.transaction(() => {
		const stepIds = db()
			.select({ id: items.id })
			.from(items)
			.where(and(eq(items.parentId, cur.id), live))
			.all()
			.map((r) => r.id);
		const all = [cur.id, ...stepIds];
		db()
			.update(items)
			.set({ deletedAt: now, deletedBatch: batch, updatedAt: now })
			.where(inArray(items.id, all))
			.run();
		db()
			.update(blocks)
			.set({ deletedAt: now, deletedBatch: batch, updatedAt: now })
			.where(and(inArray(blocks.itemId, all), isNull(blocks.deletedAt)))
			.run();
	})();
	return { batch };
}

export function restore(meId: string, batch: string): number {
	const cals = myCalendarIds(meId);
	if (!cals.length) return 0;
	let n = 0;
	handle().sqlite.transaction(() => {
		// found while the blocks still carry the batch
		const stranded = strandedItems(cals, batch);
		const withBlocks = itemsOfBlocks(cals, batch);
		// card 11: a re-import may own this UID with a live twin; the restored row becomes an ordinary item
		const freeUid = (which: string, args: string[]) =>
			handle()
				.sqlite.prepare(
					`UPDATE items SET ics_uid = NULL
					 WHERE ${which} AND calendar_id IN (${cals.map(() => '?').join(',')})
					   AND ics_uid IS NOT NULL
					   AND EXISTS (SELECT 1 FROM items x WHERE x.calendar_id = items.calendar_id
					               AND x.ics_uid = items.ics_uid AND x.deleted_at IS NULL)`,
				)
				.run(...args, ...cals);
		freeUid('deleted_batch = ?', [batch]);
		n = db()
			.update(items)
			.set({ deletedAt: null, deletedBatch: null })
			.where(and(eq(items.deletedBatch, batch), inArray(items.calendarId, cals)))
			.run().changes;
		n += db()
			.update(blocks)
			.set({ deletedAt: null, deletedBatch: null })
			.where(and(eq(blocks.deletedBatch, batch), inArray(blocks.calendarId, cals)))
			.run().changes;
		if (stranded.length) {
			freeUid(`id IN (${stranded.map(() => '?').join(',')})`, stranded);
			n += db()
				.update(items)
				.set({ deletedAt: null, deletedBatch: null })
				.where(inArray(items.id, stranded))
				.run().changes;
		}
		for (const id of withBlocks) settleStatus(meId, id);
		// a step restored without its (still deleted) parent would be invisible: make it a normal item, as secret as it was
		handle()
			.sqlite.prepare(
				`UPDATE items SET private = MAX(private, (SELECT p.private FROM items p WHERE p.id = items.parent_id)),
				   parent_id = NULL
				 WHERE parent_id IN (SELECT id FROM items WHERE deleted_at IS NOT NULL)
				 AND deleted_at IS NULL AND calendar_id IN (${cals.map(() => '?').join(',')})`,
			)
			.run(...cals);
	})();
	return n;
}

/** items that went to Trash after one of this batch's blocks did: a restored block brings its item back
 *  (with the steps deleted along with it), never a live block of a trashed item */
function strandedItems(cals: string[], batch: string): string[] {
	const q = cals.map(() => '?').join(',');
	return (
		handle()
			.sqlite.prepare(
				`WITH gone AS (
					SELECT id, deleted_batch AS batch FROM items
					WHERE deleted_at IS NOT NULL AND deleted_batch IS NOT ?
					  AND id IN (SELECT item_id FROM blocks WHERE deleted_batch = ? AND calendar_id IN (${q})))
				 SELECT id FROM gone
				 UNION SELECT s.id FROM items s JOIN gone g ON s.parent_id = g.id AND s.deleted_batch = g.batch`,
			)
			.all(batch, batch, ...cals) as { id: string }[]
	).map((r) => r.id);
}

/** the items this batch's blocks belong to */
const itemsOfBlocks = (cals: string[], batch: string): string[] =>
	db()
		.selectDistinct({ id: blocks.itemId })
		.from(blocks)
		.where(and(eq(blocks.deletedBatch, batch), inArray(blocks.calendarId, cals), isNotNull(blocks.itemId)))
		.all()
		.map((r) => r.id as string);

/** the rows restore() brings back or changes, for the undo list */
export function restoreTargets(
	meId: string,
	batch: string,
): { t: 'items' | 'blocks'; id: string; opt?: boolean }[] {
	const cals = myCalendarIds(meId);
	const q = cals.map(() => '?').join(',');
	return [
		...(cals.length ? strandedItems(cals, batch) : []).map((id) => ({ t: 'items' as const, id })),
		// a live item may be reopened by its block (settleStatus)
		...(cals.length ? itemsOfBlocks(cals, batch) : [])
			.filter((id) =>
				db()
					.select({ id: items.id })
					.from(items)
					.where(and(eq(items.id, id), live))
					.get(),
			)
			.map((id) => ({ t: 'items' as const, id, opt: true })),
		...(['items', 'blocks'] as const).flatMap(
			(t) =>
			(handle().sqlite.prepare(`SELECT id FROM ${t} WHERE deleted_batch = ? AND calendar_id IN (${q})`).all(batch, ...cals) as { id: string }[]).map((r) => ({ t, id: r.id })), // prettier-ignore
		),
	];
}

export function trash(meId: string) {
	const cals = myCalendarIds(meId);
	if (!cals.length) return [];
	return db()
		.select({
			id: items.id,
			title: items.title,
			type: items.type,
			date: items.date,
			deletedAt: items.deletedAt,
			batch: items.deletedBatch,
			parentId: items.parentId,
		})
		.from(items)
		.where(and(inArray(items.calendarId, cals), isNotNull(items.deletedAt)))
		.orderBy(desc(items.deletedAt))
		.all();
}

/** deleted planner blocks (their own batch when a block was deleted alone) */
export function trashBlocks(meId: string) {
	const cals = myCalendarIds(meId);
	if (!cals.length) return [];
	return db()
		.select({
			label: blocks.label,
			type: blocks.type,
			startAt: blocks.startAt,
			deletedAt: blocks.deletedAt,
			batch: blocks.deletedBatch,
		})
		.from(blocks)
		.where(and(inArray(blocks.calendarId, cals), isNotNull(blocks.deletedAt)))
		.orderBy(desc(blocks.deletedAt))
		.all();
}

// ---------- lists ----------
export function unscheduled(meId: string): ItemRow[] {
	const cals = myCalendarIds(meId);
	if (!cals.length) return [];
	const own = and(inArray(items.calendarId, cals), live, isNull(items.date), isNull(items.parentId));
	const block = sql`SELECT 1 FROM blocks b WHERE b.item_id = ${items.id} AND b.deleted_at IS NULL`;
	const now = nowUtcIso();
	const since = isoPlus(now, -14 * 86_400_000);
	const tz = timezoneOf(meId);
	const today = localToUtc(todayLocal(tz), 0, tz);
	// still open, and every block of it ended before today (today's are still on the timeline): else only search
	// finds it. Only the last 14 days, so that years of unticked blocks do not come back as tasks
	const passed = db()
		.select()
		.from(items)
		.where(
			and(
				own,
				or(eq(items.status, 'todo'), eq(items.status, 'doing')),
				sql`EXISTS (${block} AND b.end_at > ${since})`,
				sql`NOT EXISTS (${block} AND (b.rrule IS NOT NULL OR b.end_at > ${today}))`,
			),
		)
		.orderBy(
			desc(sql`(SELECT MAX(b.end_at) FROM blocks b WHERE b.item_id = items.id AND b.deleted_at IS NULL)`),
		)
		.limit(SLIPPED_CAP)
		.all();
	const never = db()
		.select()
		.from(items)
		.where(and(own, sql`NOT EXISTS (${block})`))
		.orderBy(asc(items.createdAt))
		.all();
	return [...never, ...passed];
}

/** FR-H12: dated today (or spanning today), not done, top-level (includes repeating occurrences, #72),
 *  and with no planner block that day */
export function dueOn(meId: string, day: string): ItemRow[] {
	const cals = myCalendarIds(meId);
	if (!cals.length) return [];
	const planned = itemIdsOn(meId, day);
	return cals
		.flatMap((cid) => inRange(cid, day, addDays(day, 1)))
		.filter((r) => !r.parentId && (r.status === 'todo' || r.status === 'doing'))
		.filter((r) => !planned.has(baseItemId(r.id)))
		.sort((a, b) => {
			if ((a.time === null) !== (b.time === null)) return a.time === null ? -1 : 1;
			if (a.time && b.time && a.time !== b.time) return a.time < b.time ? -1 : 1;
			return a.title.localeCompare(b.title);
		});
}

/** all-day (no time) items touching [from, to) that are not done and have no planner block anywhere */
export function allDayUnblocked(meId: string, from: string, to: string): ItemRow[] {
	const cals = myCalendarIds(meId);
	if (!cals.length) return [];
	return db()
		.select()
		.from(items)
		.where(
			and(
				inArray(items.calendarId, cals),
				live,
				isNull(items.parentId),
				isNull(items.time),
				or(eq(items.status, 'todo'), eq(items.status, 'doing')),
				lt(items.date, to),
				sql`COALESCE(${items.endDate}, ${items.date}) >= ${from}`,
				sql`NOT EXISTS (SELECT 1 FROM blocks b WHERE b.item_id = ${items.id} AND b.deleted_at IS NULL)`,
			),
		)
		.orderBy(asc(items.date), asc(items.title))
		.all();
}

/** Card 04 (C1/C2): rows the Slipped strip shows. Own, live, top-level, one-offs and from-completion
 *  series (O-1 item 1 / card 09 C7) dated before `today`, not done, hidden types out (untyped = 'None', D-V4-05). */
const SLIPPED_CAP = 50;

function slippedWhere(meId: string, today: string) {
	const cals = myCalendarIds(meId);
	if (!cals.length) return null;
	const hidden = db().select({ h: users.hiddenTypes }).from(users).where(eq(users.id, meId)).get()?.h ?? [];
	const conds = [
		inArray(items.calendarId, cals),
		live,
		isNull(items.parentId),
		or(isNull(items.rrule), eq(items.repeatFromCompletion, true)),
		lt(sql`COALESCE(${items.endDate}, ${items.date})`, today),
		or(eq(items.status, 'todo'), eq(items.status, 'doing')),
	];
	if (hidden.length) conds.push(notInArray(sql`COALESCE(${items.type}, 'None')`, hidden));
	return and(...conds);
}

/** C1: `items` capped for the strip, `total` = every matching row (newest date first) */
export function slipped(meId: string, today: string): { items: ItemDTO[]; total: number } {
	const where = slippedWhere(meId, today);
	if (!where) return { items: [], total: 0 };
	const total =
		db()
			.select({ n: sql<number>`count(*)` })
			.from(items)
			.where(where)
			.get()?.n ?? 0;
	const rows = db()
		.select()
		.from(items)
		.where(where)
		.orderBy(desc(items.date), asc(items.createdAt))
		.limit(SLIPPED_CAP)
		.all();
	return { items: withCounts(rows), total };
}

/** every slipped row (no cap): the bulk move takes all of them, not just the shown 50 */
export const slippedRows = (meId: string, today: string): ItemRow[] => {
	const where = slippedWhere(meId, today);
	if (!where) return [];
	return db().select().from(items).where(where).all();
};

/** C5: move every slipped row to `today`: the card 03 "Today" rule (the time stays, a span moves with it) */
export function moveSlipped(meId: string, today: string): number {
	const rows = slippedRows(meId, today);
	const now = nowUtcIso();
	handle().sqlite.transaction(() => {
		for (const r of rows) {
			if (!r.date) continue;
			// same rule as card 03's "Today": the time stays, a real span moves with the date, a
			// zero span is no span (the item schema stores it as null)
			const span = r.endDate ? diffDays(r.date, r.endDate) : 0;
			db()
				.update(items)
				.set({
					date: today,
					endDate: span > 0 ? addDays(today, span) : null,
					updatedAt: now,
					updatedBy: meId,
				})
				.where(eq(items.id, r.id))
				.run();
		}
	})();
	return rows.length;
}

export function steps(meId: string, id: string): ItemRow[] {
	mustOwn(meId, id);
	return db()
		.select()
		.from(items)
		.where(and(eq(items.parentId, id), live))
		.orderBy(asc(items.date), asc(items.createdAt))
		.all();
}

export function editorName(userId: string | null): string | null {
	if (!userId) return null;
	return db().select({ n: users.displayName }).from(users).where(eq(users.id, userId)).get()?.n ?? null;
}
