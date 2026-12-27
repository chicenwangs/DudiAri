// 4.2 Add: POST /api/quickadd { add: {...} } (docs/v4.2/ADD-SHEET.md §Server).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as itemTypes from '../../src/lib/server/repo/itemtypes';
import * as shares from '../../src/lib/server/repo/shares';

let me: App.SafeUser;
beforeEach(() => {
	freshDb();
	me = newUser('jeremy');
});

let n = 0;
const fields = (over: Record<string, unknown> = {}) => ({
	key: `add_${++n}_${Math.random().toString(36).slice(2)}`,
	title: 'Dinner',
	date: '2030-03-15',
	start: 18 * 60,
	end: 19 * 60 + 30,
	on: 'both',
	type: null,
	reminders: [] as unknown[],
	...over,
});
const send = (add: unknown, user = me) => call(user, 'POST /api/quickadd', { body: { add } });
const count = (table: string) =>
	(handle().sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const counts = () => [count('items'), count('blocks'), count('reminders'), count('undo_actions')];
const row = (table: string, id: string) =>
	handle().sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown>;
const newPage = async (user: App.SafeUser) =>
	(await call(user, 'POST /api/pages', { body: { title: 'Secret plans', parentId: null } })).body.page
		.id as string;

describe('add: what gets made', () => {
	it('both: dated item + linked block in UTC, one undo entry that takes back everything', async () => {
		const before = dump();
		const r = await send(fields({ reminders: [{ offset: '1d' }, { at: '2030-03-15T01:00:00Z' }] }));
		expect(r.status).toBe(201);
		expect(r.body.item).toMatchObject({ title: 'Dinner', date: '2030-03-15', time: '18:00' });
		expect(r.body.block).toMatchObject({
			itemId: r.body.item.id,
			startAt: '2030-03-15T10:00:00Z',
			endAt: '2030-03-15T11:30:00Z',
		});
		expect(r.body).toMatchObject({ target: 'both', warnings: [], reminders: ['1d', '2030-03-15T01:00:00Z'] });
		expect([count('items'), count('blocks'), count('reminders')]).toEqual([1, 1, 2]);
		expect(entries(me.id)).toBe(1);
		expect((await call(me, 'POST /api/undo', { body: { id: r.undo!.id } })).status).toBe(200);
		expect(dump()).toEqual(before);
	});

	it('planner: a block with its own undated item, which holds the notes, type and page', async () => {
		const type = itemTypes.create(me.id, { name: 'Social', bg: '#ff0000' }).key;
		const pageId = await newPage(me);
		const r = await send(
			fields({ on: 'planner', type, notes: 'bring wine', pageId, reminders: [{ offset: '15min' }] }),
		);
		expect(r.status).toBe(201);
		expect(r.body.item).toMatchObject({ title: 'Dinner', date: null, time: null, type, pageId });
		expect(r.body.block).toMatchObject({ itemId: r.body.item.id, label: 'Dinner', type });
		expect(row('items', r.body.item.id).notes).toBe('bring wine');
		// no date on the item: the reminder counts from the block
		expect(handle().sqlite.prepare('SELECT source_type, due_at FROM reminders').get()).toEqual({
			source_type: 'planner_block',
			due_at: '2030-03-15T09:45:00Z',
		});
		expect([count('items'), count('blocks')]).toEqual([1, 1]);
	});

	it('calendar: a dated item and no block; no start = all day', async () => {
		const timed = await send(fields({ on: 'calendar' }));
		expect(timed.body.item).toMatchObject({ date: '2030-03-15', time: '18:00' });
		expect(timed.body.block).toBeNull();
		const allDay = await send(fields({ on: 'calendar', start: undefined, end: undefined }));
		expect(allDay.body.item).toMatchObject({ date: '2030-03-15', time: null });
		expect(count('blocks')).toBe(0);
	});

	it('planner or both without a start is refused with a plain sentence, nothing saved', async () => {
		for (const on of ['planner', 'both']) {
			const r = await send(fields({ on, start: undefined, end: undefined }));
			expect(r.status).toBe(400);
			expect(r.body.error.message).toBe('Pick a start time: the planner needs one.');
		}
		expect(counts()).toEqual([0, 0, 0, 0]);
	});

	it('a repeat goes on the item and on the block, as the typed form does', async () => {
		const rrule = 'FREQ=DAILY';
		const both = await send(fields({ rrule }));
		expect(both.body.item.rrule).toBe(rrule);
		expect(both.body.block.rrule).toBe(rrule);
		const planner = await send(fields({ on: 'planner', rrule }));
		expect(planner.body.item.rrule).toBeUndefined();
		expect(planner.body.block.rrule).toBe(rrule);
		const cal = await send(fields({ on: 'calendar', rrule }));
		expect(cal.body.item.rrule).toBe(rrule);
		expect(cal.body.block).toBeNull();
	});

	it('uses the owner zone across a clock change', async () => {
		const london = { ...me, timezone: 'Europe/London' };
		handle().sqlite.prepare('UPDATE users SET timezone = ? WHERE id = ?').run('Europe/London', me.id);
		// 2030-03-31: 01:00 becomes 02:00
		const a = await send(fields({ date: '2030-03-31', start: 30, end: 150 }), london);
		expect(a.body.block).toMatchObject({ startAt: '2030-03-31T00:30:00Z', endAt: '2030-03-31T01:30:00Z' });
		expect(a.body.item).toMatchObject({ date: '2030-03-31', time: '00:30' });
		const b = await send(fields({ date: '2030-03-30', start: 1380, end: 1620 }), london);
		expect(b.body.block).toMatchObject({ startAt: '2030-03-30T23:00:00Z', endAt: '2030-03-31T02:00:00Z' });
	});

	it('a reminder that already passed is a warning; no default reminder is added by itself', async () => {
		const r = await send(fields({ reminders: [{ at: '2020-01-01T00:00:00Z' }] }));
		expect(r.status).toBe(201);
		expect(r.body.warnings).toContain(
			'Reminder 2020-01-01T00:00:00Z: That reminder time has already passed.',
		);
		expect(count('reminders')).toBe(0);
		await send(fields(), { ...me, defaultReminder: '1d' });
		expect(count('reminders')).toBe(0);
	});

	it('Undo still works after one of the new reminders has fired', async () => {
		const r = await send(fields({ reminders: [{ offset: '1d' }] }));
		handle().sqlite.prepare(`UPDATE reminders SET status = 'sent', sent_at = '2030-03-14T10:00:00Z'`).run();
		expect((await call(me, 'POST /api/undo', { body: { id: r.undo!.id } })).status).toBe(200);
		expect([count('items'), count('blocks'), count('reminders')]).toEqual([0, 0, 0]);
	});
});

describe('add: key', () => {
	it('the same key again gets the first answer and makes nothing', async () => {
		const add = fields({ reminders: [{ offset: '1d' }] });
		const a = await send(add);
		const made = counts();
		const b = await send(add);
		expect(b.status).toBe(201);
		expect(b.body).toEqual(a.body);
		expect(counts()).toEqual(made);
	});
	it('two requests together make one', async () => {
		const add = fields();
		const [a, b] = await Promise.all([send(add), send(add)]);
		expect(b.body).toEqual(a.body);
		expect([count('items'), count('blocks')]).toEqual([1, 1]);
	});
	it('another user with the same key gets their own; a refused add is not remembered', async () => {
		const add = fields();
		const refused = await send({ ...add, start: undefined, end: undefined });
		expect(refused.status).toBe(400);
		expect((await send(add)).status).toBe(201);
		const other = await send(add, newUser('alex'));
		expect(other.status).toBe(201);
		expect(count('items')).toBe(2);
	});
});

describe('add: what is refused', () => {
	it("another user's type or page answers like an unknown one", async () => {
		const other = newUser('alex');
		const theirType = itemTypes.create(other.id, { name: 'Hidden', bg: '#00ff00' }).key;
		const theirPage = await newPage(other);
		const foreignType = await send(fields({ type: theirType }));
		const unknownType = await send(fields({ type: 'T_nothing' }));
		const foreignPage = await send(fields({ pageId: theirPage }));
		const unknownPage = await send(fields({ pageId: 'pg_000000000000' }));
		expect([foreignType.status, foreignType.body]).toEqual([unknownType.status, unknownType.body]);
		expect([foreignPage.status, foreignPage.body]).toEqual([unknownPage.status, unknownPage.body]);
		expect([foreignType.status, foreignPage.status]).toEqual([400, 404]);
		expect(JSON.stringify([foreignType.body, foreignPage.body])).not.toMatch(/Hidden|Secret|alex/);
		expect([count('items'), count('blocks')]).toEqual([0, 0]);
		// a page I may only read can be linked, as in the item sheet
		shares.put('page', other.id, theirPage, { username: 'jeremy', permission: 'view' });
		expect((await send(fields({ pageId: theirPage }))).status).toBe(201);
	});

	it.each([
		['an extra field', { owner: 'x' }, /owner/],
		['a 201 character title', { title: 'x'.repeat(201) }, /^Title can be at most 200 characters\.$/],
		['an empty title', { title: '  ' }, /^Title needed$/],
		['a bad repeat', { rrule: 'every day' }, /rrule/],
		['an end before the start', { end: 60 }, /^The end must be after the start\.$/],
		['a block under 15 min', { end: 18 * 60 + 5 }, /15 min/],
		['a block over 7 days', { end: 18 * 60 + 8 * 1440 }, /7 days|end/],
		['a bad date', { date: '2030-02-30' }, /date/],
		['a bad key', { key: 'no spaces allowed' }, /key/],
		['an unknown reminder', { reminders: [{ offset: '1d', at: '2030-01-01T00:00:00Z' }] }, /reminders/],
	])('%s', async (_name, over, message) => {
		const r = await send(fields(over));
		expect(r.status).toBe(400);
		expect(r.body.error.message).toMatch(message);
		expect(counts()).toEqual([0, 0, 0, 0]);
	});

	it('text and add together are refused', async () => {
		const r = await call(me, 'POST /api/quickadd', { body: { text: 'gym 6pm', add: fields() } });
		expect(r.status).toBe(400);
		expect(counts()).toEqual([0, 0, 0, 0]);
	});
});
