// Every note save by its owner is in the undo list (saves within 2 minutes are one entry), and the fixes around it:
// reminders of a to-do that comes back, reminder Done / postpone rows, pictures the list still needs.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import * as items from '../../src/lib/server/repo/items';
import * as shares from '../../src/lib/server/repo/shares';
import * as reminders from '../../src/lib/server/reminders';
import * as attachments from '../../src/lib/server/attachments';

let user: App.SafeUser;
let other: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	other = newUser('partner');
	me = user.id;
});

const sql = () => handle().sqlite;
const NOTE = 'PATCH /api/keep/notes/[id]';
/** what the note editor sends on every save */
const editor = (id: string, over: keep.NoteInput = {}) => {
	const n = keep.get(me, id);
	return {
		type: n.type,
		title: n.title,
		body: n.body,
		color: n.color,
		pinned: n.pinned,
		items: n.items,
		labels: n.labels,
		binders: n.binders,
		images: n.images.map((i) => i.id),
		revision: n.revision,
		...over,
	};
};
const save = async (id: string, over: keep.NoteInput, as = user, body?: unknown) => {
	const r = await call(as, NOTE, { params: { id }, body: body ?? editor(id, over) });
	expect(r.status, JSON.stringify(r.body)).toBe(200);
	return r;
};
const undo = (id?: string) => call(user, 'POST /api/undo', { body: id ? { id } : {} });
const undoOk = async () => expect((await undo()).status).toBe(200);
const add = async (body: Record<string, unknown>) =>
	(await call(user, 'POST /api/keep/notes', { body })).body.note.id as string;
/** the newest entries look 3 minutes old */
const age = () => sql().prepare(`UPDATE undo_actions SET created_at = ?`).run(new Date(Date.now() - 180_000).toISOString().slice(0, 19) + 'Z'); // prettier-ignore
const content = (id: string) => {
	return { ...keep.get(me, id), revision: 0, updatedAt: '' };
};
const picture = () => {
	const id = `att_${'a'.repeat(16)}`;
	sql()
		.prepare(`INSERT INTO attachments (id, owner_id, original_name, mime_type, byte_size, storage_key, status, created_at) VALUES (?, ?, 'a.png', 'image/png', 1, ?, 'ready', '2020-01-01T00:00:00Z')`)
		.run(id, me, id); // prettier-ignore
	return id;
};
const line = (text: string, checked = false, id?: string, parentId: string | null = null) => ({ ...(id && { id }), text, checked, parentId }); // prettier-ignore

