// Global undo journal (FEATURES §3 Undo, DESIGN §11). Per user, newest first, 12 h, no redo.
// One UI action = one entry = whole rows before + after. (updated_at alone has 1 s resolution: two quick
// edits would look the same.)
// Undo checks every row still looks exactly as the action left it ("can't undo safely" otherwise),
// then writes the before-rows back in one transaction.
import { handle } from './db';
import { ApiFail, notFound } from './http';
import { settleStatus } from './repo/items';
import { need, needCells, needDb } from './repo/shares';
import { newId } from './crypto';
import * as fts from './search';
import { reindex as reindexPage } from './repo/pages';
import { noteRows, reindex as reindexKeep } from './repo/keep';
import { isoPlus, nowUtcIso } from '$lib/time';

/** tables the journal may touch. Never sessions, users, grants, share codes. Restore runs in this order, parents
 *  first (pages before database_records before database_values; reminders after their item; labels, binders and notes
 *  before the rows that join them); undo-delete runs reversed. */
const TABLES = [
	'items',
	'blocks',
	'item_types',
	'pages',
	'page_databases',
	'database_properties',
	'database_records',
	'database_values',
	'database_views',
	'reminders',
	'attachment_refs',
	'keep_labels',
	'keep_binders',
	'keep_notes',
	'keep_checklist_items',
	'keep_note_labels',
	'keep_note_binders',
	'page_shortcuts',
] as const;
export type Table = (typeof TABLES)[number];
export interface Target {
	t: Table;
	id: string;
	/** optional subset of columns to compare and restore (e.g. ['title'] for a page rename) */
	cols?: string[];
	/** a row the action may or may not reach: left out of the entry when it did not change */
	opt?: boolean;
}
type Row = Record<string, unknown>;
interface Snap extends Target {
	before: Row | null;
	/** the row right after the action; null = it did not exist */
	after: Row | null;
	/** #575: optional edit-session key so repeated saves in one focus session coalesce into one undo entry */
	key?: string;
	/** note saves, on the note's row: when this step began (older builds did not store it) */
	since?: string;
}
export interface UndoRef {
	id: string;
	label: string;
}

const EXPIRES_MS = 12 * 3_600_000;
const db = () => handle().sqlite;
/** tables without an `id`: the key columns, joined with ':' in an entry's row id */
const KEYS: Partial<Record<Table, [string, string]>> = {
	database_values: ['record_id', 'property_id'],
	keep_note_labels: ['note_id', 'label_id'],
	keep_note_binders: ['note_id', 'binder_id'],
	page_shortcuts: ['user_id', 'page_id'],
};
const keyOf = (t: Table, id: string): [string, string[]] => {
	const cols = KEYS[t];
	if (!cols) return ['id = ?', [id]];
	const i = id.indexOf(':');
	return [`${cols[0]} = ? AND ${cols[1]} = ?`, [id.slice(0, i), id.slice(i + 1)]];
};
const get = (t: Table, id: string) => {
	const [where, args] = keyOf(t, id);
	return db()
		.prepare(`SELECT * FROM ${t} WHERE ${where}`)
		.get(...args) as Row | undefined;
};
const delRow = (t: Table, id: string) => {
	const [where, args] = keyOf(t, id);
	db()
		.prepare(`DELETE FROM ${t} WHERE ${where}`)
		.run(...args);
};

