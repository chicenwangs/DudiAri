// FEATURES §6 PAGE tests (server side).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as keep from '../../src/lib/server/repo/keep';
import * as shares from '../../src/lib/server/repo/shares';
import { search } from '../../src/lib/server/search';
import { undo, undoable } from '../../src/lib/server/undo';

let me: string;
let other: string;
beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
const page = (title: string, parentId: string | null = null) =>
	pages.create(me, pages.createSchema.parse({ title, parentId }));
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const link = (pageId: string) => ({ type: 'paragraph', content: [{ type: 'pageLink', attrs: { pageId } }] });
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });
const treeIds = () => pages.tree(me).map((n) => n.id);

describe('Pages', () => {
	it('recent: last opened first, mine only, no archived, capped', () => {
		const [a, b, c] = [page('A'), page('B'), page('C')];
		const at = (id: string, t: string) => handle().sqlite.prepare(`UPDATE pages SET last_opened_at = ? WHERE id = ?`).run(t, id); // prettier-ignore
		at(a.id, '2026-11-10T00:00:00Z');
		at(b.id, '2026-11-12T00:00:00Z');
		at(c.id, '2026-11-11T00:00:00Z');
		pages.create(other, pages.createSchema.parse({ title: 'Not mine' }));
		pages.archive(me, c.id);
		expect(pages.recent(me).map((r) => r.title)).toEqual(['B', 'A']);
		expect(pages.recent(me, 1).map((r) => r.title)).toEqual(['B']);
	});

	it('C2 templates leave the sidebar tree and Recents; their subpages keep the parent', () => {
		const t = page('Tpl');
		const kid = page('Kid', t.id);
		pages.setTemplate(me, t.id, true);
		pages.get(me, t.id, true);
		const tree = pages.tree(me);
		expect(tree.map((n) => n.id)).not.toContain(t.id);
		expect(tree.find((n) => n.id === kid.id)?.parentId).toBe(t.id);
		expect(tree.filter((n) => n.parentId === null).map((n) => n.id)).not.toContain(kid.id);
		expect(pages.recent(me).map((r) => r.id)).not.toContain(t.id);
		expect(pages.findByTitle(me, 'Tpl').map((r) => r.id)).toContain(t.id);
	});

	it('PAGE-001/002: create root + child; empty title stays empty (UI shows Untitled)', () => {
		const a = page('');
		const b = page('Child', a.id);
		expect(a.title).toBe('');
		expect(b.parentId).toBe(a.id);
		expect(pages.get(me, b.id).crumbs).toEqual([{ id: a.id, title: '' }]);
	});

	it('PAGE-003: move under own descendant rejected; under another root ok', () => {
		const a = page('A');
		const b = page('B', a.id);
		const c = page('C', b.id);
		expect(() => pages.move(me, a.id, c.id)).toThrow(/inside itself/);
		expect(() => pages.move(me, a.id, a.id)).toThrow(/inside itself/);
		const z = page('Z');
		pages.move(me, b.id, z.id);
		expect(pages.get(me, b.id).parentId).toBe(z.id);
	});

	it('PAGE-004/016: rename or move a linked page, the link still resolves to the new title', () => {
		const target = page('Workouts');
		const src = page('Index');
		pages.update(me, src.id, { doc: doc(p('see'), link(target.id)) });
		pages.update(me, target.id, { title: 'Gym log' });
		pages.move(me, target.id, src.id);
		expect(pages.get(me, src.id).links[target.id]).toEqual({ title: 'Gym log', icon: null, archived: false });
	});

	it('C5 saving the source again keeps its backlink: the projection is rebuilt with the new block ids', () => {
		const target = page('Link target');
		const src = page('Link source');
		pages.update(me, src.id, { doc: doc(link(target.id)) });
		expect(pages.backlinks(me, target.id).map((r) => r.id)).toEqual([src.id]);
		pages.update(me, src.id, { doc: doc(p('rewritten'), link(target.id)) });
		expect(pages.backlinks(me, target.id).map((r) => r.id)).toEqual([src.id]);
	});

	it('doc round-trips; unknown nodes, unsafe links, images without alt are refused', () => {
		const a = page('A');
		const d = doc(
			{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hi', marks: [{ type: 'bold' }] }] },
			p('x'),
			// card 18 blocks ride the same save path
			{ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [p('note')] },
			{ type: 'toggle', attrs: { open: true }, content: [p('summary'), p('body')] },
			{ type: 'toc' },
		);
		pages.update(me, a.id, { doc: d });
		expect(pages.get(me, a.id).doc).toEqual(d);
		expect(() => pages.update(me, a.id, { doc: doc({ type: 'iframe' }) })).toThrow(/unknown block type/);
		const js = { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] };
		expect(() => pages.update(me, a.id, { doc: doc(js) })).toThrow(/http/);
		expect(() => pages.update(me, a.id, { doc: doc({ type: 'image', attrs: { src: '/api/attachments/att_abc', alt: '' } }) })).toThrow(/alt text/);
	}); // prettier-ignore

	it('stale revision -> 409 and nothing changes', () => {
		const a = page('A');
		pages.update(me, a.id, { title: 'B' });
		expect(() => pages.update(me, a.id, { title: 'C', revision: a.revision })).toThrow(
			/changed somewhere else/,
		);
		expect(pages.get(me, a.id).title).toBe('B');
	});

	it('PAGE-007: reorder siblings persists', () => {
		const [a, b, c] = [page('A'), page('B'), page('C')];
		pages.move(me, c.id, null, a.id);
		expect(treeIds()).toEqual([c.id, a.id, b.id]);
	});

	it('PAGE-020: 4th pin blocked; archived pages unpinned', () => {
		const ids = [page('1'), page('2'), page('3'), page('4')].map((x) => x.id);
		expect(() => pages.setPins(me, ids)).toThrow(/pin 3/);
		pages.setPins(me, ids.slice(0, 3));
		pages.setPins(me, [ids[2] as string, ids[0] as string]); // reorder by full list
		expect(pages.pins(me).map((x) => x.id)).toEqual([ids[2], ids[0]]);
		const r = pages.archive(me, ids[2] as string);
		expect(r.unpinned).toBe(1);
		expect(pages.pins(me).map((x) => x.id)).toEqual([ids[0]]);
		const tpl = page('Template');
		pages.setTemplate(me, tpl.id, true);
		expect(() => pages.setPins(me, [tpl.id])).toThrow(/Templates cannot be pinned/);
	});

	it('PAGE-021: archive -> gone from sidebar + default search, link still opens, flagged archived', () => {
		const a = page('Old recipes');
		const src = page('Index');
		pages.update(me, src.id, { doc: doc(link(a.id)) });
		pages.archive(me, a.id);
		expect(treeIds()).not.toContain(a.id);
		expect(search(me, 'recipes').map((h) => h.id)).toEqual([]);
		expect(search(me, 'recipes', { includeArchived: true }).map((h) => h.id)).toEqual([a.id]);
		expect(pages.get(me, src.id).links[a.id]).toEqual({ title: 'Old recipes', icon: null, archived: true });
		expect(pages.get(me, a.id).archived).toBe(true);
	});

	it('PAGE-022: archive parent takes children; one undo restores all; restore returns to old parent', () => {
		const a = page('A');
		const b = page('B', a.id);
		undoable(me, 'Archive', pages.subtreeTargets(me, a.id), () => ({ result: pages.archive(me, a.id) }));
		expect(treeIds()).toEqual([]);
		undo(me);
		expect(treeIds().sort()).toEqual([a.id, b.id].sort());
		pages.archive(me, b.id);
		pages.restoreArchived(me, b.id);
		expect(pages.get(me, b.id).parentId).toBe(a.id);
		pages.archive(me, b.id);
		pages.archive(me, a.id); // parent archived on its own
		pages.restoreArchived(me, b.id); // old parent not live -> root
		expect(pages.get(me, b.id).parentId).toBeNull();
	});

	it('suggestions list stale pages but never archive anything', () => {
		const a = page('Ancient');
		expect(pages.suggestions(me, Date.now() + 91 * 86_400_000).map((s) => s.id)).toEqual([a.id]);
		expect(treeIds()).toEqual([a.id]);
	});

	it('trash (D-18): page + subpages, restore by batch, purge after 30 days', () => {
		const a = page('A');
		const b = page('B', a.id);
		const t = pages.trash(me, a.id);
		expect(t.count).toBe(2);
		expect(() => pages.get(me, b.id)).toThrow(/Not found/);
		pages.restoreTrashed(me, t.batch);
		expect(pages.get(me, b.id).parentId).toBe(a.id);
		// #180: a child made before its parent still comes back under it
		const kid = page('Kid');
		const mom = page('Mom');
		pages.move(me, kid.id, mom.id);
		pages.restoreTrashed(me, pages.trash(me, mom.id).batch);
		expect(pages.get(me, kid.id).parentId).toBe(mom.id);
		pages.trash(me, a.id);
		pages.purgeTrash(Date.now() + 31 * 86_400_000);
		expect(pages.trashed(me)).toEqual([]);
	});

	it('card 27: idsByTitle matches exact live titles only (case-sensitive, trashed excluded)', () => {
		const a = page('Alpha');
		const lower = page('alpha');
		const b = page('Beta');
		const found = pages.idsByTitle(me, ['Alpha', 'alpha', 'Missing']);
		expect([...found]).toEqual([
			['Alpha', a.id],
			['alpha', lower.id],
		]);
		expect(found.has('constructor')).toBe(false); // a Map, never Object.prototype
		pages.trash(me, b.id);
		expect(pages.idsByTitle(me, ['Beta']).size).toBe(0);
		// another account's page with the same title is never a target
		const theirs = pages.create(other, { parentId: null, title: 'Alpha' });
		expect([...pages.idsByTitle(me, ['Alpha'])]).toEqual([['Alpha', a.id]]);
		expect(theirs.title).toBe('Alpha');
	});

	it('card 28: descendants are depth-first in sibling position order (the export order)', () => {
		const a = page('A');
		const b = page('B', a.id);
		const c = page('C', a.id);
		const d = page('D', b.id);
		expect(pages.descendants(me, a.id)).toEqual([b.id, d.id, c.id]);
		expect(pages.descendants(me, d.id)).toEqual([]);
		expect(pages.descendants(me, b.id)).toEqual([d.id]);
	});

	it('card 28: a database record page is not a descendant to export', () => {
		const host = page('DB host');
		const created = dbs.create(me, { pageId: host.id, title: 'DB' });
		const record = dbs.addRecord(me, created.id);
		const recordPage = dbs.recordPage(me, record.id);
		const real = page('Real child', host.id);
		expect(pages.descendants(me, host.id)).toEqual([real.id]);
		expect(recordPage).toMatch(/^pg_/);
	});

	it('C7 the four callout tones the block menu writes all pass pages.check', () => {
		for (const tone of ['grey', 'blue', 'yellow', 'red'])
			expect(() =>
				pages.checkDoc({
					type: 'doc',
					content: [{ type: 'callout', attrs: { tone }, content: [{ type: 'paragraph' }] }],
				}),
			).not.toThrow();
		expect(() =>
			pages.checkDoc({
				type: 'doc',
				content: [{ type: 'callout', attrs: { tone: 'pink' }, content: [{ type: 'paragraph' }] }],
			}),
		).toThrow(/bad callout/);
	});

	it("PAGE-022b / KEEP-019: A can't find or open B's page or note (no title, no snippet)", () => {
		const a = page('Secret plans');
		pages.update(me, a.id, { doc: doc(p('launch codes')) });
		keep.create(me, { title: 'Secret note', body: 'launch codes' });
		expect(search(other, 'launch')).toEqual([]);
		expect(search(other, 'secret')).toEqual([]);
		expect(() => pages.get(other, a.id)).toThrow(/Not found/);
		expect(pages.findByTitle(other, 'Secret')).toEqual([]);
		// a link to someone else's page id resolves as unavailable, never with their title
		const mine = pages.create(other, pages.createSchema.parse({ title: 'Mine' }));
		pages.update(other, mine.id, { doc: doc(link(a.id)) });
		expect(pages.get(other, mine.id).links[a.id]).toBeNull();
	});

	it('search: pages + notes in one index, prefix words, FTS syntax is harmless', () => {
		const a = page('Restaurant plan');
		const n = keep.create(me, { body: 'restock rice' });
		expect(search(me, 'rest pla').map((h) => h.id)).toEqual([a.id]);
		expect(
			search(me, 'rest')
				.map((h) => h.id)
				.sort(),
		).toEqual([a.id, n.id].sort());
		expect(search(me, '"* OR NEAR(')).toEqual([]);
	});

	it('hardening: shared edit returns caller access', () => {
		const a = page('Shared');
		shares.put('page', me, a.id, { username: 'neina', permission: 'edit' });
		const updated = pages.update(me, a.id, { title: 'Edited' }, other);
		expect(updated.access).toBe('edit');
	});

	it('archived links count counts distinct live owned source pages (C8 #5)', () => {
		const target = page('Target');
		const liveSrc = page('Live source');
		const trashedSrc = page('Trashed source');
		// Two links from liveSrc should count as 1; trashedSrc should count as 0.
		pages.update(me, liveSrc.id, { doc: doc(link(target.id), link(target.id)) });
		pages.update(me, trashedSrc.id, { doc: doc(link(target.id)) });
		pages.archive(me, target.id);
		expect(pages.archived(me).find((r) => r.id === target.id)?.links).toBe(2);
		pages.trash(me, trashedSrc.id);
		expect(pages.archived(me).find((r) => r.id === target.id)?.links).toBe(1);
		// Cross-owner link is excluded as well.
		const foreign = pages.create(other, pages.createSchema.parse({ title: 'Foreign' }));
		pages.update(other, foreign.id, { doc: doc(link(target.id)) });
		expect(pages.archived(me).find((r) => r.id === target.id)?.links).toBe(1);
	});

	it('purgeTrash rolls back FTS and attachment refs if DELETE fails (C8 #6)', () => {
		const sqlite = handle().sqlite;
		const a = page('Doomed');
		pages.update(me, a.id, { doc: doc(p('uniquepurgeword')) });
		sqlite
			.prepare(
				`INSERT INTO attachments (id, owner_id, storage_key, original_name, mime_type, byte_size, status, created_at)
				 VALUES ('att_p1', ?, '00key', 'a.png', 'image/png', 10, 'ready', '2026-01-01T00:00:00Z')`,
			)
			.run(me);
		sqlite
			.prepare(
				`INSERT INTO attachment_refs (id, attachment_id, owner_id, source_type, source_id, created_at)
				 VALUES ('atr_p1', 'att_p1', ?, 'page_block', ?, '2026-01-01T00:00:00Z')`,
			)
			.run(me, a.id);
		pages.trash(me, a.id);
		// Re-insert FTS row so we can verify purgeTrash's unindex rolls back on DELETE failure.
		sqlite
			.prepare(
				`INSERT INTO content_search (owner_id, kind, ref_id, archived, title, body) VALUES (?, 'page', ?, 0, 'Doomed', 'uniquepurgeword')`,
			)
			.run(me, a.id);
		sqlite.exec(`CREATE TRIGGER fail_page_del BEFORE DELETE ON pages BEGIN SELECT RAISE(ABORT, 'boom'); END`);
		expect(() => pages.purgeTrash(Date.now() + 31 * 86_400_000)).toThrow(/boom/);
		expect(
			sqlite.prepare(`SELECT 1 FROM content_search WHERE kind = 'page' AND ref_id = ?`).get(a.id),
		).toBeTruthy();
		expect(sqlite.prepare(`SELECT 1 FROM attachment_refs WHERE id = 'atr_p1'`).get()).toBeTruthy();
		expect(sqlite.prepare(`SELECT 1 FROM pages WHERE id = ?`).get(a.id)).toBeTruthy();
		sqlite.exec(`DROP TRIGGER fail_page_del`);
	});
});
