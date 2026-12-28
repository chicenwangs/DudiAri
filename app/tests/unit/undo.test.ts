// FEATURES §3 Undo tests.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as itemtypes from '../../src/lib/server/repo/itemtypes';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as dbs from '../../src/lib/server/repo/databases';
import * as pages from '../../src/lib/server/repo/pages';
import * as keep from '../../src/lib/server/repo/keep';
import * as shares from '../../src/lib/server/repo/shares';
import * as fts from '../../src/lib/server/search';
import { handle } from '../../src/lib/server/db';
import { undo, undoable } from '../../src/lib/server/undo';
import * as reminders from '../../src/lib/server/reminders';
import { quickAdd } from '../../src/lib/server/quickadd-server';
import { DELETE as recordDelete } from '../../src/routes/api/database-records/[id]/+server';
import { PATCH as keepPatch } from '../../src/routes/api/keep/notes/[id]/+server';

let me: string;
let user: App.SafeUser;
beforeEach(() => {
	freshDb();
	const row = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'J',
		passwordHash: 'x',
		role: 'admin',
	});
	me = row.id;
	user = usersRepo.safe(row);
});
const mk = (title = 'Quiz') =>
	undoable(me, 'Add', [], () => {
		const r = items.create(me, items.itemCreateSchema.parse({ title, date: '2026-11-13' }));
		return { result: r, created: [{ t: 'items', id: r.id }] };
	}).result;
const patch = (id: string, p: items.ItemPatch) =>
	undoable(me, 'Move', [{ t: 'items', id }], () => ({ result: items.patch(me, id, p) }));

