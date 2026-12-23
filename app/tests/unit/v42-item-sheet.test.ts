// 4.2 item sheet, server side (docs/v4.2/ITEM-SHEET.md): "Show on", the page link and the block details.
// Driven through the real routes, so every rule is checked together with its refusal and its Undo.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb, fakeCookies } from './helpers';
import { call, dump, entries, newUser, type Reply } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import { agenda } from '../../src/lib/server/agenda';
import { getCalendar } from '../../src/lib/server/calendar';
import { itemView } from '../../src/lib/server/itemview';
import { nativeSync } from '../../src/lib/server/native';
import * as reminders from '../../src/lib/server/reminders';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as items from '../../src/lib/server/repo/items';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';
import * as keys from '../../src/lib/server/repo/sharekeys';
import { undo } from '../../src/lib/server/undo';
import { GET as calendarRoute } from '../../src/routes/api/calendar/+server';
import { load as homeLoad } from '../../src/routes/+page.server';
import { load as todayLoad } from '../../src/routes/today/+page.server';
import { load as weekLoad } from '../../src/routes/week/+page.server';
import type { BlockDTO } from '../../src/lib/types';

let user: App.SafeUser;
let me: string;
beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2026-12-09T02:00:00Z'), toFake: ['Date'] });
	freshDb();
	user = newUser('jeremy');
	me = user.id;
});
afterEach(() => vi.useRealTimers());

// the user is UTC+8: at(3) = 11:00 local
const D = '2026-12-09';
const at = (h: number, day = D) => `${day}T${String(h).padStart(2, '0')}:00:00Z`;

