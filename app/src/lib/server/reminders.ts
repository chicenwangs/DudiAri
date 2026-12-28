// Reminders (DESIGN §13, FEATURES §9, D-13..D-16). One table for every source. Relative rules are re-resolved from the
// source whenever it changes AND again just before sending, so a moved item never fires at its old time.
import { z } from 'zod';
import { handle } from './db';
import { zIsoZ } from './validate';
import { newId } from './crypto';
import { ApiFail, bad, notFound } from './http';
import { itemRef, offsetMs, parseOffset, OFFSET_HELP, type Unit } from '$lib/remind';
import { baseItemId, expandRRule, parseExdates } from '$lib/rrule';
import {
	addDays,
	DEFAULT_TZ,
	diffDays,
	isoPlus,
	localToUtc,
	nowUtcIso,
	todayLocal,
	utcToLocal,
} from '$lib/time';
import type { ReminderDTO } from '$lib/types';
import { NODE_ID } from '$lib/block-ids';
import * as itemsRepo from './repo/items';
import { undoable, type Target, type UndoRef } from './undo';

export type Source = 'planner_item' | 'planner_block' | 'keep_note' | 'database_record' | 'page_todo';
const db = () => handle().sqlite;
export const MAX_OPEN = 500;
type Row = { id: string; owner_id: string; source_type: Source; source_id: string; rule_kind: 'relative' | 'absolute'; rel_value: number | null; rel_unit: Unit | null; at_time: string | null; due_at: string | null; status: string; attempts: number; sent_at: string | null; seen_at?: string | null }; // prettier-ignore

export interface SourceInfo {
	title: string;
	/** UTC Z instant the item happens, null = none (no date) */
	ref: string | null;
	/** repeating item fields (#72) for per-occurrence relative reminders */
	repeat?: {
		date: string;
		time: string | null;
		rrule: string;
		exdates: string[];
		tz: string;
		/** card 09: the series counts from completion, so only its stored date exists */
		fromCompletion?: boolean;
	};
	/** trashed / deleted / gone = reminders stop (D-16: archived notes still remind) */
	live: boolean;
	route: string;
	kind: 'planner' | 'keep' | 'pages';
}

/** walk a stored block JSON for a task item's id; null = the to-do is gone */
function findTodo(n: unknown, id: string): { text: string; checked: boolean } | null {
	if (!n || typeof n !== 'object') return null;
	const node = n as {
		type?: string;
		attrs?: { id?: unknown; checked?: unknown };
		text?: string;
		content?: unknown[];
	};
	if (node.type === 'taskItem' && node.attrs?.id === id)
		return { text: plainText(n).trim(), checked: !!node.attrs.checked };
	for (const c of node.content ?? []) {
		const hit = findTodo(c, id);
		if (hit) return hit;
	}
	return null;
}
const plainText = (n: unknown): string => {
	const node = n as { text?: string; content?: unknown[] };
	return (node.text ?? '') + (node.content ?? []).map(plainText).join('');
};

