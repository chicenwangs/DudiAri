// Hardening (#702, #717, #722, #751, #795, #799, #810).
import { EditorState } from '@tiptap/pm/state';
import { Schema } from '@tiptap/pm/model';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as keep from '../../src/lib/server/repo/keep';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as keys from '../../src/lib/server/repo/sharekeys';
import { getCalendar } from '../../src/lib/server/calendar';
import * as rem from '../../src/lib/server/reminders';
import { runDigests, tick } from '../../src/lib/server/jobs';
import { filterBlock, filterItem, type Access } from '../../src/lib/server/access';
import { load } from '../../src/routes/pages/[id]/+page.server';

let owner: App.SafeUser;
let other: App.SafeUser;
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	owner = newUser('jeremy');
	other = newUser('partner');
});

/** a record page of a database the other account was never given */
function record(permission: 'view' | 'edit') {
	const d = dbs.create(owner.id, { pageId: null, title: 'Quiet ledger' });
	const sel = dbs.addProp(owner.id, d.id, {
		name: 'Stage',
		type: 'select',
		config: {
			options: [
				{ id: 'o1', label: 'Picked', color: 'none' },
				{ id: 'o2', label: 'Spare', color: 'none' },
			],
		},
	});
	const title = dbs.get(owner.id, d.id).props[0]!.id;
	const row = dbs.addRecord(owner.id, d.id, { [title]: 'Mine', [sel.id]: 'o1' });
	dbs.addRecord(owner.id, d.id, { [title]: 'Neighbour row' });
	const pageId = dbs.recordPage(owner.id, row.id);
	shares.put('page', owner.id, pageId, { username: 'partner', permission });
	return { dbId: d.id, dbPageId: d.pageId, recordId: row.id, pageId, sel: sel.id, title };
}
const pageData = async (user: App.SafeUser, id: string) =>
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(await load({ locals: { user }, params: { id } } as any)) as any;
const patchCell = (user: App.SafeUser, id: string, values: Record<string, unknown>) =>
	call(user, 'PATCH /api/database-records/[id]', { params: { id }, body: { values } });
const stored = (recordId: string) => dbs.getRecord(owner.id, recordId).row.values;

describe('a share of one record page', () => {
	it.each(['view', 'edit'] as const)('%s: the page data has that record only', async (permission) => {
		const r = record(permission);
		const data = await pageData(other, r.pageId);
		const s = JSON.stringify(data);
		for (const hidden of ['Quiet ledger', 'Neighbour row', r.dbId, r.dbPageId])
			expect(s).not.toContain(hidden);
		expect(Object.keys(data.record).sort()).toEqual(['props', 'recordId', 'row']);
		expect(data.page.parentId).toBeNull();
		const stage = data.record.props.find((p: { id: string }) => p.id === r.sel);
		expect(stage.name).toBe('Stage');
		expect(stage.config.options.map((o: { label: string }) => o.label)).toEqual(
			permission === 'edit' ? ['Picked', 'Spare'] : ['Picked'],
		);
		expect(data.record.row.values[r.sel]).toBe('o1');
	});

	it('the database page share still gives the name, the link and every choice', async () => {
		const r = record('view');
		shares.put('page', owner.id, r.dbPageId, { username: 'partner', permission: 'view' });
		const data = await pageData(other, r.pageId);
		expect(data.record.dbTitle).toBe('Quiet ledger');
		expect(data.record.dbPageId).toBe(r.dbPageId);
		expect(data.page.parentId).toBe(r.dbPageId);
	});

	it('edit changes that record only, and the change can be undone', async () => {
		const r = record('edit');
		const res = await patchCell(other, r.recordId, { [r.sel]: 'o2' });
		expect(res.status).toBe(200);
		expect(stored(r.recordId)[r.sel]).toBe('o2');
		expect((await call(other, 'POST /api/undo', { body: { id: res.undo!.id } })).status).toBe(200);
		expect(stored(r.recordId)[r.sel]).toBe('o1');

		const next = dbs.get(owner.id, r.dbId).rows.find((x) => x.id !== r.recordId)!.id;
		expect((await patchCell(other, next, { [r.sel]: 'o2' })).status).toBe(404);
		const id = r.recordId;
		for (const [key, params, body] of [
			['DELETE /api/database-records/[id]', { id }, undefined],
			['POST /api/database-records/[id]/page', { id }, {}],
			['POST /api/databases/[id]/records', { id: r.dbId }, {}],
			['POST /api/databases/[id]/properties', { id: r.dbId }, { name: 'x', type: 'text' }],
			['POST /api/databases/[id]/views', { id: r.dbId }, { name: 'x' }],
			['PATCH /api/database-properties/[id]', { id: r.sel }, { name: 'x' }],
			['POST /api/pages/[id]/move', { id: r.pageId }, { parentId: null }],
		] as const)
			expect((await call(other, key, { params, body })).status, key).toBe(404);
		expect(() => shares.needDb(other.id, r.dbId)).toThrow('Not found');
	});

	it('a rename of the page by the editor keeps the title cell, and undo takes both back', async () => {
		const r = record('edit');
		const res = await call(other, 'PATCH /api/pages/[id]', {
			params: { id: r.pageId },
			body: { title: 'Renamed', revision: pages.get(owner.id, r.pageId, false).revision },
		});
		expect(stored(r.recordId)[r.title]).toBe('Renamed');
		expect(JSON.stringify(res.body)).not.toContain(r.dbPageId);
		expect((await call(other, 'POST /api/undo', { body: { id: res.undo!.id } })).status).toBe(200);
		expect(stored(r.recordId)[r.title]).toBe('Mine');
		expect(pages.get(owner.id, r.pageId, false).title).toBe('Mine');
	});

	it('view only may not write', async () => {
		const r = record('view');
		expect((await patchCell(other, r.recordId, { [r.sel]: 'o2' })).status).toBe(403);
		expect(stored(r.recordId)[r.sel]).toBe('o1');
	});
});

