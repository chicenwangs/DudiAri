// Database changes on the undo journal: what comes back, when an undo is refused, who may undo.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as dbs from '../../src/lib/server/repo/databases';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';
import * as search from '../../src/lib/server/search';

let user: App.SafeUser;
let other: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	other = newUser('partner');
	me = user.id;
});

const on = (key: string, id: string, body?: unknown, who = user, query = '') =>
	call(who, key, { params: { id }, body, query });
const cell = (rec: string, values: Record<string, unknown>, who = user) =>
	on('PATCH /api/database-records/[id]', rec, { values }, who);
const undo = (id?: string, who = user) => call(who, 'POST /api/undo', { body: id ? { id } : {} });
const opts = (...labels: string[]) => ({ options: labels.map((label, i) => ({ id: `o${i}`, label, color: 'work' })) }); // prettier-ignore

function table() {
	const { id, pageId } = dbs.create(me, { pageId: null, title: 'W' });
	const d = dbs.get(me, id);
	const name = d.props[0]!.id;
	const status = dbs.addProp(me, id, { name: 'Status', type: 'select', config: opts('To do', 'Done') }).id;
	const rec = dbs.addRecord(me, id, { [name]: 'Bench', [status]: 'o0' }).id;
	return { id, pageId, name, status, rec, view: d.viewId };
}
const value = (rec: string, prop: string) => dbs.getRecord(me, rec).row.values[prop];
const revision = (rec: string) => dbs.getRecord(me, rec).row.revision as number;
async function ok(r: Promise<{ status: number; body: unknown }> | { status: number; body: unknown }) {
	const x = await r;
	expect(x.status, JSON.stringify(x.body)).toBeLessThan(300);
	return x as Awaited<ReturnType<typeof call>>;
}
async function refused(entry: { id: string } | undefined, who = user, status = 409) {
	expect(entry, 'the action made no undo entry').toBeDefined();
	const before = dump();
	const r = await undo(entry!.id, who);
	expect(r.status, JSON.stringify(r.body)).toBe(status);
	expect(dump()).toEqual(before);
}

describe('columns and views come back', () => {
	it('a deleted column: values and every view setting that used it', async () => {
		const t = table();
		const config = {
			sort: { prop: t.status, dir: 'asc' as const },
			filters: [{ prop: t.status, op: 'is', value: 'o0' }],
			groupBy: t.status,
			hidden: [t.status],
			order: [t.status, t.name],
		};
		dbs.patchView(me, t.view, { config });
		const before = dump();
		const r = await ok(on('DELETE /api/database-properties/[id]', t.status, undefined, user, '?confirm=1'));
		// a later save of another view setting drops the stale references, then is undone first
		const v = await ok(on('PATCH /api/database-views/[id]', t.view, { config: { conj: 'or' } }));
		await ok(undo(v.undo!.id));
		await ok(undo(r.undo!.id));
		expect(dump()).toEqual(before);
	});

	it('a type change and a removed choice bring the config back; stored values are never rewritten', async () => {
		const t = table();
		const before = dump();
		const a = await ok(
			on('PATCH /api/database-properties/[id]', t.status, { type: 'number', confirm: true }),
		);
		const b = await ok(
			on('PATCH /api/database-properties/[id]', t.status, { config: { options: [] }, confirm: true }),
		);
		expect(value(t.rec, t.status)).toBe('o0');
		await ok(undo(b.undo!.id));
		await ok(undo(a.undo!.id));
		expect(dump()).toEqual(before);
	});

	it('a column delete still comes back when a record was deleted since', async () => {
		const t = table();
		const gone = dbs.addRecord(me, t.id, { [t.status]: 'o1' }).id;
		const r = await ok(on('DELETE /api/database-properties/[id]', t.status, undefined, user, '?confirm=1'));
		dbs.deleteRecord(me, gone);
		await ok(undo(r.undo!.id));
		expect(value(t.rec, t.status)).toBe('o0');
	});
});