describe('undo journal', () => {
	it('create -> undo removes it', () => {
		const i = mk();
		undo(me);
		expect(items.getOwn(me, i.id)).toBeUndefined();
	});

	it('move -> undo restores date and time', () => {
		const i = mk();
		patch(i.id, { time: '09:00' });
		patch(i.id, { date: '2026-11-20', time: '14:00' });
		expect(undo(me).label).toBe('Move');
		expect(items.getOwn(me, i.id)).toMatchObject({ date: '2026-11-13', time: '09:00' });
	});

	it('two actions undo in reverse order', () => {
		const i = mk();
		patch(i.id, { title: 'B' });
		patch(i.id, { title: 'C' });
		undo(me);
		expect(items.getOwn(me, i.id)?.title).toBe('B');
		undo(me);
		expect(items.getOwn(me, i.id)?.title).toBe('Quiz');
	});

	it('delete item + steps + blocks -> one undo restores all, links kept', () => {
		const p = mk();
		const s = items.create(me, items.itemCreateSchema.parse({ title: 'step', parentId: p.id }));
		const b = blocks.create(me, { startAt: '2026-11-13T05:00:00Z', itemId: s.id, type: null });
		undoable(me, 'Delete', items.deleteSet(me, p.id), () => ({ result: items.softDelete(me, p.id) }));
		expect(items.getOwn(me, s.id)).toBeUndefined();
		undo(me);
		expect(items.getOwn(me, p.id)).toBeDefined();
		expect(items.getOwn(me, s.id)?.parentId).toBe(p.id);
		expect(blocks.getOwn(me, b.id)?.itemId).toBe(s.id);
	});

	it('refuses when the row changed since, and changes nothing', () => {
		const i = mk();
		patch(i.id, { title: 'B' });
		// a later change outside the journal (e.g. another device's edit in the same row)
		items.patch(me, i.id, { title: 'X' });
		expect(() => undo(me)).toThrow(/can't undo safely|Can't undo safely/i);
		expect(items.getOwn(me, i.id)?.title).toBe('X');
	});

	it('#571 a unique clash on restore is a clean 409, not a 500', () => {
		const i = mk('older action'); // an older journal entry the next undo must still reach
		const t = itemtypes.create(me, { name: 'Old', bg: '#123456', slug: 'reuse' });
		undoable(me, 'Delete type', [{ t: 'item_types' as const, id: t.id }], () => ({
			result: itemtypes.remove(me, t.id, null),
		}));
		itemtypes.create(me, { name: 'New', bg: '#654321', slug: 'reuse' }); // takes the old slug
		expect(() => undo(me)).toThrow(/Can't undo/);
		expect(itemtypes.list(me).map((x) => x.name)).toContain('New'); // nothing was half-written
		// review: the refused entry is retired, so Ctrl+Z reaches the older action instead of stuck forever
		expect(undo(me).label).toBe('Add');
		expect(items.getOwn(me, i.id)).toBeUndefined();
	});

	it('quick add /both = one undo removes item + block', () => {
		const r = quickAdd(user, 'gym tmr 6pm /both', Date.parse('2026-11-13T02:00:00Z'));
		undo(me);
		expect(items.getOwn(me, r.item?.id ?? '')).toBeUndefined();
		expect(blocks.getOwn(me, r.block?.id ?? '')).toBeUndefined();
	});

	it('only my own actions', () => {
		mk();
		const other = usersRepo.createWithCalendar({
			username: 'neina',
			displayName: 'N',
			passwordHash: 'x',
			role: 'member',
		}).id;
		expect(() => undo(other)).toThrow(/Nothing to undo/);
	});

	it('Alt-drag copy: new id, allowlist only (no status; a secret one stays secret), one undo', () => {
		const src = items.create(me, items.itemCreateSchema.parse({ title: 'Trip', date: '2026-11-13', endDate: '2026-11-15', status: 'done', private: true, notes: 'n' }));
		const copy = undoable(me, 'Copy', [], () => {
			const r = items.duplicateTo(me, src.id, '2026-11-20');
			return { result: r, created: [{ t: 'items', id: r.id }] };
		}).result;
		expect(copy.id).not.toBe(src.id);
		expect(copy).toMatchObject({ title: 'Trip', date: '2026-11-20', endDate: '2026-11-22', status: 'todo', private: true, notes: 'n' });
		const b = blocks.create(me, { label: 'Gym', startAt: '2026-11-13T10:00:00Z', endAt: '2026-11-13T11:30:00Z', itemId: null, type: null });
		const bc = blocks.duplicateTo(me, b.id, '2026-11-14T02:00:00Z');
		expect(bc).toMatchObject({ label: 'Gym', startAt: '2026-11-14T02:00:00Z', endAt: '2026-11-14T03:30:00Z' });
		undo(me);
		expect(items.getOwn(me, copy.id)).toBeUndefined();
		expect(items.getOwn(me, src.id)).toBeDefined();
	}); // prettier-ignore

	it('hardening: refused entry retires so older undo entries remain reachable', () => {
		const other = usersRepo.createWithCalendar({
			username: 'neina',
			displayName: 'N',
			passwordHash: 'x',
			role: 'member',
		}).id;
		const p = pages.create(me, { parentId: null, title: 'SharedPage' });
		const list = shares.put('page', me, p.id, { username: 'neina', permission: 'edit' });
		// other creates an own older entry first
		const ownItem = undoable(other, 'Add own', [], () => {
			const r = items.create(other, items.itemCreateSchema.parse({ title: 'Own item', date: '2026-11-13' }));
			return { result: r, created: [{ t: 'items', id: r.id }] };
		}).result;
		// other edits the shared page's icon (journaled for other)
		undoable(other, 'Icon', [{ t: 'pages', id: p.id }], () => ({
			result: pages.update(me, p.id, { icon: '⭐' }, other),
		}));
		// owner removes share -> first undo is refused and retired, second undo reaches own older item
		shares.revoke('page', me, p.id, list[0]!.id);
		expect(() => undo(other)).toThrow(/Not found/);
		expect(pages.get(me, p.id, false).icon).toBe('⭐');
		expect(undo(other).label).toBe('Add own');
		expect(items.getOwn(other, ownItem.id)).toBeUndefined();
	});

	it('#605: reminder Done on plain and repeating items is undoable without leaving duplicate exception rows', () => {
		const plain = items.create(me, items.itemCreateSchema.parse({ title: 'Pay bill', date: '2026-12-10' }));
		const r1 = reminders.add(
			me,
			'planner_item',
			plain.id,
			{ at: '2026-12-10T01:00:00Z' },
			Date.parse('2026-12-10T00:00:00Z'),
		);
		const res1 = reminders.actWithUndo(me, r1.id, 'done', Date.parse('2026-12-10T01:01:00Z'));
		expect(res1.undo?.id).toBeTruthy();
		expect(items.getOwn(me, plain.id)?.status).toBe('done');
		undo(me, res1.undo?.id);
		expect(items.getOwn(me, plain.id)?.status).toBe('todo');

		const rep = items.create(
			me,
			items.itemCreateSchema.parse({ title: 'Daily stretch', date: '2026-12-10', rrule: 'FREQ=DAILY' }),
		);
		const r2 = reminders.add(
			me,
			'planner_item',
			rep.id,
			{ at: '2026-12-10T01:00:00Z' },
			Date.parse('2026-12-10T00:00:00Z'),
		);
		const res2 = reminders.actWithUndo(me, r2.id, 'done', Date.parse('2026-12-10T01:01:00Z'));
		expect(res2.undo?.id).toBeTruthy();
		undo(me, res2.undo?.id);
		const rowsOnDay = handle()
			.sqlite.prepare(`SELECT status FROM items WHERE title = ?`)
			.all('Daily stretch') as { status: string }[];
		expect(rowsOnDay).toHaveLength(1);
		expect(rowsOnDay[0]?.status).toBe('todo');
	});

	it('#605: reminder Done on a deleted item still marks the reminder handled', () => {
		const it = items.create(me, items.itemCreateSchema.parse({ title: 'Gone soon', date: '2026-12-10' }));
		const rem = reminders.add(
			me,
			'planner_item',
			it.id,
			{ at: '2026-12-10T01:00:00Z' },
			Date.parse('2026-12-10T00:00:00Z'),
		);
		// delete the item directly in SQL (leaving the already-fired reminder in the inbox)
		handle().sqlite.prepare(`UPDATE items SET deleted_at = '2026-12-10T01:00:30Z' WHERE id = ?`).run(it.id);
		const res = reminders.actWithUndo(me, rem.id, 'done', Date.parse('2026-12-10T01:01:00Z'));
		expect(res.undo).toBeUndefined();
		const status = (
			handle().sqlite.prepare(`SELECT status FROM reminders WHERE id = ?`).get(rem.id) as { status: string }
		).status;
		expect(status).toBe('sent');
	});

	it('#542: deleting a database row is journaled on the server and Undo restores id, position, invalid values, and page notes', async () => {
		const { id: dbId } = dbs.create(me, { pageId: null, title: 'UndoDB' });
		const titleProp = dbs.get(me, dbId).props[0]!.id;
		const col = dbs.addProp(
			me,
			dbId,
			dbs.propCreateSchema.parse({ name: 'Score', type: 'text', config: {} }),
		);
		const r1 = dbs.addRecord(me, dbId, { [titleProp]: 'First' });
		const r2 = dbs.addRecord(me, dbId, { [titleProp]: 'Middle', [col.id]: 'not-a-number' });
		const r3 = dbs.addRecord(me, dbId, { [titleProp]: 'Last' });
		const pgId = dbs.recordPage(me, r2.id);
		pages.update(me, pgId, {
			doc: {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'row page notes' }] }],
			},
		});
		// retype Score to number so r2's stored value no longer fits the column type
		dbs.patchProp(me, col.id, { type: 'number', confirm: true });

		const ev = {
			params: { id: r2.id },
			locals: { user },
			url: new URL(`http://localhost/api/database-records/${r2.id}`),
		} as unknown as Parameters<typeof recordDelete>[0];
		const res = await recordDelete(ev);
		const body = (await res.json()) as { ok: boolean; undo?: { id: string } };
		expect(body.undo?.id).toBeTruthy();
		expect(dbs.get(me, dbId).rows.map((r) => r.id)).toEqual([r1.id, r3.id]);

		undo(me, body.undo!.id);
		const after = dbs.get(me, dbId);
		expect(after.rows.map((r) => r.id)).toEqual([r1.id, r2.id, r3.id]);
		expect(after.rows[1]?.values[col.id]).toBe('not-a-number');
		expect(after.rows[1]?.pageId).toBe(pgId);
		const restoredPage = pages.get(me, pgId, true);
		expect(JSON.stringify(restoredPage.doc)).toContain('row page notes');
	});

	it('#542: Notes archive/trash/pin are journaled so Ctrl+Z after toast fades undoes Keep, not an older planner item', async () => {
		const plannerItem = mk('Older planner task');
		const note = keep.create(me, { title: 'KeepNote542', body: 'hello' });
		const patchKeep = async (payload: Record<string, unknown>) => {
			const req = new Request(`http://localhost/api/keep/notes/${note.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			});
			const res = await keepPatch({
				params: { id: note.id },
				locals: { user },
				request: req,
				url: new URL(req.url),
			} as unknown as Parameters<typeof keepPatch>[0]);
			return (await res.json()) as {
				note: { archived: boolean; trashed: boolean; pinned: boolean };
				undo?: { id: string };
			};
		};

		const arch = await patchKeep({ archived: true });
		expect(arch.undo?.id).toBeTruthy();
		expect(keep.get(me, note.id).archived).toBe(true);
		// global undo (Ctrl+Z with no id) undoes Notes archive, leaving the older planner item intact
		undo(me);
		expect(keep.get(me, note.id).archived).toBe(false);
		expect(items.getOwn(me, plannerItem.id)).toBeDefined();
		expect(fts.search(me, 'KeepNote542').map((h) => h.id)).toContain(note.id);

		const tr = await patchKeep({ trashed: true });
		expect(tr.undo?.id).toBeTruthy();
		expect(keep.get(me, note.id).trashed).toBe(true);
		undo(me);
		expect(keep.get(me, note.id).trashed).toBe(false);
		expect(fts.search(me, 'KeepNote542').map((h) => h.id)).toContain(note.id);
	});

	it('hardening: undo checks database edit access and retires refused entries', async () => {
		const partnerRow = usersRepo.createWithCalendar({
			username: 'partner',
			displayName: 'P',
			passwordHash: 'x',
			role: 'member',
		});
		const partner = usersRepo.safe(partnerRow);
		const older = undoable(partner.id, 'Partner add', [], () => {
			const r = items.create(
				partner.id,
				items.itemCreateSchema.parse({ title: 'Own item', date: '2026-11-13' }),
			);
			return { result: r, created: [{ t: 'items', id: r.id }] };
		}).result;

		const { id: dbId, pageId } = dbs.create(me, { pageId: null, title: 'SharedDB' });
		const titleProp = dbs.get(me, dbId).props.find((p) => p.type === 'title')!;
		const row = dbs.addRecord(me, dbId, { [titleProp.id]: 'Row without page' });
		const granted = shares.put('page', me, pageId, { username: 'partner', permission: 'edit' });

		const res = await recordDelete({
			params: { id: row.id },
			locals: { user: partner },
			url: new URL(`http://localhost/api/database-records/${row.id}`),
		} as unknown as Parameters<typeof recordDelete>[0]);
		const body = (await res.json()) as { ok: boolean; undo?: { id: string } };
		expect(body.undo?.id).toBeTruthy();
		expect(dbs.get(me, dbId).rows).toHaveLength(0);

		shares.revoke('page', me, pageId, granted[0]!.id);
		expect(() => undo(partner.id, body.undo!.id)).toThrow();
		expect(dbs.get(me, dbId).rows).toHaveLength(0);
		// refused entry is retired so older undo entries remain reachable
		expect(undo(partner.id).label).toBe('Partner add');
		expect(items.getOwn(partner.id, older.id)).toBeUndefined();
	});

	it('#575 page rename undo re-indexes search, keeps body edits, and coalesces one edit session', () => {
		const p = pages.create(me, { parentId: null, title: 'Kumquat' });
		expect(fts.search(me, 'Kumquat').map((h) => h.id)).toContain(p.id);
		// first save in session "s1"
		undoable(
			me,
			'Rename "Kumquat"',
			[{ t: 'pages', id: p.id, cols: ['title'] }],
			() => ({ result: pages.update(me, p.id, { title: 'Mango' }) }),
			{ coalesceKey: 'title:s1' },
		);
		// pause + continue typing in the same session "s1"
		undoable(
			me,
			'Rename "Mango"',
			[{ t: 'pages', id: p.id, cols: ['title'] }],
			() => ({ result: pages.update(me, p.id, { title: 'Mango smoothie' }) }),
			{ coalesceKey: 'title:s1' },
		);
		// body edit afterwards (bumps revision + blocks, outside title cols)
		pages.update(me, p.id, {
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'kept body' }] }] },
		});
		expect(fts.search(me, 'Mango').map((h) => h.id)).toContain(p.id);
		// ONE undo restores original "Kumquat", keeps body text, and re-indexes FTS
		undo(me);
		const after = pages.get(me, p.id, true);
		expect(after.title).toBe('Kumquat');
		expect(JSON.stringify(after.doc)).toContain('kept body');
		expect(fts.search(me, 'Kumquat').map((h) => h.id)).toContain(p.id);
		expect(fts.search(me, 'Mango').map((h) => h.id)).not.toContain(p.id);
	});
});