describe('a view-only editor refuses its own changes', () => {
	const schema = new Schema({ nodes: { doc: { content: 'text*' }, text: {} } });
	// loaded per test: without the guard only this test fails, not the file
	const guard = '../../src/lib/editor/edit-guard';
	const apply = async (can: boolean) => {
		const { editGuard } = await import(/* @vite-ignore */ guard);
		const state = EditorState.create({ schema, plugins: [editGuard(() => can)] });
		return state.apply(state.tr.insertText('x')).doc.textContent;
	};
	it('drops a change when the page is view only, keeps it otherwise', async () => {
		expect([await apply(false), await apply(true)]).toEqual(['', 'x']);
	});
});

describe('Keep secret is Busy also with "Hide completely"', () => {
	const a: Access = {
		visible: new Set(['Work', 'Blocks']),
		hiddenAs: 'none',
		owner: { id: 'u', name: 'J', initial: 'J', color: 'x' },
	};
	const secret = { id: 'itm_1', title: 'Gift', type: 'Work', private: true, parentId: null } as never;
	it('item', () => {
		const f = filterItem(secret, a, 'me')!;
		expect([f.title, f.busy, f.type]).toEqual(['Busy', true, null]);
		expect(JSON.stringify(f)).not.toContain('Gift');
	});
	it('linked block, with and without Blocks visible', () => {
		const b = { id: 'blk_1', label: 'Gift', startAt: 'a', endAt: 'b', type: null, status: 'todo' } as never;
		for (const visible of [a.visible, new Set(['Work' as const])]) {
			const linked = { type: 'Work' as const, private: true, secret: true, title: 'Gift' };
			const f = filterBlock(b, linked, { ...a, visible }, 'me')!;
			expect([f.label, f.busy, f.itemId]).toEqual(['Busy', true, null]);
		}
	});
	it('other hidden things are still left out', () => {
		expect(filterItem({ ...(secret as object), private: false, type: 'Hobby' } as never, a, 'me')).toBeNull();
	});
});

