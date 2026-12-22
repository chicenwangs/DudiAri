// Undoing a "create" deletes a row: refused when something was put under it since. And undo entries are
// per person.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, newUser, type Reply } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as items from '../../src/lib/server/repo/items';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';

let user: App.SafeUser;
let other: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	other = newUser('partner');
	me = user.id;
});

/** an older action, then the create under test */
async function create(key: string, body: unknown) {
	const older = await call(user, 'POST /api/items', { body: { title: 'older', date: '2030-01-15' } });
	const made = await call(user, key, { body });
	expect(made.status).toBe(201);
	expect(made.undo, `${key} makes no undo entry`).toBeDefined();
	return { older, made };
}

/** 409, nothing lost, the entry is retired and the next undo reaches the older action */
async function refused({ older, made }: { older: Reply; made: Reply }) {
	const before = dump();
	const r = await call(user, 'POST /api/undo', { body: { id: made.undo!.id } });
	expect([r.status, r.body.error?.code]).toEqual([409, 'cant_undo']);
	expect(dump()).toEqual(before);
	const next = await call(user, 'POST /api/undo', { body: {} });
	expect([next.status, next.body.label]).toEqual([200, older.undo!.label]);
}

describe('undo of a create is refused when it is in use', () => {
	it('a page that got a subpage', async () => {
		const c = await create('POST /api/pages', { title: 'P' });
		pages.create(me, { parentId: c.made.body.page.id, title: 'child' });
		await refused(c);
	});

	it('a page that was shared', async () => {
		const c = await create('POST /api/pages', { title: 'P' });
		shares.put('page', me, c.made.body.page.id, { username: 'partner', permission: 'view' });
		await refused(c);
	});

	it('a page that got a database', async () => {
		const c = await create('POST /api/pages', { title: 'P' });
		handle()
			.sqlite.prepare(
				`INSERT INTO page_databases (id, owner_id, page_id, title, created_at, updated_at) VALUES ('pdb_x', ?, ?, 'T', '2030', '2030')`,
			)
			.run(me, c.made.body.page.id);
		await refused(c);
	});

	it('a note that was shared', async () => {
		const c = await create('POST /api/keep/notes', { title: 'n' });
		shares.put('note', me, c.made.body.note.id, { username: 'partner', permission: 'view' });
		await refused(c);
	});

	it('a label that a note uses', async () => {
		const c = await create('POST /api/keep/labels', { name: 'home' });
		keep.create(me, { title: 'n', labels: [c.made.body.label.id] });
		await refused(c);
	});

	it('a binder that a note is in', async () => {
		const c = await create('POST /api/keep/binders', { name: 'Box' });
		keep.create(me, { title: 'n', binders: [c.made.body.binder.id] });
		await refused(c);
	});

	it('a type that an item uses', async () => {
		const c = await create('POST /api/item-types', { name: 'Gym', bg: '#123456' });
		items.create(me, items.itemCreateSchema.parse({ title: 'run', type: c.made.body.type.key }));
		await refused(c);
	});
});

it('a later write that only re-stamps a reminder does not block its undo', async () => {
	const item = await call(user, 'POST /api/items', { body: { title: 'a', date: '2030-01-15' } });
	const r = await call(user, 'POST /api/reminders', {
		body: { source: 'planner_item', sourceId: item.body.item.id, at: '2030-01-10T01:00:00Z' },
	});
	handle().sqlite.prepare(`UPDATE reminders SET updated_at = '2030-01-01T00:00:00Z'`).run();
	expect((await call(user, 'POST /api/undo', { body: { id: r.undo?.id } })).status).toBe(200);
});

it('the message Undo of a new page leaves nothing for Ctrl+Z', async () => {
	const c = await create('POST /api/pages', { title: 'P' });
	const del = await call(user, 'DELETE /api/pages/[id]', {
		params: { id: c.made.body.page.id },
		headers: { 'x-no-undo': '1' },
	});
	expect(del.status).toBe(200);
	// Ctrl+Z goes on to the action before the create, with no refusal in between
	const next = await call(user, 'POST /api/undo', { body: {} });
	expect(next.status).toBe(200);
	expect(next.body.label).toContain('older');
});

describe('another user cannot play back my entry', () => {
	const cases: [string, () => Promise<Reply>][] = [
		['label create', () => call(user, 'POST /api/keep/labels', { body: { name: 'x' } })],
		[
			'label delete (note labels)',
			() => {
				const l = keep.createLabel(me, 'x').id;
				keep.create(me, { title: 'n', labels: [l] });
				return call(user, 'DELETE /api/keep/labels/[id]', { params: { id: l } });
			},
		],
		[
			'binder delete (note binders)',
			() => {
				const b = keep.createBinder(me, 'x').id;
				keep.create(me, { title: 'n', binders: [b] });
				return call(user, 'DELETE /api/keep/binders/[id]', { params: { id: b } });
			},
		],
		[
			'note create (checklist rows)',
			() =>
				call(user, 'POST /api/keep/notes', {
					body: { type: 'checklist', items: [{ text: 'a', checked: false, parentId: null }] },
				}),
		],
		[
			'pins',
			() => {
				const id = pages.create(me, { parentId: null, title: 'p' }).id;
				return call(user, 'PUT /api/page-shortcuts', { body: { ids: [id] } });
			},
		],
	];

	it.each(cases)('%s', async (_name, act) => {
		const r = await act();
		expect(r.undo, 'no undo entry').toBeDefined();
		const before = dump();
		const byId = await call(other, 'POST /api/undo', { body: { id: r.undo!.id } });
		const newest = await call(other, 'POST /api/undo', { body: {} });
		expect([byId.status, newest.status]).toEqual([404, 404]);
		expect(dump()).toEqual(before);
		expect(
			handle().sqlite.prepare(`SELECT undone_at FROM undo_actions WHERE id = ?`).get(r.undo!.id),
		).toEqual({ undone_at: null });
	});
});