/** what a source is right now, if it belongs to ownerId; undefined = not mine / never existed */
export function sourceInfo(ownerId: string, type: Source, rawId: string): SourceInfo | undefined {
	const id = type === 'planner_item' ? baseItemId(rawId) : rawId;
	if (type === 'page_todo') {
		const cut = id.indexOf(':');
		if (cut <= 0) return undefined;
		const pageId = id.slice(0, cut);
		const nodeId = id.slice(cut + 1);
		if (!NODE_ID.test(nodeId)) return undefined;
		const p = db().prepare(`SELECT deleted_at FROM pages WHERE id = ? AND owner_id = ?`).get(pageId, ownerId) as { deleted_at: string | null } | undefined; // prettier-ignore
		if (!p) return undefined;
		// shortcut: one narrowed JSON1 query for the task item; use a page_todo table if this ever gets hot
		const found = db()
			.prepare(
				`SELECT b.content_json AS json FROM page_blocks b, json_tree(b.content_json) t
				 WHERE b.page_id = ? AND t.type = 'object'
				   AND json_extract(t.value, '$.type') = 'taskItem'
				   AND json_extract(t.value, '$.attrs.id') = ?
				 LIMIT 1`,
			)
			.get(pageId, nodeId) as { json: string } | undefined;
		const hit = found ? findTodo(JSON.parse(found.json), nodeId) : null;
		// a deleted block is gone for reminders; a ticked one is cancelled by the save diff, not by its source
		if (!hit && !p.deleted_at) return undefined;
		return {
			title: hit?.text || 'To-do',
			ref: null,
			live: !p.deleted_at,
			route: `/pages/${pageId}`,
			kind: 'pages',
		};
	}
	const tz = (db().prepare(`SELECT timezone FROM users WHERE id = ?`).get(ownerId) as { timezone: string } | undefined)?.timezone ?? 'Asia/Kuala_Lumpur'; // prettier-ignore
	if (type === 'planner_item') {
		const r = db().prepare(`SELECT i.title, i.date, i.time, i.rrule, i.exdates, i.repeat_from_completion, i.deleted_at FROM items i JOIN calendars c ON c.id = i.calendar_id WHERE i.id = ? AND c.owner_id = ?`).get(id, ownerId) as { title: string; date: string | null; time: string | null; rrule: string | null; exdates: string | null; repeat_from_completion: number; deleted_at: string | null } | undefined; // prettier-ignore
		return (
			r && {
				title: r.title,
				ref: r.date ? itemRef(r.date, r.time, tz) : null,
				repeat:
					r.date && r.rrule
						? {
								date: r.date,
								time: r.time,
								rrule: r.rrule,
								exdates: parseExdates(r.exdates),
								tz,
								fromCompletion: !!r.repeat_from_completion,
							}
						: undefined,
				live: !r.deleted_at,
				route: `/item/${id}`,
				kind: 'planner',
			}
		);
	}
	if (type === 'planner_block') {
		const r = db().prepare(`SELECT b.label, b.start_at, b.rrule, b.exdates, b.deleted_at FROM blocks b JOIN calendars c ON c.id = b.calendar_id WHERE b.id = ? AND c.owner_id = ?`).get(id, ownerId) as { label: string; start_at: string; rrule: string | null; exdates: string | null; deleted_at: string | null } | undefined; // prettier-ignore
		const at = r ? utcToLocal(r.start_at, tz) : null;
		return (
			r && {
				title: r.label,
				ref: r.start_at,
				// a repeating block (timetable) reminds before every date, like a repeating item
				repeat:
					r.rrule && at
						? { date: at.date, time: at.time, rrule: r.rrule, exdates: parseExdates(r.exdates), tz }
						: undefined,
				live: !r.deleted_at,
				route: `/?d=${utcToLocal(r.start_at, tz).date}`, // owner's day, not the UTC one
				kind: 'planner',
			}
		);
	}
	if (type === 'keep_note') {
		const r = db().prepare(`SELECT title, body, deleted_at, archived_at FROM keep_notes WHERE id = ? AND owner_id = ?`).get(id, ownerId) as { title: string; body: string; deleted_at: string | null; archived_at: string | null } | undefined; // prettier-ignore
		return (
			r && {
				title: r.title || r.body.slice(0, 60) || 'Note',
				ref: null,
				live: !r.deleted_at,
				route: `/notes?${r.archived_at ? 'scope=archive&' : ''}note=${id}`, // D-16: archived notes remind too
				kind: 'keep',
			}
		);
	}
	if (type !== 'database_record') return undefined;
	const r = db()
		.prepare(
			`SELECT rp.id AS page_id, d.page_id AS db_page, dp.deleted_at AS db_deleted
			 FROM database_records r
			 JOIN page_databases d ON d.id = r.database_id
			 JOIN pages dp ON dp.id = d.page_id
			 LEFT JOIN pages rp ON rp.id = r.page_id AND rp.deleted_at IS NULL
			 WHERE r.id = ? AND d.owner_id = ?`,
		)
		.get(id, ownerId) as { page_id: string | null; db_page: string; db_deleted: string | null } | undefined;
	if (!r) return undefined;
	const t = db().prepare(`SELECT v.value_json FROM database_values v JOIN database_properties p ON p.id = v.property_id WHERE v.record_id = ? AND p.property_type = 'title'`).get(id) as { value_json: string } | undefined; // prettier-ignore
	return {
		title: t ? (JSON.parse(t.value_json) as string) : 'Record',
		ref: null,
		live: !r.db_deleted, // the row stays in the table when only its own page is gone
		route: `/pages/${r.page_id ?? r.db_page}`,
		kind: 'pages',
	};
}

/** next due UTC Z instant for a relative reminder on a repeating item (#72): earliest occurrence whose reminder is > now */
function nextRepeatDue(rep: NonNullable<SourceInfo['repeat']>, ms: number, now = Date.now()): string | null {
	const start = addDays(todayLocal(rep.tz, now), -1);
	// #187: far enough for yearly / every-N-years rules (expandRRule caps its own steps)
	const end = addDays(start, 36_600);
	const occs = expandRRule(rep.date, rep.rrule, rep.exdates, start, end);
	for (const d of occs) {
		const due = isoPlus(itemRef(d, rep.time, rep.tz), -ms);
		if (Date.parse(due) > now) return due;
	}
	return null;
}

const dueOf = (
	r: Pick<Row, 'rule_kind' | 'rel_value' | 'rel_unit' | 'at_time'>,
	info: SourceInfo,
	now = Date.now(),
): string | null => {
	if (r.rule_kind === 'absolute') return r.at_time;
	if (r.rel_value === null || !r.rel_unit) return null; // 0 = at start
	const ms = offsetMs(r.rel_value, r.rel_unit);
	// card 09 (D-V4-10): a from-completion series has one scheduled date; the reminder follows that date only
	if (info.repeat?.fromCompletion)
		return isoPlus(itemRef(info.repeat.date, info.repeat.time, info.repeat.tz), -ms);
	if (info.repeat) return nextRepeatDue(info.repeat, ms, now);
	return info.ref ? isoPlus(info.ref, -ms) : null;
};