describe('a linked block in the calendar someone else reads', () => {
	const day = '2026-11-10';
	const item = (title: string, over: Record<string, unknown> = {}) =>
		items.create(owner.id, items.itemCreateSchema.parse({ title, type: 'Work', date: day, ...over })).id;
	const sql = (q: string, id: string) => handle().sqlite.prepare(q).run(id);
	const keepSecret = (id: string) => sql(`UPDATE items SET private = 1 WHERE id = ?`, id);
	const step = (parentSecret: boolean, ownSecret: boolean) => {
		const parent = item('Parent', { private: parentSecret });
		const id = item('Step', { parentId: parent });
		sql(`UPDATE items SET private = 0 WHERE id = ?`, id);
		if (ownSecret) keepSecret(id);
		return id;
	};
	const deleted = (secret: boolean) => {
		const id = item('Gone', { private: secret });
		sql(`UPDATE items SET deleted_at = '2026-11-01T00:00:00Z' WHERE id = ?`, id);
		return id;
	};

	it.each([
		['a normal step', () => step(false, false), false],
		['a step of a secret parent', () => step(true, false), true],
		['a secret step', () => step(false, true), true],
		['a deleted item', () => deleted(false), false],
		['a deleted secret item', () => deleted(true), false],
	] as const)('%s', (_name, make, secret) => {
		const itemId = make();
		blocks.create(
			owner.id,
			blocks.blockCreateSchema.parse({
				label: 'Slot',
				startAt: `${day}T01:00:00Z`,
				endAt: `${day}T02:00:00Z`,
			}),
		);
		sql(`UPDATE blocks SET item_id = ?`, itemId);
		const seen = (hiddenAs: 'busy' | 'none') => {
			const viewer = newUser(`v${hiddenAs}`);
			keys.redeem(
				viewer.id,
				keys.create(owner.id, { types: ['Work', 'Blocks'], hiddenAs, expiry: '7d' }).code,
			);
			return getCalendar(viewer, day, '2026-11-11').blocks.map((b) => b.label);
		};
		expect(seen('busy')).toEqual(['Busy']);
		expect(seen('none')).toEqual(secret ? ['Busy'] : []);
	});
});

describe('a disabled account', () => {
	const NOW = Date.parse('2026-11-20T00:00:30Z');
	const status = () =>
		handle().sqlite.prepare(`SELECT status FROM reminders WHERE owner_id = ?`).pluck().all(other.id);

	it('gets no reminder and no digest while disabled; enabling brings both back', async () => {
		const i = items.create(
			other.id,
			items.itemCreateSchema.parse({ title: 'Quiz', date: '2026-11-20', time: '10:00' }),
		);
		rem.add(other.id, 'planner_item', i.id, { offset: '2h' }, Date.parse('2026-11-19T00:00:00Z'));
		usersRepo.setPrefs(other.id, { digestTime: '08:00' });
		usersRepo.disable(other.id);
		const to: string[] = [];
		const send = async (id: string) => (to.push(id), { sent: 1, failed: 0 });
		await tick(NOW);
		expect(await runDigests(NOW, send)).toBe(0);
		expect([to, status()]).toEqual([[], ['scheduled']]);

		usersRepo.setPasswordHash(other.id, 'x');
		expect(await runDigests(NOW, send)).toBe(1);
		expect(to).toEqual([other.id]);
		await tick(NOW);
		expect(status()).toEqual(['sent']);
	});

	it('takes no new share, answered like an unknown name; old shares stay', () => {
		const n = keep.create(owner.id, { title: 'a' });
		const p = pages.create(owner.id, { parentId: null, title: 'p' });
		shares.put('page', owner.id, p.id, { username: 'partner', permission: 'view' });
		usersRepo.disable(other.id);
		const answer = (username: string) => {
			try {
				shares.put('note', owner.id, n.id, { username, permission: 'view' });
				return 'shared';
			} catch (e) {
				return (e as Error).message;
			}
		};
		expect(answer('partner')).toBe(answer('nobody'));
		expect(answer('partner')).not.toBe('shared');
		expect(shares.list('page', owner.id, p.id)).toHaveLength(1);
		usersRepo.setPasswordHash(other.id, 'x');
		expect(answer('partner')).toBe('shared');
	});
});

