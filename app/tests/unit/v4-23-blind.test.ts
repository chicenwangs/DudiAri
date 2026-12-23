// Blind tests for card 23 (database board view), written from its Done-when lines only. No builder test was
// opened. In-memory DB: the view + record routes run for real, reads go through the owner-scoped repo, and a
// few claims are checked straight from SQLite (view_type storage, no CHECK, no undo journal row).
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import { boardDefaults, groupRows, type SelectOption } from '../../src/lib/dbvalues';
import { POST as viewsPost } from '../../src/routes/api/databases/[id]/views/+server';
import { PATCH as viewPatch } from '../../src/routes/api/database-views/[id]/+server';
import { POST as recordsPost } from '../../src/routes/api/databases/[id]/records/+server';
import { PATCH as recordPatch } from '../../src/routes/api/database-records/[id]/+server';

let me: string;

beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'Jeremy',
		passwordHash: 'x',
		role: 'admin',
	}).id;
});

const sql = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.all(...a) as T[];
const one = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.get(...a) as T;

const OPTIONS: SelectOption[] = [
	{ id: 'opt_backlog', label: 'Backlog', color: 'work' },
	{ id: 'opt_doing', label: 'Doing', color: 'hobby' },
	{ id: 'opt_done', label: 'Done', color: 'exam' },
];

/** a database on its own page with a title prop and the default Table view */
function makeDb(title = 'Blind23 DB') {
	const pg = pages.create(me, { parentId: null, title });
	const d = dbs.create(me, { pageId: pg.id, title });
	return { dbId: d.id, pageId: d.pageId };
}
const addSelect = (dbId: string, name = 'Status', options = OPTIONS) =>
	dbs.addProp(me, dbId, { name, type: 'select', config: { options } });
const titleProp = (dbId: string) => dbs.get(me, dbId).props.find((p) => p.type === 'title')!;
const addBoard = (dbId: string, cfg: Record<string, unknown> = {}) => {
	const v = dbs.addView(me, dbId, 'Board', 'board');
	dbs.patchView(me, v.id, { config: cfg });
	return v;
};
const titles = (cols: { rows: unknown[] }[]) => cols.map((c) => c.rows.length);

interface Reply {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	[key: string]: any;
}
function event(
	userId: string,
	params: Record<string, string>,
	method: 'POST' | 'PATCH',
	payload?: unknown,
): RequestEvent {
	return {
		locals: { user: { id: userId, username: userId, displayName: userId, role: 'admin' } },
		params,
		request: new Request('http://localhost/api', {
			method,
			headers: { 'content-type': 'application/json' },
			body: payload === undefined ? undefined : JSON.stringify(payload),
		}),
	} as unknown as RequestEvent;
}
async function reply(res: Response): Promise<{ status: number; json: Reply }> {
	return { status: res.status, json: (await res.json()) as Reply };
}

