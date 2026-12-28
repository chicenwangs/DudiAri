// FEATURES §9 NOTIF tests (server side) + runner rules (DESIGN §13, D-13..D-16).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import { handle } from '../../src/lib/server/db';
import * as rem from '../../src/lib/server/reminders';
import { tick } from '../../src/lib/server/jobs';
import { quickAdd } from '../../src/lib/server/quickadd-server';

let me: string;
let user: App.SafeUser;
const NOW = Date.parse('2026-11-13T02:00:00Z'); // 10:00 KL
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	const r = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'J',
		passwordHash: 'x',
		role: 'admin',
	});
	me = r.id;
	user = usersRepo.safe(r);
});
const item = (date: string, time: string | null = '10:00') =>
	items.create(me, items.itemCreateSchema.parse({ title: 'Quiz', date, time }));
const add = (id: string, offset: string) => rem.add(me, 'planner_item', id, { offset }, NOW);

describe('reminders', () => {
	it('NOTIF-001: each offset lands before the item time (20 Nov 10:00 KL)', () => {
		const i = item('2026-11-20');
		const due = (o: string) => add(i.id, o).dueAt;
		expect(due('2h')).toBe('2026-11-20T00:00:00Z'); // 08:00 KL
		expect(due('1d')).toBe('2026-11-19T02:00:00Z');
		expect(due('2d')).toBe('2026-11-18T02:00:00Z');
		expect(due('3d')).toBe('2026-11-17T02:00:00Z');
		expect(() => due('1w')).toThrow(/already passed/); // 1 week before = exactly now
		expect(add(item('2026-11-27').id, '1w').dueAt).toBe('2026-11-20T02:00:00Z');
		expect(add(item('2026-11-27').id, '15min').dueAt).toBe('2026-11-27T01:45:00Z');
	});

	it('bad offset, past time, no date, duplicate: clear errors', () => {
		const i = item('2026-11-20');
		expect(() => add(i.id, '5w')).toThrow(/isn't a reminder time/);
		expect(() => add(item('2026-11-13', '11:00').id, '2h')).toThrow(/already passed/);
		const undated = items.create(me, items.itemCreateSchema.parse({ title: 'x' }));
		expect(() => add(undated.id, '1d')).toThrow(/no date/);
		add(i.id, '1d');
		expect(() => add(i.id, '1d')).toThrow(/already a reminder/);
	});

	it('#287: an impossible absolute time is rejected', () => {
		for (const at of ['2026-02-30T99:99:99Z', '2030-02-30T10:00:00Z', '2030-13-01T10:00:00Z'])
			expect(rem.addSchema.safeParse({ at }).success).toBe(false);
		expect(rem.addSchema.safeParse({ at: '2030-02-20T10:00:00Z' }).success).toBe(true);
	});

	it('D-13: all-day item counts from 09:00 on its date', () => {
		expect(add(item('2026-11-20', null).id, '1d').dueAt).toBe('2026-11-19T01:00:00Z'); // 09:00 KL day before
	});

	it('NOTIF-002/003/004: two coexist; reschedule moves both; remove one only', () => {
		const i = item('2026-11-20');
		const a = add(i.id, '1d');
		add(i.id, '2h');
		items.patch(me, i.id, { date: '2026-11-21' });
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'planner_item', i.id).map((r) => r.dueAt)).toEqual([
			'2026-11-20T02:00:00Z',
			'2026-11-21T00:00:00Z',
		]);
		rem.remove(me, a.id);
		expect(rem.list(me, 'planner_item', i.id)).toHaveLength(1);
	});

	it('#635 a fired reminder cancelled by a completion is not rescheduled by a later recalc', () => {
		const i = items.create(
			me,
			items.itemCreateSchema.parse({
				title: 'QA-RESURRECT',
				date: '2026-11-13',
				time: '10:30',
				rrule: 'FREQ=DAILY',
			}),
		);
		items.patch(me, i.id, { repeatFromCompletion: true });
		const r = add(i.id, '15min'); // due 02:15Z, after NOW
		rem.act(me, r.id, 'done', NOW);
		expect(rem.list(me, 'planner_item', i.id).some((x) => x.id === r.id)).toBe(false);
		items.patch(me, i.id, { title: 'renamed' }); // any recalc
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'planner_item', i.id).some((x) => x.id === r.id)).toBe(false); // stays cancelled
	});

	it('#635 review: an exact reminder cancelled by a completion stays cancelled too', () => {
		const i = items.create(
			me,
			items.itemCreateSchema.parse({
				title: 'QA-EXACT',
				date: '2026-11-13',
				time: '10:30',
				rrule: 'FREQ=DAILY',
			}),
		);
		items.patch(me, i.id, { repeatFromCompletion: true });
		const r = rem.add(me, 'planner_item', i.id, { at: '2026-11-13T03:00:00Z' }, NOW);
		const other = rem.add(me, 'planner_item', i.id, { at: '2026-11-13T04:00:00Z' }, NOW);
		rem.act(me, r.id, 'done', NOW);
		items.patch(me, i.id, { title: 'renamed' });
		rem.recalcOwner(me, NOW);
		const left = rem.list(me, 'planner_item', i.id).map((x) => x.id);
		expect(left).not.toContain(r.id);
		expect(left).not.toContain(other.id);
	});

	it('delete -> cancelled; restore -> back on (D-16: Keep trash stops, archive keeps)', () => {
		const i = item('2026-11-20');
		add(i.id, '1d');
		const { batch } = items.softDelete(me, i.id);
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'planner_item', i.id)).toEqual([]);
		items.restore(me, batch);
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'planner_item', i.id).map((r) => r.status)).toEqual(['scheduled']);
		const n = keep.create(me, { body: 'call bank' });
		rem.add(me, 'keep_note', n.id, { at: '2026-11-14T01:00:00Z' }, NOW);
		keep.update(me, n.id, { archived: true });
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'keep_note', n.id).map((r) => r.status)).toEqual(['scheduled']);
		keep.update(me, n.id, { trashed: true });
		rem.recalcOwner(me, NOW);
		expect(rem.list(me, 'keep_note', n.id)).toEqual([]);
	});

	it('runner: sends when due (in-app without push keys), follows a moved item, marks late ones missed, respects kind toggles', async () => {
		const i = item('2026-11-20');
		const r = add(i.id, '2h');
		await tick(Date.parse('2026-11-19T00:00:00Z')); // not due yet
		expect(rem.list(me, 'planner_item', i.id)[0]?.status).toBe('scheduled');
		await tick(Date.parse('2026-11-20T00:00:30Z'));
		expect(rem.list(me, 'planner_item', i.id)[0]?.status).toBe('sent');
		expect(rem.inbox(me).map((x) => x.title)).toEqual(['Quiz']);
		expect(rem.inbox(me)).toEqual([]); // shown once
		// moved later after it was claimed-due: the runner waits for the new time
		const j = item('2026-11-22');
		add(j.id, '2h');
		items.patch(me, j.id, { date: '2026-11-23' }); // no recalc on purpose
		await tick(Date.parse('2026-11-22T00:00:30Z'));
		expect(rem.list(me, 'planner_item', j.id)[0]).toMatchObject({
			status: 'scheduled',
			dueAt: '2026-11-23T00:00:00Z',
		});
		// late by > 1 h = missed, shown once marked late
		await tick(Date.parse('2026-11-23T03:00:00Z'));
		expect(rem.list(me, 'planner_item', j.id)[0]?.status).toBe('missed');
		expect(rem.inbox(me)[0]?.late).toBe(true);
		// planner reminders turned off -> not sent
		usersRepo.setPrefs(me, { notifyPlanner: false });
		const k = item('2026-11-25');
		add(k.id, '2h');
		await tick(Date.parse('2026-11-25T00:00:30Z'));
		expect(rem.list(me, 'planner_item', k.id)).toEqual([]); // cancelled = hidden from the list
		void r;
	});

	it('quick add /remind sets reminders; a passed one is a warning, the item still gets made', () => {
		const out = quickAdd(user, 'exam mon 2pm /calendar /remind 1d 2h', NOW);
		expect(rem.list(me, 'planner_item', out.item?.id ?? '')).toHaveLength(2);
		const late = quickAdd(user, 'coffee today 11am /calendar /remind 2h', NOW);
		expect(late.item).toBeTruthy();
		expect(late.warnings.join()).toMatch(/already passed/);
	});

	it('#198 inbox hands out one reminder at a time and marks only that one seen', async () => {
		for (const d of ['2026-11-20', '2026-11-21', '2026-11-22']) add(item(d).id, '2h');
		await tick(Date.parse('2026-11-22T00:00:30Z'));
		const seen = [rem.inbox(me), rem.inbox(me), rem.inbox(me), rem.inbox(me)];
		expect(seen.map((x) => x.length)).toEqual([1, 1, 1, 0]);
		expect(seen[0]?.[0]?.more).toBe(2);
	});

	it("someone else's item: not found", () => {
		const i = item('2026-11-20');
		const other = usersRepo.createWithCalendar({
			username: 'n',
			displayName: 'n',
			passwordHash: 'x',
			role: 'member',
		}).id;
		expect(() => rem.add(other, 'planner_item', i.id, { offset: '1d' }, NOW)).toThrow(/Not found/);
		expect(rem.list(other, 'planner_item', i.id)).toEqual([]);
	});

	it('database_record live follows the host DB page; hard deletes remove reminder rows', () => {
		const remRows = (type: string, id: string) =>
			handle()
				.sqlite.prepare(
					`SELECT id, status FROM reminders WHERE owner_id = ? AND source_type = ? AND source_id = ?`,
				)
				.all(me, type, id) as { id: string; status: string }[];

		const dbPage = pages.create(me, pages.createSchema.parse({ title: 'DB Host' }));
		const createdDb = dbs.create(me, { pageId: dbPage.id, title: 'Tasks' });
		const recNoPage = dbs.addRecord(me, createdDb.id, {});
		const recWithPage = dbs.addRecord(me, createdDb.id, {});
		const recPageId = dbs.recordPage(me, recWithPage.id);

		expect(rem.sourceInfo(me, 'database_record', recNoPage.id)?.live).toBe(true);
		expect(rem.sourceInfo(me, 'database_record', recWithPage.id)?.live).toBe(true);

		rem.add(me, 'database_record', recNoPage.id, { at: '2028-11-20T01:00:00Z' }, NOW);
		rem.add(me, 'database_record', recWithPage.id, { at: '2028-11-20T02:00:00Z' }, NOW);

		// The record stays in the table when only its own page is trashed: its reminder stays armed
		pages.trash(me, recPageId);
		expect(rem.sourceInfo(me, 'database_record', recWithPage.id)?.live).toBe(true);
		// and it opens the table, not the trashed page
		expect(rem.sourceInfo(me, 'database_record', recWithPage.id)?.route).toBe(`/pages/${dbPage.id}`);
		expect(remRows('database_record', recWithPage.id)[0]?.status).toBe('scheduled');

		// Trashing the host DB page marks both records not live
		const dbBatch = pages.trash(me, dbPage.id).batch;
		expect(rem.sourceInfo(me, 'database_record', recNoPage.id)?.live).toBe(false);
		expect(rem.sourceInfo(me, 'database_record', recWithPage.id)?.live).toBe(false);
		pages.restoreTrashed(me, dbBatch);
		expect(rem.sourceInfo(me, 'database_record', recNoPage.id)?.live).toBe(true);

		// Hard-deleting a record removes its reminder row immediately
		dbs.deleteRecord(me, recNoPage.id);
		expect(remRows('database_record', recNoPage.id)).toEqual([]);

		// Hard-deleting a Keep note removes its reminder row immediately
		const note = keep.create(me, { body: 'destroy me' });
		rem.add(me, 'keep_note', note.id, { at: '2028-11-20T03:00:00Z' }, NOW);
		keep.update(me, note.id, { trashed: true });
		keep.destroy(me, note.id);
		expect(remRows('keep_note', note.id)).toEqual([]);

		// Purging a Keep note from Trash removes its reminder row too
		const note2 = keep.create(me, { body: 'purge me' });
		rem.add(me, 'keep_note', note2.id, { at: '2028-11-20T04:00:00Z' }, NOW);
		keep.update(me, note2.id, { trashed: true });
		keep.purgeTrash(Date.now() + 31 * 86_400_000);
		expect(remRows('keep_note', note2.id)).toEqual([]);

		// Purging a page removes its page_todo and database_record reminders (record page AND host DB page)
		const todoPage = pages.create(me, pages.createSchema.parse({ title: 'Todo Page' }));
		pages.update(me, todoPage.id, {
			doc: {
				type: 'doc',
				content: [
					{
						type: 'taskList',
						content: [
							{
								type: 'taskItem',
								attrs: { id: 'todo0001', checked: false },
								content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Call' }] }],
							},
						],
					},
				],
			},
		});
		const todoSrc = `${todoPage.id}:todo0001`;
		rem.add(me, 'page_todo', todoSrc, { at: '2028-11-20T05:00:00Z' }, NOW);
		pages.trash(me, todoPage.id);

		// recWithPage's own page (trashed above) is purged while the DB host page stays live: the record is still there
		pages.purgeTrash(Date.now() + 31 * 86_400_000);
		expect(remRows('page_todo', todoSrc)).toEqual([]);
		expect(remRows('database_record', recWithPage.id)[0]?.status).toBe('scheduled');
		expect(rem.sourceInfo(me, 'database_record', recWithPage.id)?.live).toBe(true);

		// Also purge host DB page for a record with no page
		const recNoPage2 = dbs.addRecord(me, createdDb.id, {});
		rem.add(me, 'database_record', recNoPage2.id, { at: '2028-11-20T06:00:00Z' }, NOW);
		pages.trash(me, dbPage.id);
		pages.purgeTrash(Date.now() + 31 * 86_400_000);
		expect(remRows('database_record', recNoPage2.id)).toEqual([]);
	});

	it('Done rethrows non-404 errors and rolls back instead of marking the reminder sent', () => {
		const i = item('2026-11-20');
		const r = add(i.id, '1d');
		handle().sqlite.exec(
			`CREATE TRIGGER fail_item_update BEFORE UPDATE ON items WHEN NEW.id = '${i.id}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
		);
		expect(() => rem.actWithUndo(me, r.id, 'done', NOW)).toThrow(/boom/);
		expect(rem.list(me, 'planner_item', i.id).find((x) => x.id === r.id)?.status).toBe('scheduled');
		expect(items.getOwn(me, i.id)?.status).toBe('todo');
	});
});
