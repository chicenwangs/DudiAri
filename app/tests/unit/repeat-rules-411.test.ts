// #676 #694 #709: repeating items and blocks never lose a date.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as calendars from '../../src/lib/server/repo/calendars';
import { undo, undoable } from '../../src/lib/server/undo';
import { parseIcs } from '../../src/lib/server/ics-import';
import { expandRRule } from '../../src/lib/rrule';
import { addDays, diffDays, localToUtc, utcToLocal } from '../../src/lib/time';

const KL = 'Asia/Kuala_Lumpur';
let me: string;
let cal: string;

function reset(tz = KL) {
	freshDb({ JOBS_ENABLED: 'false' });
	me = usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'J', passwordHash: 'x', role: 'admin' }).id; // prettier-ignore
	handle().sqlite.prepare('UPDATE users SET timezone = ? WHERE id = ?').run(tz, me);
	cal = calendars.defaultFor(me).id;
}
beforeEach(() => reset());

const mkItem = (date: string, rrule: string, over = {}) =>
	items.create(me, items.itemCreateSchema.parse({ title: 'Rep', date, rrule, ...over }));
const mkBlock = (date: string, rrule: string, tz = KL, hhmm = '10:00') =>
	blocks.create(
		me,
		blocks.blockCreateSchema.parse({ label: 'Rep', startAt: localToUtc(date, hhmm, tz), rrule }),
	);

const FROM = '2027-12-01';
const TO = '2030-01-01';
const itemDates = (from = FROM, to = TO) =>
	items.inRange(cal, from, to).map((r) => r.date as string).sort(); // prettier-ignore
const blockRows = (tz = KL) =>
	blocks.inRange(cal, localToUtc(FROM, '00:00', tz), localToUtc(TO, '00:00', tz));
const blockDates = (tz = KL) =>
	blockRows(tz).map((b) => utcToLocal(b.startAt, tz).date).sort(); // prettier-ignore

type Kind = 'items' | 'blocks';
/** move the date `occ` of series `id` to `to` the way the app does */
function move(kind: Kind, id: string, occ: string, to: string, scope: 'following' | 'all', tz = KL) {
	if (kind === 'items') return items.patch(me, `${id}@${occ}`, { date: to, scope });
	return blocks.patch(me, `${id}@${occ}`, { startAt: localToUtc(to, '10:00', tz), scope });
}
const series = (kind: Kind, date: string, rrule: string, tz = KL) =>
	kind === 'items' ? mkItem(date, rrule).id : mkBlock(date, rrule, tz).id;
const dates = (kind: Kind, tz = KL) => (kind === 'items' ? itemDates() : blockDates(tz));
const skip = (kind: Kind, id: string, occ: string) =>
	kind === 'items' ? items.skip(me, `${id}@${occ}`) : blocks.softDelete(me, `${id}@${occ}`, 'this');

const WEEKDAYS = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
const MON = '2028-01-03';
const d = (n: number) => addDays(MON, n);

describe('#676 a doubled weekday', () => {
	it('expands each date once, also with an ordinal token', () => {
		for (const rule of ['FREQ=WEEKLY;BYDAY=TU,TU', 'FREQ=WEEKLY;BYDAY=1TU,TU'])
			expect(expandRRule(MON, rule, [], MON, d(14))).toEqual([d(1), d(8)]);
	});
	it('is stored without doubles for items and blocks', () => {
		expect(mkItem(d(1), 'FREQ=WEEKLY;BYDAY=TU,TU').rrule).toBe('FREQ=WEEKLY;BYDAY=TU');
		expect(mkBlock(d(1), 'FREQ=WEEKLY;BYDAY=TU,TU').rrule).toBe('FREQ=WEEKLY;BYDAY=TU');
	});
	it('a rule stored with doubles shows right without a database change', () => {
		const i = mkItem(d(1), 'FREQ=WEEKLY;BYDAY=TU;COUNT=3');
		const b = mkBlock(d(1), 'FREQ=WEEKLY;BYDAY=TU;COUNT=3');
		for (const t of ['items', 'blocks'])
			handle().sqlite.prepare(`UPDATE ${t} SET rrule = 'FREQ=WEEKLY;BYDAY=TU,TU;COUNT=3'`).run();
		expect(itemDates()).toEqual([d(1), d(8), d(15)]);
		expect(blockDates()).toEqual([d(1), d(8), d(15)]);
		expect(items.mustOwn(me, i.id).rrule).toContain('TU,TU');
		expect(blocks.mustOwn(me, b.id).rrule).toContain('TU,TU');
	});
});

