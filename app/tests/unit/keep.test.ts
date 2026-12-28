// FEATURES §5 tests KEEP-001..016 (server side; UI in e2e).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as keep from '../../src/lib/server/repo/keep';
import { readable, save } from '../../src/lib/server/attachments';

let me: string;
let other: string;
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-keep-'));
	freshDb({ UPLOAD_DIR: dir });
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const note = (p: keep.NoteInput = {}) => keep.create(me, { body: 'b', ...p });
const ids = (l: keep.NoteDTO[]) => l.map((n) => n.id);

describe('Keep', () => {
	it('KEEP-001/002/003: title+body, body only, edit persists; empty refused', () => {
		const a = note({ title: 'Ideas', body: 'one' });
		expect(keep.get(me, a.id)).toMatchObject({ title: 'Ideas', body: 'one' });
		expect(note({ body: 'only body' }).title).toBe('');
		keep.update(me, a.id, { body: 'two' });
		expect(keep.get(me, a.id).body).toBe('two');
		expect(() => keep.create(me, { title: ' ', body: '' })).toThrow(/Empty/);
	});

	it('#304: an offline edit older than the server copy is refused (409), not silently dropped', () => {
		const a = note({ body: 'ORIGINAL' });
		keep.update(me, a.id, { body: 'ONLINE-C' });
		expect(() => keep.update(me, a.id, { body: 'OFFLINE-B', editedAt: '2000-01-01T00:00:00Z' })).toThrow(
			/changed somewhere else/,
		);
		expect(keep.get(me, a.id).body).toBe('ONLINE-C');
	});

	it('#308 #309: a repeated create with the same client id returns the same note', () => {
		const id = 'kn_abcdefgh12345678';
		const a = keep.create(me, { id, body: 'once' });
		const b = keep.create(me, { id, body: 'once' });
		expect(a.id).toBe(id);
		expect(b.id).toBe(id);
		expect(keep.list(me, { scope: 'active' })).toHaveLength(1);
		const c = keep.create(other, { id, body: 'theirs' }); // another user's id is never reused or exposed
		expect(c.id).not.toBe(id);
	});

	it('stale revision -> 409, text not overwritten', () => {
		const a = note();
		keep.update(me, a.id, { body: 'newer' });
		expect(() => keep.update(me, a.id, { body: 'old tab', revision: a.revision })).toThrow(
			/changed somewhere else/,
		);
		expect(keep.get(me, a.id).body).toBe('newer');
	});

	it('KEEP-005/006: checklist checks one item only, nested child persists, depth capped at 4', () => {
		const n = keep.create(me, {
			type: 'checklist',
			items: [
				{ id: 't1', text: 'trip', checked: false, parentId: null },
				{ id: 't2', text: 'pack', checked: true, parentId: 't1' },
				{ id: 't3', text: 'socks', checked: false, parentId: 't2' },
			],
		});
		expect(n.items.map((i) => i.checked)).toEqual([false, true, false]);
		expect(n.items[2]?.parentId).toBe(n.items[1]?.id);
		const deep = [1, 2, 3, 4, 5].map((i) => ({
			id: `d${i}`,
			text: `${i}`,
			checked: false,
			parentId: i > 1 ? `d${i - 1}` : null,
		}));
		expect(() => keep.create(me, { type: 'checklist', items: deep })).toThrow(/4 levels/);
	});

	it('KEEP-007/008/009: 2 labels + 2 binders in both filters; deleting a binder or label keeps notes', () => {
		const [l1, l2] = [keep.createLabel(me, 'home'), keep.createLabel(me, 'urgent')];
		const [b1, b2] = [keep.createBinder(me, 'Trip'), keep.createBinder(me, 'House')];
		const n = note({ labels: [l1.id, l2.id], binders: [b1.id, b2.id] });
		note();
		expect(ids(keep.list(me, { labels: [l1.id, l2.id] }))).toEqual([n.id]);
		expect(ids(keep.list(me, { binder: b1.id }))).toEqual([n.id]);
		expect(ids(keep.list(me, { binder: b2.id }))).toEqual([n.id]);
		keep.deleteBinder(me, b1.id);
		keep.deleteLabel(me, l1.id);
		expect(keep.get(me, n.id)).toMatchObject({ binders: [b2.id], labels: [l2.id] });
		expect(() => keep.createLabel(me, 'URGENT')).toThrow(/already have/);
	});

	it('KEEP-010/011/012: pin then archive -> not pinned; archive/restore; trash/restore', () => {
		const n = note({ pinned: true });
		keep.update(me, n.id, { archived: true });
		expect(keep.get(me, n.id).pinned).toBe(false);
		expect(ids(keep.list(me))).not.toContain(n.id);
		expect(ids(keep.list(me, { scope: 'archive' }))).toEqual([n.id]);
		keep.update(me, n.id, { archived: false });
		keep.update(me, n.id, { trashed: true });
		expect(ids(keep.list(me, { scope: 'trash' }))).toEqual([n.id]);
		keep.update(me, n.id, { trashed: false });
		expect(ids(keep.list(me))).toEqual([n.id]);
	});

	it('C1 restore (repo): get() reads a trashed note; update({trashed:false}) brings it back', () => {
		const n = note({ title: 'restore me' });
		keep.update(me, n.id, { trashed: true });
		// the #244 route reads the owner's trashed row before clearing deleted_at
		expect(keep.get(me, n.id)).toMatchObject({ trashed: true });
		expect(ids(keep.list(me, { scope: 'trash' }))).toContain(n.id);
		expect(ids(keep.list(me))).not.toContain(n.id);
		expect(() => keep.get(other, n.id)).toThrow(/Not found/); // owner-only, as every Keep write
		expect(keep.update(me, n.id, { trashed: false })).toMatchObject({ trashed: false });
		expect(ids(keep.list(me))).toContain(n.id);
		expect(ids(keep.list(me, { scope: 'trash' }))).not.toContain(n.id);
	});

	it('KEEP-013: permanent delete only from Trash; 30-day purge', () => {
		const n = note();
		expect(() => keep.destroy(me, n.id)).toThrow(/Trash first/);
		keep.update(me, n.id, { trashed: true });
		keep.destroy(me, n.id);
		expect(() => keep.get(me, n.id)).toThrow(/Not found/);
		const old = note();
		keep.update(me, old.id, { trashed: true });
		keep.purgeTrash(Date.now() + 31 * 86_400_000);
		expect(() => keep.get(me, old.id)).toThrow(/Not found/);
	});

	it('purgeTrash rolls back FTS and attachment refs if DELETE fails (C8 #6)', async () => {
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
		const a = await save(me, new Blob([new Uint8Array(png)]).stream(), 'pic.png', png.length);
		const n = note({ title: 'keeppurge', body: 'unique', images: [a.id] });
		keep.update(me, n.id, { trashed: true });
		const sqlite = handle().sqlite;
		// Re-insert FTS row so we can verify purgeTrash's unindex rolls back on DELETE failure.
		sqlite
			.prepare(
				`INSERT INTO content_search (owner_id, kind, ref_id, archived, title, body) VALUES (?, 'note', ?, 0, 'keeppurge', 'unique')`,
			)
			.run(me, n.id);
		sqlite.exec(
			`CREATE TRIGGER fail_keep_del BEFORE DELETE ON keep_notes BEGIN SELECT RAISE(ABORT, 'boom'); END`,
		);
		expect(() => keep.purgeTrash(Date.now() + 31 * 86_400_000)).toThrow(/boom/);
		expect(
			sqlite.prepare(`SELECT 1 FROM content_search WHERE kind = 'note' AND ref_id = ?`).get(n.id),
		).toBeTruthy();
		expect(
			sqlite
				.prepare(`SELECT 1 FROM attachment_refs WHERE source_type = 'keep_note' AND source_id = ?`)
				.get(n.id),
		).toBeTruthy();
		expect(sqlite.prepare(`SELECT 1 FROM keep_notes WHERE id = ?`).get(n.id)).toBeTruthy();
		sqlite.exec(`DROP TRIGGER fail_keep_del`);
	});

	it('KEEP-014: search finds checklist text, % is literal', () => {
		const n = keep.create(me, {
			type: 'checklist',
			items: [{ text: 'buy rambutan', checked: false, parentId: null }],
		});
		note({ body: '100% done' });
		expect(ids(keep.list(me, { q: 'RAMBUTAN' }))).toEqual([n.id]);
		expect(keep.list(me, { q: '%' })).toHaveLength(1);
	});

	it('KEEP-016: image uploads, attaches, reopens; file outlives the note while referenced elsewhere', async () => {
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
		const a = await save(me, new Blob([new Uint8Array(png)]).stream(), 'pic.png', png.length);
		const n = note({ images: [a.id] });
		expect(keep.get(me, n.id).images.map((i) => i.id)).toEqual([a.id]);
		const copy = keep.duplicate(me, n.id);
		keep.update(me, n.id, { trashed: true });
		keep.destroy(me, n.id);
		expect(keep.get(me, copy.id).images).toHaveLength(1);
		expect(readable(me, a.id)).toBeTruthy();
		await expect(save(me, new Blob(['x']).stream(), 'evil.exe', 1)).rejects.toThrow(/isn't allowed/); // KEEP-015
	});

	it('KEEP-019: someone else gets 404, never content', () => {
		const n = note({ title: 'secret' });
		expect(() => keep.get(other, n.id)).toThrow(/Not found/);
		expect(() => keep.update(other, n.id, { body: 'x' })).toThrow(/Not found/);
		expect(keep.list(other)).toEqual([]);
		const l = keep.createLabel(me, 'mine');
		expect(() => keep.create(other, { body: 'x', labels: [l.id] })).toThrow(/unknown label/);
	});

	it('reorder: above another note, and inside a binder', () => {
		const [a, b, c] = [note(), note(), note()]; // list order: c b a
		keep.move(me, a.id, c.id);
		expect(ids(keep.list(me))).toEqual([a.id, c.id, b.id]);
		const bd = keep.createBinder(me, 'X');
		keep.update(me, a.id, { binders: [bd.id] });
		keep.update(me, b.id, { binders: [bd.id] });
		keep.move(me, a.id, null, bd.id);
		expect(ids(keep.list(me, { binder: bd.id }))).toEqual([b.id, a.id]);
	});

	it('creating a copy with existing checklist item ids assigns fresh ids (#629)', () => {
		const orig = keep.create(me, {
			type: 'checklist',
			title: 'Groceries',
			items: [
				{ text: 'Produce', checked: false, parentId: null },
				{ text: 'Apples', checked: true, parentId: 'p1' },
			].map((it, i) => (i === 0 ? { ...it, id: 'p1' } : it)),
		});
		const copy = keep.create(me, {
			type: 'checklist',
			title: 'Groceries (offline copy)',
			items: orig.items.map((i) => ({ id: i.id, text: i.text, checked: i.checked, parentId: i.parentId })),
		});
		expect(copy.id).not.toBe(orig.id);
		expect(copy.items).toHaveLength(2);
		expect(copy.items[0]?.id).not.toBe(orig.items[0]?.id);
		expect(copy.items[1]?.parentId).toBe(copy.items[0]?.id);
		// update() keeps existing checklist item ids so typing does not lose focus
		const updated = keep.update(me, orig.id, {
			items: orig.items.map((i) => ({
				id: i.id,
				text: `${i.text}!`,
				checked: i.checked,
				parentId: i.parentId,
			})),
		});
		expect(updated.items.map((i) => i.id)).toEqual(orig.items.map((i) => i.id));
	});

	// #242: an old tab's edit queued on close carries a stale revision with a newer editedAt; server must still 409
	it('refuses a stale revision with 409 even when editedAt is newer than updated_at (#242)', () => {
		const n = keep.create(me, { title: 'Note', body: 'v1' });
		const v2 = keep.update(me, n.id, { body: 'v2 from tab B', revision: n.revision });
		expect(v2.revision).toBe(n.revision + 1);
		const future = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
		expect(() =>
			keep.update(me, n.id, {
				body: 'stale tab A edit',
				revision: n.revision,
				editedAt: future,
			}),
		).toThrow(/changed somewhere else/i);
		expect(keep.get(me, n.id).body).toBe('v2 from tab B');
	});

	it('QA #2: replayed create with existing client id refuses with 409 when revision > 1 or editedAt is stale', () => {
		const id = 'kn_replaystale12';
		const v1 = keep.create(me, { id, body: 'v1' });
		expect(v1.revision).toBe(1);
		// Stale editedAt even while still at revision 1 -> 409, no overwrite
		expect(() => keep.create(me, { id, body: 'older', editedAt: '2000-01-01T00:00:00Z' })).toThrow(
			/changed somewhere else/i,
		);
		expect(keep.get(me, id).body).toBe('v1');
		// After another device updates to revision 2 -> 409 even without editedAt or with newer editedAt
		keep.update(me, id, { body: 'v2 from device B', revision: 1 });
		const future = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
		expect(() => keep.create(me, { id, body: 'stale replay' })).toThrow(/changed somewhere else/i);
		expect(() => keep.create(me, { id, body: 'stale replay', editedAt: future })).toThrow(
			/changed somewhere else/i,
		);
		expect(keep.get(me, id).body).toBe('v2 from device B');
	});
});
