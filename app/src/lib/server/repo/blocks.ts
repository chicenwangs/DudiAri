// Planner blocks. Instants UTC Z. Scoped to calendars `me` owns.
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { db, handle } from '../db';
import { blocks, calendars, items, users } from '../schema';
import { newId } from '../crypto';
import { bad, notFound } from '../http';
import { zIsoZ, zId, zStatus, zType } from '../validate';
import * as calendarsRepo from './calendars';
import * as itemsRepo from './items';
import * as itemTypesRepo from './itemtypes';
import {
	addDays,
	DEFAULT_TZ,
	diffDays,
	durationMin,
	isoPlus,
	localToUtc,
	nowUtcIso,
	utcToLocal,
} from '$lib/time';
import { nextStatus, type BlockDTO, type ItemType } from '$lib/types';
import {
	expandRRule,
	formatRRule,
	parseExdates,
	parseRRule,
	hasDateUpTo,
	moveSeries,
	splitOccId,
	withUntil,
} from '$lib/rrule';

export type BlockRow = typeof blocks.$inferSelect;
const live = isNull(blocks.deletedAt);
const MAX_MIN = 7 * 24 * 60;

export function toDTO(b: BlockRow, itemType: ItemType | null = null, itemDated?: boolean): BlockDTO {
	return {
		id: b.id,
		label: b.label,
		type: b.type,
		startAt: b.startAt,
		endAt: b.endAt,
		status: b.status,
		itemId: b.itemId,
		itemType,
		itemDated,
		editable: true,
		rrule: b.rrule,
		seriesId: b.rrule ? splitOccId(b.id).id : null,
	};
}

// ---------- repeating blocks (owner timetable, 2026-12-01): the series row is the first occurrence ----------

/** the calendar owner's zone: a weekly 15:00 class stays 15:00 on the wall clock across DST */
function tzOf(calendarId: string): string {
	return (
		db()
			.select({ tz: users.timezone })
			.from(calendars)
			.innerJoin(users, eq(users.id, calendars.ownerId))
			.where(eq(calendars.id, calendarId))
			.get()?.tz ?? DEFAULT_TZ
	);
}

/** one occurrence of a series as a row: id `blk@YYYY-MM-DD` (owner-local start date), its own start/end */
function occurrenceRow(b: BlockRow, occDate: string, tz: string): BlockRow {
	const start = localToUtc(occDate, utcToLocal(b.startAt, tz).minutes, tz);
	return { ...b, id: `${b.id}@${occDate}`, startAt: start, endAt: isoPlus(start, durationMin(b.startAt, b.endAt) * 60_000) };
} // prettier-ignore

/** a series' occurrences overlapping [fromZ, toZ) */
function expand(b: BlockRow, tz: string, fromZ: string, toZ: string): BlockRow[] {
	if (!b.rrule) return [b];
	const first = utcToLocal(b.startAt, tz).date;
	// a block may run up to 7 days, so start looking a week early; +1 day covers the zone offset
	const from = addDays(utcToLocal(fromZ, tz).date, -8);
	const to = addDays(utcToLocal(toZ, tz).date, 1);
	return expandRRule(first, b.rrule, parseExdates(b.exdates), from, to)
		.map((d) => occurrenceRow(b, d, tz))
		.filter((o) => o.startAt < toZ && o.endAt > fromZ);
}

const parent = alias(items, 'parent_item');

/** live rows overlapping [fromZ, toZ), repeats expanded, plus the linked item's fields */
function rowsInRange(calendarId: string, fromZ: string, toZ: string) {
	const sel = {
		b: blocks,
		itemType: items.type,
		itemPrivate: items.private,
		itemTitle: items.title,
		itemId: items.id,
		itemParent: items.parentId,
		itemDate: items.date,
		parentPrivate: parent.private,
	};
	const join = and(eq(items.id, blocks.itemId), isNull(items.deletedAt));
	const plain = db()
		.select(sel)
		.from(blocks)
		.leftJoin(items, join)
		.leftJoin(parent, eq(parent.id, items.parentId))
		.where(
			and(
				eq(blocks.calendarId, calendarId),
				live,
				isNull(blocks.rrule),
				lt(blocks.startAt, toZ),
				gt(blocks.endAt, fromZ),
			),
		) // prettier-ignore
		.all();
	const series = db()
		.select(sel)
		.from(blocks)
		.leftJoin(items, join)
		.leftJoin(parent, eq(parent.id, items.parentId))
		.where(and(eq(blocks.calendarId, calendarId), live, isNotNull(blocks.rrule), lt(blocks.startAt, toZ)))
		.all();
	const tz = series.length ? tzOf(calendarId) : DEFAULT_TZ;
	const out = [...plain];
	for (const r of series) for (const b of expand(r.b, tz, fromZ, toZ)) out.push({ ...r, b });
	return out.sort((x, y) => (x.b.startAt < y.b.startAt ? -1 : x.b.startAt > y.b.startAt ? 1 : 0));
}