describe('note saves', () => {
	it('a text save makes one entry; Undo brings the text back with a new revision', async () => {
		const id = keep.create(me, { title: 'Shop', body: 'milk' }).id;
		const before = content(id);
		const r = await save(id, { body: 'milk and eggs' });
		expect(entries(me), 'entries after a text save').toBe(1);
		expect(r.undo?.label).toBe('Edit "Shop"');
		const rev = keep.get(me, id).revision;
		await undoOk();
		expect(content(id)).toEqual(before);
		expect(keep.get(me, id).revision).toBeGreaterThan(rev);
		expect(keep.list(me, { q: 'eggs' })).toEqual([]);
		expect(sql().prepare(`SELECT count(*) AS n FROM content_search WHERE content_search MATCH 'eggs'`).get()).toEqual({ n: 0 }); // prettier-ignore
	});

	it('a tick in a checklist can be undone, rows and order exactly', async () => {
		const id = keep.create(me, { type: 'checklist', title: 'L', items: [line('a', false, 'x'), line('b', false, undefined, 'x')] }).id; // prettier-ignore
		const before = dump();
		await save(id, { items: keep.get(me, id).items.map((i) => ({ ...i, checked: true })) });
		expect(entries(me), 'entries after a tick').toBe(1);
		await undoOk();
		expect(dump()).toEqual(before);
	});

	it.each([
		['text to checklist', { type: 'checklist' as const, body: '', items: [line('one'), line('two', true)] }],
		['adding a picture', { images: ['PIC'] }],
		['colour', { color: keep.NOTE_COLORS[0] }],
	])('%s can be undone', async (_name, over) => {
		const pic = picture();
		const id = keep.create(me, { title: 'N', body: 'one\n[x] two' }).id;
		const before = dump();
		await save(id, 'images' in over ? { images: [pic] } : over);
		expect(entries(me), 'entries').toBe(1);
		await undoOk();
		expect(dump()).toEqual(before);
	});

	it('removing a picture can be undone, also after the hourly file clean-up', async () => {
		const pic = picture();
		const id = keep.create(me, { title: 'N', images: [pic] }).id;
		const before = dump();
		await save(id, { images: [] });
		attachments.gc();
		await undoOk();
		expect(dump()).toEqual(before);
	});

	it('saves within 2 minutes are one entry, with every row of both', async () => {
		const id = keep.create(me, { type: 'checklist', title: 'L', items: [line('a')] }).id;
		const before = dump();
		await save(id, { items: [...keep.get(me, id).items, line('b')] });
		await save(id, { items: [...keep.get(me, id).items, line('c')] });
		await save(id, { items: keep.get(me, id).items.slice(1) });
		expect(entries(me), 'entries').toBe(1);
		await undoOk();
		expect(dump()).toEqual(before);
	});

	it('a save more than 2 minutes later is its own entry', async () => {
		const id = keep.create(me, { title: 'N', body: '1' }).id;
		await save(id, { body: '2' });
		age();
		await save(id, { body: '3' });
		expect(entries(me), 'entries').toBe(2);
		await undoOk();
		expect(keep.get(me, id).body).toBe('2');
		await undoOk();
		expect(keep.get(me, id).body).toBe('1');
	});

	it('a save that changes nothing makes no entry and leaves the older Undo working', async () => {
		const pic = picture();
		const id = await add({ title: 'N', body: '1', images: [pic] });
		await save(id, {});
		expect(entries(me), 'entries').toBe(1);
		await undoOk();
		expect(() => keep.get(me, id)).toThrow();
	});

	it('typing and then typing it back leaves nothing to undo but the note itself', async () => {
		const id = await add({ title: 'N', body: '1' });
		await save(id, { body: '12' });
		await save(id, { body: '1' });
		expect(entries(me), 'entries').toBe(2);
		await undoOk();
		expect(() => keep.get(me, id)).toThrow();
	});

	it('Undo of the text, then Undo of "Add note": never an older planner item', async () => {
		const made = await call(user, 'POST /api/items', { body: { title: 'Quiz', date: '2030-01-15' } });
		const id = await add({ title: 'N' });
		await save(id, { body: 'hello' });
		await undoOk();
		expect(keep.get(me, id).body).toBe('');
		await undoOk();
		expect(() => keep.get(me, id)).toThrow();
		expect(items.mustOwn(me, made.body.item.id).title).toBe('Quiz');
	});

	it('Move, then Undo of the move, then Undo of the text', async () => {
		const low = keep.create(me, { title: 'low', body: '1' }).id;
		const high = keep.create(me, { title: 'high' }).id;
		await save(low, { body: '2' });
		await call(user, 'POST /api/keep/notes/[id]/move', { params: { id: low }, body: { before: high } });
		await undoOk();
		await undoOk();
		expect(keep.get(me, low).body).toBe('1');
	});

	it('someone it is shared with edits in between: the Undo refuses and no text is lost', async () => {
		const id = keep.create(me, { title: 'N', body: 'mine' }).id;
		shares.put('note', me, id, shares.shareSchema.parse({ username: 'partner', permission: 'edit' }));
		await save(id, { body: 'mine 2' });
		await save(id, {}, other, { body: 'mine 2 and theirs' });
		const r = await undo();
		expect([r.status, r.body.error?.code]).toEqual([409, 'cant_undo']);
		expect(keep.get(me, id).body).toBe('mine 2 and theirs');
	});

	it('an owner save after their edit does not join the entry from before it', async () => {
		const id = keep.create(me, { title: 'N', body: 'mine' }).id;
		shares.put('note', me, id, shares.shareSchema.parse({ username: 'partner', permission: 'edit' }));
		await save(id, { body: 'mine 2' });
		await save(id, {}, other, { body: 'theirs' });
		await save(id, { body: 'theirs and mine' });
		expect(entries(me), 'entries').toBe(2);
		await undoOk();
		expect(keep.get(me, id).body).toBe('theirs');
	});

	it('a replayed create with newer text is a save; with the same text it is nothing', async () => {
		const p = { id: 'kn_replay0001', type: 'text' as const, title: 'N', body: '1' };
		await add(p);
		await add(p);
		expect(entries(me), 'entries').toBe(1);
		await add({ ...p, body: '2' });
		expect(entries(me), 'entries').toBe(2);
		await undoOk();
		expect(keep.get(me, p.id).body).toBe('1');
	});

	it('a save with x-undo-retire makes no entry', async () => {
		const id = keep.create(me, { title: 'N', body: '1' }).id;
		await call(user, NOTE, { params: { id }, body: { body: '2' }, headers: { 'x-undo-retire': 'und_none' } });
		expect(entries(me)).toBe(0);
	});
});