type Row = Record<string, unknown>;
const all = (sql: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(sql)
		.all(...a) as Row[];
const itemRow = (id: string) => all('SELECT * FROM items WHERE id = ?', id)[0] as Row;
const liveBlocks = (itemId: string) =>
	all('SELECT * FROM blocks WHERE item_id = ? AND deleted_at IS NULL ORDER BY start_at', itemId);

const mkItem = (over: Record<string, unknown> = {}) =>
	items.create(me, items.itemCreateSchema.parse({ title: 'Essay', ...over })).id;
const mkBlock = (itemId: string | null, startAt: string, over: Record<string, unknown> = {}) =>
	blocks.create(me, blocks.blockCreateSchema.parse({ itemId, startAt, ...(itemId ? {} : { label: 'Essay' }), ...over })); // prettier-ignore
/** a block with its own undated item */
const planned = (startAt: string, over: Record<string, unknown> = {}) => {
	const b = mkBlock(null, startAt, over);
	return { id: b.itemId as string, block: b.id };
};

const show = (id: string, body: unknown, who = user) =>
	call(who, 'POST /api/items/[id]/show', { params: { id }, body });
const patchItem = (id: string, body: unknown) =>
	call(user, 'PATCH /api/items/[id]', { params: { id }, body });

/** one user action, one Undo entry, and that Undo puts every table back */
async function undone(act: () => Promise<Reply>, check: (r: Reply) => void) {
	const before = dump();
	const n = entries(me);
	const r = await act();
	expect(r.status, JSON.stringify(r.body)).toBe(200);
	check(r);
	expect(entries(me)).toBe(n + 1);
	undo(me, r.undo?.id);
	expect(dump()).toEqual(before);
}

/** refused: the right code, and not one row or entry changed */
async function refused(act: () => Promise<Reply>, code: string, status = 400) {
	const before = dump();
	const n = entries(me);
	const r = await act();
	expect([r.status, r.body.error.code]).toEqual([status, code]);
	expect(r.body.error.message).toBeTruthy();
	expect(dump()).toEqual(before);
	expect(entries(me)).toBe(n);
	return r;
}

/** the calendar's days of one item */
const days = (id: string, from = '2026-12-01', to = '2027-01-10') =>
	items
		.inRange(all('SELECT calendar_id FROM items WHERE id = ?', id)[0]!.calendar_id as string, from, to)
		.filter((i) => (i.seriesId ?? i.id) === id)
		.map((i) => i.date);
/** the planner's starts of one item */
const starts = (id: string, from = '2026-12-01', to = '2027-01-10') =>
	blocks
		.inRange(itemRow(id).calendar_id as string, `${from}T00:00:00Z`, `${to}T00:00:00Z`)
		.filter((b) => b.itemId === id)
		.map((b) => b.startAt);

describe('Show on: Calendar', () => {
	it('a planned time becomes the date and time, the block goes to Trash', async () => {
		const { id, block } = planned(at(3));
		await undone(
			() => show(id, { on: 'calendar' }),
			(r) => {
				expect(r.body.item).toMatchObject({ date: D, time: '11:00', endDate: null });
				expect(liveBlocks(id)).toEqual([]);
				expect(all('SELECT deleted_batch FROM blocks WHERE id = ?', block)[0]?.deleted_batch).toBeTruthy();
				expect(itemRow(id).deleted_at).toBeNull();
			},
		);
	});

	it('takes the first upcoming time, not an old one', async () => {
		const { id } = planned(at(3, '2026-12-02'));
		mkBlock(id, at(5, '2026-12-15'));
		mkBlock(id, at(4, '2026-12-12'));
		await undone(
			() => show(id, { on: 'calendar', confirm: true }),
			() => expect(itemRow(id)).toMatchObject({ date: '2026-12-12', time: '12:00' }),
		);
	});

	it('with only past times it takes the last one', async () => {
		const { id } = planned(at(3, '2026-12-01'));
		mkBlock(id, at(4, '2026-12-03'));
		await show(id, { on: 'calendar', confirm: true });
		expect(itemRow(id)).toMatchObject({ date: '2026-12-03', time: '12:00' });
	});

	it('a dated item keeps its date and time', async () => {
		const id = mkItem({ date: '2026-12-20', time: '08:00' });
		mkBlock(id, at(3));
		await undone(
			() => show(id, { on: 'calendar' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: '2026-12-20', time: '08:00' });
				expect(liveBlocks(id)).toEqual([]);
			},
		);
	});

	it('a time of another day is not put on the kept date', async () => {
		const id = mkItem({ date: '2026-12-20' });
		mkBlock(id, at(3));
		await show(id, { on: 'calendar' });
		expect(itemRow(id)).toMatchObject({ date: '2026-12-20', time: null });
	});

	it('a block of several days keeps its last day', async () => {
		const { id } = planned(at(1), { endAt: at(9, '2026-12-11') });
		await show(id, { on: 'calendar' });
		expect(itemRow(id)).toMatchObject({ date: D, time: '09:00', end_date: '2026-12-11' });
	});

	it('more than one time: asks first, with the count', async () => {
		const { id } = planned(at(3));
		mkBlock(id, at(5));
		mkBlock(id, at(7));
		const r = await refused(() => show(id, { on: 'calendar' }), 'confirm_remove', 409);
		expect(r.body.error).toMatchObject({ count: 3, message: 'Remove 3 planned times?' });
		await undone(
			() => show(id, { on: 'calendar', confirm: true }),
			() => expect(liveBlocks(id)).toEqual([]),
		);
	});

	it('without a date and without a block there is nothing to take', async () => {
		const id = mkItem();
		await refused(() => show(id, { on: 'calendar' }), 'needs_date');
	});

	it('already there: nothing to undo', async () => {
		const id = mkItem({ date: D });
		const n = entries(me);
		const r = await show(id, { on: 'calendar' });
		expect([r.status, r.undo, entries(me)]).toEqual([200, undefined, n]);
	});
});

