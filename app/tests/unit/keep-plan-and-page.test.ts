// 4.3 Keep links: "Plan this" and "Make page" (unit + route tests).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import { makePage, noteToPageDoc, planNote, planSchema } from '../../src/lib/server/repo/keep-move';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as shares from '../../src/lib/server/repo/shares';
import * as reminders from '../../src/lib/server/reminders';
import * as fts from '../../src/lib/server/search';
import { gc, ORPHAN_GRACE_MS, readable, save } from '../../src/lib/server/attachments';
import { todayLocal, addDays } from '../../src/lib/time';

let owner: App.SafeUser;
let grantee: App.SafeUser;
let stranger: App.SafeUser;
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-keep-move-'));
	freshDb({ UPLOAD_DIR: dir });
	owner = newUser('jeremy');
	grantee = newUser('alex');
	stranger = newUser('sam');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function uploadPng(userId: string, name = 'receipt.png') {
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(24)]);
	return save(userId, new Blob([new Uint8Array(png)]).stream(), name, png.length);
}

const tomorrow = () => addDays(todayLocal(owner.timezone), 1);
const inOneWeek = () => addDays(todayLocal(owner.timezone), 7);

describe('Keep -> Make page', () => {
	it('moves a rich text note (with colour, labels, binders, pin, image) into a top-level page and Undo restores it exactly', async () => {
		const img = await uploadPng(owner.id, 'card.png');
		const lbl = keep.createLabel(owner.id, 'banking');
		const bdr = keep.createBinder(owner.id, 'Admin');
		const n = keep.create(owner.id, {
			title: 'Call the bank',
			body: 'Card stopped working at the petrol station.\nAsk about replacement fee.',
			color: '#FAEDB8',
			pinned: true,
			labels: [lbl.id],
			binders: [bdr.id],
			images: [img.id],
		});
		const rem = reminders.add(owner.id, 'keep_note', n.id, { at: `${inOneWeek()}T09:00:00Z` });

		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: n.id } });
		expect(res.status).toBe(201);
		expect(res.undo).toBeTruthy();

		const pageId = res.body.page.id as string;
		const created = pages.get(owner.id, pageId, false);
		expect(created.title).toBe('Call the bank');
		expect(created.parentId).toBeNull();
		const docJson = JSON.stringify(created.doc);
		expect(docJson).toContain('Card stopped working at the petrol station.');
		expect(docJson).toContain('Ask about replacement fee.');
		expect(docJson).toContain(`/api/attachments/${img.id}`);
		expect(created.doc.content.some((b) => (b as { type?: string }).type === 'image')).toBe(true);

		// Moved, not copied: note is gone from Keep (active, archive, trash) and FTS
		expect(() => keep.get(owner.id, n.id)).toThrow(/Not found/);
		expect(keep.list(owner.id, { scope: 'active' })).toHaveLength(0);
		expect(keep.list(owner.id, { scope: 'trash' })).toHaveLength(0);
		expect(fts.search(owner.id, 'petrol')).toEqual([expect.objectContaining({ kind: 'page', id: pageId })]);
		expect(readable(owner.id, img.id)).toBeTruthy();

		// Note's open reminder is cancelled when moved
		expect(reminders.list(owner.id, 'keep_note', n.id)).toHaveLength(0);

		// Undo restores exact note (colour, labels, binders, pinned, image, reminder) and removes page
		const u = await call(owner, 'POST /api/undo', { body: { id: res.undo!.id } });
		expect(u.status).toBe(200);

		expect(() => pages.get(owner.id, pageId, false)).toThrow(/Not found/);
		const restored = keep.get(owner.id, n.id);
		expect(restored.title).toBe('Call the bank');
		expect(restored.color).toBe('#FAEDB8');
		expect(restored.pinned).toBe(true);
		expect(restored.archived).toBe(false);
		expect(restored.labels).toEqual([lbl.id]);
		expect(restored.binders).toEqual([bdr.id]);
		expect(restored.images.map((i) => i.id)).toEqual([img.id]);
		expect(reminders.list(owner.id, 'keep_note', n.id).map((r) => r.id)).toEqual([rem.id]);
		expect(fts.search(owner.id, 'petrol')).toEqual([expect.objectContaining({ kind: 'note', id: n.id })]);
	});

	it('converts checklist (including nested items) into a Tiptap taskList', async () => {
		const n = keep.create(owner.id, {
			type: 'checklist',
			title: 'Groceries',
			items: [
				{ id: 'c1', text: 'Fruit', checked: false, parentId: null },
				{ id: 'c2', text: 'Apples', checked: true, parentId: 'c1' },
				{ id: 'c3', text: 'Milk', checked: false, parentId: null },
			],
		});

		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: n.id } });
		expect(res.status).toBe(201);
		const created = pages.get(owner.id, res.body.page.id, false);
		const list = created.doc.content.find((b) => (b as { type?: string }).type === 'taskList') as {
			type: string;
			content: Array<{
				type: string;
				attrs: { checked: boolean };
				content: Array<{
					type: string;
					content?: Array<{ type: string; text?: string; attrs?: { checked: boolean } }>;
				}>;
			}>;
		};
		expect(list).toBeTruthy();
		expect(list.content).toHaveLength(2);
		expect(list.content[0]?.attrs.checked).toBe(false);
		expect(list.content[0]?.content[0]?.content?.[0]?.text).toBe('Fruit');
		// Nested taskList inside Fruit
		const nested = list.content[0]?.content.find((c) => c.type === 'taskList');
		expect(nested).toBeTruthy();
		expect(nested?.content?.[0]?.attrs?.checked).toBe(true);
		expect(list.content[1]?.attrs.checked).toBe(false);
		expect(list.content[1]?.content[0]?.content?.[0]?.text).toBe('Milk');
	});

	it('uses fallback title when note has no title', async () => {
		const n = keep.create(owner.id, { body: 'First line becomes title\nSecond line' });
		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: n.id } });
		expect(res.status).toBe(201);
		expect(res.body.page.title).toBe('First line becomes title');
	});

	it('allows moving an archived note and Undo restores its archived state', async () => {
		const n = keep.create(owner.id, { title: 'Old idea', body: 'Keep me', archived: true });
		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: n.id } });
		expect(res.status).toBe(201);
		expect(keep.list(owner.id, { scope: 'archive' })).toHaveLength(0);

		const u = await call(owner, 'POST /api/undo', { body: { id: res.undo!.id } });
		expect(u.status).toBe(200);
		expect(keep.get(owner.id, n.id).archived).toBe(true);
		expect(keep.list(owner.id, { scope: 'archive' }).map((x) => x.id)).toEqual([n.id]);
	});

	it('refuses trashed notes, non-owner share grantees (403), and strangers (404)', async () => {
		const trashed = keep.create(owner.id, { title: 'Bin me', body: 'nope' });
		keep.update(owner.id, trashed.id, { trashed: true });
		const rTrashed = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: trashed.id } });
		expect(rTrashed.status).toBe(400);

		const shared = keep.create(owner.id, { title: 'Shared', body: 'hello' });
		shares.put('note', owner.id, shared.id, { username: grantee.username, permission: 'edit' });

		const rEdit = await call(grantee, 'POST /api/keep/notes/[id]/page', { params: { id: shared.id } });
		expect(rEdit.status).toBe(403);
		expect(keep.get(owner.id, shared.id).title).toBe('Shared');

		shares.put('note', owner.id, shared.id, { username: grantee.username, permission: 'view' });
		const rView = await call(grantee, 'POST /api/keep/notes/[id]/page', { params: { id: shared.id } });
		expect(rView.status).toBe(403);

		const rStranger = await call(stranger, 'POST /api/keep/notes/[id]/page', { params: { id: shared.id } });
		expect(rStranger.status).toBe(404);
	});

	it('refuses Undo (409) when the newly created page was edited since moving', async () => {
		const n = keep.create(owner.id, { title: 'Draft', body: 'initial' });
		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: n.id } });
		expect(res.status).toBe(201);
		const pageId = res.body.page.id as string;
		pages.update(owner.id, pageId, { title: 'Edited since' });

		const u = await call(owner, 'POST /api/undo', { body: { id: res.undo!.id } });
		expect(u.status).toBe(409);
		expect(pages.get(owner.id, pageId, false).title).toBe('Edited since');
	});

	it('removes grantee share access when owner moves a shared note, and Undo does not restore the share', async () => {
		const shared = keep.create(owner.id, { title: 'Shared with Alex', body: 'details' });
		shares.put('note', owner.id, shared.id, { username: grantee.username, permission: 'edit' });

		const res = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: shared.id } });
		expect(res.status).toBe(201);
		expect(shares.level('note', grantee.id, shared.id)).toBeNull();

		const u = await call(owner, 'POST /api/undo', { body: { id: res.undo!.id } });
		expect(u.status).toBe(200);
		expect(keep.get(owner.id, shared.id).title).toBe('Shared with Alex');
		// Security rule: Ctrl+Z never restores access grants
		expect(shares.level('note', grantee.id, shared.id)).toBeNull();
	});
});