/** blocks overlapping [fromZ, toZ) with linked item type */
export function inRange(calendarId: string, fromZ: string, toZ: string): BlockDTO[] {
	return rowsInRange(calendarId, fromZ, toZ).map((r) => toDTO(r.b, r.itemType, !!r.itemDate));
}

/** notes, page and part for the asker's own blocks of a calendar answer, loaded for all of them in one go.
 *  Never call it for widgets, notifications, the digest or the feed: those leave the app. */
export function withDetails(meId: string, list: BlockDTO[]): BlockDTO[] {
	const cals = itemsRepo.myCalendarIds(meId);
	const ids = [...new Set(list.flatMap((b) => (!b.theirs && b.itemId ? [b.itemId] : [])))];
	if (!ids.length || !cals.length) return list;
	const info = new Map(
		db()
			.select({
				id: items.id,
				notes: sql<string | null>`substr(${items.notes}, 1, 500)`,
				pageId: items.pageId,
			})
			.from(items)
			.where(and(inArray(items.id, ids), inArray(items.calendarId, cals), isNull(items.deletedAt)))
			.all()
			.map((r) => [r.id, r]),
	);
	const times = new Map<string, string[]>();
	for (const r of db()
		.select({ id: blocks.id, itemId: blocks.itemId })
		.from(blocks)
		.where(and(inArray(blocks.itemId, ids), inArray(blocks.calendarId, cals), live))
		.orderBy(asc(blocks.startAt), asc(blocks.id))
		.all()) {
		const of = times.get(r.itemId as string);
		if (of) of.push(r.id);
		else times.set(r.itemId as string, [r.id]);
	}
	// one access check per linked page, not per block
	const pages = new Map(
		[...new Set([...info.values()].flatMap((i) => (i.pageId ? [i.pageId] : [])))].map((id) => [
			id,
			itemsRepo.pageRef(meId, id),
		]),
	);
	return list.map((b) => {
		const it = !b.theirs && b.itemId ? info.get(b.itemId) : undefined;
		if (!it) return b;
		const page = it.pageId ? pages.get(it.pageId) : undefined;
		const all = times.get(it.id) ?? [];
		return {
			...b,
			...(it.notes ? { notes: it.notes } : {}),
			...(page && ('title' in page || page.gone === 'trash') ? { page } : {}),
			...(all.length > 1 ? { part: { n: all.indexOf(splitOccId(b.id).id) + 1, of: all.length } } : {}),
		};
	});
}

/** items with a planner block on that owner-local day */
export function itemIdsOn(meId: string, day: string): Set<string> {
	const out = new Set<string>();
	for (const cal of itemsRepo.myCalendarIds(meId)) {
		const tz = tzOf(cal);
		for (const r of rowsInRange(cal, localToUtc(day, 0, tz), localToUtc(addDays(day, 1), 0, tz)))
			if (r.b.itemId) out.add(r.b.itemId);
	}
	return out;
}

/** for sharing filters: blocks in range + their linked item's type and private flag (null = unlinked/deleted) */
export function inRangeForShare(calendarId: string, fromZ: string, toZ: string) {
	return rowsInRange(calendarId, fromZ, toZ).map((r) => ({
		block: toDTO(r.b, r.itemType),
		// linked to an item we can't see (deleted) or a step: treat as private (Busy / hidden)
		linked: r.b.itemId
			? {
					type: r.itemType,
					title: r.itemTitle ?? '',
					private: !r.itemId || !!r.itemPrivate || !!r.itemParent,
					// "Keep secret" itself or a step of such an item: shown as Busy, never left out
					secret: !!r.itemPrivate || !!r.parentPrivate,
				}
			: null,
	}));
}