// ---- C1 ----------------------------------------------------------------------------------------------------
describe('C1 view type round trip: `type` on the view route, stored in database_views.view_type', () => {
	it('C1 POST /views takes type board, stores it, and GET returns it again', async () => {
		const { dbId } = makeDb();
		const r = await reply(
			await viewsPost(event(me, { id: dbId }, 'POST', { name: 'Blind23 Board', type: 'board' })),
		);
		expect(r.status, JSON.stringify(r.json)).toBe(201);
		expect(r.json.view).toMatchObject({ name: 'Blind23 Board', type: 'board' });

		expect(one<{ view_type: string }>('SELECT view_type FROM database_views WHERE id = ?', r.json.view.id).view_type).toBe('board'); // prettier-ignore

		const d = dbs.get(me, dbId, { viewId: r.json.view.id });
		expect(d.viewId).toBe(r.json.view.id);
		expect(d.views.map((v) => [v.name, v.type])).toEqual([
			['Table', 'table'],
			['Blind23 Board', 'board'],
		]);
	});

	it('C1 calendar/gallery stay accepted (cards 24/25) and there is no SQL CHECK on view_type', async () => {
		const { dbId } = makeDb();
		for (const type of ['calendar', 'gallery'] as const) {
			const r = await reply(await viewsPost(event(me, { id: dbId }, 'POST', { name: type, type })));
			expect(r.status, JSON.stringify(r.json)).toBe(201);
			expect(r.json.view.type).toBe(type);
		}
		// the default stays 'table' when type is omitted
		const plain = await reply(await viewsPost(event(me, { id: dbId }, 'POST', { name: 'Plain' })));
		expect(plain.status, JSON.stringify(plain.json)).toBe(201);
		expect(plain.json.view.type).toBe('table');
		// an unknown type is refused by the strict route schema
		const nope = await reply(await viewsPost(event(me, { id: dbId }, 'POST', { name: 'K', type: 'kanban' })));
		expect(nope.status).toBe(400);

		// D-V4-35 / C1: `board` needed no migration - the column has no CHECK constraint
		const create = one<{ sql: string }>(
			`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'database_views'`,
		).sql;
		expect(create).not.toMatch(/CHECK\s*\([^)]*view_type/i);
		expect(create).not.toMatch(/view_type[^,)]*CHECK/i);
	});

	it('C1 a database keeps Table + Board as separate views with their own names', () => {
		const { dbId } = makeDb();
		const b = dbs.addView(me, dbId, 'Blind23 Board', 'board');
		const d = dbs.get(me, dbId);
		expect(d.views.map((v) => [v.name, v.type])).toEqual([
			['Table', 'table'],
			['Blind23 Board', 'board'],
		]);
		expect(b.type).toBe('board');
	});
});

// ---- C2 ----------------------------------------------------------------------------------------------------
describe('C2 view settings: groupBy + cardProps in config_json, strict viewConfigSchema', () => {
	it('C2 PATCH stores groupBy and cardProps and GET returns them', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const priority = addSelect(dbId, 'Priority', [{ id: 'opt_hi', label: 'High', color: 'work' }]);
		const notes = dbs.addProp(me, dbId, { name: 'Notes', type: 'text', config: {} });
		const board = addBoard(dbId);

		const r = await reply(
			await viewPatch(
				event(me, { id: board.id }, 'PATCH', {
					config: { groupBy: priority.id, cardProps: [status.id, notes.id] },
				}),
			),
		);
		expect(r.status, JSON.stringify(r.json)).toBe(200);
		expect(JSON.parse(one<{ config_json: string }>('SELECT config_json FROM database_views WHERE id = ?', board.id).config_json)) // prettier-ignore
			.toEqual({ groupBy: priority.id, cardProps: [status.id, notes.id] });
		expect(dbs.get(me, dbId, { viewId: board.id }).views.find((v) => v.id === board.id)?.config).toEqual({
			groupBy: priority.id,
			cardProps: [status.id, notes.id],
		});
	});

	it('C2 viewConfigSchema is strict and carries exactly the keys the three view cards use', () => {
		expect(Object.keys(dbs.viewConfigSchema.shape)).toEqual([
			'sort',
			'filters',
			'conj',
			'hidden',
			'order',
			'groupBy',
			'cardProps',
			'dateProp',
			'cardSize',
		]);
		expect(dbs.viewConfigSchema.safeParse({ groupBy: 'pdp_x', cardProps: ['a', 'b'] }).success).toBe(true);
		expect(dbs.viewConfigSchema.safeParse({ dateProp: 'pdp_d', cardSize: 'l' }).success).toBe(true);
		// unknown keys are refused (strict), and cardProps is capped at two
		expect(dbs.viewConfigSchema.safeParse({ boardGroup: 'pdp_x' }).success).toBe(false);
		expect(dbs.viewConfigSchema.safeParse({ cardProps: ['a', 'b', 'c'] }).success).toBe(false);
		expect(dbs.viewConfigSchema.safeParse({ groupBy: 'pdp_x', extra: true }).success).toBe(false);
	});

	it('C2 the route refuses a non-select grouping, an unknown card property and unknown keys', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const notes = dbs.addProp(me, dbId, { name: 'Notes', type: 'text', config: {} });
		const board = addBoard(dbId);

		const textGroup = await reply(
			await viewPatch(event(me, { id: board.id }, 'PATCH', { config: { groupBy: notes.id } })),
		);
		expect(textGroup.status).toBe(400);
		expect(textGroup.json.error.message).toMatch(/select/i);

		const ghost = await reply(
			await viewPatch(event(me, { id: board.id }, 'PATCH', { config: { cardProps: ['pdp_ghost'] } })),
		);
		expect(ghost.status).toBe(400);
		expect(ghost.json.error.message).toMatch(/card property/i);

		const unknown = await reply(
			await viewPatch(event(me, { id: board.id }, 'PATCH', { config: { grouping: status.id } })),
		);
		expect(unknown.status).toBe(400);
		expect(unknown.json.error.message).toMatch(/Unrecognized key|grouping/i);

		// a valid config still saves afterwards (the failures changed nothing)
		const ok = await reply(
			await viewPatch(event(me, { id: board.id }, 'PATCH', { config: { groupBy: status.id } })),
		);
		expect(ok.status).toBe(200);
	});
});