const toDTO = (r: Row): ReminderDTO => ({ id: r.id, kind: r.rule_kind, offset: r.rel_value !== null && r.rel_unit ? `${r.rel_value} ${r.rel_unit}` : null, dueAt: r.due_at, status: r.status as ReminderDTO['status'] }); // prettier-ignore

/** card 30: the page's open to-do reminders, keyed by to-do node id (the chip map in the page load) */
export function pageTodoReminders(ownerId: string, pageId: string): Record<string, ReminderDTO[]> {
	const prefix = `${pageId}:`;
	const rows = db()
		.prepare(
			`SELECT * FROM reminders WHERE owner_id = ? AND source_type = 'page_todo' AND status <> 'cancelled' AND substr(source_id, 1, ?) = ? ORDER BY due_at`,
		)
		.all(ownerId, prefix.length, prefix) as Row[];
	const out: Record<string, ReminderDTO[]> = {};
	for (const r of rows) (out[r.source_id.slice(prefix.length)] ??= []).push(toDTO(r));
	return out;
}

/** card 30 C11: a page save only diffs to-dos when this page has to-do reminders open, or cancelled by a delete */
export function hasOpenTodoReminders(ownerId: string, pageId: string): boolean {
	const prefix = `${pageId}:`;
	return !!db()
		.prepare(
			`SELECT 1 FROM reminders WHERE owner_id = ? AND source_type = 'page_todo' AND (status IN ('scheduled','processing') OR (status = 'cancelled' AND seen_at IS NULL AND due_at > ?)) AND substr(source_id, 1, ?) = ? LIMIT 1`,
		)
		.get(ownerId, nowUtcIso(), prefix.length, prefix);
}

/**
 * Card 30 C4/C5: after a page save, cancel the page's open to-do reminders whose block is gone or ticked.
 * A tick is one undo entry (the toast Undo restores the same rules as scheduled) when `journal` is on;
 * a to-do that was deleted and comes back unticked gets its reminders again, if still ahead. Runs inside the
 * page save transaction.
 */
export function syncPageTodos(
	ownerId: string,
	pageId: string,
	todos: Map<string, boolean>,
	before: Map<string, boolean>,
	actor: string,
	journal = true,
): { cancelled: string[]; undo?: UndoRef; restored?: boolean } {
	const prefix = `${pageId}:`;
	const rows = db()
		.prepare(
			`SELECT id, source_id FROM reminders WHERE owner_id = ? AND source_type = 'page_todo' AND status IN ('scheduled','processing') AND substr(source_id, 1, ?) = ?`,
		)
		.all(ownerId, prefix.length, prefix) as { id: string; source_id: string }[];
	const gone: string[] = [];
	const ticked: string[] = [];
	const cancelled: string[] = [];
	for (const r of rows) {
		const nodeId = r.source_id.slice(prefix.length);
		if (!todos.has(nodeId)) {
			gone.push(r.id);
			cancelled.push(nodeId);
		} else if (todos.get(nodeId) && !before.get(nodeId)) {
			// only the tick itself cancels: a save after the toast Undo (still checked) must not cancel again
			ticked.push(r.id);
			cancelled.push(nodeId);
		}
	}
	const t = nowUtcIso();
	// no seen_at (unlike cancelIds): that marks the ones a returning to-do (editor Undo, paste) switches on again
	const drop = db().prepare(`UPDATE reminders SET status = 'cancelled', updated_at = ? WHERE id = ?`);
	for (const id of gone) drop.run(t, id);
	const revive = db().prepare(
		`UPDATE reminders SET status = 'scheduled', updated_at = ? WHERE owner_id = ? AND source_type = 'page_todo' AND source_id = ? AND status = 'cancelled' AND seen_at IS NULL AND due_at > ?`,
	);
	let restored = false;
	for (const [nodeId, checked] of todos)
		if (!checked && !before.has(nodeId) && revive.run(t, ownerId, prefix + nodeId, t).changes)
			restored = true;
	let undo: UndoRef | undefined;
	if (ticked.length) {
		if (journal || actor !== ownerId) {
			// the reminders table is not in the page journal: this is the one new undo entry of card 30
			const made = undoable(
				ownerId,
				'Reminder cancelled',
				ticked.map((id) => ({ t: 'reminders' as const, id })),
				() => ({ result: cancelIds(ownerId, ticked) }),
			).undo;
			if (actor === ownerId) undo = made;
		} else cancelIds(ownerId, ticked);
	}
	return { cancelled: [...new Set(cancelled)], undo, restored };
}

export const addSchema = z
	.object({
		/** relative: before the item's time, "at start" to 4w (lib/remind.ts) */
		offset: z.string().max(20).optional(),
		/** absolute: a UTC Z instant */
		at: zIsoZ.optional(), // real instant only (#287): Feb 30 / 99:99 would store an unrenderable dueAt
	})
	.strict()
	.refine((p) => !!p.offset !== !!p.at, 'give an offset or a time');