describe('Show on: Planner', () => {
	it('date and time become a block of the user’s length', async () => {
		user.blockMin = 45;
		const id = mkItem({ date: D, time: '14:30', type: 'Work' });
		await undone(
			() => show(id, { on: 'planner' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: null, time: null, end_date: null });
				expect(liveBlocks(id)).toMatchObject([
					{
						start_at: `${D}T06:30:00Z`,
						end_at: `${D}T07:15:00Z`,
						label: 'Essay',
						type: 'Work',
						status: 'todo',
					},
				]);
			},
		);
	});

	it('without a time it asks for one; with the sheet’s times it uses them', async () => {
		const id = mkItem({ date: D, endDate: '2026-12-11' });
		await refused(() => show(id, { on: 'planner' }), 'needs_time');
		await undone(
			() => show(id, { on: 'planner', startAt: at(5), endAt: at(7) }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: null, end_date: null });
				expect(liveBlocks(id)).toMatchObject([{ start_at: at(5), end_at: at(7) }]);
			},
		);
	});

	it('nothing chosen yet: the sheet’s time makes the block', async () => {
		const id = mkItem();
		await refused(() => show(id, { on: 'planner' }), 'needs_time');
		await show(id, { on: 'planner', startAt: at(5) });
		expect(liveBlocks(id)).toMatchObject([{ start_at: at(5), end_at: at(6) }]);
		expect(itemRow(id).date).toBeNull();
	});

	it('an item that has a block only loses the date', async () => {
		const id = mkItem({ date: '2026-12-20', time: '08:00' });
		mkBlock(id, at(3));
		await undone(
			() => show(id, { on: 'planner', startAt: at(9) }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: null, time: null });
				expect(liveBlocks(id)).toMatchObject([{ start_at: at(3) }]);
			},
		);
	});

	it('a bad time leaves everything', async () => {
		const id = mkItem({ date: D });
		await refused(() => show(id, { on: 'planner', startAt: at(5), endAt: at(5) }), 'bad_request');
		await refused(() => show(id, { on: 'planner', endAt: at(5) }), 'bad_request');
		await refused(() => show(id, { on: 'month' }), 'bad_request');
		await refused(() => show(id, { on: 'planner', extra: 1 }), 'bad_request');
	});
});

describe('Show on: Both', () => {
	it('adds the block to a dated item', async () => {
		const id = mkItem({ date: D, time: '14:00' });
		await undone(
			() => show(id, { on: 'both' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: D, time: '14:00' });
				expect(liveBlocks(id)).toMatchObject([{ start_at: at(6), end_at: at(7) }]);
			},
		);
	});

	it('asks for a time when the date has none', async () => {
		const id = mkItem({ date: D });
		await refused(() => show(id, { on: 'both' }), 'needs_time');
		await show(id, { on: 'both', startAt: at(5) });
		expect(liveBlocks(id)).toMatchObject([{ start_at: at(5) }]);
		expect(itemRow(id)).toMatchObject({ date: D, time: null });
	});

	it('adds the date to a planned item and removes no time', async () => {
		const { id } = planned(at(3, '2026-12-12'));
		mkBlock(id, at(5, '2026-12-15'));
		await undone(
			() => show(id, { on: 'both' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: '2026-12-12', time: '11:00' });
				expect(liveBlocks(id)).toHaveLength(2);
			},
		);
	});

	it('nothing chosen yet: block and date from the sheet’s time', async () => {
		const id = mkItem();
		await refused(() => show(id, { on: 'both' }), 'needs_time');
		await undone(
			() => show(id, { on: 'both', startAt: at(5) }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: D, time: '13:00' });
				expect(liveBlocks(id)).toMatchObject([{ start_at: at(5) }]);
			},
		);
	});
});

