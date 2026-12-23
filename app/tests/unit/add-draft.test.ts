// 4.2 Add: typed text + picks + where you started -> what is saved, what is missing, what each field shows.
import { describe, expect, it } from 'vitest';
import {
	addDraft,
	addOffset,
	choose,
	dayChoices,
	endDay,
	withEndDay,
	withEndTime,
	shiftKeep,
	toggleReminder,
	type AddPicks,
	type AddPrefs,
	type AddStart,
} from '../../src/lib/add-draft';
import { defaultTypes } from '../../src/lib/itemtypes';

// Fri 2026-11-06, 15:00
const prefs: AddPrefs = {
	today: '2026-11-06',
	nowMinutes: 15 * 60,
	tz: 'Asia/Kuala_Lumpur',
	types: defaultTypes(),
	qaTarget: 'planner',
	blockMin: 60,
	region: 'my',
	defaultReminder: null,
};
const d = (text: string, picks: AddPicks = {}, start?: AddStart, over: Partial<AddPrefs> = {}) =>
	addDraft(text, picks, start, { ...prefs, ...over });

const month: AddStart = { kind: 'month', date: '2026-11-20' };
const range: AddStart = { kind: 'range', date: '2026-11-09', start: 780, end: 870 };
const screen: AddStart = { kind: 'day', date: '2026-11-12' };

describe('typed words', () => {
	it('fill the fields', () => {
		const r = d('dinner sat 7pm /hobby /remind 1d');
		expect(r.add).toEqual({
			title: 'dinner',
			date: '2026-11-07',
			start: 1140,
			end: 1200,
			on: 'planner',
			type: 'Hobby',
			reminders: [{ offset: '1d' }],
		});
		expect(r.missing).toEqual([]);
		expect(r.errors).toEqual([]);
		expect(r.button).toBe('Add to Sat');
		expect(r.shows).toEqual({
			day: 'Sat 7 Nov 2026',
			time: '19:00 – 20:00',
			on: 'Planner',
			type: 'Hobby',
			remind: '1 day before',
			repeat: 'Does not repeat',
			notes: '',
			page: '',
		});
		expect(r.used.map((u) => u.field)).toEqual(['day', 'time', 'type', 'remind', 'remind']);
	});
	it('a kept word is title again', () => {
		const r = d('Watch Friday', {}, undefined, {});
		expect(r.add.title).toBe('Watch');
		expect(addDraft('Watch Friday', {}, undefined, prefs, [6]).add.title).toBe('Watch Friday');
	});
	it('end before start runs into the next day', () => {
		expect(d('movie 9pm to 3am').add).toMatchObject({ start: 1260, end: 1620 });
	});
	it('a typed repeat without a time goes to the calendar', () => {
		expect(d('rent every month').add).toMatchObject({
			on: 'calendar',
			rrule: 'FREQ=MONTHLY;BYMONTHDAY=6',
		});
	});
	it('a half-typed word is not an error yet', () => {
		expect(d('gym 6pm every').errors).toEqual([]);
		expect(d('gym 6pm every').add.title).toBe('gym every');
	});
	it('a kept word stays kept when the times are read again', () => {
		const text = 'Watch Friday 8pm';
		expect(addDraft(text, {}, undefined, prefs, [6]).add).toMatchObject({
			title: 'Watch Friday',
			date: '2026-11-06',
			start: 1200,
		});
	});
	it('an unknown option is said', () => {
		expect(d('gym 6pm /nope').errors).toEqual(["/nope isn't an option. Type / to see the list."]);
	});
});

describe('show on: from where you started', () => {
	it.each([
		['month day', month, {}, 'calendar'],
		['timeline range', range, { qaTarget: 'calendar' as const }, 'planner'],
		['planner screen', { ...screen, planner: true }, { qaTarget: 'calendar' as const }, 'planner'],
		['other day on screen', screen, { qaTarget: 'calendar' as const }, 'calendar'],
		['nothing', undefined, {}, 'planner'],
	])('%s', (_n, start, over, on) => {
		expect(d('x', {}, start as AddStart | undefined, over).add.on).toBe(on);
	});
	it('typed /calendar, /both, /planner win over that default', () => {
		expect(d('x /planner 3pm', {}, month).add.on).toBe('planner');
		expect(d('x /both 3pm', {}, month).add.on).toBe('both');
		expect(d('x /calendar', {}, range).add.on).toBe('calendar');
	});
	it('a month day gives the date; a range gives date and times; typed ones win', () => {
		expect(d('x', {}, month).add).toEqual({
			title: 'x',
			date: '2026-11-20',
			on: 'calendar',
			type: null,
			reminders: [],
		});
		expect(d('x', {}, range).add).toMatchObject({ date: '2026-11-09', start: 780, end: 870 });
		expect(d('x sat 6pm', {}, range).add).toMatchObject({ date: '2026-11-07', start: 1080, end: 1140 });
		expect(d('x', {}, screen).add.date).toBe('2026-11-12');
	});
});

