// Database changes on the undo journal: what comes back, when an undo is refused, who may undo.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as dbs from '../../src/lib/server/repo/databases';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';
import * as search from '../../src/lib/server/search';
import * as rem from '../../src/lib/server/reminders';
import * as api from '../../src/lib/client/api';
import { dropDrafts } from '../../src/lib/client/offline';
import { openEditors, undoLast } from '../../src/lib/client/undo.svelte';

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

	it('deleting an owner row with an owner database_record reminder can be undone only while edit access holds', async () => {
		const t = table();
		share(t.pageId, 'edit');
		const r = rem.add(me, 'database_record', t.rec, { at: '2028-11-20T01:00:00Z' }, Date.now());
		const before = dump();

		// Collaborator deletes the row and undoes: both row and owner's reminder come back
		const del = await ok(on('DELETE /api/database-records/[id]', t.rec, undefined, other));
		expect(rem.list(me, 'database_record', t.rec)).toEqual([]);
		await ok(undo(del.undo!.id, other));
		expect(rem.list(me, 'database_record', t.rec).map((x) => x.id)).toEqual([r.id]);
		expect(dump()).toEqual(before);

		// Downgraded to view before undo: refused with 403, neither record nor reminder restored
		const del2 = await ok(on('DELETE /api/database-records/[id]', t.rec, undefined, other));
		share(t.pageId, 'view');
		await refused(del2.undo, other, 403);
		expect(rem.list(me, 'database_record', t.rec)).toEqual([]);

		// Restore state & delete again, then revoke share before undo: refused with 404
		share(t.pageId, 'edit');
		const t2 = table();
		share(t2.pageId, 'edit');
		rem.add(me, 'database_record', t2.rec, { at: '2028-11-20T02:00:00Z' }, Date.now());
		const del3 = await ok(on('DELETE /api/database-records/[id]', t2.rec, undefined, other));
		handle().sqlite.prepare(`DELETE FROM page_shares WHERE page_id = ?`).run(t2.pageId);
		await refused(del3.undo, other, 404);
		expect(rem.list(me, 'database_record', t2.rec)).toEqual([]);
	});

	it('a standalone owner database_record reminder without a matching database_records row in the entry is refused with 404', async () => {
		const t = table();
		share(t.pageId, 'edit');
		const otherRec = dbs.addRecord(me, t.id, { [t.name]: 'Other' }).id;
		const r = rem.add(me, 'database_record', t.rec, { at: '2028-11-20T03:00:00Z' }, Date.now());
		const rawRem = handle().sqlite.prepare(`SELECT * FROM reminders WHERE id = ?`).get(r.id);
		const rawOtherRec = handle().sqlite.prepare(`SELECT * FROM database_records WHERE id = ?`).get(otherRec);
		handle().sqlite.prepare(`DELETE FROM reminders WHERE id = ?`).run(r.id);
		const expires = new Date(Date.now() + 3600_000).toISOString();
		const created = new Date().toISOString();

		// No database_records entry at all
		handle()
			.sqlite.prepare(
				`INSERT INTO undo_actions (id, user_id, label, rows, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(
				'und_standalone_rem',
				other.id,
				'Standalone',
				JSON.stringify([{ t: 'reminders', id: r.id, before: rawRem, after: null }]),
				created,
				expires,
			);
		await refused({ id: 'und_standalone_rem' }, other, 404);

		// Mismatched database_records entry (different record id)
		handle().sqlite.prepare(`DELETE FROM database_records WHERE id = ?`).run(otherRec);
		handle()
			.sqlite.prepare(
				`INSERT INTO undo_actions (id, user_id, label, rows, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(
				'und_mismatch_rem',
				other.id,
				'Mismatch',
				JSON.stringify([
					{ t: 'database_records', id: otherRec, before: rawOtherRec, after: null },
					{ t: 'reminders', id: r.id, before: rawRem, after: null },
				]),
				created,
				expires,
			);
		await refused({ id: 'und_mismatch_rem' }, other, 404);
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

describe('a title cell goes back on a page its entry does not hold', () => {
	const title = (pg: string) => pages.get(me, pg, false).title;
	const finds = (q: string) => search.search(me, q).length > 0;

	it('a page made after the rename follows, in search too', async () => {
		const t = table();
		const r = await ok(cell(t.rec, { [t.name]: 'Deadlift', [t.status]: 'o1' }));
		const pg = dbs.recordPage(me, t.rec);
		await ok(undo(r.undo!.id));
		expect([value(t.rec, t.name), title(pg)]).toEqual(['Bench', 'Bench']);
		expect([finds('Bench'), finds('Deadlift')]).toEqual([true, false]);
	});

	it('a first name taken back leaves the page untitled', async () => {
		const t = table();
		const rec = dbs.addRecord(me, t.id).id;
		const r = await ok(cell(rec, { [t.name]: 'Squat' }));
		const pg = dbs.recordPage(me, rec);
		await ok(undo(r.undo!.id));
		expect(title(pg)).toBe('');
	});

	it('a page title changed separately since is left alone', async () => {
		const t = table();
		const r = await ok(cell(t.rec, { [t.name]: 'Deadlift' }));
		const pg = dbs.recordPage(me, t.rec);
		pages.update(me, pg, { title: 'Mine' });
		await ok(undo(r.undo!.id));
		expect([value(t.rec, t.name), title(pg)]).toEqual(['Bench', 'Mine']);
	});
});

describe('refused Undo returns the refused entry id', () => {
	it('a refused Undo returns error.id matching the retired entry', async () => {
		const pg = pages.create(me, { parentId: null, title: 'Note' });
		const icon = await ok(
			on('PATCH /api/pages/[id]', pg.id, { icon: '🔥', revision: pages.get(me, pg.id, false).revision }),
		);
		// change the page so undoing the icon is refused with 409
		pages.update(me, pg.id, { doc: { type: 'doc', content: [{ type: 'paragraph' }] } });
		const r = await undo();
		expect(r.status).toBe(409);
		expect((r.body as { error?: { code?: string; id?: string } }).error).toMatchObject({
			code: 'cant_undo',
			id: icon.undo!.id,
		});
	});
});

describe('the browser: Undo waits for every change on its way', () => {
	/** a fetch whose replies wait for the test */
	let open: { url: string; reply: (body?: unknown, status?: number) => void; drop: () => void }[];
	let sent: string[];
	beforeEach(() => {
		open = [];
		sent = [];
		api.dbSteps.clear();
		vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
			sent.push(`${init.method} ${url}`);
			if (url === '/api/undo') return Promise.resolve(Response.json({ id: 'und_1', label: 'x' }));
			return new Promise<Response>(
				(res, rej) =>
				open.push({ url, reply: (b = {}, status = 200) => res(Response.json(b, { status })), drop: () => rej(new TypeError('network')) }), // prettier-ignore
			);
		});
	});
	afterEach(() => {
		for (const o of open) o.reply();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	const tick = () => new Promise((r) => setTimeout(r, 5));
	const undoSent = () => sent.includes('POST /api/undo');

	it('also one that no open editor knows, and one chained after it', async () => {
		const first = api.patch('/api/database-records/a', {});
		const second = first.then(() => api.patch('/api/database-records/b', {}));
		const done = undoLast();
		await tick();
		expect(undoSent()).toBe(false);
		open[0]!.reply();
		await tick();
		expect(undoSent()).toBe(false);
		open[1]!.reply();
		await second;
		expect(await done).toBe(true);
		expect(sent.at(-1)).toBe('POST /api/undo');
	});

	it('a failed request is not waited for again', async () => {
		const a = api.patch('/api/items/a', {}).catch(() => {});
		const done = undoLast();
		await tick();
		expect(undoSent()).toBe(false);
		open[0]!.drop();
		await a;
		expect(await done).toBe(true);
	});

	it('a request that never answers: after 10 s nothing is undone', async () => {
		vi.useFakeTimers();
		void api.patch('/api/items/a', {}).catch(() => {});
		const done = undoLast();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await done).toBe(false);
		expect(undoSent()).toBe(false);
		open[0]!.reply();
		await vi.advanceTimersByTimeAsync(10);
		expect(undoSent()).toBe(false);
	});

	it('requests with no undo step do not hold it up', async () => {
		void api.post('/api/push', {});
		void api.patch('/api/me/prefs', {});
		void api.get('/api/reminders');
		const save = vi.fn(async () => {});
		const editor = { save, reload: async () => {} };
		openEditors.add(editor);
		expect(await undoLast()).toBe(true);
		openEditors.delete(editor);
		expect(save).toHaveBeenCalled();
	});

	it('counts database changes: on their way, then by entry, down on Undo, none once text was typed', async () => {
		const change = async (path: string, undo?: string) => {
			const p = api.patch(path, {});
			open.at(-1)!.reply(undo ? { undo: { id: undo, label: 'x' } } : {});
			await p;
		};
		await change('/api/items/a', 'und_0');
		await change('/api/database-records/a');
		expect(api.dbSteps.size).toBe(0);
		await change('/api/databases/a', 'und_1');
		await change('/api/database-views/a', 'und_2');
		expect(api.dbSteps.size).toBe(2);
		await undoLast();
		expect(api.dbSteps.size).toBe(1);
		const late = api.patch('/api/database-properties/a', {});
		expect(api.dbSteps.size).toBe(2);
		api.dbSteps.clear(); // the text changed
		open.at(-1)!.reply({ undo: { id: 'und_3', label: 'x' } });
		await late;
		expect(api.dbSteps.size).toBe(0);
	});

	it('a refused Undo of something else drops only the refused id, keeping the newest database step', async () => {
		const p = api.patch('/api/database-records/a', {});
		open.at(-1)!.reply({ undo: { id: 'und_db', label: 'Edit row' } });
		await p;
		expect([...api.dbSteps]).toEqual(['und_db']);

		// unrelated entry refused with 409 carrying its own id
		vi.stubGlobal('fetch', () =>
			Promise.resolve(
				Response.json(
					{ error: { code: 'cant_undo', message: "Can't undo safely", id: 'und_other' } },
					{ status: 409 },
				),
			),
		);
		expect(await undoLast()).toBe(false);
		expect([...api.dbSteps]).toEqual(['und_db']);

		// 409 without an id and no explicit id must not guess and drop the newest database step
		vi.stubGlobal('fetch', () =>
			Promise.resolve(
				Response.json({ error: { code: 'cant_undo', message: "Can't undo safely" } }, { status: 409 }),
			),
		);
		expect(await undoLast()).toBe(false);
		expect([...api.dbSteps]).toEqual(['und_db']);

		// when the database step itself is refused, its id IS dropped
		vi.stubGlobal('fetch', () =>
			Promise.resolve(
				Response.json(
					{ error: { code: 'cant_undo', message: "Can't undo safely", id: 'und_db' } },
					{ status: 409 },
				),
			),
		);
		expect(await undoLast()).toBe(false);
		expect([...api.dbSteps]).toEqual([]);
	});

	it('a newer change that is not a database one ends the older database steps, not the ones sent after it', async () => {
		const old = api.patch('/api/database-records/a', {});
		open.at(-1)!.reply({ undo: { id: 'und_old', label: 'Edit row' } });
		await old;
		const item = api.patch('/api/items/a', {});
		const itemReply = open.at(-1)!;
		const later = api.patch('/api/database-records/b', {});
		open.at(-1)!.reply({ undo: { id: 'und_later', label: 'Edit row' } });
		await later;
		itemReply.reply({ undo: { id: 'und_item', label: 'Tick' } });
		await item;
		expect([...api.dbSteps]).toEqual(['und_later']);
	});

	describe('lt_db_undo sessionStorage persistence and account isolation', () => {
		const makeStorage = () => {
			const data = new Map<string, string>();
			return {
				data,
				getItem: (k: string) => data.get(k) ?? null,
				setItem: (k: string, v: string) => void data.set(k, v),
				removeItem: (k: string) => void data.delete(k),
			};
		};
		let store: ReturnType<typeof makeStorage>;
		beforeEach(() => {
			store = makeStorage();
			vi.stubGlobal('sessionStorage', store);
			api.setTabUser(null);
		});
		afterEach(() => {
			api.setTabUser(null);
		});

		it('persists string undo ids per user, clears on switch/null, and clears on dropDrafts', async () => {
			api.setTabUser('u1');
			const p1 = api.patch('/api/database-records/a', {});
			open.at(-1)!.reply({ undo: { id: 'und_u1', label: 'Edit' } });
			await p1;
			expect(store.data.get('lt_db_undo:u1')).toBe(JSON.stringify(['und_u1']));
			expect([...api.dbSteps]).toEqual(['und_u1']);

			// switching to u2 clears in-memory steps and must not leak u1's ids into u2's key
			store.data.set('lt_db_undo:u2', JSON.stringify(['und_u2']));
			api.setTabUser('u2');
			expect([...api.dbSteps]).toEqual(['und_u2']);
			expect(api.database.changed).toBe(true);
			const p2 = api.patch('/api/database-records/b', {});
			open.at(-1)!.reply({ undo: { id: 'und_u2b', label: 'Edit' } });
			await p2;
			expect(JSON.parse(store.data.get('lt_db_undo:u2') ?? '[]')).toEqual(['und_u2', 'und_u2b']);
			expect(JSON.parse(store.data.get('lt_db_undo:u1') ?? '[]')).toEqual(['und_u1']);

			// clearing tab user wipes in-memory state
			api.setTabUser(null);
			expect([...api.dbSteps]).toEqual([]);
			expect(api.database.changed).toBe(false);

			// dropDrafts removes only the signed-out user's stored undo ids
			dropDrafts('u1');
			expect(store.data.has('lt_db_undo:u1')).toBe(false);
			expect(store.data.has('lt_db_undo:u2')).toBe(true);
		});

		it('ignores corrupt JSON, non-arrays, and non-string entries without flipping database.changed', () => {
			for (const bad of ['{not json', '{"id":"x"}', '[123, null, {}]']) {
				store.data.set('lt_db_undo:u1', bad);
				api.setTabUser(null);
				api.setTabUser('u1');
				expect([...api.dbSteps], bad).toEqual([]);
				expect(api.database.changed, bad).toBe(false);
			}
			// mixed array keeps only valid string entries
			store.data.set('lt_db_undo:u1', JSON.stringify([123, 'und_ok', null]));
			api.setTabUser(null);
			api.setTabUser('u1');
			expect([...api.dbSteps]).toEqual(['und_ok']);
			expect(api.database.changed).toBe(true);
		});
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
