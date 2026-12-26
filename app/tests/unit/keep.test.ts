// FEATURES §5 tests KEEP-001..016 (server side; UI in e2e).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import { ApiFail } from '../../src/lib/server/http';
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

	it('binders reject duplicate and case-variant names per owner (#7)', () => {
		const work = keep.createBinder(me, 'Work');
		const personal = keep.createBinder(me, 'Personal');
		for (const dup of ['Work', 'work', 'WORK']) {
			let err: unknown;
			try {
				keep.createBinder(me, dup);
			} catch (e) {
				err = e;
			}
			expect(err).toBeInstanceOf(ApiFail);
			expect((err as ApiFail).status).toBe(400);
			expect((err as ApiFail).message).toBe('You already have that binder.');
		}
		// renaming a different binder to a case-variant collides
		let renameErr: unknown;
		try {
			keep.renameBinder(me, personal.id, 'work');
		} catch (e) {
			renameErr = e;
		}
		expect(renameErr).toBeInstanceOf(ApiFail);
		expect((renameErr as ApiFail).status).toBe(400);
		expect((renameErr as ApiFail).message).toBe('You already have that binder.');
		// renaming a binder to its own name or case change succeeds
		expect(() => keep.renameBinder(me, work.id, 'work')).not.toThrow();
		expect(keep.binders(me).find((b) => b.id === work.id)?.name).toBe('work');
		expect(() => keep.renameBinder(me, work.id, 'work')).not.toThrow();
		// missing / foreign binder still throws 404
		expect(() => keep.renameBinder(other, work.id, 'OtherWork')).toThrow(/Not found/);
		// another user may use the same binder name
		expect(keep.createBinder(other, 'Work').name).toBe('Work');
	});

	it('move rebalances on float64 collision without losing order or bumping sibling revisions (#9)', () => {
		const bottom = note({ title: 'bottom' });
		const m1 = note({ title: 'm1' });
		const m2 = note({ title: 'm2' });
		const top = note({ title: 'top' });
		const sqlite = handle().sqlite;
		const setPos = sqlite.prepare(`UPDATE keep_notes SET position = ? WHERE id = ?`);
		setPos.run(1, bottom.id);
		setPos.run(2, m1.id);
		setPos.run(3, m2.id);
		setPos.run(4, top.id);
		const topRevBefore = keep.get(me, top.id).revision;
		const bottomRevBefore = keep.get(me, bottom.id).revision;

		// Alternating m2 and m1 just above `bottom` halves the gap each time (collides at step 53)
		let order = [top.id, m2.id, m1.id, bottom.id];
		for (let i = 0; i < 60; i++) {
			const mover = i % 2 === 0 ? m2.id : m1.id;
			keep.move(me, mover, bottom.id);
			order = order.filter((id) => id !== mover);
			order.splice(order.indexOf(bottom.id), 0, mover);
			expect(ids(keep.list(me))).toEqual(order);
		}
		const positions = sqlite
			.prepare(`SELECT id, position FROM keep_notes WHERE owner_id = ? ORDER BY position DESC`)
			.all(me) as { id: string; position: number }[];
		expect(positions.map((r) => r.id)).toEqual(order);
		expect(new Set(positions.map((r) => r.position)).size).toBe(4);
		expect(keep.get(me, top.id).revision).toBe(topRevBefore);
		expect(keep.get(me, bottom.id).revision).toBe(bottomRevBefore);
	});

	it('move rejects non-member binder notes with 404 and rebalances inside binders (#9)', () => {
		const bd = keep.createBinder(me, 'Box');
		const a = note({ binders: [bd.id] });
		const b = note({ binders: [bd.id] });
		const c = note({ binders: [bd.id] });
		const outsider = note();

		// non-member moving relative to member -> 404
		let err: unknown;
		try {
			keep.move(me, outsider.id, b.id, bd.id);
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(ApiFail);
		expect((err as ApiFail).status).toBe(404);
		expect(keep.get(me, outsider.id).binders).toEqual([]);

		// non-member self-move -> 404
		expect(() => keep.move(me, outsider.id, outsider.id, bd.id)).toThrow(/Not found/);
		// member moving relative to non-member -> 404
		expect(() => keep.move(me, a.id, outsider.id, bd.id)).toThrow(/Not found/);
		// member self-move -> no-op
		const beforeOrder = ids(keep.list(me, { binder: bd.id }));
		keep.move(me, a.id, a.id, bd.id);
		expect(ids(keep.list(me, { binder: bd.id }))).toEqual(beforeOrder);

		// 60 consecutive bisections inside the binder keep exact order
		let order = [c.id, b.id, a.id];
		for (let i = 0; i < 60; i++) {
			const mover = i % 2 === 0 ? c.id : b.id;
			keep.move(me, mover, a.id, bd.id);
			order = order.filter((id) => id !== mover);
			order.splice(order.indexOf(a.id), 0, mover);
			expect(ids(keep.list(me, { binder: bd.id }))).toEqual(order);
		}
	});

	it('move ignores trashed and archived note extreme positions for active list (#9)', () => {
		const bottom = note({ title: 'bottom' });
		const mid = note({ title: 'mid' });
		const top = note({ title: 'top' });
		const trashed = note({ title: 'trashed' });
		const archived = note({ title: 'archived' });
		keep.update(me, trashed.id, { trashed: true });
		keep.update(me, archived.id, { archived: true });
		const sqlite = handle().sqlite;
		const setPos = sqlite.prepare(`UPDATE keep_notes SET position = ? WHERE id = ?`);
		const posOf = (id: string) =>
			(sqlite.prepare(`SELECT position AS p FROM keep_notes WHERE id = ?`).get(id) as { p: number }).p;
		setPos.run(1, bottom.id);
		setPos.run(2, mid.id);
		setPos.run(3, top.id);
		// Extreme positions in trash/archive must not affect active position math
		setPos.run(-1e12, trashed.id);
		setPos.run(1e12, archived.id);

		keep.move(me, top.id, null);
		expect(posOf(top.id)).toBe(0);
		expect(ids(keep.list(me))).toEqual([mid.id, bottom.id, top.id]);

		setPos.run(2.5, trashed.id);
		setPos.run(2.1, archived.id);
		keep.move(me, top.id, bottom.id);
		// above bottom (1) among active notes is mid (2), so midpoint is 1.5 (not influenced by 2.1 or 2.5)
		expect(posOf(top.id)).toBe(1.5);
		expect(ids(keep.list(me))).toEqual([mid.id, top.id, bottom.id]);

		// Moving relative to a trashed or archived note in active list fails with 404
		expect(() => keep.move(me, mid.id, trashed.id)).toThrow(/Not found/);
		expect(() => keep.move(me, archived.id, bottom.id)).toThrow(/Not found/);
	});

	it('reorderBinders rejects duplicate binder ids', () => {
		const a = keep.createBinder(me, 'Alpha');
		const b = keep.createBinder(me, 'Beta');
		expect(() => keep.reorderBinders(me, [a.id, a.id])).toThrow(/send every binder id once/);
		expect(keep.binders(me).map((x) => x.id)).toEqual([a.id, b.id]);
		keep.reorderBinders(me, [b.id, a.id]);
		expect(keep.binders(me).map((x) => x.id)).toEqual([b.id, a.id]);
	});
});