describe('a pick wins over typed words until it is cleared', () => {
	const text = 'dinner tmr 6pm /hobby /calendar /remind 1d every day';
	it('each field', () => {
		const picks: AddPicks = {
			date: '2026-11-20',
			time: { start: 600, end: 660 },
			on: 'both',
			type: null,
			reminders: [{ offset: '2h' }],
			rrule: null,
			notes: 'n',
			page: { id: 'pg_abcdef', title: 'Plans' },
		};
		const r = d(text, picks);
		expect(r.add).toEqual({
			title: 'dinner',
			date: '2026-11-20',
			start: 600,
			end: 660,
			on: 'both',
			type: null,
			reminders: [{ offset: '2h' }],
			notes: 'n',
			pageId: 'pg_abcdef',
		});
		expect(r.shows).toMatchObject({ type: 'No type', notes: 'n', page: 'Plans', on: 'Both' });
		expect(d(text).add).toMatchObject({ date: '2026-11-07', start: 1080, on: 'calendar', type: 'Hobby' });
	});
	it('a typed end time survives picking another Show on', () => {
		expect(d('x 6-8pm /calendar', { on: 'both' }).add).toMatchObject({ start: 1080, end: 1200 });
	});
	it('the weekly day follows the picked date', () => {
		expect(d('swim every week 7am', { date: '2026-11-10' }).add.rrule).toBe('FREQ=WEEKLY;BYDAY=TU');
	});
	it('all day = calendar, no time', () => {
		for (const r of [d('x 6pm', { time: 'allDay' }, range), d('x all day')]) {
			expect(r.add.on).toBe('calendar');
			expect(r.add.start).toBeUndefined();
			expect(r.missing).toEqual([]);
			expect(r.shows.time).toBe('All day');
		}
	});
	it('picked times snap to 15 min, end before start is the next day, 15 min to 7 days', () => {
		expect(d('x', { time: { start: 607, end: 612 } }).add).toMatchObject({ start: 600, end: 615 });
		expect(d('x', { time: { start: 1380, end: 60 } }).add).toMatchObject({ start: 1380, end: 1500 });
		expect(d('x', { time: { start: 600, end: 600 + 2 * 1440 } }).errors).toEqual([]);
		expect(d('x', { time: { start: 600, end: 601 + 7 * 1440 + 15 } }).errors).toEqual([
			'A block can be at most 7 days.',
		]);
		expect(d('x', { time: { start: 600 } }).add.end).toBe(660);
	});
});

describe('missing, limits, reminders, button', () => {
	it('title and start', () => {
		expect(d('').missing).toEqual(['title', 'start']);
		expect(d('gym').missing).toEqual(['start']);
		expect(d('gym', { on: 'both' }).missing).toEqual(['start']);
		expect(d('gym', { on: 'calendar' }).missing).toEqual([]);
		expect(d('gym').errors).toEqual([]);
		expect(d('gym').shows.time).toBe('Pick a time');
	});
	it('says when the title is over 200 or the text over 500, and cuts nothing', () => {
		const title = 'a'.repeat(201);
		const r = d(`${title} tmr`);
		expect(r.add.title).toBe(title);
		expect(r.errors).toEqual(['Title can be at most 200 characters (201 now).']);
		const long = 'b '.repeat(260);
		expect(d(long).errors).toContain('Text can be at most 500 characters (520 now).');
		expect(d('a'.repeat(320)).add.title).toHaveLength(320);
		expect(d('a'.repeat(200)).errors).toEqual([]);
	});
	it('the default reminder shows as picked and can be removed; typed ones replace it', () => {
		const over = { defaultReminder: '1d', qaTarget: 'calendar' as const };
		expect(d('x 6pm', {}, undefined, over).add.reminders).toEqual([{ offset: '1d' }]);
		expect(d('x 6pm', { reminders: [] }, undefined, over).add.reminders).toEqual([]);
		expect(d('x 6pm /remind 2h', {}, undefined, over).add.reminders).toEqual([{ offset: '2h' }]);
	});
	it('no double reminders', () => {
		const r = d('x 6pm', { reminders: [{ offset: '1d' }, { offset: '1d' }] });
		expect(r.add.reminders).toEqual([{ offset: '1d' }]);
	});
	it('says a reminder or a day that has passed before saving', () => {
		expect(d('x 3:10pm /remind 2h').warnings).toContain('2 hours before: that time has already passed.');
		expect(d('x 9am today').warnings).toContain('Time already passed today.');
		expect(d('x 9am', { date: '2026-01-01' }).warnings).toContain('Date is in the past.');
		const at = d('x 6pm', { reminders: [{ at: '2020-01-01T00:00:00Z' }] });
		expect(at.warnings[0]).toMatch(/that time has already passed/);
	});
	it.each([
		['2026-11-06', 'Add to today'],
		['2026-11-07', 'Add to Sat'],
		['2026-11-12', 'Add to Thu'],
		['2026-11-13', 'Add to 13 Nov'],
		['2026-11-05', 'Add to 5 Nov'],
		['2027-01-05', 'Add to 5 Jan 2027'],
	])('button for %s', (date, label) => {
		expect(d('x', { date }).button).toBe(label);
	});
	it('12 hour clock for region us', () => {
		expect(d('x 6pm', {}, undefined, { region: 'us' }).shows.time).toBe('6pm – 7pm');
	});
});