describe('cells', () => {
	it('a title edit restores the record page title and the search index, and the revision only goes up', async () => {
		const t = table();
		const pg = dbs.recordPage(me, t.rec);
		const was = revision(t.rec);
		const r = await ok(cell(t.rec, { [t.name]: 'Deadlift' }));
		expect(search.search(me, 'Deadlift').length).toBeGreaterThan(0);
		await ok(undo(r.undo!.id));
		expect([value(t.rec, t.name), pages.get(me, pg, false).title]).toEqual(['Bench', 'Bench']);
		expect(search.search(me, 'Deadlift')).toEqual([]);
		expect(revision(t.rec)).toBeGreaterThan(was + 1);
	});

	it('a new record, then a cell edit: two undos remove both', async () => {
		const t = table();
		const before = dump();
		const made = await ok(on('POST /api/databases/[id]/records', t.id, {}));
		await ok(cell(made.body.row.id, { [t.name]: 'Row' }));
		await ok(undo());
		await ok(undo());
		expect(dump()).toEqual(before);
	});

	it('a save that changes nothing makes no entry', async () => {
		const t = table();
		dbs.recordPage(me, t.rec);
		const n = entries(me);
		await ok(cell(t.rec, { [t.name]: 'Bench', [t.status]: 'o0' }));
		await ok(on('PATCH /api/database-properties/[id]', t.status, { name: 'Status' }));
		await ok(on('PATCH /api/database-views/[id]', t.view, { name: 'Table' }));
		await ok(on('PATCH /api/databases/[id]', t.id, { title: 'W' }));
		await ok(on('POST /api/database-records/[id]/page', t.rec));
		expect(entries(me)).toBe(n);
	});

	it('an undo is refused when that cell changed since, and keeps another cell that changed', async () => {
		const t = table();
		const a = await ok(cell(t.rec, { [t.status]: 'o1' }));
		dbs.setValues(me, t.rec, { [t.name]: 'Theirs' });
		await ok(undo(a.undo!.id));
		expect([value(t.rec, t.name), value(t.rec, t.status)]).toEqual(['Theirs', 'o0']);
		const b = await ok(cell(t.rec, { [t.status]: 'o1' }));
		dbs.setValues(me, t.rec, { [t.status]: null });
		await refused(b.undo);
	});
});

describe('undoing a create is refused once something hangs on it', () => {
	const db = async () => await ok(call(user, 'POST /api/databases', { body: { title: 'N' } }));

	it('a database with a record', async () => {
		const made = await db();
		dbs.addRecord(me, made.body.database.id);
		await refused(made.undo);
	});

	it('an inline database that a saved page shows', async () => {
		const p = pages.create(me, { parentId: null, title: 'P' });
		const made = await ok(call(user, 'POST /api/databases', { body: { pageId: p.id } }));
		pages.update(me, p.id, { doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: made.body.database.id } }] } }); // prettier-ignore
		await refused(made.undo);
	});

	it('a column with a value', async () => {
		const t = table();
		const made = await ok(on('POST /api/databases/[id]/properties', t.id, { name: 'kg', type: 'number' }));
		dbs.setValues(me, t.rec, { [made.body.prop.id]: 5 });
		await refused(made.undo);
	});

	it('a record with a later value, and a record with a page', async () => {
		const t = table();
		const a = await ok(on('POST /api/databases/[id]/records', t.id, {}));
		dbs.setValues(me, a.body.row.id, { [t.name]: 'later' });
		await refused(a.undo);
		const b = await ok(on('POST /api/databases/[id]/records', t.id, {}));
		dbs.recordPage(me, b.body.row.id);
		await refused(b.undo);
	});

	it('a record page that was edited', async () => {
		const t = table();
		const made = await ok(on('POST /api/database-records/[id]/page', t.rec));
		pages.update(me, made.body.pageId, { doc: { type: 'doc', content: [{ type: 'paragraph' }] } });
		await refused(made.undo);
	});

	it('a record added by a day click and removed by its message leaves no entry behind', async () => {
		const t = table();
		const older = await ok(cell(t.rec, { [t.status]: 'o1' }));
		const made = await ok(on('POST /api/databases/[id]/records', t.id, {}));
		await ok(on('DELETE /api/database-records/[id]', made.body.row.id, undefined, user, '?noUndo=1'));
		expect((await ok(undo())).body.label).toBe(older.undo!.label);
	});
});

