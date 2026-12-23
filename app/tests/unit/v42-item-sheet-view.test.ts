// The new item sheet's pure rules (docs/v4.2/ITEM-SHEET.md): what a time row shows is what it saves.
import { describe, expect, it } from 'vitest';
import {
	allReminders,
	blockFields,
	doneText,
	editBlock,
	shortHours,
	shortDay,
	showState,
	shownBlock,
} from '../../src/lib/item-sheet';
import type { BlockDTO } from '../../src/lib/types';

const KL = 'Asia/Kuala_Lumpur';
const NY = 'America/New_York';
const blk = (startAt: string, endAt: string, over: Partial<BlockDTO> = {}): BlockDTO => ({
	id: 'blk_a', label: 'x', type: null, startAt, endAt, status: 'todo', itemId: 'itm_a', itemType: null, editable: true, ...over,
}); // prettier-ignore

describe('blockFields', () => {
	it('shows the local day, start, end, and the end day only when it is another one', () => {
		expect(blockFields(blk('2031-06-04T02:00:00Z', '2031-06-04T03:00:00Z'), KL)).toEqual({
			day: '2031-06-04', start: '10:00', end: '11:00', endDay: '2031-06-04',
		}); // prettier-ignore
		expect(blockFields(blk('2031-06-04T14:00:00Z', '2031-06-04T23:00:00Z'), KL).endDay).toBe('2031-06-05');
	});
});

describe('editBlock', () => {
	const day = blk('2031-06-04T02:00:00Z', '2031-06-04T03:00:00Z'); // 10:00-11:00 KL
	const night = blk('2031-06-04T14:00:00Z', '2031-06-04T23:00:00Z'); // 22:00-07:00
	const long = blk('2031-06-04T02:00:00Z', '2031-06-06T04:00:00Z'); // 10:00, two days, 12:00

	it('refuses an emptied field', () => {
		for (const k of ['day', 'start', 'end', 'endDay'] as const)
			expect(editBlock(day, KL, { [k]: '' })).toBeNull();
	});
	it('an end at or before the start is the next day', () => {
		expect(editBlock(day, KL, { end: '09:00' })).toEqual({
			startAt: day.startAt,
			endAt: '2031-06-05T01:00:00Z',
		});
	});
	it('a new start turns an overnight block into a same-day one when the end is after it', () => {
		expect(editBlock(night, KL, { start: '06:00' })).toEqual({
			startAt: '2031-06-03T22:00:00Z', endAt: '2031-06-03T23:00:00Z',
		}); // prettier-ignore
		expect(editBlock(night, KL, { start: '23:00' })?.endAt).toBe(night.endAt);
	});
	it('a new day moves the end with it', () => {
		expect(editBlock(long, KL, { day: '2031-06-10' })).toEqual({
			startAt: '2031-06-10T02:00:00Z', endAt: '2031-06-12T04:00:00Z',
		}); // prettier-ignore
	});
	it('a block of 24 h or more keeps its shown end day', () => {
		expect(editBlock(long, KL, { end: '09:00' })?.endAt).toBe('2031-06-06T01:00:00Z');
		expect(editBlock(long, KL, { start: '13:00' })?.endAt).toBe(long.endAt);
		expect(editBlock(long, KL, { endDay: '2031-06-05' })?.endAt).toBe('2031-06-05T04:00:00Z');
	});
	it('the second 01:30 stays, and a new end on that day never adds a day', () => {
		const b = blk('2031-11-02T06:30:00Z', '2031-11-02T07:00:00Z'); // 01:30 EST (second) to 02:00
		expect(editBlock(b, NY, { end: '01:45' })).toEqual({ startAt: b.startAt, endAt: '2031-11-02T06:45:00Z' });
	});
});

describe('shownBlock', () => {
	const list = [
		blk('2031-06-01T02:00:00Z', '2031-06-01T03:00:00Z', { id: 'blk_old' }),
		blk('2031-06-09T02:00:00Z', '2031-06-09T03:00:00Z', { id: 'blk_next' }),
	];
	it('is the tapped one, else the first not over, else the last', () => {
		expect(shownBlock(list, KL, '2031-06-05', 'blk_old')?.id).toBe('blk_old');
		expect(shownBlock(list, KL, '2031-06-05')?.id).toBe('blk_next');
		expect(shownBlock(list, KL, '2032-01-01')?.id).toBe('blk_next');
		expect(shownBlock([], KL, '2031-01-01')).toBeNull();
	});
	it('a repeating block is one of its dates: the tapped one, else the next not skipped', () => {
		const series = [
			{ ...blk('2031-06-01T02:00:00Z', '2031-06-01T03:00:00Z', { id: 'blk_s', rrule: 'FREQ=DAILY' }), exdates: ['2031-06-05'] },
		]; // prettier-ignore
		expect(shownBlock(series, KL, '2031-06-05')).toMatchObject({
			id: 'blk_s@2031-06-06',
			startAt: '2031-06-06T02:00:00Z',
		});
		expect(shownBlock(series, KL, '2031-06-05', 'blk_s@2031-06-20')?.startAt).toBe('2031-06-20T02:00:00Z');
	});
});

describe('words', () => {
	it('show state comes from the date and the block', () => {
		expect(showState('2031-01-01', 0)).toBe('calendar');
		expect(showState(null, 2)).toBe('planner');
		expect(showState('2031-01-01', 1)).toBe('both');
		expect(showState(null, 0)).toBeNull();
	});
	it('short day and hours', () => {
		expect(shortDay('2031-06-04')).toBe('Wed 4 Jun');
		expect(shortHours('10:00', '13:00', false)).toBe('10–13');
		expect(shortHours('10:15', '11:00', false)).toBe('10:15–11');
		expect(shortHours('10:00', '13:00', true)).toBe('10am–1pm');
	});
	it('a ticked time says how many are left and the next day', () => {
		const list = [
			blk('2031-06-01T02:00:00Z', '2031-06-01T03:00:00Z', { id: 'a', status: 'done' }),
			blk('2031-06-04T02:00:00Z', '2031-06-04T03:00:00Z', { id: 'b' }),
			blk('2031-06-09T02:00:00Z', '2031-06-09T03:00:00Z', { id: 'c' }),
		];
		expect(doneText(list, KL, 'b')).toBe('Done. 1 left, Mon 9 Jun');
		expect(doneText(list.slice(0, 2), KL, 'b')).toBe('Done. All times done');
	});
});

describe('allReminders', () => {
	const r = (id: string, dueAt: string | null) => ({ id, kind: 'absolute' as const, offset: null, dueAt, status: 'scheduled' as const }); // prettier-ignore
	it("one list in due order; a block's reminder keeps its day; no due time goes last", () => {
		const out = allReminders([
			{ reminders: [r('item', '2031-06-05T00:00:00Z'), r('none', null)] },
			{ day: 'Wed 4 Jun', reminders: [r('block', '2031-06-04T00:00:00Z')] },
		]);
		expect(out.map((x) => [x.id, x.day])).toEqual([
			['block', 'Wed 4 Jun'],
			['item', undefined],
			['none', undefined],
		]);
	});
});