describe('rules the screens use', () => {
	it('All day picked = Calendar; choosing Planner or Both after it asks for a time again', () => {
		const r = d('x', { on: 'planner', time: 'allDay' });
		expect(r.add.on).toBe('calendar');
		expect(r.missing).toEqual([]);
		expect(choose({ time: 'allDay' }, { on: 'planner' })).toEqual({ on: 'planner' });
		expect(choose({ time: 'allDay' }, { on: 'calendar' })).toEqual({ time: 'allDay', on: 'calendar' });
		expect(choose({ on: 'both', time: { start: 60 } }, { time: 'allDay' })).toEqual({ time: 'allDay' });
		expect(choose({ on: 'both' }, { time: { start: 60 } })).toEqual({ on: 'both', time: { start: 60 } });
	});
	it('a reminder chip toggles, whatever its spelling; number + unit is added once', () => {
		expect(toggleReminder([{ offset: '1h' }], '1h')).toEqual([]);
		expect(toggleReminder([{ offset: '1h' }], '60min')).toEqual([]);
		expect(toggleReminder([{ offset: '1d' }], '0min')).toEqual([{ offset: '1d' }, { offset: '0min' }]);
		expect(addOffset([{ offset: '1h' }], '60', 'min')).toEqual([{ offset: '1h' }]);
		expect(addOffset([], '2', 'w')).toEqual([{ offset: '2w' }]);
		for (const bad of ['5', '', '1.5', '-1']) expect(addOffset([], bad, 'w')).toBeNull();
	});
	it('kept words follow the text as it is edited', () => {
		const old = 'Watch Friday now';
		expect(shiftKeep([6], old, 'Watch Friday now!')).toEqual([6]);
		expect(shiftKeep([6], old, 'Re-watch Friday now')).toEqual([9]);
		expect(shiftKeep([6], old, 'Watch now')).toEqual([]);
		expect(shiftKeep([6], old, 'WatchFriday now')).toEqual([]);
		expect(shiftKeep([0], 'fri', '')).toEqual([]);
	});
	it('gives back the kept words and the errors to say while typing', () => {
		const r = addDraft('Watch Friday, ok', {}, undefined, prefs, [6]);
		expect(r.kept).toEqual([{ from: 6, to: 13 }]);
		expect(r.used).toEqual([]);
		expect(d('a'.repeat(201)).live).toEqual(['Title can be at most 200 characters (201 now).']);
		const half = d('x /remind');
		expect(half.errors.length).toBe(1);
		expect(half.live).toEqual([]);
	});
	it('the next seven days', () => {
		const days = dayChoices('2026-11-06');
		expect(days).toHaveLength(7);
		expect(days.slice(0, 3)).toEqual([
			{ date: '2026-11-06', label: 'Today' },
			{ date: '2026-11-07', label: 'Tomorrow' },
			{ date: '2026-11-08', label: 'Sun 8 Nov' },
		]);
	});
});

describe('a block over more than one day', () => {
	it('end day and end time change one without the other', () => {
		expect(endDay('2026-11-06', 1500)).toBe('2026-11-07');
		expect(endDay('2026-11-06', 660)).toBe('2026-11-06');
		expect(withEndDay('2026-11-06', 1500, '2026-11-09')).toBe(3 * 1440 + 60);
		expect(withEndDay('2026-11-06', 1500, '2026-11-01')).toBe(60);
		expect(withEndTime(3 * 1440 + 60, 720)).toBe(3 * 1440 + 720);
		expect(withEndTime(660, 720)).toBe(720);
		expect(withEndTime(undefined, 720)).toBe(720);
	});
	it('over 24 hours the Time field says which day it ends', () => {
		expect(d('x', { time: { start: 600, end: 600 + 2 * 1440 } }).shows.time).toBe(
			'10:00 – 10:00 (ends Sun 8 Nov)',
		);
		expect(d('x', { time: { start: 1380, end: 60 } }).shows.time).toBe('23:00 – 01:00');
	});
});