/** `id` may be an occurrence (`blk@date`): the series row comes back */
export function getOwn(meId: string, rawId: string): BlockRow | undefined {
	const { id } = splitOccId(rawId);
	const cals = itemsRepo.myCalendarIds(meId);
	if (!cals.length) return undefined;
	return db()
		.select()
		.from(blocks)
		.where(and(eq(blocks.id, id), inArray(blocks.calendarId, cals), live))
		.get();
}
export const mustOwn = (meId: string, id: string) => getOwn(meId, id) ?? notFound();

export function forItem(meId: string, itemId: string): BlockRow[] {
	itemsRepo.mustOwn(meId, itemId);
	return db()
		.select()
		.from(blocks)
		.where(and(eq(blocks.itemId, itemId), live))
		.orderBy(asc(blocks.startAt))
		.all();
}

/** minutes of the earliest live block per linked item in one query (ICS feed; same rule as forItem[0]) */
export function earliestLength(ids: string[]): Map<string, number> {
	const m = new Map<string, number>();
	const uniq = [...new Set(ids)];
	for (let i = 0; i < uniq.length; i += 500)
		for (const r of db()
			.select({ itemId: blocks.itemId, startAt: blocks.startAt, endAt: blocks.endAt })
			.from(blocks)
			.where(and(inArray(blocks.itemId, uniq.slice(i, i + 500)), live))
			.orderBy(asc(blocks.startAt))
			.all())
			if (r.itemId && !m.has(r.itemId)) m.set(r.itemId, durationMin(r.startAt, r.endAt));
	return m;
}

function checkRange(s: string, e: string) {
	if (e <= s) bad('end must be after start');
	if (durationMin(s, e) > MAX_MIN) bad('block max 7 days');
	if (durationMin(s, e) < 15) bad('block min 15 min');
}

/** a repeat rule in the items' subset (rrule.ts); null = no repeat */
const zRule = z
	.string()
	.max(200)
	.nullable()
	.refine((r) => r === null || !!parseRRule(r), 'repeat rule not understood')
	.transform((r) => {
		const p = parseRRule(r);
		return p ? formatRRule(p) : r;
	});

export const blockCreateSchema = z
	.object({
		label: z.string().trim().min(1).max(200).optional(),
		type: zType.default(null),
		startAt: zIsoZ,
		endAt: zIsoZ.optional(),
		itemId: zId('itm').nullable().default(null),
		rrule: zRule.default(null),
	})
	.strict();

export function create(
	meId: string,
	input: Omit<z.infer<typeof blockCreateSchema>, 'rrule'> & { rrule?: string | null; status?: 'done' },
	/** the later part of a split series, not a new time */
	split = false,
): BlockRow {
	itemTypesRepo.mustHave(meId, input.type);
	let label = input.label;
	if (input.itemId) {
		const it = itemsRepo.mustOwn(meId, input.itemId);
		label ??= it.title;
	}
	if (!label) bad('label needed');
	const endAt = input.endAt ?? isoPlus(input.startAt, 60 * 60_000);
	checkRange(input.startAt, endAt);
	const cal = calendarsRepo.defaultFor(meId);
	if (input.rrule) itemsRepo.checkRuleEnd(utcToLocal(input.startAt, tzOf(cal.id)).date, input.rrule);
	itemsRepo.checkCap(blocks, cal.id);
	const now = nowUtcIso();
	const id = newId('blk');
	handle().sqlite.transaction(() => {
		const itemId =
			input.itemId ??
			itemsRepo.create(meId, itemsRepo.itemCreateSchema.parse({ title: label, type: input.type })).id;
		db()
			.insert(blocks)
			.values({
				id,
				calendarId: cal.id,
				itemId,
				label: label as string,
				type: input.type,
				startAt: input.startAt,
				endAt,
				rrule: input.rrule ?? null,
				status: input.status ?? 'todo',
				createdAt: now,
				updatedAt: now,
				updatedBy: meId,
			})
			.run();
		// one more time to do: a done item is open again
		if (input.itemId && !split && !input.status && itemsRepo.mustOwn(meId, itemId).status === 'done')
			itemsRepo.statusFromBlocks(meId, itemId);
	})();
	return mustOwn(meId, id);
}