export function add(
	ownerId: string,
	type: Source,
	rawSourceId: string,
	p: z.infer<typeof addSchema>,
	now = Date.now(),
): ReminderDTO {
	const sourceId = type === 'planner_item' ? baseItemId(rawSourceId) : rawSourceId;
	const info = sourceInfo(ownerId, type, sourceId);
	if (!info || !info.live) notFound();
	let rel: { value: number; unit: Unit } | null = null;
	if (p.offset) {
		rel = parseOffset(p.offset);
		if (!rel) bad(`"${p.offset}" isn't a reminder time. ${OFFSET_HELP}`, 'bad_offset');
		if (!info?.ref) bad('This has no date yet, so "before" has nothing to count from. Give it a date, or pick an exact time.', 'no_ref'); // prettier-ignore
	}
	const rule = { rule_kind: rel ? ('relative' as const) : ('absolute' as const), rel_value: rel?.value ?? null, rel_unit: rel?.unit ?? null, at_time: p.at ?? null }; // prettier-ignore
	const due = dueOf(rule, info as SourceInfo, now) as string;
	if (!due || Date.parse(due) <= now) bad('That reminder time has already passed.', 'past');
	const dup = db().prepare(`SELECT 1 FROM reminders WHERE source_type = ? AND source_id = ? AND due_at = ? AND status IN ('scheduled','processing')`).get(type, sourceId, due); // prettier-ignore
	if (dup) bad('There is already a reminder at that time.', 'duplicate');
	// one global queue drains 50 per tick: an owner with thousands due at once would delay everyone else's
	const open = db().prepare(`SELECT count(*) AS n FROM reminders WHERE owner_id = ? AND status IN ('scheduled','processing')`).get(ownerId) as { n: number }; // prettier-ignore
	if (open.n >= MAX_OPEN) bad(`You have ${MAX_OPEN} reminders waiting. Remove some first.`, 'too_many');
	const id = newId('rem');
	const t = nowUtcIso(now);
	db()
		.prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, rel_value, rel_unit, at_time, due_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`)
		.run(id, ownerId, type, sourceId, rule.rule_kind, rule.rel_value, rule.rel_unit, rule.at_time, due, t, t); // prettier-ignore
	return toDTO(db().prepare(`SELECT * FROM reminders WHERE id = ?`).get(id) as Row);
}

export function list(ownerId: string, type: Source, rawSourceId: string): ReminderDTO[] {
	const sourceId = type === 'planner_item' ? baseItemId(rawSourceId) : rawSourceId;
	return (db().prepare(`SELECT * FROM reminders WHERE owner_id = ? AND source_type = ? AND source_id = ? AND status <> 'cancelled' ORDER BY due_at`).all(ownerId, type, sourceId) as Row[]).map(toDTO); // prettier-ignore
}

export function remove(ownerId: string, id: string): void {
	if (!db().prepare(`DELETE FROM reminders WHERE id = ? AND owner_id = ?`).run(id, ownerId).changes)
		notFound();
}

/** after any change to a source: relative ones move with it; gone/trashed -> cancelled; restored -> back on (if still ahead) */
export function recalc(ownerId: string, type: Source, sourceId: string, now = Date.now()): void {
	const rows = db().prepare(`SELECT * FROM reminders WHERE owner_id = ? AND source_type = ? AND source_id = ? AND status IN ('scheduled','cancelled')`).all(ownerId, type, sourceId) as Row[]; // prettier-ignore
	if (!rows.length) return;
	const info = sourceInfo(ownerId, type, sourceId);
	const t = nowUtcIso(now);
	for (const r of rows) {
		// D-V4-46: a page to-do cancellation is final — a tick, a deleted block and a trashed page all cancel it, and
		// unticking or restoring the page must not bring it back. Only the tick's toast Undo (a journal restore) does.
		if (type === 'page_todo' && r.status === 'cancelled') continue;
		// #635: a row that already fired and was cancelled (a completion) stays dead; only the undo journal brings
		// it back. Unfired cancellations (trash, past due) still follow the source as before.
		if (r.status === 'cancelled' && (r.seen_at || r.sent_at)) continue;
		const due = info?.live ? dueOf(r, info, now) : null;
		const status = due && Date.parse(due) > now ? 'scheduled' : 'cancelled';
		db()
			.prepare(`UPDATE reminders SET due_at = ?, status = ?, updated_at = ? WHERE id = ?`)
			.run(due ?? r.due_at, status, t, r.id);
	}
}

/**
 * #296: "this and following" splits a series in two. Relative reminders ("1d before") are copied to the new
 * half so later dates still remind. Exact-time ones stay on the old half (they fire at their own instant, and
 * the reminders table is not in the undo journal, so moving them would be lost when the split is undone).
 * shortcut: an exact-time reminder does not repeat into the new half, fine until reminders join the undo journal.
 */
export function splitSeries(
	ownerId: string,
	oldId: string,
	toId: string,
	now = Date.now(),
	sourceType: 'planner_item' | 'planner_block' = 'planner_item',
): void {
	const rows = db().prepare(`SELECT * FROM reminders WHERE owner_id = ? AND source_type = ? AND source_id = ? AND status = 'scheduled'`).all(ownerId, sourceType, oldId) as Row[]; // prettier-ignore
	const fresh = sourceInfo(ownerId, sourceType, toId)?.repeat;
	if (!rows.length || !fresh) return;
	const t = nowUtcIso(now);
	for (const r of rows) {
		if (r.rule_kind !== 'relative') continue;
		db().prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, rel_value, rel_unit, at_time, due_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'relative', ?, ?, NULL, ?, 'scheduled', ?, ?)`).run(newId('rem'), ownerId, sourceType, toId, r.rel_value, r.rel_unit, r.due_at, t, t); // prettier-ignore
	}
	recalc(ownerId, sourceType, oldId, now);
	recalc(ownerId, sourceType, toId, now);
}