// ---- C3 ----------------------------------------------------------------------------------------------------
describe('C3 columns: one per option in option order, then a last No value, with counts', () => {
	it('C3 groupRows keeps option order, puts No value last and counts every row once', () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);
		const rows = [
			dbs.addRecord(me, dbId, { [t.id]: 'A', [status.id]: 'opt_backlog' }),
			dbs.addRecord(me, dbId, { [t.id]: 'B', [status.id]: 'opt_doing' }),
			dbs.addRecord(me, dbId, { [t.id]: 'C', [status.id]: 'opt_done' }),
			dbs.addRecord(me, dbId, { [t.id]: 'D' }),
		];
		// a stale option id (deleted option) belongs to No value: D-19 keeps an unfitting stored value
		const e = dbs.addRecord(me, dbId, { [t.id]: 'E' });
		handle()
			.sqlite.prepare(
				`INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, '"opt_gone"', '2026-01-01T00:00:00Z')`,
			)
			.run(e.id, status.id);
		rows.push(e);
		const cols = groupRows(rows, status.id, status.config.options ?? []);
		expect(cols.map((c) => c.option?.label ?? 'No value')).toEqual(['Backlog', 'Doing', 'Done', 'No value']);
		expect(titles(cols)).toEqual([1, 1, 1, 2]);
		expect(cols.flatMap((c) => c.rows).length).toBe(rows.length);
		// the option objects travel through untouched (colour dot + label come from here)
		expect(cols[0]?.option).toEqual(OPTIONS[0]);
	});

	it('C3 an empty database still has one column per option plus No value, all at 0', () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const cols = groupRows([], status.id, status.config.options ?? []);
		expect(cols.map((c) => c.option?.label ?? 'No value')).toEqual(['Backlog', 'Doing', 'Done', 'No value']);
		expect(titles(cols)).toEqual([0, 0, 0, 0]);
	});

	it('C3 boardDefaults takes the first select and the first two non-title properties', () => {
		const { dbId } = makeDb();
		const notes = dbs.addProp(me, dbId, { name: 'Notes', type: 'text', config: {} });
		const status = addSelect(dbId);
		const props = dbs.get(me, dbId).props;
		const d = boardDefaults(props, {});
		expect(d.groupBy).toBe(status.id);
		expect(d.cardProps).toEqual([notes.id, status.id]);
		// a stored config that names real properties wins; a one-slot config stays one (second slot "None")
		expect(boardDefaults(props, { groupBy: status.id, cardProps: [status.id] })).toEqual({
			groupBy: status.id,
			cardProps: [status.id],
		});
		expect(boardDefaults(props, { groupBy: status.id, cardProps: [notes.id, status.id] })).toEqual({
			groupBy: status.id,
			cardProps: [notes.id, status.id],
		});
	});
});

// ---- C5 ----------------------------------------------------------------------------------------------------
describe('C5 + New: the record route takes values, the card lands in that column', () => {
	it('C5 a record created with the column option sits in it; the last column leaves the property empty', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);

		const made = await reply(
			await recordsPost(
				event(me, { id: dbId }, 'POST', {
					values: { [t.id]: 'Blind23 C5 Doing', [status.id]: 'opt_doing' },
				}),
			),
		);
		expect(made.status, JSON.stringify(made.json)).toBe(201);
		expect(made.json.row.values[status.id]).toBe('opt_doing');

		const none = await reply(await recordsPost(event(me, { id: dbId }, 'POST', { values: {} })));
		expect(none.status, JSON.stringify(none.json)).toBe(201);
		expect(none.json.row.values[status.id]).toBeUndefined();

		const cols = groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []);
		expect(titles(cols)).toEqual([0, 1, 0, 1]);
		expect(cols.find((c) => c.option?.id === 'opt_doing')?.rows[0]?.values[t.id]).toBe('Blind23 C5 Doing');
		expect(cols.at(-1)?.rows[0]?.id).toBe(none.json.row.id);
	});
});