describe('Keep -> Plan this', () => {
	it("keeps blank lines on the page, and says when the note's reminder goes", async () => {
		const n = keep.create(owner.id, { title: 'T', body: 'One\n\nTwo\n' });
		const line = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
		expect(noteToPageDoc(keep.get(owner.id, n.id)).content).toEqual([
			line('One'),
			{ type: 'paragraph' },
			line('Two'),
		]);
		const at = `${inOneWeek()}T09:00:00Z`;
		reminders.add(owner.id, 'keep_note', n.id, { at });
		const u = { ...owner } as App.SafeUser;
		expect(makePage(u, n.id).reminderOff).toBe(true);
		expect(makePage(u, keep.create(owner.id, { title: 'No reminder' }).id).reminderOff).toBe(false);
		const plan = (remind: 'none' | 'at_start') => {
			const m = keep.create(owner.id, { title: 'P' });
			reminders.add(owner.id, 'keep_note', m.id, { at });
			return planNote(u, m.id, planSchema.parse({ date: inOneWeek(), startTime: '10:00', remind }))
				.reminderOff;
		};
		expect([plan('none'), plan('at_start')]).toEqual([true, false]);
	});

	it('moves a checklist note with images to a Calendar item, adds reminder, and Undo restores exact note', async () => {
		const img = await uploadPng(owner.id, 'map.png');
		const lbl = keep.createLabel(owner.id, 'errands');
		const bdr = keep.createBinder(owner.id, 'Weekend');
		const n = keep.create(owner.id, {
			type: 'checklist',
			title: 'Call the bank',
			body: 'Ask about fee',
			color: '#C9DAE7',
			labels: [lbl.id],
			binders: [bdr.id],
			images: [img.id],
			items: [
				{ id: 'a1', text: 'Bring ID', checked: false, parentId: null },
				{ id: 'a2', text: 'Check PIN', checked: true, parentId: 'a1' },
			],
		});
		const day = inOneWeek();

		const res = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: {
				date: day,
				startTime: '10:00',
				endTime: '10:30',
				showOn: 'calendar',
				type: 'Work',
				remind: 'at_start',
			},
		});
		expect(res.status).toBe(201);
		expect(res.undo).toBeTruthy();

		const itemId = res.body.item.id as string;
		const it = items.mustOwn(owner.id, itemId);
		expect(it.title).toBe('Call the bank');
		expect(it.date).toBe(day);
		expect(it.time).toBe('10:00');
		expect(it.type).toBe('Work');
		expect(it.notes).toContain('Ask about fee');
		expect(it.notes).toContain('- [ ] Bring ID');
		expect(it.notes).toContain('  - [x] Check PIN');
		expect(it.notes).toContain(`/api/attachments/${img.id}`);
		expect(blocks.forItem(owner.id, itemId)).toHaveLength(0);
		expect(reminders.list(owner.id, 'planner_item', itemId)).toHaveLength(1);

		// Attachment ref moved to planner_item so GC won't delete it even past orphan grace
		const refCount = (
			handle()
				.sqlite.prepare(
					`SELECT count(*) AS n FROM attachment_refs WHERE attachment_id = ? AND source_type = 'planner_item' AND source_id = ?`,
				)
				.get(img.id, itemId) as { n: number }
		).n;
		expect(refCount).toBe(1);
		gc(Date.now() + ORPHAN_GRACE_MS + 60_000);
		expect(readable(owner.id, img.id)).toBeTruthy();

		// Note moved out of Keep
		expect(() => keep.get(owner.id, n.id)).toThrow(/Not found/);

		// Undo restores exact note and removes item, reminder, and planner_item ref (still GC-safe)
		const u = await call(owner, 'POST /api/undo', { body: { id: res.undo!.id } });
		expect(u.status).toBe(200);
		gc(Date.now() + ORPHAN_GRACE_MS + 60_000);
		expect(readable(owner.id, img.id)).toBeTruthy();
		expect(() => items.mustOwn(owner.id, itemId)).toThrow(/Not found/);
		expect(reminders.list(owner.id, 'planner_item', itemId)).toHaveLength(0);
		const restored = keep.get(owner.id, n.id);
		expect(restored.color).toBe('#C9DAE7');
		expect(restored.labels).toEqual([lbl.id]);
		expect(restored.binders).toEqual([bdr.id]);
		expect(restored.images.map((i) => i.id)).toEqual([img.id]);
		expect(restored.items.map((i) => i.text)).toEqual(['Bring ID', 'Check PIN']);
	});

	it('creates a planner block only when showOn=planner, or both item date and block when showOn=both', async () => {
		const day = inOneWeek();
		const n1 = keep.create(owner.id, { title: 'Deep work', body: 'Focus' });
		const r1 = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n1.id },
			body: { date: day, startTime: '10:00', endTime: '11:00', showOn: 'planner', remind: '15min' },
		});
		expect(r1.status).toBe(201);
		const it1 = items.mustOwn(owner.id, r1.body.item.id);
		expect(it1.date).toBeNull();
		expect(it1.time).toBeNull();
		const blks1 = blocks.forItem(owner.id, it1.id);
		expect(blks1).toHaveLength(1);
		expect(reminders.list(owner.id, 'planner_block', blks1[0]!.id)).toHaveLength(1);

		// Undo removes block, item, and reminder and restores note
		expect((await call(owner, 'POST /api/undo', { body: { id: r1.undo!.id } })).status).toBe(200);
		expect(keep.get(owner.id, n1.id).title).toBe('Deep work');
		expect(() => items.mustOwn(owner.id, it1.id)).toThrow(/Not found/);

		const n2 = keep.create(owner.id, { title: 'Bank visit', body: 'Bring card' });
		const r2 = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n2.id },
			body: { date: day, startTime: '14:00', endTime: '14:30', showOn: 'both', remind: 'none' },
		});
		expect(r2.status).toBe(201);
		const it2 = items.mustOwn(owner.id, r2.body.item.id);
		expect(it2.date).toBe(day);
		expect(it2.time).toBe('14:00');
		expect(blocks.forItem(owner.id, it2.id)).toHaveLength(1);
	});

	it('validates planner times, trashed notes, archived notes, and ownership', async () => {
		const day = tomorrow();
		const n = keep.create(owner.id, { title: 'Check me', body: 'x' });
		// Planner requires startTime
		const noStart = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: { date: day, showOn: 'planner' },
		});
		expect(noStart.status).toBe(400);

		// End time must be after start time
		const badRange = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: { date: day, startTime: '11:00', endTime: '10:00', showOn: 'both' },
		});
		expect(badRange.status).toBe(400);

		// Archived allowed
		const arch = keep.create(owner.id, { title: 'Arch', body: 'y', archived: true });
		const rArch = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: arch.id },
			body: { date: day, showOn: 'calendar' },
		});
		expect(rArch.status).toBe(201);

		// Trashed refused
		const tr = keep.create(owner.id, { title: 'Trash', body: 'z' });
		keep.update(owner.id, tr.id, { trashed: true });
		const rTr = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: tr.id },
			body: { date: day, showOn: 'calendar' },
		});
		expect(rTr.status).toBe(400);

		// Non-owner share grantees refused (403) and strangers refused (404)
		shares.put('note', owner.id, n.id, { username: grantee.username, permission: 'edit' });
		const rEdit = await call(grantee, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: { date: day, showOn: 'calendar' },
		});
		expect(rEdit.status).toBe(403);
		shares.put('note', owner.id, n.id, { username: grantee.username, permission: 'view' });
		const rView = await call(grantee, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: { date: day, showOn: 'calendar' },
		});
		expect(rView.status).toBe(403);
		const rStranger = await call(stranger, 'POST /api/keep/notes/[id]/plan', {
			params: { id: n.id },
			body: { date: day, showOn: 'calendar' },
		});
		expect(rStranger.status).toBe(404);
		expect(keep.get(owner.id, n.id).title).toBe('Check me');
	});

	it('rejects DST spring-forward clock jump cleanly and truncates surrogate-pair emoji without lone surrogates', async () => {
		const nyUser = { ...owner, timezone: 'America/New_York' };
		const dstNote = keep.create(owner.id, { title: 'DST check', body: 'hi' });
		const rDst = await call(nyUser, 'POST /api/keep/notes/[id]/plan', {
			params: { id: dstNote.id },
			body: { date: '2026-03-08', showOn: 'planner', startTime: '02:30', endTime: '03:00' },
		});
		expect(rDst.status).toBe(400);
		expect(String((rDst.body as { error?: { message?: string } }).error?.message ?? '')).toMatch(
			/daylight-saving/i,
		);
		expect(keep.get(owner.id, dstNote.id).title).toBe('DST check');

		// Surrogate-pair emoji at 80-char body fallback and 200-char block label boundary
		const emojiBody = keep.create(owner.id, { title: '', body: 'a'.repeat(79) + '🚀tail' });
		const rPage = await call(owner, 'POST /api/keep/notes/[id]/page', { params: { id: emojiBody.id } });
		expect(rPage.status).toBe(201);
		const pageTitle = (rPage.body as { page: { title: string } }).page.title;
		expect(pageTitle).toBe('a'.repeat(79) + '🚀');
		expect(pageTitle.isWellFormed()).toBe(true);

		const emojiTitle = keep.create(owner.id, { title: 'b'.repeat(199) + '🚀tail', body: 'x' });
		const rPlan = await call(owner, 'POST /api/keep/notes/[id]/plan', {
			params: { id: emojiTitle.id },
			body: { date: '2030-05-10', showOn: 'planner', startTime: '10:00', endTime: '11:00' },
		});
		expect(rPlan.status).toBe(201);
		const blockLabel = (rPlan.body as { block: { label: string } }).block.label;
		expect(blockLabel).toBe('b'.repeat(199) + '🚀');
		expect(blockLabel.isWellFormed()).toBe(true);
	});
});