/**
 * Card 03 C10 (D-V4-04): after one occurrence was skipped. Its absolute reminders are deleted inside the
 * route's undo entry (see absoluteInRange/removeIds); relative reminders re-resolve through recalc, so a
 * "1 day before" reminder is due at the next occurrence.
 */
export function afterSkip(ownerId: string, now = Date.now()): void {
	recalcOwner(ownerId, now);
}

/** ids of absolute reminders due inside the local date span [from, to]: the skip route journals their deletion */
export function absoluteInRange(ownerId: string, sourceId: string, from: string, to: string): string[] {
	const tz =
		(db().prepare(`SELECT timezone FROM users WHERE id = ?`).get(ownerId) as { timezone: string } | undefined)
			?.timezone ?? DEFAULT_TZ;
	const last = to < from ? from : to;
	const rows = db()
		.prepare(
			`SELECT id, due_at FROM reminders WHERE owner_id = ? AND source_type = 'planner_item' AND source_id = ? AND rule_kind = 'absolute' AND status IN ('scheduled','processing')`,
		)
		.all(ownerId, sourceId) as { id: string; due_at: string | null }[];
	return rows
		.filter((r) => {
			if (!r.due_at) return false;
			const day = utcToLocal(r.due_at, tz).date;
			return day >= from && day <= last;
		})
		.map((r) => r.id);
}

/** delete reminders by id (the skip route runs this inside its undo entry); a row already gone is skipped */
export function removeIds(ownerId: string, ids: string[]): void {
	const st = db().prepare(`DELETE FROM reminders WHERE id = ? AND owner_id = ?`);
	for (const id of ids) st.run(id, ownerId);
}

/** Card 09: reminders the finished occurrence takes with it — every exact/snoozed row (any status) and the
 *  relative rows that already fired. A scheduled relative rule is a standing rule and moves with the date (C8). */
export function completionReminderIds(ownerId: string, sourceId: string): string[] {
	const rows = db()
		.prepare(
			`SELECT id FROM reminders WHERE owner_id = ? AND source_type = 'planner_item' AND source_id = ?
			 AND ((rule_kind = 'absolute' AND status IN ('scheduled','processing','sent','missed'))
			   OR (rule_kind = 'relative' AND status IN ('sent','missed')))`,
		)
		.all(ownerId, sourceId) as { id: string }[];
	return rows.map((r) => r.id);
}

/** cancel reminders by id (the caller's undo entry captures them first); a row already gone is skipped.
 *  seen_at marks it as handled so a recalc never schedules it again (#635 review). */
export function cancelIds(ownerId: string, ids: string[], now = Date.now()): void {
	const t = nowUtcIso(now);
	const st = db().prepare(
		`UPDATE reminders SET status = 'cancelled', seen_at = COALESCE(seen_at, ?), updated_at = ? WHERE id = ? AND owner_id = ?`,
	);
	for (const id of ids) st.run(t, t, id, ownerId);
}

/** hang reminders on another source (the caller's undo entry captures them first) */
export function moveIds(ownerId: string, ids: string[], type: Source, sourceId: string): void {
	const st = db().prepare(
		`UPDATE reminders SET source_type = ?, source_id = ? WHERE id = ? AND owner_id = ?`,
	);
	for (const id of ids) st.run(type, sourceId, id, ownerId);
}