describe('repeats travel', () => {
	const amsterdam = () => {
		handle().sqlite.prepare(`UPDATE users SET timezone = 'Europe/Amsterdam' WHERE id = ?`).run(me);
		user.timezone = 'Europe/Amsterdam';
	};

	it('a repeating block gives the item the same rule, first day and skipped dates, over a clock change', async () => {
		amsterdam();
		vi.setSystemTime(new Date('2027-03-01T08:00:00Z'));
		// Sunday and Monday 15:00; clocks go forward on 28 March
		const { id, block } = planned('2027-03-21T14:00:00Z', { rrule: 'FREQ=WEEKLY;BYDAY=MO,SU;COUNT=6' });
		blocks.softDelete(me, `${block}@2027-03-29`, 'this');
		const want = ['2027-03-21', '2027-03-22', '2027-03-28', '2027-04-04', '2027-04-05'];
		expect(starts(id, '2027-03-01', '2027-05-01').map((s) => s.slice(0, 10))).toEqual(want);
		await undone(
			() => show(id, { on: 'calendar' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: '2027-03-21', time: '15:00', rrule: 'FREQ=WEEKLY;BYDAY=MO,SU;COUNT=6', exdates: '["2027-03-29"]' }); // prettier-ignore
				expect(days(id, '2027-03-01', '2027-05-01')).toEqual(want);
				expect(liveBlocks(id)).toEqual([]);
			},
		);
	});

	it('a repeating item gives the block the same, and every date keeps its wall clock', async () => {
		amsterdam();
		vi.setSystemTime(new Date('2027-03-01T08:00:00Z'));
		const id = mkItem({ date: '2027-03-21', time: '15:00', rrule: 'FREQ=WEEKLY;UNTIL=20270411' });
		items.skip(me, `${id}@2027-04-04`);
		await undone(
			() => show(id, { on: 'planner' }),
			() => {
				expect(itemRow(id)).toMatchObject({ date: null, time: null, rrule: null, exdates: null });
				expect(liveBlocks(id)).toMatchObject([{ rrule: 'FREQ=WEEKLY;UNTIL=2027-04-11', exdates: '["2027-04-04"]' }]); // prettier-ignore
				// summer time from 28 March: still 15:00 on the wall
				expect(starts(id, '2027-03-01', '2027-05-01')).toEqual(['2027-03-21T14:00:00Z', '2027-03-28T13:00:00Z', '2027-04-11T13:00:00Z']); // prettier-ignore
			},
		);
	});

	it('a time that does not exist on the first day is refused, not moved', async () => {
		amsterdam();
		vi.setSystemTime(new Date('2027-03-01T08:00:00Z'));
		const id = mkItem({ date: '2027-03-28', time: '02:30', rrule: 'FREQ=WEEKLY' });
		await refused(() => show(id, { on: 'planner' }), 'repeat_cannot_move');
	});

	it('a repeating item cannot start on another day than its own', async () => {
		const id = mkItem({ date: D, rrule: 'FREQ=DAILY' });
		await refused(() => show(id, { on: 'planner', startAt: at(5, '2026-12-10') }), 'repeat_cannot_move');
		await show(id, { on: 'planner', startAt: at(5) });
		expect(liveBlocks(id)).toMatchObject([{ start_at: at(5), rrule: 'FREQ=DAILY' }]);
	});

	it('Both repeats on both sides, and each way back keeps the rule', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=WEEKLY;BYDAY=WE' });
		await show(id, { on: 'both' });
		expect(liveBlocks(id)).toMatchObject([{ rrule: 'FREQ=WEEKLY;BYDAY=WE' }]);
		await undone(
			() => show(id, { on: 'planner' }),
			() => expect([itemRow(id).rrule, liveBlocks(id).length]).toEqual([null, 1]),
		);
		await undone(
			() => show(id, { on: 'calendar' }),
			() => expect([itemRow(id).rrule, liveBlocks(id).length]).toEqual(['FREQ=WEEKLY;BYDAY=WE', 0]),
		);
	});

	it('Both on a repeating block gives the item the rule too', async () => {
		const { id } = planned(at(3), { rrule: 'FREQ=DAILY;COUNT=3' });
		await undone(
			() => show(id, { on: 'both' }),
			() => expect(days(id)).toEqual([D, '2026-12-10', '2026-12-11']),
		);
	});

	it('a date of its own on another day than the repeat starts: refused', async () => {
		const id = mkItem({ date: '2026-12-20' });
		mkBlock(id, at(3), { rrule: 'FREQ=WEEKLY' });
		await refused(() => show(id, { on: 'calendar' }), 'repeat_cannot_move');
	});

	it('two repeating times cannot be one repeat', async () => {
		const { id } = planned(at(3), { rrule: 'FREQ=WEEKLY' });
		mkBlock(id, at(5, '2026-12-11'), { rrule: 'FREQ=WEEKLY' });
		await refused(() => show(id, { on: 'calendar', confirm: true }), 'repeat_cannot_move');
		await refused(() => show(id, { on: 'both' }), 'repeat_cannot_move');
	});

	it('a repeating item with planned times of its own cannot drop its date', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=WEEKLY' });
		mkBlock(id, at(3));
		await refused(() => show(id, { on: 'planner' }), 'repeat_cannot_move');
	});

	it('"after I finish it" stays off the planner', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=DAILY' });
		await patchItem(id, { repeatFromCompletion: true });
		await refused(() => show(id, { on: 'planner' }), 'repeat_after_finish');
		await refused(() => show(id, { on: 'both' }), 'repeat_after_finish');
		expect((await show(id, { on: 'calendar' })).status).toBe(200);
	});

	it('one date of a series means the whole series; a made-up date is 404', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=WEEKLY' });
		expect((await show(`${id}@2026-12-10`, { on: 'planner' })).status).toBe(404);
		const r = await show(`${id}@2026-12-16`, { on: 'planner' });
		expect(r.status).toBe(200);
		expect(starts(id)[0]).toBe(at(6));
	});
});