/** what may hang on a created row by now (ids): undoing the create deletes the row, so any of these refuses it */
const IN_USE: Partial<Record<Table, string[]>> = {
	// a block added since would be left without an item
	items: [`SELECT id FROM blocks WHERE item_id = ?`],
	pages: [
		`SELECT id FROM pages WHERE parent_page_id = ?`,
		`SELECT id FROM page_shares WHERE page_id = ?`,
		`SELECT id FROM page_databases WHERE page_id = ?`,
	],
	page_databases: [
		`SELECT id FROM database_records WHERE database_id = ?`,
		`SELECT id FROM database_properties WHERE database_id = ?`,
		`SELECT id FROM database_views WHERE database_id = ?`,
		// a saved page shows it
		`SELECT page_id AS id FROM page_blocks WHERE content_json LIKE '%' || ? || '%'`,
	],
	database_properties: [
		`SELECT record_id || ':' || property_id AS id FROM database_values WHERE property_id = ?`,
	],
	database_records: [`SELECT record_id || ':' || property_id AS id FROM database_values WHERE record_id = ?`],
	keep_notes: [`SELECT id FROM keep_note_shares WHERE note_id = ?`],
	keep_labels: [`SELECT note_id AS id FROM keep_note_labels WHERE label_id = ?`],
	keep_binders: [`SELECT note_id AS id FROM keep_note_binders WHERE binder_id = ?`],
	item_types: ['items', 'blocks'].map(
		(tbl) =>
			`SELECT x.id FROM ${tbl} x JOIN calendars c ON c.id = x.calendar_id JOIN item_types y ON y.owner_id = c.owner_id AND y.key = x.type WHERE y.id = ?`,
	),
};
const inUse = (r: Snap, rows: Snap[]) =>
	(IN_USE[r.t] ?? []).some((sql) =>
		(db().prepare(sql).all(r.id) as { id: string }[]).some((hit) => !rows.some((x) => x.id === hit.id)),
	);

/**
 * Run `fn` and journal what it changed. `targets` = rows that exist before (they are captured first);
 * `fn` returns its result plus any rows it created. All in one transaction.
 */