/** After a reminder on a repeating item fires (#72, #261), schedule the next occurrence if one exists. */
export function advanceRepeating(id: string, ownerId: string, now = Date.now()): void {
	const r = db().prepare(`SELECT * FROM reminders WHERE id = ? AND owner_id = ?`).get(id, ownerId) as Row | undefined; // prettier-ignore
	if (!r) return;
	const info = sourceInfo(ownerId, r.source_type, r.source_id);
	if (!info?.live || !info.repeat) return;
	const rep = info.repeat;
	// card 09 (D-V4-10): one reminder per scheduled date; a from-completion series moves it only on completion
	if (rep.fromCompletion) return;
	let nextDue: string | null;
	if (r.rule_kind === 'relative') {
		if (r.rel_value === null || !r.rel_unit) return;
		const after = Math.max(now, r.due_at ? Date.parse(r.due_at) + 1000 : now);
		nextDue = nextRepeatDue(rep, offsetMs(r.rel_value, r.rel_unit), after);
	} else {
		if (!r.due_at) return;
		// #261: an exact-time reminder keeps its distance from the occurrence, not its calendar date
		const local = utcToLocal(r.due_at, rep.tz);
		const occ = expandRRule(rep.date, rep.rrule, rep.exdates, local.date, addDays(local.date, 36_600))[0];
		if (!occ) return;
		const offset = diffDays(occ, local.date);
		// start near "now", not at the old occurrence: a long-overdue reminder must not scan years of days
		let cursor = addDays(todayLocal(rep.tz, now), -offset);
		for (let k = 0; ; k++) {
			const next = expandRRule(rep.date, rep.rrule, rep.exdates, cursor, addDays(cursor, 36_600))[0];
			if (!next || k >= 1000) return;
			const due = localToUtc(addDays(next, offset), local.time, rep.tz);
			if (Date.parse(due) > now) {
				nextDue = due;
				break;
			}
			cursor = addDays(cursor, 1);
		}
	}
	if (!nextDue) return;
	const dup = db().prepare(`SELECT 1 FROM reminders WHERE source_type = ? AND source_id = ? AND due_at = ? AND status IN ('scheduled','processing')`).get(r.source_type, r.source_id, nextDue); // prettier-ignore
	if (dup) return;
	const newRemId = newId('rem');
	const t = nowUtcIso(now);
	if (r.rule_kind === 'relative')
		db()
			.prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, rel_value, rel_unit, at_time, due_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'relative', ?, ?, NULL, ?, 'scheduled', ?, ?)`)
			.run(newRemId, ownerId, r.source_type, r.source_id, r.rel_value, r.rel_unit, nextDue, t, t); // prettier-ignore
	else
		db()
			.prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, rel_value, rel_unit, at_time, due_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'absolute', NULL, NULL, ?, ?, 'scheduled', ?, ?)`)
			.run(newRemId, ownerId, r.source_type, r.source_id, nextDue, nextDue, t, t); // prettier-ignore
}

/**
 * Card 09 C8 (D-V4-27): a from-completion series moved its date. `recalcOwner` moves every open reminder;
 * one that already fired cannot be recalculated, so its rule schedules the next one from the new date.
 * An exact-time reminder stays at its chosen instant (no next one to create).
 */
