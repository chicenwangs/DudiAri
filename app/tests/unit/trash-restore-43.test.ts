// 4.3: pages come back from Trash and Archive as they were (#674, #719, to-do reminders).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import * as rem from '../../src/lib/server/reminders';
import { undo } from '../../src/lib/server/undo';
import { todoSourceId } from '../../src/lib/block-ids';
import { POST as openRecord } from '../../src/routes/api/database-records/[id]/page/+server';
import { POST as restorePage } from '../../src/routes/api/pages/[id]/restore/+server';

let me: string;
let other: string;
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
const page = (title: string, parentId: string | null = null) =>
	pages.create(me, pages.createSchema.parse({ title, parentId }));
const post = async (handler: unknown, id: string, uid = me) => {
	const res = await (handler as (e: unknown) => Promise<Response>)({
		params: { id },
		locals: { user: { id: uid } },
		request: new Request('http://x/', { method: 'POST' }),
	});
	return { status: res.status, body: await res.json() };
};
const record = () => {
	const d = dbs.create(me, { pageId: null, title: 'Tasks' });
	const t = dbs.get(me, d.id).props[0]?.id ?? '';
	const r = dbs.addRecord(me, d.id, { [t]: 'Row' });
	return { dbPage: d.pageId, db: d.id, rec: r.id };
};

describe('#674 record page in Trash', () => {
	it('Open brings the same page back with its subpages, and Undo puts it back in Trash', async () => {
		const { dbPage, db, rec } = record();
		const first = dbs.recordPage(me, rec);
		const kid = page('Sub', first);
		pages.update(me, first, {
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'kept body' }] }] },
		});
		pages.trash(me, first);
		expect(dbs.get(me, db).rows[0]?.pageId).toBeNull();
		expect(dbs.getRecord(me, rec).row.pageId).toBeNull();

		const out = await post(openRecord, rec);
		expect(out.body.pageId).toBe(first);
		expect(pages.get(me, first).parentId).toBe(dbPage);
		expect(JSON.stringify(pages.get(me, first).doc)).toContain('kept body');
		expect(pages.get(me, kid.id).parentId).toBe(first);
		expect(pages.trashed(me)).toEqual([]);

		undo(me, out.body.undo.id);
		expect(() => pages.get(me, first)).toThrow(/Not found/);
		expect(() => pages.get(me, kid.id)).toThrow(/Not found/);
		expect(pages.trashed(me)).toMatchObject([{ count: 2 }]);
	});

	it('leaves the rest of the trash batch in Trash', () => {
		const { rec } = record();
		const first = dbs.recordPage(me, rec);
		const loose = page('Loose');
		pages.trash(me, [first, loose.id]);
		expect(dbs.recordPage(me, rec)).toBe(first);
		expect(() => pages.get(me, loose.id)).toThrow(/Not found/);
		expect(pages.trashed(me)).toMatchObject([{ count: 1, title: 'Loose' }]);
	});

	it('only the owner takes it out of Trash; nobody gets a second page', async () => {
		const { dbPage, db, rec } = record();
		const first = dbs.recordPage(me, rec);
		shares.put('page', me, dbPage, { username: 'neina', permission: 'edit' });
		pages.trash(me, first);
		expect((await post(openRecord, rec, other)).status).toBe(409);
		expect(() => pages.get(me, first)).toThrow(/Not found/);
		expect(dbs.get(me, db).rows[0]?.pageId).toBeNull();
		expect(handle().sqlite.prepare(`SELECT count(*) AS n FROM pages`).get()).toEqual({ n: 2 });
	});
});

describe('#719 Archive', () => {
	it('restoring one archived child leaves its parent archived and moves the child to the top', async () => {
		const p = page('Parent');
		const c = page('Child', p.id);
		const g = page('Grandchild', c.id);
		pages.archive(me, p.id);
		const out = await post(restorePage, c.id);
		expect(out.body.restored).toBe(2);
		expect(pages.get(me, p.id).archived).toBe(true);
		expect(pages.get(me, c.id)).toMatchObject({ archived: false, parentId: null });
		expect(pages.get(me, g.id)).toMatchObject({ archived: false, parentId: c.id });
		// restoring the parent later must not be refused by the child's Undo, and the other way round
		pages.restoreArchived(me, p.id);
		undo(me, out.body.undo.id);
		expect(pages.get(me, c.id)).toMatchObject({ archived: true, parentId: p.id });
		expect(pages.get(me, p.id).archived).toBe(false);
	});

	it('Trash then Archive restore keeps the tree', () => {
		const p = page('P');
		const c = page('C', p.id);
		const g = page('G', c.id);
		pages.archive(me, p.id);
		pages.restoreTrashed(me, pages.trash(me, c.id).batch);
		expect(pages.get(me, c.id)).toMatchObject({ archived: true, parentId: p.id });
		pages.restoreArchived(me, p.id);
		expect(pages.tree(me).find((n) => n.id === c.id)?.parentId).toBe(p.id);
		expect(pages.tree(me).find((n) => n.id === g.id)?.parentId).toBe(c.id);
	});
});

describe('to-do reminders of a trashed page', () => {
	const todo = (nodeId: string, checked = false) => ({
		type: 'taskItem',
		attrs: { id: nodeId, checked },
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Call' }] }],
	});
	const doc = (...items: unknown[]) => ({
		type: 'doc' as const,
		content: [{ type: 'taskList', content: items }],
	});
	const status = (id: string) =>
		(handle().sqlite.prepare(`SELECT status FROM reminders WHERE id = ?`).get(id) as { status: string })
			.status;
	const setup = () => {
		const p = page('Todos');
		pages.update(me, p.id, { doc: doc(todo('todo0001'), todo('todo0002')) });
		const at = new Date(Date.now() + 3_600_000).toISOString().slice(0, 19) + 'Z';
		const later = new Date(Date.now() + 7_200_000).toISOString().slice(0, 19) + 'Z';
		const open = rem.add(me, 'page_todo', todoSourceId(p.id, 'todo0001'), { at });
		const ticked = rem.add(me, 'page_todo', todoSourceId(p.id, 'todo0002'), { at: later });
		pages.updateWithTodoReminders(me, p.id, { doc: doc(todo('todo0001'), todo('todo0002', true)) });
		return { p: p.id, open: open.id, ticked: ticked.id };
	};

	it('stops while the page is in Trash and is back after restore; a ticked one stays off', () => {
		const { p, open, ticked } = setup();
		const { batch } = pages.trash(me, p);
		expect(status(open)).toBe('cancelled');
		expect(rem.upcoming(me)).toEqual([]);
		pages.restoreTrashed(me, batch);
		expect(status(open)).toBe('scheduled');
		expect(status(ticked)).toBe('cancelled');
	});
});
