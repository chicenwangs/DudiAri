// Owner timetable (2026-12-01): a planner block repeats (blocks.rrule/exdates), never shows on the Month
// calendar, and each date can be ticked, moved or deleted on its own, from a date on, or for the whole series.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as calendars from '../../src/lib/server/repo/calendars';
import { parseQuickAdd } from '../../src/lib/quickadd';
import { localToUtc, utcToLocal } from '../../src/lib/time';

const TZ = 'Asia/Kuala_Lumpur'; // the default zone of a new account
let me: string;
let cal: string;
const at = (date: string, hhmm: string) => localToUtc(date, hhmm, TZ);
const week = (from: string, to: string) => blocks.inRange(cal, at(from, '00:00'), at(to, '00:00'));

beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'J',
		passwordHash: 'x',
		role: 'member',
	}).id;
	cal = calendars.defaultFor(me).id;
});

/** Fridays 15:00–17:00 for 14 weeks from Fri 4 Dec 2026 */
const lecture = () =>
	blocks.create(
		me,
		blocks.blockCreateSchema.parse({
			label: 'Lecture',
			startAt: at('2026-12-04', '15:00'),
			endAt: at('2026-12-04', '17:00'),
			rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=14',
		}),
	);

describe('repeating planner blocks', () => {
	it('shows every date in range at the same wall-clock time, and stops after COUNT', () => {
		const s = lecture();
		const dec = week('2026-12-01', '2027-01-01');
		expect(dec.map((b) => b.id)).toEqual([
			`${s.id}@2026-12-04`,
			`${s.id}@2026-12-11`,
			`${s.id}@2026-12-18`,
			`${s.id}@2026-12-25`,
		]);
		expect(dec[1]).toMatchObject({ startAt: at('2026-12-11', '15:00'), endAt: at('2026-12-11', '17:00'), seriesId: s.id }); // prettier-ignore
		// 14 Fridays: the last is 5 Mar 2027
		expect(week('2027-03-01', '2027-03-08')).toHaveLength(1);
		expect(week('2027-03-08', '2027-03-15')).toHaveLength(0);
	});

	it('ticking one date detaches it; the series stays todo', () => {
		const s = lecture();
		const done = blocks.cycle(me, `${s.id}@2026-12-11`);
		expect(done.id).not.toBe(s.id);
		expect(done.rrule).toBeNull();
		const dec = week('2026-12-07', '2026-12-21');
		expect(dec.map((b) => [b.id, b.status])).toEqual([
			[done.id, 'doing'],
			[`${s.id}@2026-12-18`, 'todo'],
		]);
	});

	it('this / following / all for a move and a delete', () => {
		const s = lecture();
		// this: the 18th moves to Thursday 17th, the series keeps its Fridays
		const moved = blocks.patch(me, `${s.id}@2026-12-18`, {
			startAt: at('2026-12-17', '10:00'),
			endAt: at('2026-12-17', '12:00'),
			scope: 'this',
		});
		expect(moved.startAt).toBe(at('2026-12-17', '10:00'));
		expect(week('2026-12-14', '2026-12-21').map((b) => b.id)).toEqual([moved.id]);

		// all: an hour later for every date
		blocks.patch(me, `${s.id}@2026-12-04`, { startAt: at('2026-12-04', '16:00'), endAt: at('2026-12-04', '18:00'), scope: 'all' }); // prettier-ignore
		expect(week('2026-12-21', '2026-12-28')[0]?.startAt).toBe(at('2026-12-25', '16:00'));

		// delete this: one date gone
		blocks.softDelete(me, `${s.id}@2026-12-25`, 'this');
		expect(week('2026-12-21', '2026-12-28')).toHaveLength(0);
		// delete following from 8 Jan: 1 Jan stays, nothing after
		blocks.softDelete(me, `${s.id}@2027-01-08`, 'following');
		expect(week('2026-12-28', '2027-01-04')).toHaveLength(1);
		expect(week('2027-01-04', '2027-02-01')).toHaveLength(0);
	});

	it('following splits: the new series carries the rest of COUNT', () => {
		const s = lecture();
		const tail = blocks.patch(me, `${s.id}@2027-01-01`, { label: 'Lecture (room B)', scope: 'following' });
		expect(tail.id).not.toBe(s.id);
		// 4 dates before 1 Jan, so 10 are left
		expect(tail.rrule).toContain('COUNT=10');
		const all = week('2026-12-01', '2027-04-01');
		expect(all.filter((b) => b.label === 'Lecture')).toHaveLength(4);
		expect(all.filter((b) => b.label === 'Lecture (room B)')).toHaveLength(10);
	});

	it('a date the rule does not have is a 404', () => {
		const s = lecture();
		expect(() => blocks.patch(me, `${s.id}@2026-12-05`, { label: 'x' })).toThrow();
	});

	it('#566 a detached date is a 404 on a second tick, not a second detached block', () => {
		const s = lecture();
		blocks.cycle(me, `${s.id}@2026-12-11`);
		expect(() => blocks.cycle(me, `${s.id}@2026-12-11`)).toThrow();
		const detached = week('2026-12-07', '2026-12-21').filter((b) => !b.rrule);
		expect(detached).toHaveLength(1);
	});

	it('#567 this-and-following keeps the dates deleted from the old half', () => {
		const s = lecture();
		blocks.softDelete(me, `${s.id}@2026-12-25`, 'this');
		blocks.patch(me, `${s.id}@2026-12-18`, { label: 'Lecture B', scope: 'following' });
		const days = week('2026-12-14', '2027-01-01')
			.filter((b) => b.label === 'Lecture B')
			.map((b) => utcToLocal(b.startAt, TZ).date);
		expect(days[0]).toBe('2026-12-18');
		expect(days).not.toContain('2026-12-25');
	});

	it('#596 this-and-following from an earlier date does not duplicate days', () => {
		const s = blocks.create(
			me,
			blocks.blockCreateSchema.parse({
				label: 'Daily',
				startAt: at('2026-12-07', '09:00'),
				endAt: at('2026-12-07', '10:00'),
				rrule: 'FREQ=DAILY;UNTIL=2026-12-13',
			}),
		);
		blocks.patch(me, `${s.id}@2026-12-10`, {
			startAt: at('2026-12-08', '09:00'),
			endAt: at('2026-12-08', '10:00'),
			scope: 'following',
		});
		const days = week('2026-12-07', '2026-12-14').map((b) => utcToLocal(b.startAt, TZ).date);
		expect(days.sort()).toEqual([
			'2026-12-07',
			'2026-12-08',
			'2026-12-09',
			'2026-12-10',
			'2026-12-11',
			'2026-12-12',
			'2026-12-13',
		]);
	});

	it('#596 a following move before the series start moves the series to that date', () => {
		const s = blocks.create(
			me,
			blocks.blockCreateSchema.parse({
				label: 'Daily',
				startAt: at('2026-12-07', '09:00'),
				endAt: at('2026-12-07', '10:00'),
				rrule: 'FREQ=DAILY;UNTIL=2026-12-13',
			}),
		);
		blocks.patch(me, `${s.id}@2026-12-10`, {
			startAt: at('2026-12-05', '09:00'),
			endAt: at('2026-12-05', '10:00'),
			scope: 'following',
		});
		const series = blocks.mustOwn(me, s.id);
		expect(utcToLocal(series.startAt, TZ).date).toBe('2026-12-05');
		const days = week('2026-12-01', '2026-12-14')
			.map((b) => utcToLocal(b.startAt, TZ).date)
			.sort();
		expect(days[0]).toBe('2026-12-05');
	});

	it('#596 COUNT keeps the series length when following moves earlier', () => {
		const s = blocks.create(
			me,
			blocks.blockCreateSchema.parse({
				label: 'Daily count',
				startAt: at('2026-12-07', '09:00'),
				endAt: at('2026-12-07', '10:00'),
				rrule: 'FREQ=DAILY;COUNT=5',
			}),
		);
		blocks.patch(me, `${s.id}@2026-12-09`, {
			startAt: at('2026-12-08', '09:00'),
			endAt: at('2026-12-08', '10:00'),
			scope: 'following',
		});
		const days = week('2026-12-07', '2026-12-14').map((b) => utcToLocal(b.startAt, TZ).date);
		expect(days.sort()).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
	});

	it('#566 review: a date deleted before the split stays gone when following moves earlier', () => {
		const s = blocks.create(
			me,
			blocks.blockCreateSchema.parse({
				label: 'Daily',
				startAt: at('2026-12-07', '09:00'),
				endAt: at('2026-12-07', '10:00'),
				rrule: 'FREQ=DAILY;UNTIL=2026-12-13',
			}),
		);
		blocks.softDelete(me, `${s.id}@2026-12-09`, 'this');
		blocks.patch(me, `${s.id}@2026-12-10`, {
			startAt: at('2026-12-08', '09:00'),
			endAt: at('2026-12-08', '10:00'),
			scope: 'following',
		});
		const days = week('2026-12-07', '2026-12-14').map((b) => utcToLocal(b.startAt, TZ).date);
		expect(days).not.toContain('2026-12-09');
		expect(new Set(days).size).toBe(days.length);
	});

	it('quick add: a timed repeat is a repeating planner block, no time stays on the calendar', () => {
		const ctx = { today: '2026-12-01', nowMinutes: 9 * 60 };
		expect(parseQuickAdd('Lecture every fri 3pm to 5pm until 2027-03-05', ctx)).toMatchObject({ ok: true, target: 'planner' }); // prettier-ignore
		expect(parseQuickAdd('Lecture every fri', ctx)).toMatchObject({ ok: true, target: 'calendar' });
		expect(parseQuickAdd('Lecture every fri 3pm /both', ctx)).toMatchObject({ ok: true, target: 'both' });
	});
});

// review of PR 878: the series start and the edited date can be on different sides of a clock change
it('"All" from a date past a clock change keeps the wall-clock times', () => {
	const ny = 'America/New_York';
	usersRepo.setPrefs(me, { timezone: ny });
	const wall = (date: string, hhmm: string) => localToUtc(date, hhmm, ny);
	const s = blocks.create(me, blocks.blockCreateSchema.parse({ label: 'Run', startAt: wall('2026-10-26', '10:00'), endAt: wall('2026-10-26', '11:00'), rrule: 'FREQ=WEEKLY;BYDAY=MO' })); // prettier-ignore
	// clocks go back on 1 Nov: move the 2 Nov one eight days and two hours later, for every date
	blocks.patch(me, `${s.id}@2026-11-02`, { startAt: wall('2026-11-10', '12:00'), endAt: wall('2026-11-10', '13:30'), scope: 'all' }); // prettier-ignore
	const moved = blocks.getOwn(me, s.id)!;
	expect([utcToLocal(moved.startAt, ny), utcToLocal(moved.endAt, ny)].map((t) => [t.date, t.time])).toEqual([
		['2026-11-03', '12:00'],
		['2026-11-03', '13:30'],
	]);
});