/** Alt-drag copy (D-09): same length, label, type, linked item. Status starts fresh. */
export function duplicateTo(meId: string, id: string, startAt: string): BlockRow {
	const src = mustOwn(meId, id);
	return create(meId, {
		label: src.label,
		type: src.type,
		itemId: src.itemId,
		startAt,
		endAt: isoPlus(startAt, durationMin(src.startAt, src.endAt) * 60_000),
	});
}

export const blockPatchSchema = z
	.object({
		label: z.string().trim().min(1).max(200),
		type: zType,
		startAt: zIsoZ,
		endAt: zIsoZ,
		status: zStatus,
		itemId: zId('itm').nullable(),
		/** #105 offline edit timestamp (UTC Z): if server's updatedAt >= editedAt, server wins */
		editedAt: zIsoZ,
		rrule: zRule,
		/** a repeating block's occurrence: 'this' detaches it, 'following' splits the series, 'all' edits the series */
		scope: z.enum(['this', 'following', 'all']),
	})
	.partial()
	.strict();
export type BlockPatch = z.infer<typeof blockPatchSchema>;

/** no updated_at: one date leaving is not a change of the series, a queued edit of another date must still win */
function addExdate(cur: BlockRow, occDate: string) {
	const ex = parseExdates(cur.exdates);
	if (!ex.includes(occDate)) ex.push(occDate);
	db().update(blocks).set({ exdates: ex.sort() }).where(eq(blocks.id, cur.id)).run();
}

/** the occurrence row of `occDate`, or 404 when the series has no such date (a detached date is not one,
 *  unless `detached` allows it) */
function mustOccur(cur: BlockRow, occDate: string, tz: string, detached = false): BlockRow {
	const first = utcToLocal(cur.startAt, tz).date;
	if (
		!cur.rrule ||
		!expandRRule(
			first,
			cur.rrule,
			detached ? [] : parseExdates(cur.exdates),
			occDate,
			addDays(occDate, 1),
		).includes(occDate)
	)
		notFound();
	return occurrenceRow(cur, occDate, tz);
}

/** unlinking from a private item: its title (copied into the label) must not become shareable text */
const unlinkedLabel = (meId: string, cur: BlockRow, itemId: string | null | undefined) => {
	const it = itemId === null && cur.itemId ? itemsRepo.getOwn(meId, cur.itemId) : undefined;
	return it && itemsRepo.isSecret(it) ? 'Block' : undefined;
};

/** type comes from the item: changing it on a block changes the item and the blocks that shared its type */
function setType(meId: string, cur: BlockRow, type: string | null | undefined): void {
	if (type === undefined || type === cur.type || !cur.itemId) return;
	const it = itemsRepo.getOwn(meId, cur.itemId);
	if (!it || it.type === type) return;
	db().update(items).set({ type, updatedBy: meId }).where(eq(items.id, it.id)).run();
	itemsRepo.followType(it.id, it.type, type);
}

/** a block for one occurrence (or a new series from it), the patch applied; a move keeps the length */
function single(meId: string, cur: BlockRow, occ: BlockRow, set: BlockPatch, rrule: string | null = null): BlockRow {
	const startAt = set.startAt ?? occ.startAt;
	const endAt = set.endAt ?? (set.startAt ? isoPlus(startAt, durationMin(occ.startAt, occ.endAt) * 60_000) : occ.endAt);
	if (set.itemId === undefined) setType(meId, cur, set.type);
	const made = create(
		meId,
		{
		label: set.label ?? unlinkedLabel(meId, cur, set.itemId) ?? cur.label,
		type: set.type !== undefined ? set.type : cur.type,
		itemId: set.itemId !== undefined ? set.itemId : cur.itemId,
		startAt,
		endAt,
		rrule,
	},
		rrule !== null,
	);
	if (set.status && set.status !== made.status) {
		db().update(blocks).set({ status: set.status }).where(eq(blocks.id, made.id)).run();
		if (made.itemId) itemsRepo.statusFromBlocks(meId, made.itemId);
	}
	return mustOwn(meId, made.id);
} // prettier-ignore