describe('status rules still hold', () => {
	it('a done item gets a done block', async () => {
		const id = mkItem({ date: D, time: '14:00', status: 'done' });
		await undone(
			() => show(id, { on: 'planner' }),
			() => {
				expect(itemRow(id).status).toBe('done');
				expect(liveBlocks(id)).toMatchObject([{ status: 'done' }]);
			},
		);
		await show(id, { on: 'both' });
		expect(itemRow(id).status).toBe('done');
	});

	it('a done series that stops repeating opens again while it has an open time', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=WEEKLY', status: 'done' });
		mkBlock(id, at(6), { rrule: 'FREQ=WEEKLY' });
		mkBlock(id, at(8));
		await undone(
			() => patchItem(id, { date: null }),
			() => expect(itemRow(id).status).toBe('todo'),
		);
	});

	it('a done series moved to Planner is open: a repeating time never finishes it', async () => {
		const id = mkItem({ date: D, time: '14:00', rrule: 'FREQ=WEEKLY', status: 'done' });
		await undone(
			() => show(id, { on: 'planner' }),
			() => expect([itemRow(id).status, liveBlocks(id)[0]?.status]).toEqual(['todo', 'todo']),
		);
	});

	it('a ticked block leaves a done item with its date', async () => {
		const { id, block } = planned(at(3));
		await call(user, 'PATCH /api/blocks/[id]', { params: { id: block }, body: { status: 'done' } });
		await show(id, { on: 'calendar' });
		expect(itemRow(id).status).toBe('done');
	});
});

