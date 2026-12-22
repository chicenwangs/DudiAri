// Undo puts the right thing back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import * as reminders from '../../src/lib/server/reminders';
import * as attachments from '../../src/lib/server/attachments';

let user: App.SafeUser;
let other: App.SafeUser;
let me: string;
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-undo-'));
	freshDb({ UPLOAD_DIR: dir });
	user = newUser('jeremy');
	other = newUser('partner');
	me = user.id;
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

const sql = () => handle().sqlite;
const undo = (id?: string, who = user) => call(who, 'POST /api/undo', { body: id ? { id } : {} });
const on = (key: string, id: string, body?: unknown, who = user) => call(who, key, { params: { id }, body });
async function ok(p: ReturnType<typeof call>) {
	const r = await p;
	expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
	return r;
}
async function undone(entry: { id: string } | undefined, who = user) {
	expect(entry, 'the action made no undo entry').toBeDefined();
	await ok(undo(entry!.id, who));
}
/** refused with `status`, and not one row written */
async function refused(entry: { id: string } | undefined, who: App.SafeUser, status: number) {
	expect(entry, 'the action made no undo entry').toBeDefined();
	const before = dump();
	const r = await undo(entry!.id, who);
	expect(r.status, JSON.stringify(r.body)).toBe(status);
	expect(dump()).toEqual(before);
}
const sharePage = (id: string, permission: 'view' | 'edit' = 'edit') =>
	shares.put('page', me, id, { username: 'partner', permission });
const shareNote = (id: string, permission: 'view' | 'edit' = 'edit') =>
	shares.put('note', me, id, { username: 'partner', permission });
const revokeAll = () => sql().exec(`DELETE FROM page_shares; DELETE FROM keep_note_shares;`);
const patchPage = (id: string, body: Record<string, unknown>, who = user) =>
	ok(on('PATCH /api/pages/[id]', id, { revision: pages.get(me, id, false).revision, ...body }, who));
const page = (title = 'P', parentId: string | null = null) => pages.create(me, { parentId, title }).id;
const info = (id: string) => pages.get(me, id, false);
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const PNG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.alloc(64, 1),
]);
const upload = (owner: string) =>
	attachments.save(owner, new Blob([new Uint8Array(PNG)]).stream(), 'a.png', PNG.length);

describe('#662 reminder Done on a repeating item', () => {
	it('Undo leaves one open reminder per date', async () => {
		const item = (await ok(call(user, 'POST /api/items', { body: { title: 'Gym', date: '2031-01-15', time: '09:00', rrule: 'FREQ=DAILY' } }))).body.item.id as string; // prettier-ignore
		const rem = reminders.add(me, 'planner_item', item, { offset: '2h' });
		const open = () => reminders.list(me, 'planner_item', item).filter((r) => r.status === 'scheduled').map((r) => r.dueAt); // prettier-ignore
		const before = open();
		const r = await ok(on('POST /api/reminders/[id]', rem.id, { action: 'done' }));
		await undone(r.undo);
		expect(open()).toEqual(before);
	});
});

describe('#677 two page changes, two Undos', () => {
	it('icon, icon: both go back', async () => {
		const id = page();
		const a = await patchPage(id, { icon: '📚' });
		const b = await patchPage(id, { icon: '🔥' });
		await undone(b.undo);
		await undone(a.undo);
		expect(info(id).icon).toBeNull();
	});

	it('rename, icon: both go back', async () => {
		const id = page('One');
		const a = await patchPage(id, { title: 'Two' });
		const b = await patchPage(id, { icon: '🔥' });
		await undone(b.undo);
		await undone(a.undo);
		expect([info(id).title, info(id).icon]).toEqual(['One', null]);
	});

	it('icon, rename: both go back', async () => {
		const id = page('One');
		const a = await patchPage(id, { icon: '📚' });
		const b = await patchPage(id, { title: 'Two' });
		await undone(b.undo);
		await undone(a.undo);
		expect([info(id).title, info(id).icon]).toEqual(['One', null]);
	});

	it('New page, icon: two Undos remove the page', async () => {
		const made = await ok(call(user, 'POST /api/pages', { body: { title: 'N', parentId: null } }));
		const id = made.body.page.id as string;
		const a = await patchPage(id, { icon: '📚' });
		await undone(a.undo);
		await undone(made.undo);
		expect(pages.tree(me).map((p) => p.id)).not.toContain(id);
	});

	it('text written between the two changes still refuses the older one', async () => {
		const id = page();
		const a = await patchPage(id, { icon: '📚' });
		await patchPage(id, { doc: { type: 'doc', content: [para('typed')] } });
		const b = await patchPage(id, { icon: '🔥' });
		await undone(b.undo);
		await refused(a.undo, user, 409);
	});

	it('text written after a New page still refuses removing it', async () => {
		const made = await ok(call(user, 'POST /api/pages', { body: { title: 'N', parentId: null } }));
		const id = made.body.page.id as string;
		const a = await patchPage(id, { icon: '📚' });
		await undone(a.undo);
		await patchPage(id, { doc: { type: 'doc', content: [para('typed')] } });
		await refused(made.undo, user, 409);
	});
});