export function patch(meId: string, rawId: string, p: BlockPatch): BlockRow {
	const { id, occDate } = splitOccId(rawId);
	const cur = mustOwn(meId, id);
	const { editedAt, scope, ...set } = p;
	if (editedAt && cur.updatedAt > editedAt) return cur;
	if (cur.rrule && occDate) {
		const tz = tzOf(cur.calendarId);
		// a queued "all" / "following" is about the series: the offline screen still showed the date as part of it
		const occ = mustOccur(cur, occDate, tz, !!editedAt && !!scope && scope !== 'this');
		const first = utcToLocal(cur.startAt, tz).date;
		// a tick or a drag of one date is about that date; a new rule is about the series
		const eff = scope ?? (set.rrule !== undefined ? 'all' : 'this');
		if (set.type !== undefined) itemTypesRepo.mustHave(meId, set.type);
		if (eff === 'this')
			return handle().sqlite.transaction(() => {
				addExdate(cur, occDate);
				return single(meId, cur, occ, set, set.rrule ?? null);
			})();
		// review: a new date at/before the series start = the whole series moves (the 'all' path below)
		let beforeStart = false;
		if (eff === 'following' && occDate > first) {
			const moved = set.startAt ? utcToLocal(set.startAt, tz).date : occDate;
			// #596: cut before the earlier of the two, or the old and new halves overlap
			const cut = addDays(occDate < moved ? occDate : moved, -1);
			beforeStart = cut < first;
			// no date left before it = the whole series too: never an old part without any date
			if (hasDateUpTo(first, cur.rrule, parseExdates(cur.exdates), cut))
				return handle().sqlite.transaction(() => {
					const rule = cur.rrule as string;
					const earliest = moved < occDate ? moved : occDate;
					// #155/#567/#694: the new half gets what is left of the COUNT or end date and the deleted dates
					const m = moveSeries(rule, first, earliest, occDate, moved, moved, parseExdates(cur.exdates), true);
					db().update(blocks).set({ rrule: withUntil(rule, cut), updatedAt: nowUtcIso(), updatedBy: meId }).where(eq(blocks.id, cur.id)).run(); // prettier-ignore
					const made = single(meId, cur, occ, set, set.rrule !== undefined ? set.rrule : m.rrule);
					// a date with a row of its own stays out of the new half, also when the half starts on it
					const ex = parseExdates(cur.exdates).includes(occDate) ? [...m.exdates, moved] : m.exdates;
					if (ex.length && made.rrule)
						db().update(blocks).set({ exdates: ex }).where(eq(blocks.id, made.id)).run();
					return mustOwn(meId, made.id);
				})();
		}
		// all (or following from the first date): move the series by what this occurrence moved
		const base = beforeStart ? cur : occ;
		// by wall clock: the series start may be on the other side of a clock change from the date that moved
		const shift = (iso: string, from: string, to: string) => {
			const f = utcToLocal(from, tz);
			const t = utcToLocal(to, tz);
			const i = utcToLocal(iso, tz);
			return localToUtc(addDays(i.date, diffDays(f.date, t.date)), i.minutes + t.minutes - f.minutes, tz);
		};
		const next: BlockPatch = { ...set };
		if (set.startAt || set.endAt) {
			next.startAt = set.startAt ? shift(cur.startAt, base.startAt, set.startAt) : cur.startAt;
			next.endAt = set.endAt
				? shift(cur.endAt, base.endAt, set.endAt)
				: set.startAt
					? shift(cur.endAt, base.startAt, set.startAt)
					: cur.endAt;
			const moved = set.startAt ? utcToLocal(set.startAt, tz).date : occDate;
			if (moved !== occDate && set.rrule === undefined) {
				const start = utcToLocal(next.startAt, tz).date;
				const ex = parseExdates(cur.exdates);
				const m = moveSeries(cur.rrule, first, first, occDate, moved, start, ex, true);
				const days = diffDays(start, m.start);
				const later = (iso: string) => {
					const at = utcToLocal(iso, tz);
					return localToUtc(addDays(at.date, days), at.minutes, tz);
				};
				next.rrule = m.rrule;
				next.startAt = later(next.startAt);
				next.endAt = later(next.endAt ?? cur.endAt);
				return handle().sqlite.transaction(() => {
					db().update(blocks).set({ exdates: m.exdates }).where(eq(blocks.id, cur.id)).run();
					return patchRow(meId, cur, next);
				})();
			}
		}
		return patchRow(meId, cur, next);
	}
	return patchRow(meId, cur, set);
}