describe('reminders', () => {
	const rems = () =>
		all('SELECT source_type, source_id, due_at, status FROM reminders ORDER BY due_at, source_id');
	const FAR = '2026-12-20';

	it('to Planner they move to the block and Undo puts them back', async () => {
		const id = mkItem({ date: FAR, time: '14:00' });
		reminders.add(me, 'planner_item', id, { offset: '1d' });
		await undone(
			() => show(id, { on: 'planner' }),
			(r) => {
				expect(rems()).toEqual([{ source_type: 'planner_block', source_id: liveBlocks(id)[0]?.id, due_at: '2026-12-19T06:00:00Z', status: 'scheduled' }]); // prettier-ignore
				expect(r.body.reminders).toEqual({ changed: 0, dropped: 0 });
			},
		);
	});

	it('a new time for them is said', async () => {
		const id = mkItem({ date: FAR });
		reminders.add(me, 'planner_item', id, { offset: '1d' });
		const r = await show(id, { on: 'planner', startAt: at(6, FAR) });
		expect(r.body.reminders).toEqual({ changed: 1, dropped: 0 });
		expect(rems()).toMatchObject([{ due_at: '2026-12-19T06:00:00Z', status: 'scheduled' }]);
	});

	it('one that can no longer fire is said', async () => {
		const id = mkItem({ date: FAR, time: '14:00' });
		reminders.add(me, 'planner_item', id, { offset: '1w' });
		const r = await show(id, { on: 'planner', startAt: at(6, '2026-12-10') });
		expect(r.body.reminders).toEqual({ changed: 0, dropped: 1 });
	});

	it('an exact-time reminder of a single date stays with the item', async () => {
		const id = mkItem({ date: FAR, time: '14:00' });
		reminders.add(me, 'planner_item', id, { at: at(1, '2026-12-18') });
		await show(id, { on: 'planner' });
		expect(rems()).toMatchObject([{ source_type: 'planner_item', status: 'scheduled' }]);
	});

	it('to Calendar the block’s reminder moves to the item', async () => {
		const { id, block } = planned(at(6, FAR));
		reminders.add(me, 'planner_block', block, { offset: '2h' });
		await undone(
			() => show(id, { on: 'calendar' }),
			(r) => {
				expect(rems()).toEqual([{ source_type: 'planner_item', source_id: id, due_at: at(4, FAR), status: 'scheduled' }]); // prettier-ignore
				expect(r.body.reminders).toEqual({ changed: 0, dropped: 0 });
			},
		);
	});

	it('the reminder of a removed extra time is said', async () => {
		const { id } = planned(at(6, FAR));
		const extra = mkBlock(id, at(6, '2026-12-22')).id;
		reminders.add(me, 'planner_block', extra, { offset: '2h' });
		await undone(
			() => show(id, { on: 'calendar', confirm: true }),
			(r) => {
				expect(r.body.reminders).toEqual({ changed: 0, dropped: 1 });
				expect(rems()).toMatchObject([{ status: 'cancelled' }]);
			},
		);
	});

	it('the same reminder on both sides ends up once', async () => {
		const id = mkItem({ date: FAR, time: '14:00' });
		const block = mkBlock(id, at(6, FAR)).id;
		reminders.add(me, 'planner_item', id, { offset: '1d' });
		reminders.add(me, 'planner_block', block, { offset: '1d' });
		const r = await show(id, { on: 'planner' });
		expect(r.body.reminders).toEqual({ changed: 0, dropped: 0 });
		expect(rems().filter((x) => x.status === 'scheduled')).toHaveLength(1);
	});

	it('an exact-time reminder that would start repeating is said', async () => {
		const id = mkItem();
		reminders.add(me, 'planner_item', id, { at: at(1, '2026-12-18') });
		mkBlock(id, at(6, FAR), { rrule: 'FREQ=WEEKLY' });
		const r = await show(id, { on: 'both' });
		expect(r.body.reminders).toEqual({ changed: 1, dropped: 0 });
	});

	it('a repeating item’s reminders follow the repeat to the block', async () => {
		const id = mkItem({ date: FAR, time: '14:00', rrule: 'FREQ=WEEKLY' });
		reminders.add(me, 'planner_item', id, { offset: '1d' });
		reminders.add(me, 'planner_item', id, { at: at(1, '2026-12-19') });
		await show(id, { on: 'planner' });
		expect(rems().map((r) => r.source_type)).toEqual(['planner_block', 'planner_block']);
		await show(id, { on: 'calendar' });
		expect(rems().map((r) => [r.source_type, r.status])).toEqual([['planner_item', 'scheduled'], ['planner_item', 'scheduled']]); // prettier-ignore
	});
});

const mkPage = (owner = me, title = 'Lecture notes') => pages.create(owner, { title, parentId: null }).id;
const viewOf = (id: string) => itemView(user, id).item;