export function undoable<T>(
	userId: string,
	label: string,
	targets: Target[],
	fn: () => { result: T; created?: Target[] },
	opts: { skipNoop: true },
): { result: T; undo?: UndoRef };
export function undoable<T>(
	userId: string,
	label: string,
	targets: Target[],
	fn: () => { result: T; created?: Target[] },
	opts?: { coalesceKey?: string },
): { result: T; undo: UndoRef };
export function undoable<T>(
	userId: string,
	label: string,
	targets: Target[],
	fn: () => { result: T; created?: Target[] },
	opts?: { coalesceKey?: string; skipNoop?: boolean },
): { result: T; undo?: UndoRef } {
	return db().transaction(() => {
		const now = nowUtcIso();
		const key = opts?.coalesceKey;
		if (key) {
			const prev = db()
				.prepare(
					`SELECT id, label, rows FROM undo_actions WHERE user_id = ? AND undone_at IS NULL AND expires_at > ?
					 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
				)
				.get(userId, now) as { id: string; label: string; rows: string } | undefined;
			if (prev) {
				const prevRows = JSON.parse(prev.rows) as Snap[];
				const same =
					prevRows.length === targets.length &&
					prevRows.every(
						(s, i) =>
							s.key === key &&
							s.t === targets[i]?.t &&
							s.id === targets[i]?.id &&
							JSON.stringify(s.cols ?? null) === JSON.stringify(targets[i]?.cols ?? null),
					);
				if (same) {
					const { result } = fn();
					const updated: Snap[] = prevRows.map((s) => ({ ...s, after: get(s.t, s.id) ?? null }));
					const noop = updated.every(
						(s) => comparable(s.t, s.before, s.cols) === comparable(s.t, s.after, s.cols),
					);
					if (noop) {
						db().prepare(`UPDATE undo_actions SET undone_at = ? WHERE id = ?`).run(now, prev.id);
					} else {
						db()
							.prepare(`UPDATE undo_actions SET rows = ?, created_at = ?, expires_at = ? WHERE id = ?`)
							.run(JSON.stringify(updated), now, isoPlus(now, EXPIRES_MS), prev.id);
					}
					return { result, undo: { id: prev.id, label: prev.label } };
				}
			}
		}
		const before = new Map(targets.map((x) => [`${x.t}:${x.id}`, { ...x, before: get(x.t, x.id) ?? null }]));
		const { result, created = [] } = fn();
		for (const x of created) if (!before.has(`${x.t}:${x.id}`)) before.set(`${x.t}:${x.id}`, { ...x, before: null });
		const rows: Snap[] = [...before.values()]
			.map((s): Snap & Target => ({ ...s, after: get(s.t, s.id) ?? null, ...(key ? { key } : {}) }))
			.filter((s) => !s.opt || JSON.stringify(s.before) !== JSON.stringify(s.after));
		for (const s of rows) delete (s as Target).opt;
		if (opts?.skipNoop && rows.every((s) => comparable(s.t, s.before, s.cols) === comparable(s.t, s.after, s.cols)))
			return { result };
		const id = newId('und');
		db()
			.prepare(`INSERT INTO undo_actions (id, user_id, label, rows, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.run(id, userId, label, JSON.stringify(rows), now, isoPlus(now, EXPIRES_MS));
		return { result, undo: { id, label } };
	})();
} // prettier-ignore

/** saves of one note closer together than this are one entry */
const MERGE_MS = 120_000;
/** a row without the stamps every save moves */
const content = (row: Row | null) => JSON.stringify(row && { ...row, revision: 0, updated_at: 0 });

/** columns a save or a restore moves without changing what an older entry would put back */
const STAMPS = {
	keep_notes: ['revision', 'updated_at', 'deleted_at'],
	pages: ['revision', 'updated_at', 'updated_by', 'last_opened_at'],
} as const;

/** A note's or page's revision only goes up, also on undo: entries that left it at `from` (row id -> revision) are
 *  told its new stamps, because it holds what they left again. One journal pass for all of them. */
function rebase(t: keyof typeof STAMPS, userId: string, from: Map<string, unknown>, skip = ''): void {
	const stamps = new Map<string, Row>();
	for (const id of from.keys()) {
		const cur = get(t, id);
		if (cur) stamps.set(id, Object.fromEntries(STAMPS[t].map((c) => [c, cur[c]])));
	}
	if (!stamps.size) return;
	const hits = db()
		.prepare(
			`SELECT id, rows FROM undo_actions WHERE user_id = ? AND undone_at IS NULL AND id <> ? AND EXISTS (SELECT 1 FROM json_each(?) j WHERE instr(undo_actions.rows, j.value) > 0)`,
		)
		.all(userId, skip, JSON.stringify([...stamps.keys()])) as { id: string; rows: string }[];
	for (const a of hits) {
		const rows = JSON.parse(a.rows) as Snap[];
		for (const s of rows) {
			if (s.t !== t || !stamps.has(s.id)) continue;
			// both sides: undoing this one later looks for the entry before it by its `before`
			for (const side of ['before', 'after'] as const) {
				const row = s[side];
				if (row?.revision !== from.get(s.id) || !row) continue;
				s[side] = {
					...row,
					...stamps.get(s.id),
					...(side === 'before' ? { deleted_at: row.deleted_at } : {}),
				};
			}
		}
		db().prepare(`UPDATE undo_actions SET rows = ? WHERE id = ?`).run(JSON.stringify(rows), a.id);
	}
}

/**
 * A message Undo that sent the opposite change itself (x-undo-retire): its entry is done. When that put the note
 * back as it was before the entry, older entries are told its new stamps (a fresh trash time counts as the same).
 */
export function noteReversed<T>(userId: string, entryId: string, noteId: string, save: () => T): T {
	const flat = (row: Row | null | undefined) =>
		content(row ? { ...row, deleted_at: !!row.deleted_at } : null);
	return db().transaction(() => {
		const a = db()
			.prepare(`SELECT rows FROM undo_actions WHERE id = ? AND user_id = ? AND undone_at IS NULL`)
			.get(entryId, userId) as { rows: string } | undefined;
		const step = a && (JSON.parse(a.rows) as Snap[]).find((s) => s.t === 'keep_notes' && s.id === noteId);
		const was = get('keep_notes', noteId);
		const result = save();
		retire(userId, entryId);
		if (
			step?.before &&
			step.after?.revision === was?.revision &&
			flat(step.before) === flat(get('keep_notes', noteId))
		)
			rebase('keep_notes', userId, new Map([[noteId, step.before.revision]]));
		return result;
	})();
}

/**
 * A save of a Keep note. `shared` = by someone with an edit share: the entry holds only what they may write, and
 * restores only that. Saves of one note within MERGE_MS of the first one of a step join that
 * entry (first `before`, newest `after`), unless someone else changed the note in between. The entry holds the
 * note and the rows that differ. A save that changes nothing makes no entry.
 */
export function noteSave<T>(
	userId: string,
	noteId: string,
	fn: () => T,
	shared = false,
): { result: T; undo?: UndoRef } {
	return db().transaction(() => {
		const now = nowUtcIso();
		const key = `note:${noteId}`;
		const prev = db()
			.prepare(
				`SELECT id, rows, created_at FROM undo_actions WHERE user_id = ? AND undone_at IS NULL AND expires_at > ?
				 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
			)
			.get(userId, now) as { id: string; rows: string; created_at: string } | undefined;
		const had = prev ? (JSON.parse(prev.rows) as Snap[]) : [];
		const join =
			prev &&
			had[0]?.key === key &&
			(had[0].since ?? prev.created_at) > isoPlus(now, -MERGE_MS) &&
			had.every((s) => comparable(s.t, get(s.t, s.id) ?? null) === comparable(s.t, s.after))
				? prev
				: undefined;
		const since = join ? (had[0]?.since ?? join.created_at) : now;
		const rows = new Map((join ? had : []).map((s) => [`${s.t}:${s.id}`, s]));
		const add = (before: (x: Target) => Row | null) => {
			for (const x of noteRows(noteId)) {
				if (shared && x.t !== 'keep_notes' && x.t !== 'keep_checklist_items') continue;
				// revision: any change by the owner since, colour or pin too, refuses the undo
				const cols = shared && x.t === 'keep_notes' ? ['note_type', 'title', 'body', 'revision'] : undefined;
				if (!rows.has(`${x.t}:${x.id}`))
					rows.set(`${x.t}:${x.id}`, { ...x, cols, key, before: before(x), after: null });
			}
		};
		const was = get('keep_notes', noteId);
		add((x) => get(x.t, x.id) ?? null);
		const result = fn();
		add(() => null);
		const all = [...rows.values()].map((s) => ({ ...s, after: get(s.t, s.id) ?? null }));
		if (all.every((s) => content(s.before) === content(s.after))) {
			if (join) db().prepare(`UPDATE undo_actions SET undone_at = ? WHERE id = ?`).run(now, join.id);
			const first = join ? had[0]?.before : was;
			rebase('keep_notes', userId, new Map([[noteId, first?.revision]]));
			return { result };
		}
		// the note's row is always kept (its revision shows a later change); a 500-row list is not stored per save
		const out = all.flatMap((s) => {
			if (s.t === 'keep_notes') return [{ ...s, since }];
			return JSON.stringify(s.before) === JSON.stringify(s.after) ? [] : [s];
		});
		const id = join ? join.id : newId('und');
		const label = `Edit "${get('keep_notes', noteId)?.title || 'note'}"`;
		db()
			.prepare(
				`INSERT INTO undo_actions (id, user_id, label, rows, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
				 ON CONFLICT (id) DO UPDATE SET label = excluded.label, rows = excluded.rows,
				 created_at = excluded.created_at, expires_at = excluded.expires_at`,
			)
			.run(id, userId, label, JSON.stringify(out), now, isoPlus(now, EXPIRES_MS));
		return { result, undo: { id, label } };
	})();
}

/** D-V4-22: two `pages` columns must not be written back by an undo. `revision` would 409 the next
 *  editor save (the editor holds the newer one), and `last_opened_at` is read-state: restoring an old
 *  value would move the page backwards in Recents. Everything else is restored. */
function withoutVolatile(row: Row): Row {
	const out = { ...row };
	delete out.revision;
	delete out.last_opened_at;
	return out;
}

/** the "can't undo safely" shape: opening a page moves `last_opened_at` (the client re-reads itself after
 *  every save), which is not an edit — any other column changing still blocks the undo. */
function comparable(t: Table, row: Row | null, cols?: string[]): string {
	// entries written before 4.2 have no page_id: an empty one is not a change
	if (row && t === 'items' && row.page_id === null) {
		row = { ...row };
		Reflect.deleteProperty(row, 'page_id');
	}
	if (row && cols?.length) return JSON.stringify(Object.fromEntries(cols.map((c) => [c, row[c]])));
	// their stamps move on saves that change nothing, and a record's on every sibling cell
	if (row && (t === 'page_databases' || t.startsWith('database_'))) return content(row);
	if (row && (t === 'pages' || t === 'reminders')) {
		const out = { ...row };
		// reminders: every planner write re-stamps all open ones (recalcOwner), which is not a change
		Reflect.deleteProperty(out, t === 'pages' ? 'last_opened_at' : 'updated_at');
		return JSON.stringify(out);
	}
	return JSON.stringify(row);
}

/** card 11: a row restored to live must not fight the partial ics_uid index with a re-imported twin */
function withoutIcsUid(row: Row, id: string): Row {
	if (row.ics_uid == null || row.deleted_at != null) return row;
	const twin = db()
		.prepare(`SELECT 1 FROM items WHERE calendar_id = ? AND ics_uid = ? AND deleted_at IS NULL AND id <> ?`)
		.get(row.calendar_id, row.ics_uid, id);
	return twin ? { ...row, ics_uid: null } : row;
}

/** who may undo a row = who may change what holds it now (`ref` = the row, or what it was) */
function mayUndo(userId: string, r: Snap, ref: Row | undefined, rows: Snap[]): void {
	const others = ref?.owner_id !== userId;
	const inEntry = (t: Table, id: string) => rows.some((x) => x.t === t && x.id === id);
	switch (r.t) {
		case 'pages': {
			// a page this entry trashed with its database row has no access of its own: the row's check covers it
			const withRow = !r.before?.deleted_at && !!r.after?.deleted_at && rows.some((x) => x.t === 'database_records'); // prettier-ignore
			if (others && !withRow) need('page', userId, r.id, 'edit');
			return;
		}
		case 'keep_notes':
			if (ref && others) need('note', userId, r.id, 'edit');
			return;
		case 'attachment_refs': {
			const kind = ref?.source_type === 'keep_note' ? 'note' : 'page';
			const holder = get(kind === 'note' ? 'keep_notes' : 'pages', String(ref?.source_id));
			if (holder && holder.owner_id !== userId) need(kind, userId, String(ref?.source_id), 'edit');
			return;
		}
		case 'reminders':
			if (!others) return;
			if (ref?.source_type !== 'page_todo') notFound();
			need('page', userId, String(ref?.source_id).split(':')[0] as string, 'edit');
			return;
		// schema and views are the owner's alone
		case 'page_databases':
		case 'database_properties':
		case 'database_views':
			needDb(userId, String(r.t === 'page_databases' ? r.id : ref?.database_id), 'owner');
			return;
		case 'database_records':
			needDb(userId, String(ref?.database_id), 'edit');
			return;
		case 'database_values': {
			const rec = r.id.split(':')[0] as string;
			// a record in the entry is checked above; one deleted since its column was takes no value back
			const column = rows.some((x) => x.t === 'database_properties');
			if (!inEntry('database_records', rec) && !(column && !get('database_records', rec)))
				needCells(userId, rec);
		}
	}
}

/** undo the newest live action of this user (or a given one). Returns its label. */
export function undo(userId: string, id?: string): { id: string; label: string } {
	// #571 review: an entry the restore cannot replay is retired after the rollback, or it blocks Ctrl+Z forever
	let stuck: string | undefined;
	let found: { id: string; label: string } | undefined;
	try {
		return db().transaction(() => {
			const now = nowUtcIso();
			const a = db()
				.prepare(
					`SELECT id, label, rows FROM undo_actions WHERE user_id = ? AND undone_at IS NULL AND expires_at > ?
					 ${id ? 'AND id = ?' : ''} ORDER BY created_at DESC, rowid DESC LIMIT 1`,
				)
				.get(...(id ? [userId, now, id] : [userId, now])) as { id: string; label: string; rows: string } | undefined;
			if (!a) throw new ApiFail(404, 'nothing_to_undo', 'Nothing to undo.');
			found = a;
			const rows = JSON.parse(a.rows) as Snap[];
			const records = new Set(rows.filter((r) => r.t === 'database_records').map((r) => r.id));
			const column = rows.some((r) => r.t === 'database_properties');
			for (const r of rows) {
				const cur = get(r.t, r.id);
				try {
					mayUndo(userId, r, cur ?? r.before ?? undefined, rows);
				} catch (e) {
					stuck = a.id;
					throw e;
				}
				const created = !r.before && !!r.after;
				if (
					comparable(r.t, cur ?? null, r.cols) !== comparable(r.t, r.after, r.cols) ||
					(created && inUse(r, rows))
				) {
					// retire refused entry so earlier undo entries remain reachable
					stuck = a.id;
					throw new ApiFail(409, 'cant_undo', `Can't undo safely: "${a.label}" was changed since.`, { id: a.id });
				}
			}
			const notes = rows.filter((r) => r.t === 'keep_notes' && r.before).map((r) => ({ r, cur: get(r.t, r.id) }));
			const pagesWere = rows.filter((r) => r.t === 'pages' && r.before).map((r) => ({ r, cur: get(r.t, r.id) }));
			// parents before children on re-insert (a step needs its item), children first on delete
			const order = (t: Table) => TABLES.indexOf(t);
			try {
				for (const r of [...rows].sort((x, y) => order(x.t) - order(y.t) || Number(!!y.before?.parent_id) - Number(!!x.before?.parent_id)).reverse())
					// pins: slots are unique, so clear them all before any goes back
					if (!r.before || r.t === 'page_shortcuts') delRow(r.t, r.id);
				// is_default: only one type may be the default, so the one losing it is written first
				for (const r of [...rows].sort((x, y) => (x.t === y.t ? (x.t === 'keep_checklist_items' ? Number(x.before?.position) - Number(y.before?.position) : 0) || Number(!!x.before?.parent_id) - Number(!!y.before?.parent_id) || Number(x.before?.is_default ?? 0) - Number(y.before?.is_default ?? 0) : order(x.t) - order(y.t)))) {
					if (!r.before) continue;
					let values =
						r.t === 'items'
							? withoutIcsUid(r.before, r.id)
							: r.t === 'pages'
								? withoutVolatile(r.before)
								: r.before;
					// a parent purged since = top level (the foreign key would refuse it)
					if (r.t === 'pages' && values.parent_page_id && !get('pages', String(values.parent_page_id)))
						values = { ...values, parent_page_id: null };
					// a note deleted for good since: the label or binder still comes back on the others
					if (
						(r.t === 'keep_note_labels' || r.t === 'keep_note_binders') &&
						!get('keep_notes', String(r.before.note_id))
					)
						continue;
					if (r.t === 'database_values' && !get('database_records', String(r.before.record_id))) continue;
					if (get(r.t, r.id)) {
						// UPDATE, never INSERT OR REPLACE: REPLACE deletes the row first and fires ON DELETE SET NULL on children
						const key = KEYS[r.t] ?? ['id'];
						const cols = r.cols?.length ? r.cols : Object.keys(values).filter((c) => !key.includes(c));
						// a table of only key columns has nothing to write
						if (cols.length) db().prepare(`UPDATE ${r.t} SET ${cols.map((c) => `"${c}" = @${c}`).join(', ')} WHERE ${key.map((c) => `${c} = @${c}`).join(' AND ')}`).run(values);
					} else {
						const all = Object.keys(values);
						db().prepare(`INSERT INTO ${r.t} (${all.map((c) => `"${c}"`).join(', ')}) VALUES (${all.map((c) => `@${c}`).join(', ')})`).run(values);
					}
				}
				// an open editor or a queued edit must see a newer note, never an old revision again
				const moved = (all: typeof notes) =>
					new Map(all.filter(({ r, cur }) => cur && cur.revision === r.after?.revision).map(({ r }) => [r.id, r.before?.revision])); // prettier-ignore
				for (const { r, cur } of notes) {
					if (!cur) continue;
					db().prepare(`UPDATE keep_notes SET revision = ?, updated_at = ? WHERE id = ?`).run(Number(cur.revision) + 1, now, r.id);
				}
				rebase('keep_notes', userId, moved(notes), a.id);
				for (const { r } of pagesWere) {
					// never a live page under a trashed one, or a shown one under an archived one: the tree would lose it
					db().prepare(`UPDATE pages SET parent_page_id = NULL WHERE (id = @id OR parent_page_id = @id) AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM pages p WHERE p.id = pages.parent_page_id AND (p.deleted_at IS NOT NULL OR (p.archived_at IS NOT NULL AND pages.archived_at IS NULL)))`).run({ id: r.id });
					// undone out of order: its parent may be under it by now
					db().prepare(`UPDATE pages SET parent_page_id = NULL WHERE id = @id AND @id IN (WITH RECURSIVE up(id) AS (SELECT parent_page_id FROM pages WHERE id = @id UNION SELECT p.parent_page_id FROM pages p JOIN up ON p.id = up.id) SELECT id FROM up WHERE id IS NOT NULL)`).run({ id: r.id });
				}
				const pageMoved = moved(pagesWere);
				// a record row's title cell went back: bump pages.revision so a stale tab cannot overwrite the undone name
				if (rows.some((x) => x.t === 'database_values')) {
					for (const { r, cur } of pagesWere) {
						if (!cur || !r.before || !r.cols?.includes('title') || cur.title === r.before.title) continue;
						db().prepare(`UPDATE pages SET revision = revision + 1, updated_at = ? WHERE id = ?`).run(now, r.id);
						if (!pageMoved.has(r.id)) pageMoved.set(r.id, cur.revision);
					}
				}
				rebase('pages', userId, pageMoved, a.id);
				// a cell went back: its record's revision only goes up, so a stale table cannot save over it
				if (!column)
					for (const rec of new Set(rows.filter((r) => r.t === 'database_values').map((r) => r.id.split(':')[0] as string)))
						if (!records.has(rec))
							db().prepare(`UPDATE database_records SET revision = revision + 1, updated_at = ? WHERE id = ?`).run(now, rec);
				titlesFollow(userId, rows, now, a.id);
				// a live block of a trashed item would be out of reach; Restore in Trash brings back both
				const apart = (col: string) => db().prepare(`SELECT 1 FROM blocks b JOIN items i ON i.id = b.item_id WHERE ${col} = ? AND b.deleted_at IS NULL AND i.deleted_at IS NOT NULL`);
				if (rows.some((r) => (r.t === 'blocks' || r.t === 'items') && apart(r.t === 'items' ? 'i.id' : 'b.id').get(r.id))) {
					stuck = a.id;
					throw new ApiFail(409, 'cant_undo', `Can't undo safely: "${a.label}" was changed since. Look in Trash.`, { id: a.id });
				}
				// newest first puts everything back exactly, also a 4.1 row whose ticks never agreed
				const newer = db().prepare(`SELECT 1 FROM undo_actions n JOIN undo_actions a ON a.id = ? WHERE n.user_id = a.user_id AND n.undone_at IS NULL AND (n.created_at, n.rowid) > (a.created_at, a.rowid)`).get(a.id);
				if (newer) statusesFollow(userId, rows);
				// #542 #575: keep FTS search index aligned after restoring or removing pages and Keep notes
				for (const r of rows) {
					if (r.t === 'pages') {
						if (!r.before) fts.unindex('page', r.id);
						else reindexPage(String(r.before.owner_id), r.id);
					} else if (r.t === 'keep_notes') {
						if (!r.before) fts.unindex('note', r.id);
						else reindexKeep(String(r.before.owner_id), r.id);
					}
				}
			} catch (e) {
				// #571: a unique key taken since (a type re-made with the old slug) = a clean refusal, not a 500
				if ((e as { code?: string })?.code?.startsWith('SQLITE_CONSTRAINT')) {
					stuck = a.id;
					throw new ApiFail(409, 'cant_undo', `Can't undo: "${a.label}" conflicts with something added since.`, { id: a.id });
				}
				throw e;
			}
			db().prepare(`UPDATE undo_actions SET undone_at = ? WHERE id = ?`).run(now, a.id);
			return { id: a.id, label: a.label };
		})();
	} catch (e) {
		// a bug or a broken entry must not block the older ones either; a busy database passes, so keep the entry
		const code = (e as { code?: string }).code ?? '';
		const broken = !(e instanceof ApiFail) && !/^SQLITE_(BUSY|LOCKED)/.test(code) ? found : undefined;
		if (broken) {
			console.error(e);
			stuck = broken.id;
		}
		// outside the rolled-back transaction: the refused entry is gone so the next Ctrl+Z reaches older ones
		if (stuck) {
			db().prepare(`UPDATE undo_actions SET undone_at = ? WHERE id = ?`).run(nowUtcIso(), stuck);
			if (e instanceof ApiFail && e.extra.id === undefined) e.extra = { ...e.extra, id: stuck };
		}
		throw broken ? new ApiFail(409, 'cant_undo', `Can't undo "${broken.label}".`, { id: broken.id }) : e;
	}
} // prettier-ignore

/** a title cell went back, and its record has a page this entry does not hold (made since, or renamed from
 *  the table): the page title follows, unless it was changed on its own since */
function titlesFollow(userId: string, rows: Snap[], now: string, skip = ''): void {
	const text = (row: Row | null) => (row ? String(JSON.parse(String(row.value_json))) : '');
	const moved = new Map<string, unknown>();
	for (const r of rows) {
		if (r.t !== 'database_values') continue;
		const [record, prop] = r.id.split(':');
		const page = db()
			.prepare(
				`SELECT p.id, p.owner_id, p.title, p.revision FROM database_records r
				 JOIN pages p ON p.id = r.page_id AND p.deleted_at IS NULL
				 JOIN database_properties c ON c.id = ? AND c.property_type = 'title' WHERE r.id = ?`,
			)
			.get(prop, record) as { id: string; owner_id: string; title: string; revision: number } | undefined;
		if (!page || rows.some((x) => x.t === 'pages' && x.id === page.id)) continue;
		if (page.title.trim() !== text(r.after).trim()) continue;
		db()
			.prepare(`UPDATE pages SET title = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`)
			.run(text(r.before), now, page.id);
		moved.set(page.id, page.revision);
		reindexPage(page.owner_id, page.id);
	}
	if (moved.size) rebase('pages', userId, moved, skip);
}

/** undone out of order: a time that came back or left must still agree with its item's tick */
function statusesFollow(userId: string, rows: Snap[]): void {
	const ids = new Set<unknown>();
	for (const r of rows) {
		const changed = (cols: string[]) => cols.some((c) => (r.before?.[c] ?? null) !== (r.after?.[c] ?? null));
		if (r.t === 'items' && changed(['status', 'rrule', 'deleted_at'])) ids.add(r.id);
		if (r.t === 'blocks' && changed(['status', 'rrule', 'deleted_at', 'item_id']))
			ids.add(r.before?.item_id).add(r.after?.item_id);
	}
	for (const id of ids) if (id) settleStatus(userId, String(id));
}

export function purgeExpired(now: number = Date.now()): void {
	db().prepare(`DELETE FROM undo_actions WHERE expires_at < ?`).run(nowUtcIso(now));
}

/** a create reversed by its own message Undo (the page went to Trash): its entry has nothing left to do */
export const retireCreated = (userId: string, t: Table, id: string) =>
	db()
		.prepare(
			`UPDATE undo_actions SET undone_at = ? WHERE user_id = ? AND undone_at IS NULL AND EXISTS
			 (SELECT 1 FROM json_each(rows) j WHERE j.value ->> 't' = ? AND j.value ->> 'id' = ? AND j.value ->> 'before' IS NULL)`,
		)
		.run(nowUtcIso(), userId, t, id);

/** on sign-out-everywhere (DESIGN §5) */
export const clearFor = (userId: string) =>
	db().prepare(`DELETE FROM undo_actions WHERE user_id = ?`).run(userId);

/** retire one live undo entry when a caller reversed it via its own direct PATCH (e.g. Keep Restore toast Undo) */
export const retire = (userId: string, id: string) =>
	db()
		.prepare(`UPDATE undo_actions SET undone_at = ? WHERE id = ? AND user_id = ? AND undone_at IS NULL`)
		.run(nowUtcIso(), id, userId);