const todo = (checked: boolean) => ({
	type: 'taskItem',
	attrs: { checked, id: 'abcd1234' },
	content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Buy milk' }] }],
});
const list = (checked = false) => ({
	type: 'doc' as const,
	content: [{ type: 'taskList', content: [todo(checked)] }],
});
const empty = { type: 'doc' as const, content: [{ type: 'paragraph', attrs: { id: 'p0000001' } }] };
const AT = '2030-01-10T01:00:00Z';
const status = (id: string) => (sql().prepare(`SELECT status FROM reminders WHERE id = ?`).get(id) as { status: string }).status; // prettier-ignore

describe('reminders', () => {
	const setup = () => {
		const page = pages.create(me, { parentId: null, title: 'P' }).id;
		pages.update(me, page, { doc: list() });
		const rem = reminders.add(me, 'page_todo', `${page}:abcd1234`, { at: AT }).id;
		return { page, rem };
	};

	it('a to-do that comes back unticked has its reminder again', () => {
		const { page, rem } = setup();
		pages.update(me, page, { doc: empty });
		expect(status(rem)).toBe('cancelled');
		pages.update(me, page, { doc: list() });
		expect(status(rem)).toBe('scheduled');
	});

	it('not when it comes back ticked, or its time has passed', () => {
		const { page, rem } = setup();
		pages.update(me, page, { doc: empty });
		pages.update(me, page, { doc: list(true) });
		expect(status(rem)).toBe('cancelled');
		pages.update(me, page, { doc: empty });
		sql().prepare(`UPDATE reminders SET due_at = '2020-01-01T00:00:00Z' WHERE id = ?`).run(rem);
		pages.update(me, page, { doc: list() });
		expect(status(rem)).toBe('cancelled');
	});

	const rows = () => sql().prepare(`SELECT id, status, due_at FROM reminders ORDER BY id`).all();

	it('Done on a from-completion series, then Undo, leaves the reminders as they were', async () => {
		const i = items.create(me, items.itemCreateSchema.parse({ title: 'Water', date: '2030-01-15', time: '10:00', rrule: 'FREQ=WEEKLY' })); // prettier-ignore
		items.patch(me, i.id, { repeatFromCompletion: true });
		const rem = reminders.add(me, 'planner_item', i.id, { offset: '1d' }).id;
		sql()
			.prepare(`UPDATE reminders SET status = 'sent', sent_at = '2030-01-14T02:00:00Z' WHERE id = ?`)
			.run(rem);
		const before = rows();
		await call(user, 'POST /api/reminders/[id]', { params: { id: rem }, body: { action: 'done' } });
		expect(rows().length).toBeGreaterThan(before.length);
		await undoOk();
		expect(rows()).toEqual(before);
	});

	it('Undo of a postpone works after another reminder of the item fired', async () => {
		const i = items.create(me, items.itemCreateSchema.parse({ title: 'Quiz', date: '2030-01-15', time: '10:00' })); // prettier-ignore
		const a = reminders.add(me, 'planner_item', i.id, { offset: '1d' }).id;
		const b = reminders.add(me, 'planner_item', i.id, { offset: '2d' }).id;
		await call(user, 'POST /api/reminders/[id]', { params: { id: a }, body: { action: 'snooze10' } });
		sql().prepare(`UPDATE reminders SET status = 'sent' WHERE id = ?`).run(b);
		await undoOk();
		expect(status(b)).toBe('sent');
	});
});

it('the Trash form action hands back its Undo', async () => {
	const i = items.create(me, items.itemCreateSchema.parse({ title: 'x' }));
	const { batch } = items.softDelete(me, i.id);
	const r = await call(user, 'ACTION /trash?restore', { form: { batch } });
	expect(r.body.undo).toEqual({ id: expect.any(String), label: 'Restore from Trash' });
});
