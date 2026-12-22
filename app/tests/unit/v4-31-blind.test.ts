// Blind tests for card 31 (page cover image), written from its Done-when lines only:
// C2 (only the five inline image kinds can be a cover; the existing upload limits and messages apply), C5 (the
// page_cover ref keeps the file past the GC grace, a plain page save keeps it, change/remove release it and
// purgeTrash drops it), C6 (a view share reads the image through the page, edit is needed to change it, only a
// ready image owned by the actor or already on the page can be set), C7 (PageDTO + patchSchema), C8 (a gallery
// card takes the record page's cover) and C9 (Undo restores the id + ref, never the revision).
// In-memory DB + a temp upload dir. No builder test was opened.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import { env } from '../../src/lib/server/env';
import * as attachments from '../../src/lib/server/attachments';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as dbs from '../../src/lib/server/repo/databases';
import { undo } from '../../src/lib/server/undo';
import { GET as limitsGet } from '../../src/routes/api/attachments/+server';
import { PATCH as pagePatch } from '../../src/routes/api/pages/[id]/+server';

let me: string;
let viewer: string;
let editor: string;
let dir: string;
const DAY = 86_400_000;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-blind31-'));
	freshDb({ UPLOAD_DIR: dir, MAX_UPLOAD_BYTES: '2048' });
	const user = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = user('jeremy');
	viewer = user('viewer');
	editor = user('editor');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const page = (title = 'Blind31 cover') => pages.create(me, { parentId: null, title });
const body = (b: Buffer) => new Blob([new Uint8Array(b)]).stream();
const PNG_MAGIC = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.alloc(24, 1),
]);
const MAGIC: Record<string, Buffer> = {
	png: PNG_MAGIC,
	jpg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(24, 1)]),
	jpeg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(24, 2)]),
	gif: Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(24, 1)]),
	webp: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 0), Buffer.from('WEBP'), Buffer.alloc(24, 1)]),
};
const upload = (name = 'cover.png', owner = me, buf: Buffer = PNG_MAGIC) =>
	attachments.save(owner, body(buf), name, buf.length);

const rows = <T>(sql: string, ...args: unknown[]): T[] =>
	handle()
		.sqlite.prepare(sql)
		.all(...args) as T[];
const one = <T>(sql: string, ...args: unknown[]): T =>
	handle()
		.sqlite.prepare(sql)
		.get(...args) as T;
const refs = (pageId: string) =>
	rows<{ id: string; attachment_id: string }>(
		`SELECT id, attachment_id FROM attachment_refs WHERE source_type = 'page_cover' AND source_id = ?`,
		pageId,
	);
const coverOf = async (pageId: string) => (await pageDoc(pageId)).coverAttachmentId;
const pageDoc = async (pageId: string) => pages.get(me, pageId, false);

// ---- API events (the real PATCH route, as the UI calls it) ------------------------------------------------
const asUser = (id: string) =>
	({ id, username: id, displayName: id, role: 'member' }) as unknown as App.SafeUser;
function event(userId: string, id: string, bodyIn?: unknown): RequestEvent {
	const url = `http://localhost/api/pages/${id}`;
	return {
		locals: { user: asUser(userId) },
		params: { id },
		url: new URL(url),
		request: new Request(url, {
			method: bodyIn === undefined ? 'GET' : 'PATCH',
			headers: bodyIn === undefined ? undefined : { 'content-type': 'application/json' },
			body: bodyIn === undefined ? undefined : JSON.stringify(bodyIn),
		}),
	} as unknown as RequestEvent;
}
/** the page's true revision: the route refuses a save without one */
const revisionOf = (id: string) =>
	(handle().sqlite.prepare('SELECT revision FROM pages WHERE id = ?').get(id) as { revision: number } | undefined)?.revision; // prettier-ignore