describe('hardening #718', () => {
	const cover = (id: string, att: string, who = user) => patchPage(id, { coverAttachmentId: att }, who);
	async function setup() {
		const id = page();
		const x = (await upload(me)).id;
		await cover(id, x);
		sharePage(id);
		return { id, x };
	}

	it('own upload as cover, then Undo', async () => {
		const { id, x } = await setup();
		const r = await cover(id, (await upload(other.id)).id, other);
		await undone(r.undo, other);
		expect(info(id).coverAttachmentId).toBe(x);
		expect(attachments.refId('page_cover', id)).toBeTruthy();
	});

	it('a picture block as cover, then Undo', async () => {
		const { id, x } = await setup();
		const y = (await upload(me)).id;
		await patchPage(id, { doc: { type: 'doc', content: [{ type: 'image', attrs: { src: `/api/attachments/${y}`, alt: 'a' } }] } }); // prettier-ignore
		const r = await cover(id, y, other);
		await undone(r.undo, other);
		expect(info(id).coverAttachmentId).toBe(x);
	});

	it.each([
		['view', 403],
		['none', 404],
	] as const)('access now %s: refused', async (now, status) => {
		const { id } = await setup();
		const r = await cover(id, (await upload(other.id)).id, other);
		if (now === 'view') sharePage(id, 'view');
		else revokeAll();
		await refused(r.undo, other, status);
	});

	it('a newer cover by the owner is kept', async () => {
		const { id } = await setup();
		const r = await cover(id, (await upload(other.id)).id, other);
		await cover(id, (await upload(me)).id);
		await refused(r.undo, other, 409);
	});
});

describe('hardening #747 #749', () => {
	function table(withPage: boolean) {
		const { id, pageId } = dbs.create(me, { pageId: null, title: 'W' });
		const name = dbs.get(me, id).props[0]!.id;
		const rec = dbs.addRecord(me, id, { [name]: 'Bench' }).id;
		const rp = withPage ? dbs.recordPage(me, rec) : null;
		const sub = rp ? page('sub', rp) : null;
		sharePage(pageId);
		return { id, pageId, rec, rp, sub };
	}
	const del = (rec: string) => ok(on('DELETE /api/database-records/[id]', rec, undefined, other));

	it.each([true, false])('a deleted row comes back (with page: %s)', async (withPage) => {
		const t = table(withPage);
		const before = dump();
		const r = await del(t.rec);
		await undone(r.undo, other);
		expect(dump()).toEqual(before);
	});

	it.each([
		['view', 403],
		['none', 404],
	] as const)('access now %s: refused', async (now, status) => {
		const t = table(true);
		const r = await del(t.rec);
		if (now === 'view') sharePage(t.pageId, 'view');
		else revokeAll();
		await refused(r.undo, other, status);
	});

	it('the whole database trashed since: refused', async () => {
		const t = table(true);
		const r = await del(t.rec);
		pages.trash(me, t.pageId);
		await refused(r.undo, other, 404);
	});
});

describe('hardening #798', () => {
	const task = (checked: boolean) => ({ type: 'doc' as const, content: [{ type: 'taskList', content: [{ type: 'taskItem', attrs: { id: 'todo0001', checked }, content: [para('Buy milk')] }] }] }); // prettier-ignore
	function setup() {
		const id = page();
		pages.update(me, id, { doc: task(false) });
		reminders.add(me, 'page_todo', `${id}:todo0001`, { at: '2031-01-15T01:00:00Z' });
		sharePage(id);
		const open = () => reminders.list(me, 'page_todo', `${id}:todo0001`).filter((r) => r.status === 'scheduled').length; // prettier-ignore
		const mine = () => sql().prepare(`SELECT id, label FROM undo_actions WHERE user_id = ? AND undone_at IS NULL ORDER BY rowid DESC`).all(me) as { id: string; label: string }[]; // prettier-ignore
		return { id, open, mine };
	}

	it.each([{}, { icon: '📚' }])('the entry is the owner’s (extra %o)', async (extra) => {
		const t = setup();
		const r = await patchPage(t.id, { doc: task(true), ...extra }, other);
		expect(t.open()).toBe(0);
		const entry = t.mine()[0];
		expect(entry?.label).toBe('Reminder cancelled');
		expect(r.undo?.id).not.toBe(entry!.id);
		expect((await undo(entry!.id, other)).status).toBe(404);
		await undone(entry);
		expect(t.open()).toBe(1);
		await patchPage(t.id, { doc: task(true) }, other);
		expect(t.open()).toBe(1);
	});

	it('the owner’s own tick is unchanged', async () => {
		const t = setup();
		const r = await patchPage(t.id, { doc: task(true) });
		await undone(r.undo);
		expect(t.open()).toBe(1);
	});
});