// ---- C6 ----------------------------------------------------------------------------------------------------
describe('C6 moving a card writes the grouped select value through PATCH {values}', () => {
	it('C6 PATCH returns the new value, the card changes column and the counts follow', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);
		const rec = dbs.addRecord(me, dbId, { [t.id]: 'Blind23 C6', [status.id]: 'opt_backlog' });

		const before = groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []);
		expect(titles(before)).toEqual([1, 0, 0, 0]);

		const r = await reply(
			await recordPatch(event(me, { id: rec.id }, 'PATCH', { values: { [status.id]: 'opt_done' } })),
		);
		expect(r.status, JSON.stringify(r.json)).toBe(200);
		expect(r.json.values[status.id]).toBe('opt_done');

		const after = groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []);
		expect(titles(after)).toEqual([0, 0, 1, 0]);
		expect(after[2]?.rows[0]?.id).toBe(rec.id);
		// the stored value really changed, not just the returned DTO
		expect(one<{ value_json: string }>('SELECT value_json FROM database_values WHERE record_id = ? AND property_id = ?', rec.id, status.id).value_json).toBe('"opt_done"'); // prettier-ignore
	});

	it('C6 moving to the last No value column clears the value row', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const rec = dbs.addRecord(me, dbId, { [status.id]: 'opt_done' });
		const r = await reply(
			await recordPatch(event(me, { id: rec.id }, 'PATCH', { values: { [status.id]: null } })),
		);
		expect(r.status).toBe(200);
		expect(r.json.values[status.id]).toBeNull();
		expect(sql('SELECT 1 FROM database_values WHERE record_id = ? AND property_id = ?', rec.id, status.id)).toEqual([]); // prettier-ignore
		const cols = groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []);
		expect(titles(cols)).toEqual([0, 0, 0, 1]);
	});
});

// ---- C8 ----------------------------------------------------------------------------------------------------
describe('C8 undo values: the old value goes back', () => {
	it('C8 a move then its write-back restores the column and counts', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);
		const a = dbs.addRecord(me, dbId, { [t.id]: 'A', [status.id]: 'opt_backlog' });
		const b = dbs.addRecord(me, dbId, { [t.id]: 'B', [status.id]: 'opt_doing' });

		const journal = () => one<{ n: number }>('SELECT count(*) AS n FROM undo_actions').n;
		const start = journal();

		const moved = await reply(
			await recordPatch(event(me, { id: a.id }, 'PATCH', { values: { [status.id]: 'opt_doing' } })),
		);
		expect(moved.status).toBe(200);
		expect(titles(groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []))).toEqual([
			0, 2, 0, 0,
		]);
		// every database change is one undo step
		expect(journal()).toBe(start + 1);

		// writing the previous value back is a change of its own
		const undo = await reply(
			await recordPatch(event(me, { id: a.id }, 'PATCH', { values: { [status.id]: 'opt_backlog' } })),
		);
		expect(undo.status).toBe(200);
		const cols = groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []);
		expect(titles(cols)).toEqual([1, 1, 0, 0]);
		expect(cols[0]?.rows[0]?.id).toBe(a.id);
		expect(cols[1]?.rows[0]?.id).toBe(b.id);
		expect(journal()).toBe(start + 2);
	});

	it('C8 undoing a move from the last column writes null back to the option', async () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const rec = dbs.addRecord(me, dbId, { [status.id]: 'opt_done' });
		const clear = await reply(
			await recordPatch(event(me, { id: rec.id }, 'PATCH', { values: { [status.id]: null } })),
		);
		expect(clear.status).toBe(200);
		const back = await reply(
			await recordPatch(event(me, { id: rec.id }, 'PATCH', { values: { [status.id]: 'opt_done' } })),
		);
		expect(back.status).toBe(200);
		expect(back.json.values[status.id]).toBe('opt_done');
		expect(titles(groupRows(dbs.get(me, dbId).rows, status.id, status.config.options ?? []))).toEqual([
			0, 0, 1, 0,
		]);
	});
});