describe('Keep', () => {
	it('an update that the server strips to nothing changes no revision and no date', async () => {
		const n = keep.create(owner.id, { title: 'n' });
		shares.put('note', owner.id, n.id, { username: 'partner', permission: 'edit' });
		handle()
			.sqlite.prepare(`UPDATE keep_notes SET updated_at = '2026-01-01T00:00:00Z' WHERE id = ?`)
			.run(n.id);
		const before = keep.get(owner.id, n.id);
		const res = await call(other, 'PATCH /api/keep/notes/[id]', {
			params: { id: n.id },
			body: { pinned: true, archived: true, color: null, revision: before.revision },
		});
		expect(res.status).toBe(200);
		expect(keep.get(owner.id, n.id)).toEqual(before);
	});

	it('bulk counts and journals only the notes that really change', async () => {
		const ids = [
			keep.create(owner.id, { title: 'a' }).id,
			keep.create(owner.id, { title: 'b', archived: true }).id,
		];
		const bulk = () => call(owner, 'POST /api/keep/notes/bulk', { body: { ids, archived: true } });
		expect((await bulk()).body.count).toBe(1);
		const n = entries(owner.id);
		expect((await bulk()).body).toEqual({ count: 0 });
		expect(entries(owner.id)).toBe(n);
	});
});

describe('what leaves a "Keep secret" item stays secret', () => {
	const day = '2026-11-10';
	const make = (title: string, over: Record<string, unknown> = {}) =>
		items.create(owner.id, items.itemCreateSchema.parse({ title, type: 'Work', ...over }));
	const block = (itemId: string) =>
		blocks.create(owner.id, blocks.blockCreateSchema.parse({ label: 'x', itemId, startAt: `${day}T01:00:00Z`, endAt: `${day}T02:00:00Z` })); // prettier-ignore
	const step = (secret = true) => {
		const parent = make('Party', { private: secret });
		return { parent, s: make('Buy ring', { parentId: parent.id }) };
	};
	const trash = (id: string) => items.softDelete(owner.id, id).batch;

	it.each([true, false])('a step restored without its item (secret: %s)', (secret) => {
		const { parent, s } = step(secret);
		const batch = trash(s.id);
		trash(parent.id);
		items.restore(owner.id, batch);
		expect(items.getOwn(owner.id, s.id)).toMatchObject({ parentId: null, private: secret });
	});
	it('a step that a restored block brings back', () => {
		const { parent, s } = step();
		const b = block(s.id);
		const batch = blocks.softDelete(owner.id, b.id).batch;
		trash(parent.id);
		items.restore(owner.id, batch);
		expect(items.getOwn(owner.id, s.id)).toMatchObject({ parentId: null, private: true });
	});
	it('a copy of a step', () => {
		expect(items.duplicateTo(owner.id, step().s.id, day).private).toBe(true);
		expect(items.duplicateTo(owner.id, step(false).s.id, day).private).toBe(false);
	});
	it('a block unlinked from a step', () => {
		const b = blocks.patch(owner.id, block(step().s.id).id, { itemId: null });
		expect(b.label).toBe('Block');
		expect(blocks.patch(owner.id, block(step(false).s.id).id, { itemId: null }).label).toBe('x');
	});
	it('a step moved to another item', () => {
		const open = make('Chores');
		const moved = items.patch(owner.id, step().s.id, { parentId: open.id });
		expect(moved).toMatchObject({ parentId: open.id, private: true });
		expect(items.isSecret(moved)).toBe(true);
		expect(items.patch(owner.id, step(false).s.id, { parentId: open.id }).private).toBe(false);
		// named in the same edit, or not moved: as asked
		expect(items.patch(owner.id, step().s.id, { parentId: open.id, private: false }).private).toBe(false);
		const { parent, s } = step();
		expect(items.patch(owner.id, s.id, { parentId: parent.id }).private).toBe(false);
	});
	it('a step made an item of its own', () => {
		expect(items.patch(owner.id, step().s.id, { parentId: null }).private).toBe(true);
		expect(items.patch(owner.id, step(false).s.id, { parentId: null }).private).toBe(false);
	});
});