const patch = async (userId: string, id: string, bodyIn: object) => {
	const res = await pagePatch(event(userId, id, { revision: revisionOf(id), ...bodyIn }));
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

describe('card 31 page cover, blind', () => {
	it('C2 only the five inline image kinds can be a cover, the upload limits are the existing ones, and a non-image file is refused with the old cover kept', async () => {
		expect([...attachments.INLINE_EXT].sort()).toEqual(['gif', 'jpeg', 'jpg', 'png', 'webp']);
		// every allowed extension stays allowed to upload; only the inline images may become a cover
		for (const e of ['png', 'jpg', 'jpeg', 'gif', 'webp']) expect(attachments.ALLOWED_EXT).toContain(e);
		expect(attachments.ALLOWED_EXT).toContain('pdf');
		expect(attachments.isInlineName('photo.JPG')).toBe(true);
		expect(attachments.isInlineName('notes.txt')).toBe(false);

		// the UI reads the same limits from GET /api/attachments
		const res = await limitsGet({
			locals: { user: asUser(me) },
			url: new URL('http://localhost/api/attachments'),
			request: new Request('http://localhost/api/attachments'),
		} as unknown as RequestEvent);
		const limits = (await res.json()) as { maxBytes: number; types: string[]; inlineTypes: string[] };
		expect(limits.maxBytes).toBe(env().MAX_UPLOAD_BYTES);
		expect(limits.types).toEqual(attachments.ALLOWED_EXT);
		expect([...limits.inlineTypes].sort()).toEqual(['gif', 'jpeg', 'jpg', 'png', 'webp']);

		const p = page();
		for (const [ext, buf] of Object.entries(MAGIC)) {
			const a = await upload(`photo.${ext}`, me, buf);
			const saved = pages.setCover(me, p.id, { coverAttachmentId: a.id });
			expect(saved.page.coverAttachmentId, ext).toBe(a.id);
		}
		// a name with upper-case letters uses the same allowlist entry
		const upper = await upload('SHOUT.JPG', me, MAGIC.jpeg);
		expect(pages.setCover(me, p.id, { coverAttachmentId: upper.id }).page.coverAttachmentId).toBe(upper.id);

		// an allowed upload that is not an inline image is refused by the cover with the existing message
		const pdf = await upload('scan.pdf', me, Buffer.from('%PDF-1.4\nBlind31\n'));
		expect(() => pages.setCover(me, p.id, { coverAttachmentId: pdf.id })).toThrow(
			/Covers must be PNG, JPG, GIF or WebP/,
		);
		expect(await coverOf(p.id)).toBe(upper.id); // the old cover stays

		// the existing upload cap is what refuses an over-limit file (declared and counted)
		expect(env().MAX_UPLOAD_BYTES).toBe(2048);
		const big = Buffer.concat([PNG_MAGIC, Buffer.alloc(3000, 1)]);
		await expect(attachments.save(me, body(big), 'big.png', big.length)).rejects.toThrow(/up to/);
		await expect(attachments.save(me, body(PNG_MAGIC), 'liar.png', 3000)).rejects.toThrow(/up to/);
	});

	it('C5 a page_cover ref keeps the file past the grace, a plain page save keeps it, change/remove release it, purgeTrash drops it', async () => {
		const p = page();
		const a = await upload();
		pages.setCover(me, p.id, { coverAttachmentId: a.id });
		const first = refs(p.id);
		expect(first).toHaveLength(1);
		expect(first[0]!.attachment_id).toBe(a.id);
		expect(attachments.refId('page_cover', p.id)).toBe(first[0]!.id);
		// a referenced file survives the orphan grace; the owner can still read it
		attachments.gc(Date.now() + 8 * DAY);
		expect(attachments.readable(me, a.id).inline).toBe(true);

		// a plain doc save rewrites only page_block refs
		pages.update(me, p.id, {
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] }] },
		});
		expect(refs(p.id)).toEqual(first);
		expect(await coverOf(p.id)).toBe(a.id);
		expect(attachments.readable(me, a.id).inline).toBe(true);

		// a change releases the old ref and keeps exactly the new one; the old file then falls to the GC
		const b = await upload('second.png');
		pages.setCover(me, p.id, { coverAttachmentId: b.id });
		const changed = refs(p.id);
		expect(changed).toHaveLength(1);
		expect(changed[0]!.attachment_id).toBe(b.id);
		attachments.gc(Date.now() + 8 * DAY);
		expect(() => attachments.readable(me, a.id)).toThrow(/Not found/);
		expect(attachments.readable(me, b.id).inline).toBe(true);

		// remove drops the ref too
		pages.setCover(me, p.id, { coverAttachmentId: null });
		expect(refs(p.id)).toEqual([]);
		attachments.gc(Date.now() + 8 * DAY);
		expect(() => attachments.readable(me, b.id)).toThrow(/Not found/);

		// purgeTrash drops the page's page_cover refs with the page; the file then falls to the GC
		const p2 = page('Blind31 purge');
		const c = await upload('purge.png');
		pages.setCover(me, p2.id, { coverAttachmentId: c.id });
		pages.trash(me, p2.id);
		pages.purgeTrash(Date.now() + 31 * DAY);
		expect(rows(`SELECT id FROM pages WHERE id = ?`, p2.id)).toEqual([]);
		expect(refs(p2.id)).toEqual([]);
		attachments.gc(Date.now() + 8 * DAY);
		expect(() => attachments.readable(me, c.id)).toThrow(/Not found/);
	});

	it('C6 a view share loads the image through the page, only an edit share can change it, and a foreign or unready image is refused', async () => {
		const p = page();
		const a = await upload();
		pages.setCover(me, p.id, { coverAttachmentId: a.id });

		// before any share a stranger gets nothing, like every other attachment
		expect(() => attachments.readable(viewer, a.id)).toThrow(/Not found/);
		expect(attachments.readable(me, a.id).inline).toBe(true);

		// a view-only share sees the banner image (SOURCE_KIND maps page_cover through page access)
		shares.put('page', me, p.id, { username: 'viewer', permission: 'view' });
		expect(attachments.readable(viewer, a.id).inline).toBe(true);
		// ... but cannot change or remove the cover: the route's need('edit') is 403
		expect((await patch(viewer, p.id, { coverAttachmentId: null })).status).toBe(403);
		expect(await coverOf(p.id)).toBe(a.id);
		// an id the viewer cannot see is 404, PATCH included
		const hidden = page('Blind31 hidden');
		expect((await patch(viewer, hidden.id, { coverAttachmentId: null })).status).toBe(404);

		// an edit share can set, change and remove, and the owner can keep the file already on the page
		const shared = page('Blind31 edit');
		shares.put('page', me, shared.id, { username: 'editor', permission: 'edit' });
		const theirs = await upload('theirs.png', editor);
		expect(
			pages.setCover(me, shared.id, { coverAttachmentId: theirs.id }, editor).page.coverAttachmentId,
		).toBe(theirs.id);
		// already referenced by this page: the owner may now set the same file
		expect(pages.setCover(me, shared.id, { coverAttachmentId: theirs.id }).page.coverAttachmentId).toBe(
			theirs.id,
		);
		expect(
			pages.setCover(me, shared.id, { coverAttachmentId: null }, editor).page.coverAttachmentId,
		).toBeNull();

		// the editor cannot set a file the owner uploaded unless this page already references it
		const ownersFile = await upload('owners.png', me);
		expect(() => pages.setCover(me, hidden.id, { coverAttachmentId: ownersFile.id }, editor)).toThrow(
			/Not found/,
		);
		// nor a file that is not ready, nor a made-up id
		handle()
			.sqlite.prepare(
				`INSERT INTO attachments (id, owner_id, storage_key, original_name, mime_type, byte_size, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				'att_blind31notready',
				me,
				'blind31/raw',
				'raw.png',
				'image/png',
				3,
				'uploading',
				'2026-12-01T00:00:00.000Z',
			);
		expect(() => pages.setCover(me, p.id, { coverAttachmentId: 'att_blind31notready' })).toThrow(/Not found/);
		expect(() => pages.setCover(me, p.id, { coverAttachmentId: 'att_blind31missing' })).toThrow(/Not found/);
		expect(await coverOf(p.id)).toBe(a.id);
	});

	it('C7 PageDTO carries coverAttachmentId (string or null), patchSchema takes only a 40-char string or null, and the PATCH response is the updated page', async () => {
		const p = page();
		expect((await pageDoc(p.id)).coverAttachmentId).toBeNull();

		const ok = 'att_' + 'a'.repeat(16);
		expect(pages.patchSchema.safeParse({ coverAttachmentId: ok }).success).toBe(true);
		expect(pages.patchSchema.safeParse({ coverAttachmentId: null }).success).toBe(true);
		expect(pages.patchSchema.safeParse({ coverAttachmentId: 42 }).success).toBe(false);
		expect(pages.patchSchema.safeParse({ coverAttachmentId: 'a'.repeat(41) }).success).toBe(false);
		expect(pages.patchSchema.safeParse({ coverAttachmentId: 'a'.repeat(40) }).success).toBe(true);
		expect(pages.patchSchema.safeParse({ coverAttachmentIds: ok }).success).toBe(false); // strict, still

		// the real route returns the updated page (and one undo entry)
		const a = await upload();
		const set = await patch(me, p.id, { coverAttachmentId: a.id });
		expect(set.status, JSON.stringify(set.json)).toBe(200);
		const pageJson = set.json.page as { id: string; coverAttachmentId: string | null; revision: number };
		expect(pageJson.id).toBe(p.id);
		expect(pageJson.coverAttachmentId).toBe(a.id);
		expect((set.json.undo as { id: string }).id).toMatch(/^und_/);
		expect(
			one<{ cover_attachment_id: string }>(`SELECT cover_attachment_id FROM pages WHERE id = ?`, p.id)
				.cover_attachment_id,
		).toBe(a.id);
		expect((await pageDoc(p.id)).coverAttachmentId).toBe(a.id);

		const removed = await patch(me, p.id, { coverAttachmentId: null });
		expect(removed.status).toBe(200);
		expect((removed.json.page as { coverAttachmentId: string | null }).coverAttachmentId).toBeNull();
		expect((await pageDoc(p.id)).coverAttachmentId).toBeNull();
	});

	it("C8 a database record's gallery card takes the record page's cover, and falls back when it is removed", async () => {
		const dbId = dbs.create(me, { pageId: null, title: 'Blind31 gallery' }).id;
		const title = dbs.get(me, dbId).props.find((p) => p.type === 'title')!.id;
		const rec = dbs.addRecord(me, dbId, { [title]: 'Blind31 card' });
		const pageId = dbs.recordPage(me, rec.id);
		pages.update(me, pageId, { icon: '📘' });

		let row = dbs.get(me, dbId).rows.find((r) => r.id === rec.id)!;
		expect(row.pageId).toBe(pageId);
		expect(row.coverId).toBeNull();
		expect(row.icon).toBe('📘');

		const a = await upload();
		pages.setCover(me, pageId, { coverAttachmentId: a.id });
		row = dbs.get(me, dbId).rows.find((r) => r.id === rec.id)!;
		expect(row.coverId).toBe(a.id);
		// the two cards agree: the gallery's cover id is the record page's coverAttachmentId
		expect(row.coverId).toBe((await pageDoc(pageId)).coverAttachmentId);

		pages.setCover(me, pageId, { coverAttachmentId: null });
		row = dbs.get(me, dbId).rows.find((r) => r.id === rec.id)!;
		expect(row.coverId).toBeNull();
		expect(row.icon).toBe('📘'); // the icon fallback is still there
	});

	it('C9 Undo restores the previous cover id and its page_cover ref after set/change/remove, and the revision is not rolled back', async () => {
		const p = page();
		const a = await upload();
		const b = await upload('b.png');
		const rev0 = (await pageDoc(p.id)).revision;

		// set
		const first = pages.setCover(me, p.id, { coverAttachmentId: a.id });
		expect(first.undo.label).toBe('Cover set');
		const rev1 = (await pageDoc(p.id)).revision;
		expect(rev1).toBe(rev0 + 1);
		const refA = attachments.refId('page_cover', p.id);
		expect(refA).toBeTruthy();
		undo(me, first.undo.id);
		expect(await coverOf(p.id)).toBeNull();
		expect(attachments.refId('page_cover', p.id)).toBeNull();
		expect((await pageDoc(p.id)).revision).toBe(rev1); // not rolled back (D-V4-22)
		// the open editor's next save at that revision is not a 409
		const saved = pages.update(me, p.id, {
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'after undo' }] }] },
			revision: rev1,
		});
		expect(saved.revision).toBe(rev1 + 1);

		// change: the old id AND its ref come back
		pages.setCover(me, p.id, { coverAttachmentId: a.id });
		const refBeforeChange = attachments.refId('page_cover', p.id);
		const changed = pages.setCover(me, p.id, { coverAttachmentId: b.id });
		expect(changed.undo.label).toBe('Cover changed');
		const rev2 = (await pageDoc(p.id)).revision;
		undo(me, changed.undo.id);
		expect(await coverOf(p.id)).toBe(a.id);
		expect(attachments.refId('page_cover', p.id)).toBe(refBeforeChange);
		expect((await pageDoc(p.id)).revision).toBe(rev2);

		// remove: Undo puts the cover back with its ref
		const removed = pages.setCover(me, p.id, { coverAttachmentId: null });
		expect(removed.undo.label).toBe('Cover removed');
		const rev3 = (await pageDoc(p.id)).revision;
		expect(attachments.refId('page_cover', p.id)).toBeNull();
		undo(me, removed.undo.id);
		expect(await coverOf(p.id)).toBe(a.id);
		expect(attachments.refId('page_cover', p.id)).toBe(refBeforeChange);
		expect((await pageDoc(p.id)).revision).toBe(rev3);
	});
});