describe('page link', () => {
	it('create and patch store it; the item says the page', async () => {
		const page = mkPage();
		const r = await call(user, 'POST /api/items', { body: { title: 'Essay', pageId: page } });
		const id = r.body.item.id as string;
		const ref = { id: page, title: 'Lecture notes', icon: null };
		expect(r.body.item).toMatchObject({ pageId: page, page: ref });
		expect(viewOf(id)).toMatchObject({ pageId: page, page: ref });
		await undone(
			() => patchItem(id, { pageId: null }),
			(p) => expect([p.body.item.pageId, itemRow(id).page_id]).toEqual([undefined, null]),
		);
	});

	it('only a page the user can open', async () => {
		const other = newUser('neina');
		const theirs = mkPage(other.id, 'Private');
		const id = mkItem();
		await refused(() => patchItem(id, { pageId: theirs }), 'not_found', 404);
		await refused(() => call(user, 'POST /api/items', { body: { title: 'x', pageId: theirs } }), 'not_found', 404); // prettier-ignore
		shares.put('page', other.id, theirs, { username: 'jeremy', permission: 'view' });
		expect((await patchItem(id, { pageId: theirs })).body.item.page).toMatchObject({ title: 'Private' });
	});

	it('a page in Trash or no longer shared: said, without its title', async () => {
		const other = newUser('neina');
		const theirs = mkPage(other.id, 'Private');
		const [share] = shares.put('page', other.id, theirs, { username: 'jeremy', permission: 'view' });
		const mine = mkPage();
		const a = mkItem({ pageId: mine });
		const b = mkItem({ pageId: theirs });
		pages.trash(me, mine);
		shares.revoke('page', other.id, theirs, share!.id);
		expect(viewOf(a).page).toEqual({ id: mine, gone: 'trash' });
		expect(viewOf(b).page).toEqual({ id: theirs, gone: 'unavailable' });
		// the link stays, and saving the row as it is does not fail
		expect((await patchItem(b, { pageId: theirs, title: 'Still' })).status).toBe(200);
	});

	it('a copy keeps the link like the notes, unless the page is out of reach', async () => {
		const page = mkPage();
		const id = mkItem({ pageId: page, date: D });
		const copy = () => call(user, 'POST /api/items/[id]/duplicate', { params: { id }, body: { date: D } });
		expect((await copy()).body.item.pageId).toBe(page);
		pages.trash(me, page);
		const r = await copy();
		expect([r.status, r.body.item.pageId]).toEqual([201, undefined]);
	});

	it('one date edited apart, or a series split, keeps the link', async () => {
		const page = mkPage();
		const id = mkItem({ pageId: page, date: D, rrule: 'FREQ=DAILY' });
		pages.trash(me, page);
		const one = await patchItem(`${id}@2026-12-10`, { title: 'Apart', scope: 'this' });
		const rest = await patchItem(`${id}@2026-12-12`, { title: 'Later', scope: 'following' });
		expect([one.status, rest.status]).toEqual([200, 200]);
		expect([itemRow(one.body.item.id).page_id, itemRow(rest.body.item.id).page_id]).toEqual([page, page]);
	});
});