export function afterCompletion(ownerId: string, sourceId: string, now = Date.now()): void {
	const rep = sourceInfo(ownerId, 'planner_item', sourceId)?.repeat;
	if (!rep?.fromCompletion) return;
	const fired = db()
		.prepare(
			`SELECT * FROM reminders WHERE owner_id = ? AND source_type = 'planner_item' AND source_id = ? AND status IN ('sent','missed') ORDER BY due_at DESC`,
		)
		.all(ownerId, sourceId) as Row[];
	if (!fired.length) return;
	const open = db()
		.prepare(
			`SELECT * FROM reminders WHERE owner_id = ? AND source_type = 'planner_item' AND source_id = ? AND status IN ('scheduled','processing')`,
		)
		.all(ownerId, sourceId) as Row[];
	const ruleKey = (r: Row) =>
		r.rule_kind === 'relative' ? `rel:${r.rel_value}:${r.rel_unit}` : `abs:${r.at_time}`;
	const openRules = new Set(open.map(ruleKey));
	const t = nowUtcIso(now);
	const seen = new Set<string>();
	for (const r of fired) {
		const k = ruleKey(r);
		if (openRules.has(k) || seen.has(k)) continue;
		seen.add(k);
		if (r.rule_kind !== 'relative' || r.rel_value === null || !r.rel_unit) continue;
		const due = isoPlus(itemRef(rep.date, rep.time, rep.tz), -offsetMs(r.rel_value, r.rel_unit));
		if (Date.parse(due) <= now) continue;
		const dup = db().prepare(`SELECT 1 FROM reminders WHERE source_type = ? AND source_id = ? AND due_at = ? AND status IN ('scheduled','processing')`).get('planner_item', sourceId, due); // prettier-ignore
		if (dup) continue;
		db()
			.prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, rel_value, rel_unit, at_time, due_at, status, created_at, updated_at) VALUES (?, ?, 'planner_item', ?, 'relative', ?, ?, NULL, ?, 'scheduled', ?, ?)`)
			.run(newId('rem'), ownerId, sourceId, r.rel_value, r.rel_unit, due, t, t); // prettier-ignore
	}
}

/** Android app: scheduled reminders due in the next `ms`, for local alarms. Kinds the owner turned off are left out. */
export function upcoming(ownerId: string, now = Date.now(), ms = 48 * 3_600_000) {
	const rows = db().prepare(`SELECT * FROM reminders WHERE owner_id = ? AND status = 'scheduled' AND due_at > ? AND due_at <= ? ORDER BY due_at LIMIT 50`).all(ownerId, nowUtcIso(now), nowUtcIso(now + ms)) as Row[]; // prettier-ignore
	const on = db().prepare(`SELECT notify_planner AS planner, notify_keep AS keep, notify_pages AS pages FROM users WHERE id = ?`).get(ownerId) as Record<SourceInfo['kind'], number>; // prettier-ignore
	return rows.flatMap((r) => {
		const i = sourceInfo(ownerId, r.source_type, r.source_id);
		return i?.live && on[i.kind]
			? [
					{
						id: r.id,
						title: i.title,
						route: r.source_type === 'planner_item' ? `/today?item=${r.source_id}` : i.route,
						dueAt: r.due_at as string,
						sourceType: r.source_type,
						sourceId: r.source_id,
					},
				]
			: [];
	});
}

/** in-app channel: the oldest sent/missed reminder not shown yet (#198: one at a time, the toast has one slot) */
export function inbox(ownerId: string, markSeen = true) {
	const rows = db().prepare(`SELECT * FROM reminders WHERE owner_id = ? AND status IN ('sent','missed') AND seen_at IS NULL ORDER BY sent_at LIMIT 21`).all(ownerId) as Row[]; // prettier-ignore
	const out = rows.slice(0, 1).map((r) => {
		const i = sourceInfo(ownerId, r.source_type, r.source_id);
		return {
			id: r.id,
			title: i?.title ?? 'Reminder',
			route: i?.route ?? '/',
			sourceType: r.source_type,
			sourceId: r.source_id,
			late: r.status === 'missed',
			dueAt: r.due_at,
			/** more waiting after this one (20 = 20 or more) */
			more: Math.min(20, rows.length - 1),
		};
	});
	if (markSeen && rows[0])
		db().prepare(`UPDATE reminders SET seen_at = ? WHERE id = ?`).run(nowUtcIso(), rows[0].id);
	return out;
}

export const actSchema = z.object({ action: z.enum(['done', 'snooze10', 'tomorrow']) }).strict();

/** Notification / in-app reminder actions (#112): Done · Snooze 10 min · Tomorrow (09:00 local). */
export function act(
	ownerId: string,
	id: string,
	action: 'done' | 'snooze10' | 'tomorrow',
	now = Date.now(),
): ReminderDTO | null {
	return actWithUndo(ownerId, id, action, now).reminder;
}

/** one undo entry per action, for every kind of source: its reminders, plus the item or block the action ticks */
export function actWithUndo(
	ownerId: string,
	id: string,
	action: 'done' | 'snooze10' | 'tomorrow',
	now = Date.now(),
): { reminder: ReminderDTO | null; undo?: UndoRef } {
	const r = db().prepare(`SELECT * FROM reminders WHERE id = ? AND owner_id = ?`).get(id, ownerId) as Row | undefined; // prettier-ignore
	if (!r) return notFound() as never;
	// card 09: a completion cancels the finished occurrence's exact reminders; Done on one afterwards is gone
	if (r.status === 'cancelled') return notFound() as never;
	// the item is gone: the reminder is only marked handled, there is nothing to undo
	if (r.source_type === 'planner_item' && !sourceInfo(ownerId, 'planner_item', r.source_id)?.live) {
		advanceRepeating(id, ownerId, now);
		return { reminder: apply(ownerId, r, action, now).reminder };
	}
	const ofSource = () =>
		(db().prepare(`SELECT id FROM reminders WHERE owner_id = ? AND source_type = ? AND source_id = ?`).all(ownerId, r.source_type, r.source_id) as { id: string }[]).map((x) => x.id); // prettier-ignore
	const had = ofSource();
	// Done settles the source's other reminders too; a postpone changes only this row, so another one firing
	// meanwhile must not refuse its Undo
	const targets: Target[] = (action === 'done' ? had : [id]).map((rid) => ({ t: 'reminders', id: rid }));
	// a tick reaches the item's blocks, and a block's tick its item
	if (action === 'done' && r.source_type === 'planner_item')
		targets.push(...itemsRepo.familyTargets(r.source_id), { t: 'items', id: r.source_id });
	if (action === 'done' && r.source_type === 'planner_block')
		targets.push(...itemsRepo.familyTargets(blockItemId(r.source_id)), { t: 'blocks', id: r.source_id });
	const title = sourceInfo(ownerId, r.source_type, r.source_id)?.title ?? 'item';
	const label =
		action !== 'done'
			? `Postpone reminder "${title}"`
			: r.source_type === 'planner_item' || r.source_type === 'planner_block'
				? `Status "${title}"`
				: `Reminder done "${title}"`;
	const made = undoable(ownerId, label, targets, () => {
		advanceRepeating(id, ownerId, now); // #185: before this row is rewritten
		const applied = apply(ownerId, r, action, now);
		// listed afterwards: a completion makes new reminders too (afterCompletion)
		const out = { ...applied, chain: ofSource().filter((x) => !had.includes(x)) };
		return {
			result: out.reminder,
			created: [
				...out.items.map((i) => ({ t: 'items' as const, id: i })),
				...out.chain.map((x) => ({ t: 'reminders' as const, id: x })),
			],
		};
	});
	return { reminder: made.result, undo: made.undo };
}

const blockItemId = (id: string) =>
	(db().prepare(`SELECT item_id FROM blocks WHERE id = ?`).get(id) as { item_id: string | null } | undefined)
		?.item_id ?? null;

function apply(
	ownerId: string,
	r: Row,
	action: 'done' | 'snooze10' | 'tomorrow',
	now: number,
): { reminder: ReminderDTO | null; items: string[] } {
	const t = nowUtcIso(now);
	const id = r.id;
	if (action === 'done') {
		const markSent = () =>
			db()
				.prepare(
					`UPDATE reminders SET status = 'sent', seen_at = COALESCE(seen_at, ?), updated_at = ? WHERE id = ?`,
				)
				.run(t, t, r.id);
		if (r.source_type === 'planner_item') {
			// through the repo (status stamps); a repeating item ticks only the occurrence this reminder was for (#72)
			const info = sourceInfo(ownerId, 'planner_item', r.source_id);
			const rep = info?.repeat;
			let target = r.source_id;
			/** card 09 MUST 2: the series date the reminder's Done is for */
			let seenDate: string | undefined;
			if (rep?.fromCompletion) {
				// a reminder Done always names the live series date; the completion cancels the acting row (every
				// kind) and the occurrence's other fired rows, so a second Done is a 404 (never id@date)
				seenDate = rep.date;
			} else if (rep && r.due_at) {
				const ref = r.rule_kind === 'relative' && r.rel_value !== null && r.rel_unit ? isoPlus(r.due_at, offsetMs(r.rel_value, r.rel_unit)) : r.due_at; // prettier-ignore
				const from = utcToLocal(ref, rep.tz).date;
				const occ = expandRRule(rep.date, rep.rrule, rep.exdates, from, addDays(from, 400))[0];
				if (occ) target = `${r.source_id}@${occ}`;
			}
			const made: string[] = [];
			try {
				// own transaction: a throw half way takes back the whole tick
				db().transaction(() => {
					// card 09: the finished occurrence's reminders die with it — the acting row whatever its kind,
					// every exact row and the relative ones already fired
					const finish = rep?.fromCompletion ? [...new Set([r.id, ...completionReminderIds(ownerId, r.source_id)])] : []; // prettier-ignore
					markSent();
					const result = itemsRepo.patch(ownerId, target, { status: 'done', seenDate });
					if (rep?.fromCompletion && result.doneCopyId) {
						// standing relative rules move with the new date; recreate first, then cancel the fired set
						recalcOwner(ownerId, now);
						afterCompletion(ownerId, r.source_id, now);
						cancelIds(ownerId, finish, now);
					}
					// the exception row of one occurrence, or the done copy
					if (result.id !== r.source_id) made.push(result.id);
					if (result.doneCopyId) made.push(result.doneCopyId);
				})();
			} catch (e) {
				if (!(e instanceof ApiFail && e.status === 404)) throw e;
				/* item gone meanwhile: the reminder is still marked handled */
				made.length = 0;
				markSent();
			}
			return { reminder: null, items: made };
		} else {
			markSent();
			// a repeating block's series status is every date's: Done from a reminder leaves it alone
			if (r.source_type === 'planner_block') {
				const ticked = db().prepare(`UPDATE blocks SET status = 'done', updated_at = ? WHERE id = ? AND rrule IS NULL AND calendar_id IN (SELECT id FROM calendars WHERE owner_id = ?)`).run(t, r.source_id, ownerId).changes; // prettier-ignore
				const itemId = ticked ? blockItemId(r.source_id) : null;
				if (itemId) itemsRepo.statusFromBlocks(ownerId, itemId);
			}
		}
		return { reminder: null, items: [] };
	}
	const tz = (db().prepare(`SELECT timezone FROM users WHERE id = ?`).get(ownerId) as { timezone: string } | undefined)?.timezone ?? 'Asia/Kuala_Lumpur'; // prettier-ignore
	const due =
		action === 'snooze10'
			? isoPlus(t, 10 * 60_000)
			: localToUtc(addDays(todayLocal(tz, now), 1), '09:00', tz);
	db()
		.prepare(`UPDATE reminders SET rule_kind = 'absolute', rel_value = NULL, rel_unit = NULL, at_time = ?, due_at = ?, status = 'scheduled', attempts = 0, sent_at = NULL, seen_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?`)
		.run(due, due, t, id); // prettier-ignore
	return { reminder: toDTO(db().prepare(`SELECT * FROM reminders WHERE id = ?`).get(id) as Row), items: [] };
}

export const backlog = () =>
	(
		db()
			.prepare(`SELECT count(*) AS n FROM reminders WHERE status = 'scheduled' AND due_at <= ?`)
			.get(nowUtcIso()) as { n: number }
	).n;

/** after planner / Keep writes (move, delete, restore, undo): bring every open reminder of this user in step.
 * shortcut: re-checks all of one user's open reminders (tens); key by source if users get thousands */
export function recalcOwner(ownerId: string, now = Date.now()): void {
	const srcs = db().prepare(`SELECT DISTINCT source_type, source_id FROM reminders WHERE owner_id = ? AND status IN ('scheduled','cancelled')`).all(ownerId) as { source_type: Source; source_id: string }[]; // prettier-ignore
	for (const s of srcs) recalc(ownerId, s.source_type, s.source_id, now);
}