describe('#735 an action that changed nothing', () => {
	it('a second Move all to today makes no entry', async () => {
		await ok(call(user, 'POST /api/items', { body: { title: 'Old', date: '2020-01-01' } }));
		const a = await ok(call(user, 'POST /api/items/move-all'));
		const n = entries(me);
		const b = await ok(call(user, 'POST /api/items/move-all'));
		expect([b.body.moved, b.undo, entries(me)]).toEqual([0, undefined, n]);
		await undone(a.undo);
	});
});

describe('#754 rename of a record’s page', () => {
	it('Undo takes the row title along, and the older rename too', async () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const name = dbs.get(me, id).props[0]!.id;
		const rec = dbs.addRecord(me, id, { [name]: 'cell' }).id;
		const rp = dbs.recordPage(me, rec);
		const both = () => [info(rp).title, dbs.getRecord(me, rec).row.values[name]];
		const a = await patchPage(rp, { title: 'page A' });
		const b = await patchPage(rp, { title: 'page B' });
		await undone(b.undo);
		expect(both()).toEqual(['page A', 'page A']);
		await undone(a.undo);
		expect(both()).toEqual(['cell', 'cell']);
	});
});

describe('#757 one date of a series moved', () => {
	it('the reply’s undo id puts the date back and leaves no copy', async () => {
		const item = (await ok(call(user, 'POST /api/items', { body: { title: 'Rep', date: '2031-01-15', rrule: 'FREQ=DAILY' } }))).body.item.id as string; // prettier-ignore
		const before = dump();
		const r = await ok(on('PATCH /api/items/[id]', `${item}@2031-01-17`, { date: '2031-01-18' }));
		await undone(r.undo);
		expect(dump()).toEqual(before);
	});
});

describe('#845 Undo of a move after the old parent went away', () => {
	async function moved() {
		const parent = page('Parent');
		const child = page('Child', parent);
		const r = await ok(on('POST /api/pages/[id]/move', child, { parentId: null }));
		return { parent, child, r };
	}
	const parentOf = (id: string) => pages.tree(me).find((p) => p.id === id)?.parentId;

	it.each([
		['trashed', (id: string) => void pages.trash(me, id)],
		['archived', (id: string) => void pages.archive(me, id)],
		['gone for good', (id: string) => (pages.trash(me, id), pages.purgeTrash(Date.now() + 40 * 86_400_000))],
	])('parent %s: the page stays at the top level', async (_, away) => {
		const t = await moved();
		away(t.parent);
		await undone(t.r.undo);
		expect(parentOf(t.child)).toBeNull();
	});

	it('parent still there: back under it', async () => {
		const t = await moved();
		await undone(t.r.undo);
		expect(parentOf(t.child)).toBe(t.parent);
	});
});