function patchRow(meId: string, cur: BlockRow, p: Omit<BlockPatch, 'scope' | 'editedAt'>): BlockRow {
	const id = cur.id;
	const set = { ...p };
	if (p.type !== undefined) itemTypesRepo.mustHave(meId, p.type);
	const s = p.startAt ?? cur.startAt;
	const e = p.endAt ?? cur.endAt;
	checkRange(s, e);
	const rule = p.rrule !== undefined ? p.rrule : cur.rrule;
	// only when the rule or the first day changes: an old row with a dateless rule stays editable (#709)
	if (rule && (rule !== cur.rrule || p.startAt)) {
		const tz = tzOf(cur.calendarId);
		const day = utcToLocal(s, tz).date;
		if (rule !== cur.rrule || day !== utcToLocal(cur.startAt, tz).date) itemsRepo.checkRuleEnd(day, rule);
	}
	if (p.itemId) itemsRepo.mustOwn(meId, p.itemId);
	if (p.label === undefined) set.label = unlinkedLabel(meId, cur, p.itemId);
	if (p.itemId === undefined) setType(meId, cur, p.type);
	// renaming a block that carries the item's title renames the item; other text stays the block's own
	if (p.label !== undefined && p.itemId === undefined && p.label !== cur.label && cur.itemId) {
		const it = itemsRepo.getOwn(meId, cur.itemId);
		if (it && it.title === cur.label) {
			db().update(items).set({ title: p.label, updatedBy: meId }).where(eq(items.id, it.id)).run();
			itemsRepo.followTitle(it.id, it.title, p.label);
		}
	}
	db()
		.update(blocks)
		.set({ ...set, updatedAt: nowUtcIso(), updatedBy: meId })
		.where(eq(blocks.id, id))
		.run();
	// unlinked: the block still needs an item, so it gets its own
	if (p.itemId === null) itemsRepo.itemFor(mustOwn(meId, id));
	else if (p.status !== undefined && p.status !== cur.status) {
		const itemId = p.itemId ?? cur.itemId;
		if (itemId) itemsRepo.statusFromBlocks(meId, itemId);
	}
	if ((p.itemId !== undefined && p.itemId !== cur.itemId) || (p.rrule !== undefined && p.rrule !== cur.rrule))
		for (const itemId of new Set([cur.itemId, p.itemId])) if (itemId) itemsRepo.settleStatus(meId, itemId);
	return mustOwn(meId, id);
}

/** a repeating block's occurrence ticks on its own: the date detaches as a single block */
export function cycle(meId: string, rawId: string): BlockRow {
	const cur = mustOwn(meId, rawId);
	return patch(meId, rawId, { status: nextStatus(cur.status) });
}

/** blocks: soft delete single (own batch so restore works). An occurrence: 'this' (default) skips the date,
 *  'following' ends the series the day before, 'all' deletes the series. */
export function softDelete(
	meId: string,
	rawId: string,
	scope?: 'this' | 'following' | 'all',
	/** the block leaves the planner, the thing stays (dragged back to "Not scheduled") */
	keepItem = false,
): { batch: string } {
	const { id, occDate } = splitOccId(rawId);
	const cur = mustOwn(meId, id);
	const now = nowUtcIso();
	if (cur.rrule && occDate && scope !== 'all') {
		const tz = tzOf(cur.calendarId);
		mustOccur(cur, occDate, tz);
		const first = utcToLocal(cur.startAt, tz).date;
		if (scope !== 'following') {
			addExdate(cur, occDate);
			return { batch: '' };
		}
		if (hasDateUpTo(first, cur.rrule, parseExdates(cur.exdates), addDays(occDate, -1))) {
			db().update(blocks).set({ rrule: withUntil(cur.rrule, addDays(occDate, -1)), updatedAt: now, updatedBy: meId }).where(eq(blocks.id, id)).run(); // prettier-ignore
			return { batch: '' };
		}
	}
	const batch = newId('del');
	handle().sqlite.transaction(() => {
		db()
			.update(blocks)
			.set({ deletedAt: now, deletedBatch: batch, updatedAt: now })
			.where(eq(blocks.id, id))
			.run();
		if (cur.itemId && !keepItem) itemsRepo.dropIfEmpty(cur.itemId, batch, now);
		if (cur.itemId) itemsRepo.settleStatus(meId, cur.itemId);
	})();
	return { batch };
}

export function itemTypeOf(b: BlockRow): ItemType | null {
	if (!b.itemId) return null;
	return db().select({ t: items.type }).from(items).where(eq(items.id, b.itemId)).get()?.t ?? null;
}