describe.each(['items', 'blocks'] as const)('#694 moving a date (%s)', (kind) => {
	it('following: Wednesday of every weekday to Saturday keeps all nine dates', () => {
		const id = series(kind, MON, `${WEEKDAYS};COUNT=9`);
		move(kind, id, d(2), d(5), 'following');
		// Mon Tue stay; then every day +3: Sat Sun Mon Tue Thu.. = Thu Fri Sat Sun Mon
		expect(dates(kind)).toEqual([d(0), d(1), d(5), d(6), d(7), d(10), d(11), d(12), d(13)]);
	});
	it('all: the same move shifts the series, not starts it at the moved date', () => {
		const id = series(kind, MON, `${WEEKDAYS};COUNT=9`);
		move(kind, id, d(2), d(5), 'all');
		expect(dates(kind)).toEqual([d(3), d(4), d(5), d(6), d(7), d(10), d(11), d(12), d(13)]);
	});
	it('following with an end date keeps the number of dates', () => {
		const id = series(kind, MON, `${WEEKDAYS};UNTIL=${d(11)}`);
		move(kind, id, d(2), d(5), 'following');
		expect(dates(kind)).toEqual([d(0), d(1), d(5), d(6), d(7), d(10), d(11), d(12), d(13), d(14)]);
	});
	it('following to a later day that is already in the rule keeps the number of dates', () => {
		const id = series(kind, MON, `${WEEKDAYS};UNTIL=${d(11)}`);
		move(kind, id, d(2), d(4), 'following');
		expect(dates(kind)).toEqual([d(0), d(1), d(4), d(7), d(8), d(9), d(10), d(11), d(14), d(15)]);
	});
	it('a deleted date stays deleted when the whole series moves', () => {
		const id = series(kind, MON, 'FREQ=DAILY;COUNT=4');
		skip(kind, id, d(1));
		move(kind, id, d(0), d(2), 'all');
		expect(dates(kind)).toEqual([d(2), d(4), d(5)]);
	});
	it('a deleted date stays deleted when a several-weekday rule shifts over the week border', () => {
		const id = series(kind, MON, `${WEEKDAYS};COUNT=10`);
		skip(kind, id, d(3)); // the 4th date
		move(kind, id, d(0), d(5), 'all');
		// Sat Sun Mon Tue Wed .. without the new 4th date (Tue)
		expect(dates(kind)).toEqual([d(5), d(6), d(7), d(9), d(12), d(13), d(14), d(15), d(16)]);
	});
	it('a deleted date stays on its day when the rule keeps its weekdays', () => {
		const id = series(kind, MON, `${WEEKDAYS};COUNT=6`);
		skip(kind, id, d(7)); // next Monday
		move(kind, id, d(0), d(1), 'all');
		expect(dates(kind)).not.toContain(d(7));
		expect(dates(kind)).toHaveLength(5);
	});
	it('every 2 weeks over the week border: the moved date is there', () => {
		for (const scope of ['following', 'all'] as const) {
			reset();
			const id = series(kind, MON, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;COUNT=12');
			move(kind, id, d(18), d(21), scope); // Fri of the 3rd week to Mon of the 4th
			expect(dates(kind)).toContain(d(21));
			expect(dates(kind)).toHaveLength(12);
		}
	});

	it('generated rules and moves: nothing before the split changes, the moved date is there, same number', () => {
		const rules = [
			'FREQ=DAILY',
			'FREQ=DAILY;INTERVAL=3',
			'FREQ=WEEKLY;BYDAY=MO',
			WEEKDAYS,
			'FREQ=WEEKLY;BYDAY=TU,TH',
			'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR',
			'FREQ=WEEKLY;INTERVAL=3;BYDAY=SA,SU',
			'FREQ=MONTHLY;BYMONTHDAY=7',
		];
		const bad: string[] = [];
		for (const base of rules)
			for (const end of ['COUNT=9', 'UNTIL=2028-03-20'])
				for (const delta of [1, 3, -2, 7, 10])
					for (const scope of ['following', 'all'] as const)
						for (const deleted of [false, true]) {
							reset();
							const rule = `${base};${end}`;
							const first = expandRRule(MON, rule, [], MON, TO)[0] as string;
							const id = series(kind, first, rule);
							if (deleted) skip(kind, id, dates(kind)[3] ?? dates(kind)[2]!);
							const before = dates(kind);
							const occ = before[1]!;
							const to = addDays(occ, delta);
							const name = `${rule} ${scope} ${occ}->${to}${deleted ? ' deleted' : ''}`;
							try {
								move(kind, id, occ, to, scope);
							} catch (e) {
								bad.push(`${name}: ${(e as Error).message}`);
								continue;
							}
							const after = dates(kind);
							const split = to < occ ? to : occ;
							if (!after.includes(to)) bad.push(`${name}: moved date missing ${after}`);
							if (new Set(after).size !== after.length) bad.push(`${name}: doubled ${after}`);
							if (scope === 'following' && split > first) {
								const kept = (l: string[]) => l.filter((x) => x < split).join();
								if (kept(after) !== kept(before)) bad.push(`${name}: before the split ${after}`);
							}
							// an earlier move keeps the end date of a rule whose days do not change (#596): more dates, not fewer
							const fine =
								end.startsWith('UNTIL') && delta < 0 ? after.length >= before.length : after.length === before.length; // prettier-ignore
							if (!fine) bad.push(`${name}: ${before.length} dates became ${after.length}`);
						}
		expect(bad).toEqual([]);
	}, 120_000);

	it('an end date further away than one list of dates (2000) moves along, it is not pulled in', () => {
		for (const scope of ['following', 'all'] as const) {
			reset();
			const id = series(kind, MON, 'FREQ=DAILY;UNTIL=2040-01-01');
			const made = move(kind, id, d(2), d(5), scope);
			expect(made.rrule).toBe('FREQ=DAILY;UNTIL=2040-01-04');
		}
	});

	it('Undo brings back the exact rows', () => {
		const t = kind;
		for (const scope of ['following', 'all'] as const) {
			reset();
			const id = series(kind, MON, `${WEEKDAYS};COUNT=9`);
			skip(kind, id, d(3));
			const rows = () => handle().sqlite.prepare(`SELECT * FROM ${t} ORDER BY id`).all();
			const before = rows();
			undoable(me, 'Move', [{ t, id }], () => {
				const made = move(kind, id, d(2), d(5), scope);
				return { result: made, created: made.id === id ? [] : [{ t, id: made.id }] };
			});
			expect(rows()).not.toEqual(before);
			undo(me);
			expect(rows()).toEqual(before);
		}
	});
});

describe('#694 blocks in other time zones', () => {
	it.each(['America/Los_Angeles', 'Pacific/Auckland'])('%s', (tz) => {
		for (const scope of ['following', 'all'] as const) {
			reset(tz);
			// 23:30 / 00:30: the UTC day differs from the owner's day
			const hhmm = tz === 'America/Los_Angeles' ? '23:30' : '00:30';
			const b = mkBlock(MON, `${WEEKDAYS};COUNT=9`, tz, hhmm);
			blocks.patch(me, `${b.id}@${d(2)}`, { startAt: localToUtc(d(5), hhmm, tz), scope });
			const got = blockRows(tz).map((r) => utcToLocal(r.startAt, tz));
			expect(got.map((g) => diffDays(MON, g.date)).sort((a, z) => a - z)).toEqual(
				scope === 'all' ? [3, 4, 5, 6, 7, 10, 11, 12, 13] : [0, 1, 5, 6, 7, 10, 11, 12, 13],
			);
		}
	});
});

describe('#694 items: All from a later date', () => {
	it('keeps the dates before it and moves the last day with them', () => {
		const i = mkItem(MON, 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', { endDate: d(1) });
		items.patch(me, `${i.id}@${d(7)}`, { date: d(8), endDate: d(9), scope: 'all' });
		expect(items.mustOwn(me, i.id)).toMatchObject({ date: d(1), endDate: d(2) });
		expect(itemDates()).toEqual([d(1), d(8), d(15)]);
	});
});

describe('#709 a repeat whose end gives no date', () => {
	const none = `FREQ=WEEKLY;BYDAY=MO;UNTIL=${d(1)}`; // starts Tue, ends before the next Monday
	it('is refused on create and patch, for items', () => {
		expect(() => mkItem(d(1), none)).toThrow(/no date/);
		const i = mkItem(d(1), 'FREQ=DAILY');
		expect(() => items.patch(me, i.id, { rrule: none })).toThrow(/no date/);
		expect(items.mustOwn(me, i.id).rrule).toBe('FREQ=DAILY');
	});
	it('is refused on create and patch, for blocks', () => {
		expect(() => mkBlock(d(1), none)).toThrow(/no date/);
		const b = mkBlock(d(1), 'FREQ=DAILY');
		expect(() => blocks.patch(me, b.id, { rrule: none })).toThrow(/no date/);
		expect(() => blocks.patch(me, `${b.id}@${d(1)}`, { rrule: none })).toThrow(/no date/);
		expect(blocks.mustOwn(me, b.id).rrule).toBe('FREQ=DAILY');
	});
	it('an old row with such a rule can still be edited in other fields', () => {
		const i = mkItem(d(1), 'FREQ=DAILY');
		const b = mkBlock(d(1), 'FREQ=DAILY');
		for (const t of ['items', 'blocks']) handle().sqlite.prepare(`UPDATE ${t} SET rrule = ?`).run(none);
		expect(items.patch(me, i.id, { title: 'New name' }).title).toBe('New name');
		expect(blocks.patch(me, b.id, { label: 'New name' }).label).toBe('New name');
	});
	it('is skipped by the calendar import', () => {
		const file = [
			'BEGIN:VCALENDAR',
			'BEGIN:VEVENT',
			'UID:none',
			'SUMMARY:None',
			'DTSTART:20280104T090000',
			'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20280104',
			'END:VEVENT',
			'END:VCALENDAR',
		].join('\r\n');
		expect(parseIcs(file, KL).events).toHaveLength(0);
	});
});