describe('Undo of a page change out of order, or of many pages', () => {
	it('never puts two pages inside each other', async () => {
		const a = page('A');
		const b = page('B', a);
		const first = await ok(on('POST /api/pages/[id]/move', b, { parentId: null }));
		await ok(on('POST /api/pages/[id]/move', a, { parentId: b }));
		await undone(first.undo);
		const parents = Object.fromEntries(pages.tree(me).map((p) => [p.id, p.parentId]));
		expect(parents).toEqual({ [a]: b, [b]: null });
	});

	it.each([
		['icon, archive, rename', ['icon', 'archive', 'rename']],
		['icon, archive, restore, rename', ['icon', 'archive', 'restore', 'rename']],
		['rename, archive, restore, icon, rename', ['rename', 'archive', 'restore', 'icon', 'rename']],
	])('%s: every step back in turn, down to the start', async (_, steps) => {
		const id = page('P');
		const row = () => {
			const r = sql()
				.prepare('SELECT title, icon, archived_at, parent_page_id FROM pages WHERE id = ?')
				.get(id);
			return JSON.stringify(r);
		};
		const states: string[] = [];
		vi.useFakeTimers({ toFake: ['Date'] });
		for (const [i, step] of steps.entries()) {
			states.push(row());
			vi.setSystemTime(Date.now() + 2000); // stored times have whole seconds
			if (step === 'icon') await patchPage(id, { icon: '🌱' });
			else if (step === 'rename') await patchPage(id, { title: `P${i}` });
			else await ok(on(`POST /api/pages/[id]/${step}`, id));
		}
		for (const want of states.reverse()) {
			vi.setSystemTime(Date.now() + 2000);
			await ok(undo());
			expect(row()).toBe(want);
		}
	});

	it('never leaves a shown page under one that is archived again', async () => {
		const a = page('A');
		await ok(on('POST /api/pages/[id]/archive', a));
		const back = await ok(on('POST /api/pages/[id]/restore', a));
		const y = page('Y');
		await ok(on('POST /api/pages/[id]/move', y, { parentId: a }));
		await undone(back.undo);
		expect(pages.tree(me).find((p) => p.id === y)?.parentId).toBeNull();
	});

	it('goes through the journal once, not once per page', async () => {
		const root = page('Root');
		for (let i = 0; i < 40; i++) page(`Sub ${i}`, root);
		await ok(on('POST /api/pages/[id]/archive', root));
		const back = await ok(on('POST /api/pages/[id]/restore', root));
		const db = sql();
		const real = db.prepare.bind(db);
		let reads = 0;
		db.prepare = ((q: string) => (
			/^SELECT[^]*FROM undo_actions/.test(q) && reads++,
			real(q)
		)) as typeof db.prepare;
		try {
			await undone(back.undo);
		} finally {
			db.prepare = real;
		}
		expect(reads).toBeLessThan(6);
	});
});

describe('shared note: my own save has an Undo entry', () => {
	const NOTE = 'PATCH /api/keep/notes/[id]';
	const read = (id: string) => keep.get(me, id);
	const save = (id: string, body: keep.NoteInput, who = other) => ok(on(NOTE, id, body, who));
	function setup() {
		const label = keep.createLabel(me, 'mine').id;
		const id = keep.create(me, { type: 'checklist', title: 'L', labels: [label], color: '#F3A2BD', pinned: true, items: [{ text: 'a', checked: false, parentId: null }] }).id; // prettier-ignore
		shareNote(id);
		const tick = (who = other) => save(id, { items: read(id).items.map((i) => ({ ...i, checked: true })), revision: read(id).revision }, who); // prettier-ignore
		return { id, label, tick };
	}
	const text = (id: string) => [read(id).title, read(id).items.map((i) => [i.text, i.checked])];
	const owners = (id: string) => [read(id).labels, read(id).color, read(id).pinned];

	it('Undo brings my change back and leaves the owner’s labels, colour and pin', async () => {
		const t = setup();
		const [was, theirs] = [text(t.id), owners(t.id)];
		const r = await t.tick();
		const rows = JSON.parse((sql().prepare(`SELECT rows FROM undo_actions WHERE id = ?`).get(r.undo!.id) as { rows: string }).rows) as { t: string }[]; // prettier-ignore
		expect(new Set(rows.map((x) => x.t))).toEqual(new Set(['keep_notes', 'keep_checklist_items']));
		expect((await undo(r.undo!.id)).status).toBe(404);
		await undone(r.undo, other);
		expect([text(t.id), owners(t.id)]).toEqual([was, theirs]);
	});

	it('a title save and a tick undo one after the other', async () => {
		const t = setup();
		const was = text(t.id);
		await save(t.id, { title: 'new' });
		await t.tick();
		await ok(undo(undefined, other));
		expect(text(t.id)).toEqual(was);
	});

	it.each([
		['text', { title: 'owner’s' }],
		['colour', { color: null }],
		['pin', { pinned: false }],
	] as [string, keep.NoteInput][])('the owner changed the %s since: refused', async (_, change) => {
		const t = setup();
		const r = await t.tick();
		await save(t.id, change, user);
		await refused(r.undo, other, 409);
	});

	it.each([
		['view', 403],
		['none', 404],
	] as const)('access now %s: refused', async (now, status) => {
		const t = setup();
		const r = await t.tick();
		if (now === 'view') shareNote(t.id, 'view');
		else revokeAll();
		await refused(r.undo, other, status);
	});

	it('the owner trashed it since: refused', async () => {
		const t = setup();
		const r = await t.tick();
		await save(t.id, { trashed: true }, user);
		await refused(r.undo, other, 404);
	});
});
