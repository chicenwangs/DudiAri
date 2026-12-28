// 4.3 Keep lists: restore target (#679), counts (#695), bulk with a note that is gone (#685).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import * as keep from '../../src/lib/server/repo/keep';

let user: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	me = user.id;
});
const note = (over: keep.NoteInput = {}) => keep.create(me, { title: 'n', ...over }).id;

describe('#679 restore from Trash', () => {
	it('a note archived before it was trashed goes to the active list, and Undo takes it back to Trash', async () => {
		const id = note();
		keep.update(me, id, { archived: true });
		keep.update(me, id, { trashed: true });
		const r = await call(user, 'POST /api/keep/notes/bulk', { body: { ids: [id], trashed: false } });
		expect(keep.list(me).map((n) => n.id)).toEqual([id]);
		await call(user, 'POST /api/undo', { body: { id: r.undo!.id } });
		expect(keep.get(me, id)).toMatchObject({ trashed: true, archived: true });
	});

	it('PATCH trashed:false with archived:true keeps it in Archive', () => {
		const id = note();
		keep.update(me, id, { trashed: true });
		expect(keep.update(me, id, { trashed: false, archived: true }).archived).toBe(true);
	});
});

it('#695 binder and label counts are what their lists show', () => {
	const b = keep.createBinder(me, 'B').id;
	const l = keep.createLabel(me, 'L').id;
	const id = note({ binders: [b], labels: [l] });
	note({ binders: [b], labels: [l] });
	keep.update(me, id, { archived: true });
	expect(keep.binders(me)[0]?.count).toBe(keep.list(me, { binder: b }).length);
	expect(keep.labels(me)[0]?.count).toBe(keep.list(me, { labels: [l] }).length);
});

describe('#685 bulk with a note that is gone', () => {
	it.each([
		['moved to Trash elsewhere', (id: string) => void keep.update(me, id, { trashed: true })],
		[
			'deleted for good elsewhere',
			(id: string) => {
				keep.update(me, id, { trashed: true });
				keep.destroy(me, id);
			},
		],
	])('one %s: nothing changes and the answer says so', async (_n, gone) => {
		const ids = [note(), note(), note()];
		gone(ids[1] as string);
		const before = dump();
		const n = entries(me);
		const r = await call(user, 'POST /api/keep/notes/bulk', { body: { ids, archived: true } });
		expect(r.status).toBe(404);
		expect(r.body.error).toEqual({
			code: 'gone',
			message: 'Nothing changed: 1 selected note is no longer here.',
		});
		expect(dump()).toEqual(before);
		expect(entries(me)).toBe(n);
	});
});
