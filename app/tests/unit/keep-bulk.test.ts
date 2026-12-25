// POST /api/keep/notes/bulk: several notes archived or trashed in one request = one undo entry.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser, routes } from './undo-harness';
import * as keep from '../../src/lib/server/repo/keep';

const BULK = 'POST /api/keep/notes/bulk';
let user: App.SafeUser;
let other: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	other = newUser('partner');
	me = user.id;
	expect(routes.has(BULK), `${BULK} does not exist`).toBe(true);
});

const note = (owner = me, over: keep.NoteInput = {}) => keep.create(owner, { title: 'n', ...over }).id;
const bulk = (body: unknown) => call(user, BULK, { body });

describe('Keep bulk', () => {
	it('archives every note, unpins them, makes one entry, and one undo brings all back', async () => {
		const ids = [note(me, { pinned: true }), note(), note()];
		const before = dump();
		const n = entries(me);
		const r = await bulk({ ids, archived: true });
		expect(r.status).toBe(200);
		expect(r.body).toEqual({ count: 3, undo: { id: expect.any(String), label: expect.any(String) } });
		expect(entries(me) - n).toBe(1);
		expect(ids.map((id) => [keep.get(me, id).archived, keep.get(me, id).pinned])).toEqual(
			ids.map(() => [true, false]),
		);
		expect((await call(user, 'POST /api/undo', { body: { id: r.undo!.id } })).status).toBe(200);
		expect(dump()).toEqual(before);
	});

	it('takes a whole list of more than 200 in one entry', async () => {
		const ids = Array.from({ length: 201 }, () => note());
		const n = entries(me);
		expect((await bulk({ ids, archived: true })).status).toBe(200);
		expect(entries(me) - n).toBe(1);
	});

	it('moves notes to Trash and unpins them', async () => {
		const ids = [note(me, { pinned: true }), note()];
		expect((await bulk({ ids, trashed: true })).status).toBe(200);
		expect(ids.map((id) => [keep.get(me, id).trashed, keep.get(me, id).pinned])).toEqual(
			ids.map(() => [true, false]),
		);
	});

	it('restores notes that are in Trash', async () => {
		const ids = [note(), note()]; // create() ignores `trashed`
		for (const id of ids) keep.update(me, id, { trashed: true });
		const r = await bulk({ ids, trashed: false });
		expect([r.status, r.body.count]).toEqual([200, 2]);
		expect(ids.map((id) => keep.get(me, id).trashed)).toEqual([false, false]);
	});

	it.each([
		['an unknown id', () => 'kn_doesnotexist'],
		["someone else's note", () => note(other.id)],
	])('changes nothing and answers 404 with %s', async (_name, bad) => {
		const ids = [note(), bad(), note()];
		const before = dump();
		const n = entries(me);
		expect((await bulk({ ids, archived: true })).status).toBe(404);
		expect(dump()).toEqual(before);
		expect(entries(me)).toBe(n);
	});

	it.each([
		['no field', {}],
		['both fields', { archived: true, trashed: true }],
		['an extra field', { archived: true, color: null }],
		['no ids', { archived: true, ids: [] }],
		['1001 ids', { archived: true, ids: Array.from({ length: 1001 }, (_, i) => `kn_${i}`) }],
	])('refuses %s', async (_name, over) => {
		const r = await bulk({ ids: [note()], ...over });
		expect(r.status).toBe(400);
	});
});
