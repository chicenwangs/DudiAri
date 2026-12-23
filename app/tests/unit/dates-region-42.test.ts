// #548 #728 #759 #767: one formatter for every date/time the app prints, wall-clock planner positions on
// clock-change days, and the next real 29 Feb.
import { describe, expect, it } from 'vitest';
import { chipLabel } from '$lib/block-ids';
import { layoutDay } from '$lib/planner-layout';
import { parseQuickAdd } from '$lib/quickadd';
import * as t from '$lib/time';
import type { BlockDTO } from '$lib/types';
import * as db from '$lib/dbvalues';

const NY = 'America/New_York';
const LH = 'Australia/Lord_Howe';
const KL = 'Asia/Kuala_Lumpur';
const at = (s: string, e: string, date: string, tz: string) => t.clipToDay(s, e, date, tz);
const span = (s: string, e: string, date: string, tz: string) => {
	const c = at(s, e, date, tz);
	return c && [c.top, c.bottom];
};

describe('#728 planner positions are wall clock on clock-change days', () => {
	it('spring forward (23 h): blocks after the change and an overnight block', () => {
		const d = '2027-03-14';
		expect(span('2027-03-14T06:30:00Z', '2027-03-14T07:00:00Z', d, NY)).toEqual([90, 180]); // 01:30 → 03:00
		expect(span('2027-03-14T10:00:00Z', '2027-03-14T11:00:00Z', d, NY)).toEqual([360, 420]);
		expect(span('2027-03-13T03:00:00Z', '2027-03-14T11:00:00Z', d, NY)).toEqual([0, 420]);
		expect(span('2027-03-14T13:00:00Z', '2027-03-16T13:00:00Z', d, NY)).toEqual([540, 1440]);
	});
	it('fall back (25 h): both 01:30s sit on 01:30, a block across the change stays visible', () => {
		const d = '2027-11-07';
		expect(span('2027-11-07T05:30:00Z', '2027-11-07T06:00:00Z', d, NY)).toEqual([90, 120]); // 01:30 EDT, ends at the second 01:00
		expect(span('2027-11-07T06:30:00Z', '2027-11-07T07:00:00Z', d, NY)).toEqual([90, 120]); // 01:30 EST
		expect(span('2027-11-07T05:30:00Z', '2027-11-07T06:30:00Z', d, NY)).toEqual([90, 150]); // 01:30 → 01:30: real hour
		expect(span('2027-11-07T11:00:00Z', '2027-11-07T12:00:00Z', d, NY)).toEqual([360, 420]);
		expect(span('2027-11-07T02:00:00Z', '2027-11-07T13:00:00Z', d, NY)).toEqual([0, 480]);
	});
	it('half-hour zone (Lord Howe) both changes', () => {
		expect(span('2027-10-02T22:00:00Z', '2027-10-02T23:00:00Z', '2027-10-03', LH)).toEqual([540, 600]);
		expect(span('2027-04-03T22:30:00Z', '2027-04-03T23:30:00Z', '2027-04-04', LH)).toEqual([540, 600]);
	});
	it('Kuala Lumpur and ordinary New York days are as before', () => {
		expect(span('2027-03-14T01:00:00Z', '2027-03-14T02:00:00Z', '2027-03-14', KL)).toEqual([540, 600]);
		expect(span('2027-03-15T13:00:00Z', '2027-03-15T14:00:00Z', '2027-03-15', NY)).toEqual([540, 600]);
	});
	it('layoutDay (Home, item peek, quick add preview, week) uses the same positions', () => {
		const b = { id: 'a', startAt: '2027-03-14T13:00:00Z', endAt: '2027-03-14T14:00:00Z' } as BlockDTO;
		const [p] = layoutDay([b], '2027-03-14', NY);
		expect([p?.top, p?.bottom]).toEqual([540, 600]);
	});
});

describe('#759 "29 feb" after a leap day', () => {
	const parse = (today: string, text = 'party 29 feb') =>
		parseQuickAdd(text, { today, nowMinutes: 600 }).date;
	it.each([
		['2028-03-01', '2032-02-29'],
		['2096-03-01', '2104-02-29'],
		['2100-01-01', '2104-02-29'],
		['2028-02-29', '2028-02-29'],
		['2026-12-23', '2028-02-29'],
	])('typed on %s', (today, date) => expect(parse(today)).toBe(date));
	it('other passed dates still roll to next year', () => {
		expect(parse('2028-03-01', 'party 28 feb')).toBe('2029-02-28');
	});
});

describe('#548 #767 shared formatters', () => {
	it('an instant reads in the account zone and Region', () => {
		expect(t.prettyInstant('2026-12-02T14:05:09Z', KL)).toBe('Wed 2 Dec 2026, 22:05');
		expect(t.prettyInstant('2026-12-02T14:05:09Z', KL, true)).toBe('Wed 2 Dec 2026, 10:05pm');
		expect(t.prettyInstant('2026-12-02T20:00:00Z', KL)).toBe('Thu 3 Dec 2026, 04:00');
		expect(t.prettyDay('2026-12-02T20:00:00Z', KL)).toBe('Thu 3 Dec 2026');
	});
	it('the to-do reminder chip reads 12 h for region us', () => {
		expect(chipLabel('2031-03-05T01:00:00Z', KL, true)).toBe('🔔 Wed 9am');
	});
	it('a database card shows a date like everywhere else', () => {
		expect(db.cardText('date', '2026-12-03')).toBe('Thu 3 Dec 2026');
		expect(db.cardText('date', 'soon')).toBe('soon');
		expect(db.cardText('number', 2)).toBe('2');
		expect(db.cardText('date', null)).toBe('');
	});
});