// ---- C9 ----------------------------------------------------------------------------------------------------
describe('C9 the view filter and sort decide which cards the board shows', () => {
	it('C9 a filtered-out record gets no card and every count equals its visible cards', () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);
		dbs.addRecord(me, dbId, { [t.id]: 'Bravo', [status.id]: 'opt_backlog' });
		dbs.addRecord(me, dbId, { [t.id]: 'Alpha', [status.id]: 'opt_backlog' });
		dbs.addRecord(me, dbId, { [t.id]: 'Charlie', [status.id]: 'opt_done' });
		dbs.addRecord(me, dbId, { [t.id]: 'Delta' });
		const board = addBoard(dbId);

		dbs.patchView(me, board.id, {
			config: { groupBy: status.id, filters: [{ prop: status.id, op: 'is', value: 'opt_done' }] },
		});
		const d = dbs.get(me, dbId, { viewId: board.id });
		expect(d.rows.map((r) => r.values[t.id])).toEqual(['Charlie']);
		const cols = groupRows(d.rows, status.id, status.config.options ?? []);
		expect(cols.map((c) => c.option?.label ?? 'No value')).toEqual(['Backlog', 'Doing', 'Done', 'No value']);
		expect(titles(cols)).toEqual([0, 0, 1, 0]);
		expect(cols[2]?.rows.map((r) => r.values[t.id])).toEqual(['Charlie']);
	});

	it('C9 the sort order carries into the columns (the same dbs.get() rows the table shows)', () => {
		const { dbId } = makeDb();
		const status = addSelect(dbId);
		const t = titleProp(dbId);
		dbs.addRecord(me, dbId, { [t.id]: 'Bravo', [status.id]: 'opt_backlog' });
		dbs.addRecord(me, dbId, { [t.id]: 'Alpha', [status.id]: 'opt_backlog' });
		dbs.addRecord(me, dbId, { [t.id]: 'Zulu', [status.id]: 'opt_done' });
		const board = addBoard(dbId);
		dbs.patchView(me, board.id, { config: { groupBy: status.id, sort: { prop: t.id, dir: 'asc' } } });

		let cols = groupRows(
			dbs.get(me, dbId, { viewId: board.id }).rows,
			status.id,
			status.config.options ?? [],
		);
		expect(cols[0]?.rows.map((r) => r.values[t.id])).toEqual(['Alpha', 'Bravo']);

		dbs.patchView(me, board.id, { config: { groupBy: status.id, sort: { prop: t.id, dir: 'desc' } } });
		cols = groupRows(dbs.get(me, dbId, { viewId: board.id }).rows, status.id, status.config.options ?? []);
		expect(cols[0]?.rows.map((r) => r.values[t.id])).toEqual(['Bravo', 'Alpha']);
	});
});

// ---- C10 ---------------------------------------------------------------------------------------------------
describe('C10 row loading: up to the 500-row cap, total stays honest', () => {
	it('C10 get returns at most 500 rows and still reports the real total', () => {
		const { dbId } = makeDb();
		const t = titleProp(dbId);
		for (let i = 1; i <= 501; i++) dbs.addRecord(me, dbId, { [t.id]: `Blind23 row ${i}` });

		const small = dbs.get(me, dbId, { limit: 100 });
		expect(small.rows.length).toBe(100);
		expect(small.total).toBe(501);

		const cap = dbs.get(me, dbId, { limit: 500 });
		expect(cap.rows.length).toBe(500);
		expect(cap.total).toBe(501);

		// asking for more never crosses the cap (so "Showing N of M" can only read 500 of >500)
		const over = dbs.get(me, dbId, { limit: 1000 });
		expect(over.rows.length).toBe(500);
		expect(over.total).toBe(501);
		// the 501st row is the one left out of the cap
		expect(over.rows.map((r) => r.values[t.id])).not.toContain('Blind23 row 501');
	});
});