describe('someone with a share', () => {
	const share = (pageId: string, permission: 'view' | 'edit') =>
		shares.put('page', me, pageId, { username: 'partner', permission });

	it('their change is their own undo step, not the owner’s', async () => {
		const t = table();
		share(t.pageId, 'edit');
		const r = await ok(cell(t.rec, { [t.status]: 'o1' }, other));
		expect((await undo(r.undo!.id)).status).toBe(404);
		await ok(undo(r.undo!.id, other));
		expect(value(t.rec, t.status)).toBe('o0');
	});

	it('an undo writes nothing once the edit access is gone', async () => {
		const t = table();
		share(t.pageId, 'edit');
		const a = await ok(cell(t.rec, { [t.status]: 'o1' }, other));
		share(t.pageId, 'view');
		await refused(a.undo, other, 403);
		share(t.pageId, 'edit');
		const b = await ok(on('POST /api/databases/[id]/records', t.id, {}, other));
		handle().sqlite.prepare(`DELETE FROM page_shares`).run();
		await refused(b.undo, other, 404);
	});
});

describe('leftovers: record title and page title', () => {
	it('moving a card after the page was renamed keeps the new title, and so does undoing the move', async () => {
		const t = table();
		const pg = dbs.recordPage(me, t.rec);
		await ok(
			on('PATCH /api/pages/[id]', pg, { title: 'Renamed', revision: pages.get(me, pg, false).revision }),
		);
		const m = await ok(cell(t.rec, { [t.status]: 'o1' }));
		expect([value(t.rec, t.name), pages.get(me, pg, false).title]).toEqual(['Renamed', 'Renamed']);
		await ok(undo(m.undo!.id));
		expect([value(t.rec, t.name), pages.get(me, pg, false).title]).toEqual(['Renamed', 'Renamed']);
	});

	it('a title cell renamed while its page is open: the open page’s next text save keeps it', async () => {
		const t = table();
		const pg = dbs.recordPage(me, t.rec);
		const open = pages.get(me, pg, false).revision;
		await ok(cell(t.rec, { [t.name]: 'Renamed' }));
		await ok(on('PATCH /api/pages/[id]', pg, { doc: { type: 'doc', content: [{ type: 'paragraph' }] }, revision: open })); // prettier-ignore
		expect([value(t.rec, t.name), pages.get(me, pg, false).title]).toEqual(['Renamed', 'Renamed']);
	});

	it('a table that has not seen a page rename cannot save its old title over it', async () => {
		const t = table();
		const pg = dbs.recordPage(me, t.rec);
		const stale = revision(t.rec);
		await ok(
			on('PATCH /api/pages/[id]', pg, { title: 'Renamed', revision: pages.get(me, pg, false).revision }),
		);
		const r = await on('PATCH /api/database-records/[id]', t.rec, { values: { [t.name]: 'Old edit' }, revision: stale }); // prettier-ignore
		expect([r.status, value(t.rec, t.name)]).toEqual([409, 'Renamed']);
	});

	it('undoing a page rename takes the title value back with it', async () => {
		const t = table();
		const pg = dbs.recordPage(me, t.rec);
		const r = await ok(on('PATCH /api/pages/[id]', pg, { title: 'Renamed', revision: pages.get(me, pg, false).revision })); // prettier-ignore
		await ok(undo(r.undo!.id));
		expect([value(t.rec, t.name), pages.get(me, pg, false).title]).toEqual(['Bench', 'Bench']);
	});
});

describe('size', () => {
	it('a column with 5000 values', async () => {
		const t = table();
		const db = handle().sqlite;
		db.transaction(() => {
			for (let i = 1; i < 5000; i++) dbs.addRecord(me, t.id, { [t.status]: 'o1' });
		})();
		let at = performance.now();
		const r = await ok(on('DELETE /api/database-properties/[id]', t.status, undefined, user, '?confirm=1'));
		const del = performance.now() - at;
		const bytes = (db.prepare(`SELECT length(rows) AS n FROM undo_actions WHERE id = ?`).get(r.undo!.id) as { n: number }).n; // prettier-ignore
		at = performance.now();
		await ok(undo(r.undo!.id));
		console.log(`5000 values: delete ${del.toFixed(0)} ms, entry ${(bytes / 1e6).toFixed(2)} MB, undo ${(performance.now() - at).toFixed(0)} ms`); // prettier-ignore
		expect((db.prepare(`SELECT count(*) AS n FROM database_values WHERE property_id = ?`).get(t.status) as { n: number }).n).toBe(5000); // prettier-ignore
	}, 60_000);
});