describe('notes, page and part on calendar blocks', () => {
	const range = [D, '2026-12-16'] as const;
	const api = async (who: App.SafeUser) => {
		const url = new URL(`http://localhost/api/calendar?from=${range[0]}&to=${range[1]}`);
		const res = await calendarRoute({ locals: { user: who }, params: {}, url, request: new Request(url), cookies: fakeCookies() } as never); // prettier-ignore
		return (await res.json()) as { blocks: BlockDTO[] };
	};
	const load = (fn: unknown, path: string) =>
		(fn as (e: unknown) => unknown)({ locals: { user }, url: new URL(`http://localhost${path}`) });
	const setup = () => {
		const page = mkPage();
		const id = mkItem({ type: 'Work', notes: `secret ${'é'.repeat(600)}`, pageId: page });
		mkBlock(id, at(3));
		mkBlock(id, at(5));
		return { id, page };
	};

	it('own blocks carry the first 500 characters, the page and which part they are', async () => {
		const { page } = setup();
		const got = (await api(user)).blocks;
		expect(got.map((b) => b.part)).toEqual([{ n: 1, of: 2 }, { n: 2, of: 2 }]); // prettier-ignore
		expect([...(got[0]?.notes ?? '')]).toHaveLength(500);
		expect(got[0]?.page).toEqual({ id: page, title: 'Lecture notes', icon: null });
	});

	it('one block: no part; my own page in Trash is said without its title', async () => {
		const { id, page } = setup();
		blocks.softDelete(me, liveBlocks(id)[1]?.id as string);
		pages.trash(me, page);
		const [b] = (await api(user)).blocks;
		expect([b?.part, b?.page, b?.notes?.startsWith('secret')]).toEqual([undefined, { id: page, gone: 'trash' }, true]); // prettier-ignore
	});

	it('Home, Today and Week get them', () => {
		setup();
		const home = load(homeLoad, '/') as { planner: { blocks: BlockDTO[] } };
		const today = load(todayLoad, '/today') as { cal: { blocks: BlockDTO[] } };
		const week = load(weekLoad, '/week') as { cal: { blocks: BlockDTO[] } };
		for (const list of [home.planner.blocks, today.cal.blocks, week.cal.blocks])
			expect(list[0]?.notes).toMatch(/^secret/);
	});

	it.each(['busy', 'none'] as const)('a partner (%s) never gets them', async (hiddenAs) => {
		const partner = newUser('neina');
		keys.redeem(partner.id, keys.create(me, { types: ['Work', 'Blocks'], hiddenAs, expiry: '7d' }).code);
		setup();
		const theirs = (await api(partner)).blocks;
		expect(theirs).toHaveLength(2);
		for (const b of theirs) expect([b.notes, b.page, b.part]).toEqual([undefined, undefined, undefined]);
		expect(JSON.stringify(getCalendar(partner, ...range))).not.toMatch(/secret|Lecture|pg_/);
	});

	it('a partner gets none of it after a new time, a move, a resize, a tick or a trashed page', async () => {
		const partner = newUser('neina');
		keys.redeem(partner.id, keys.create(me, { types: ['Work', 'Blocks'], hiddenAs: 'busy', expiry: '7d' }).code); // prettier-ignore
		const { id, page } = setup();
		const clean = async () => {
			const got = await api(partner);
			expect(got.blocks.length).toBeGreaterThan(1);
			for (const b of got.blocks)
				expect([b.notes, b.page, b.part]).toEqual([undefined, undefined, undefined]);
			expect(JSON.stringify(got)).not.toMatch(/secret|Lecture|pg_/);
		};
		const first = () => liveBlocks(id)[0]?.id as string;
		mkBlock(id, at(7));
		await clean();
		blocks.patch(me, first(), { startAt: at(1), endAt: at(2) });
		await clean();
		blocks.patch(me, first(), { endAt: at(3) });
		await clean();
		blocks.cycle(me, first());
		await clean();
		pages.trash(me, page);
		await clean();
	});

	it.each([
		[true, 'Busy'],
		[false, 'Payslip'],
	])('a copy of a dated item is as secret as it was (%s)', async (secret, shown) => {
		const partner = newUser('neina');
		keys.redeem(partner.id, keys.create(me, { types: ['Work', 'Blocks'], hiddenAs: 'none', expiry: '7d' }).code); // prettier-ignore
		const id = mkItem({ title: 'Payslip', type: 'Work', date: D, private: secret });
		const r = await call(user, 'POST /api/items/[id]/duplicate', { params: { id }, body: { date: '2026-12-10' } }); // prettier-ignore
		expect([r.status, r.body.item.private]).toEqual([201, secret]);
		const copy = getCalendar(partner, ...range).items.filter((i) => i.date === '2026-12-10');
		expect(copy.map((i) => i.title)).toEqual([shown]);
		if (secret) expect(JSON.stringify(getCalendar(partner, ...range))).not.toContain('Payslip');
	});

	it('widgets and the feed data never carry them', () => {
		setup();
		expect(JSON.stringify(agenda(user, ...range))).not.toMatch(/secret|Lecture/);
		expect(JSON.stringify(nativeSync(user))).not.toMatch(/secret|Lecture/);
	});
});

describe('someone else', () => {
	it('gets 404 and changes nothing', async () => {
		const other = newUser('neina');
		const id = mkItem({ date: D, time: '14:00' });
		await refused(() => show(id, { on: 'planner' }, other), 'not_found', 404);
	});
});
