// Regression tests for PR 879: #698, #724, #703, #716, #753, #847.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as itemsRepo from '../../src/lib/server/repo/items';
import * as reminders from '../../src/lib/server/reminders';
import { buildIcs } from '../../src/lib/server/ics';
import { importIcs, parseIcs } from '../../src/lib/server/ics-import';
import { expandRRule } from '../../src/lib/rrule';
import { addDays, localToUtc, utcToLocal } from '../../src/lib/time';
import type { ItemDTO } from '../../src/lib/types';

const KL = 'Asia/Kuala_Lumpur';
const NY = 'America/New_York';
const BERLIN = 'Europe/Berlin';
const NOW = Date.parse('2026-12-21T00:00:00Z');

const ics = (body: string[]) =>
	['BEGIN:VCALENDAR', 'VERSION:2.0', ...body, 'END:VCALENDAR'].join('\r\n') + '\r\n';
const ev = (lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const unfold = (raw: string) => raw.replace(/\r\n /g, '').split('\r\n');

const dto = (over: Partial<ItemDTO> = {}): ItemDTO => ({
	id: 'itm_1',
	title: 'Series',
	type: null,
	status: 'todo',
	date: '2027-01-31',
	time: '09:00',
	endDate: null,
	parentId: null,
	private: false,
	stepsDone: 0,
	stepsTotal: 0,
	editable: true,
	...over,
});

/** Expand a minimal UTC VEVENT (DTSTART, RRULE FREQ=DAILY|MONTHLY|YEARLY, RDATE, EXDATE) per RFC 5545 */
function expandFeedDates(raw: string, tz: string): string[] {
	const lines = unfold(raw);
	const dtLine = lines.find((l) => l.startsWith('DTSTART'))!;
	const allDay = dtLine.includes('VALUE=DATE:');
	const dtVal = dtLine.slice(dtLine.indexOf(':') + 1);
	const ruleLine = lines.find((l) => l.startsWith('RRULE:'))?.slice(6) ?? '';
	const parts = Object.fromEntries(
		ruleLine
			.split(';')
			.filter(Boolean)
			.map((p) => p.split('=')),
	);

	const toMs = (v: string) =>
		Date.UTC(
			+v.slice(0, 4),
			+v.slice(4, 6) - 1,
			+v.slice(6, 8),
			allDay ? 0 : +v.slice(9, 11),
			allDay ? 0 : +v.slice(11, 13),
			allDay ? 0 : +v.slice(13, 15),
		);
	const toDate = (ms: number) =>
		allDay
			? new Date(ms).toISOString().slice(0, 10)
			: utcToLocal(new Date(ms).toISOString().slice(0, 19) + 'Z', tz).date;

	const startMs = toMs(dtVal);
	const untilMs = parts.UNTIL ? toMs(parts.UNTIL) : null;
	const maxCount = parts.COUNT ? Number(parts.COUNT) : 200;
	const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
	const byMonthDay = parts.BYMONTHDAY ? Number(parts.BYMONTHDAY) : null;
	const ex = new Set(
		lines.filter((l) => l.startsWith('EXDATE')).map((l) => toDate(toMs(l.slice(l.indexOf(':') + 1)))),
	);
	const rdates = lines
		.filter((l) => l.startsWith('RDATE'))
		.map((l) => toDate(toMs(l.slice(l.indexOf(':') + 1))));

	const out = new Set<string>();
	let generated = 0;
	if (parts.FREQ === 'DAILY') {
		for (let i = 0; i < 200 && generated < maxCount; i++) {
			const ms = startMs + i * interval * 86_400_000;
			if (untilMs !== null && ms > untilMs) break;
			generated++;
			const d = toDate(ms);
			if (!ex.has(d)) out.add(d);
		}
	} else if (parts.FREQ === 'MONTHLY') {
		const s = new Date(startMs);
		const target = byMonthDay ?? s.getUTCDate();
		for (let i = 0; i < 120 && generated < maxCount; i++) {
			const tot = s.getUTCFullYear() * 12 + s.getUTCMonth() + i * interval;
			const y = Math.floor(tot / 12);
			const m = tot % 12;
			const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
			if (target > last) continue; // RFC 5545 skips months without that day
			const ms = Date.UTC(y, m, target, s.getUTCHours(), s.getUTCMinutes(), s.getUTCSeconds());
			if (untilMs !== null && ms > untilMs) break;
			generated++;
			const d = toDate(ms);
			if (!ex.has(d)) out.add(d);
		}
	} else if (parts.FREQ === 'YEARLY') {
		const s = new Date(startMs);
		for (let i = 0; i < 20 && generated < maxCount; i++) {
			const y = s.getUTCFullYear() + i * interval;
			const m = s.getUTCMonth();
			const day = s.getUTCDate();
			const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
			if (day > last) continue; // RFC 5545 skips Feb 29 in non-leap years
			const ms = Date.UTC(y, m, day, s.getUTCHours(), s.getUTCMinutes(), s.getUTCSeconds());
			if (untilMs !== null && ms > untilMs) break;
			generated++;
			const d = toDate(ms);
			if (!ex.has(d)) out.add(d);
		}
	}
	for (const d of rdates) if (!ex.has(d)) out.add(d);
	return [...out].sort();
}

describe('#698 ICS import shifts repeat rule when DTSTART crosses midnight', () => {
	it('shifts weekly BYDAY forward for Berlin Tue 23:00 -> KL Wed 05:00', () => {
		const file = ics(
			ev([
				'UID:berlin-late',
				'SUMMARY:Berlin late',
				'DTSTART;TZID=Europe/Berlin:20260714T230000',
				'RRULE:FREQ=WEEKLY;BYDAY=TU',
			]),
		);
		const p = parseIcs(file, KL);
		expect(p.skipped).toEqual([]);
		const e = p.events[0]!;
		expect(e).toMatchObject({ date: '2026-07-15', time: '05:00', rrule: 'FREQ=WEEKLY;BYDAY=WE' });
		expect(expandRRule(e.date, e.rrule!, [], '2026-07-01', '2026-08-15')).toEqual([
			'2026-07-15',
			'2026-07-22',
			'2026-07-29',
			'2026-08-05',
			'2026-08-12',
		]);
	});

	it('shifts weekly BYDAY backward for KL Wed 05:00 -> Berlin Tue 23:00', () => {
		const file = ics(
			ev([
				'UID:kl-early',
				'SUMMARY:KL early',
				'DTSTART;TZID=Asia/Kuala_Lumpur:20260715T050000',
				'RRULE:FREQ=WEEKLY;BYDAY=WE',
			]),
		);
		const e = parseIcs(file, BERLIN).events[0]!;
		expect(e).toMatchObject({ date: '2026-07-14', time: '23:00', rrule: 'FREQ=WEEKLY;BYDAY=TU' });
	});

	it('shifts UTC Z multi-day BYDAY and wraps Sunday -> Monday', () => {
		const file = ics([
			...ev([
				'UID:utc-multi',
				'SUMMARY:UTC multi',
				'DTSTART:20260714T220000Z',
				'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,FR',
			]),
			...ev(['UID:utc-sun', 'SUMMARY:UTC sun', 'DTSTART:20260719T220000Z', 'RRULE:FREQ=WEEKLY;BYDAY=SU']),
		]);
		const p = parseIcs(file, KL);
		expect(p.events[0]).toMatchObject({
			date: '2026-07-15',
			time: '06:00',
			rrule: 'FREQ=WEEKLY;BYDAY=TU,WE,SA',
		});
		expect(p.events[1]).toMatchObject({ date: '2026-07-20', time: '06:00', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
	});

	it('shifts monthly BYMONTHDAY and date-only UNTIL, and skips nth-weekday when crossing midnight', () => {
		const file = ics([
			...ev([
				'UID:m-31',
				'SUMMARY:Month end',
				'DTSTART;TZID=Europe/Berlin:20260131T230000',
				'RRULE:FREQ=MONTHLY;BYMONTHDAY=31',
			]),
			...ev([
				'UID:m-14',
				'SUMMARY:Month 14',
				'DTSTART;TZID=Europe/Berlin:20260714T230000',
				'RRULE:FREQ=MONTHLY;BYMONTHDAY=14',
			]),
			...ev([
				'UID:m-nth',
				'SUMMARY:Nth Tue',
				'DTSTART;TZID=Europe/Berlin:20260707T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=1TU',
			]),
			...ev([
				'UID:date-until',
				'SUMMARY:Single via UNTIL',
				'DTSTART;TZID=Europe/Berlin:20260714T230000',
				'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260714',
			]),
		]);
		const p = parseIcs(file, KL);
		expect(p.skipped).toEqual([
			{ title: 'Nth Tue', reason: 'repeat rule shifts across midnight, not supported' },
		]);
		expect(p.events[0]).toMatchObject({ date: '2026-02-01', rrule: 'FREQ=MONTHLY;BYMONTHDAY=1' });
		expect(p.events[1]).toMatchObject({ date: '2026-07-15', rrule: 'FREQ=MONTHLY;BYMONTHDAY=15' });
		expect(p.events[2]).toMatchObject({ date: '2026-07-15', rrule: 'FREQ=WEEKLY;BYDAY=WE;UNTIL=2026-07-15' });
	});

	it('leaves floating local events unchanged', () => {
		const file = ics(
			ev(['UID:float-1', 'SUMMARY:Floating', 'DTSTART:20260714T230000', 'RRULE:FREQ=WEEKLY;BYDAY=TU']),
		);
		expect(parseIcs(file, KL).events[0]).toMatchObject({
			date: '2026-07-14',
			time: '23:00',
			rrule: 'FREQ=WEEKLY;BYDAY=TU',
		});
	});
});

describe('#724 calendar feed includes clamped month-end and leap-day occurrences', () => {
	it('emits RDATE for Feb 28 and Apr 30 on a timed monthly-31st series', () => {
		const rrule = 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=2027-05-31';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [dto({ id: 'itm_m@2027-01-31', seriesId: 'itm_m', seriesDate: '2027-01-31', rrule })],
				notes: new Map(),
			},
			NOW,
		);
		const expected = expandRRule('2027-01-31', rrule, [], '2027-01-01', '2027-06-01');
		expect(expected).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
		expect(expandFeedDates(raw, KL)).toEqual(expected);
	});

	it('emits RDATE;VALUE=DATE for all-day monthly-31st and respects EXDATE', () => {
		const rrule = 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=2027-05-31';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_a@2027-01-31',
						seriesId: 'itm_a',
						seriesDate: '2027-01-31',
						time: null,
						rrule,
						exdates: ['2027-02-28'],
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		const lines = unfold(raw);
		expect(lines).not.toContain('RDATE;VALUE=DATE:20270228');
		expect(lines).toContain('RDATE;VALUE=DATE:20270430');
		expect(expandFeedDates(raw, KL)).toEqual(['2027-01-31', '2027-03-31', '2027-04-30', '2027-05-31']);
	});

	it('handles COUNT series without adding extra occurrences', () => {
		const rrule = 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [dto({ id: 'itm_c@2027-01-31', seriesId: 'itm_c', seriesDate: '2027-01-31', rrule })],
				notes: new Map(),
			},
			NOW,
		);
		expect(expandFeedDates(raw, KL)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
	});

	it('handles yearly Feb 29 clamping in non-leap years', () => {
		const rrule = 'FREQ=YEARLY;UNTIL=2030-03-01';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_y@2028-02-29',
						seriesId: 'itm_y',
						date: '2028-02-29',
						seriesDate: '2028-02-29',
						time: null,
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(expandFeedDates(raw, KL)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
	});
});

describe('#716 calendar feed keeps last occurrence across spring-forward', () => {
	it('includes 2027-03-16 for America/New_York daily repeat crossing spring-forward', () => {
		const rrule = 'FREQ=DAILY;UNTIL=2027-03-16';
		const raw = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_dst@2027-03-13',
						seriesId: 'itm_dst',
						date: '2027-03-13',
						seriesDate: '2027-03-13',
						time: '09:00',
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(raw)).toContain('RRULE:FREQ=DAILY;UNTIL=20270316T140000Z');
		expect(expandFeedDates(raw, NY)).toEqual(['2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16']);
	});

	it('includes the last occurrence for an evening event crossing UTC midnight and spring-forward', () => {
		const rrule = 'FREQ=DAILY;UNTIL=2027-03-16';
		const raw = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_eve@2027-03-13',
						seriesId: 'itm_eve',
						date: '2027-03-13',
						seriesDate: '2027-03-13',
						time: '19:30',
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(raw)).toContain('RRULE:FREQ=DAILY;UNTIL=20270317T003000Z');
		expect(expandFeedDates(raw, NY)).toEqual(['2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16']);
	});
});

describe('#703 truncated VEVENT does not swallow the next event', () => {
	it('skips a truncated VEVENT with a reason and imports the complete one after it', () => {
		const file = ics([
			'BEGIN:VEVENT',
			'UID:cut-1',
			'SUMMARY:Truncated first',
			'DTSTART:20260701T090000',
			// missing END:VEVENT
			...ev(['UID:ok-2', 'SUMMARY:Complete second', 'DTSTART:20260702T100000']),
		]);
		const p = parseIcs(file, KL);
		expect(p.total).toBe(2);
		expect(p.events.length + p.skipped.length).toBe(p.total);
		expect(p.events).toHaveLength(1);
		expect(p.events[0]).toMatchObject({
			uid: 'ok-2',
			title: 'Complete second',
			date: '2026-07-02',
			time: '10:00',
		});
		expect(p.skipped).toEqual([{ title: 'Truncated first', reason: 'missing END:VEVENT' }]);
	});

	it('handles unclosed VALARM inside a truncated VEVENT and at EOF', () => {
		const file = ics([
			'BEGIN:VEVENT',
			'UID:cut-alarm',
			'SUMMARY:Cut inside alarm',
			'DTSTART:20260701T090000',
			'BEGIN:VALARM',
			'ACTION:DISPLAY',
			...ev(['UID:ok-3', 'SUMMARY:After alarm cut', 'DTSTART:20260703T110000']),
			'BEGIN:VEVENT',
			'UID:cut-eof',
			'SUMMARY:Cut at EOF',
			'DTSTART:20260704T120000',
		]);
		const p = parseIcs(file, KL);
		expect(p.total).toBe(3);
		expect(p.events.length + p.skipped.length).toBe(p.total);
		expect(p.events.map((e) => e.uid)).toEqual(['ok-3']);
		expect(p.skipped).toEqual([
			{ title: 'Cut inside alarm', reason: 'missing END:VEVENT' },
			{ title: 'Cut at EOF', reason: 'missing END:VEVENT' },
		]);
	});
});

describe('#753 and #847 re-import preserves invariants and updates reminders', () => {
	let user: App.SafeUser;

	beforeEach(() => {
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		freshDb({ JOBS_ENABLED: 'false' });
		user = usersRepo.safe(
			usersRepo.createWithCalendar({
				username: 'jeremy',
				displayName: 'Jeremy',
				passwordHash: 'x',
				role: 'admin',
			}),
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('#753 re-importing after unscheduling keeps date, time, rrule and exdates null', () => {
		const file = ics(
			ev([
				'UID:unsched-1',
				'SUMMARY:Daily standup',
				'DTSTART:20261225T170000',
				'RRULE:FREQ=DAILY;COUNT=5',
				'EXDATE:20261226T170000',
			]),
		);
		importIcs(user, parseIcs(file, KL), null);
		const row1 = handle().sqlite.prepare('SELECT id FROM items WHERE ics_uid = ?').get('unsched-1') as {
			id: string;
		};
		itemsRepo.patch(user.id, row1.id, { date: null, rrule: null });

		importIcs(user, parseIcs(file, KL), null);
		const after = handle()
			.sqlite.prepare('SELECT date, time, rrule, exdates FROM items WHERE id = ?')
			.get(row1.id) as {
			date: string | null;
			time: string | null;
			rrule: string | null;
			exdates: string | null;
		};
		expect(after).toEqual({ date: null, time: null, rrule: null, exdates: null });
	});

	it('#847 re-importing with a new time recalculates relative reminders', () => {
		const date = addDays('2026-12-21', 5);
		const compact = date.replace(/-/g, '');
		const file1 = ics(ev(['UID:rem-move', 'SUMMARY:Dentist', `DTSTART:${compact}T100000`]));
		importIcs(user, parseIcs(file1, KL), null);
		const row = handle().sqlite.prepare('SELECT id FROM items WHERE ics_uid = ?').get('rem-move') as {
			id: string;
		};

		const r1 = reminders.add(user.id, 'planner_item', row.id, { offset: '2h' }, NOW);
		expect(r1.dueAt).toBe(localToUtc(date, '08:00', KL));

		const file2 = ics(ev(['UID:rem-move', 'SUMMARY:Dentist', `DTSTART:${compact}T080000`]));
		importIcs(user, parseIcs(file2, KL), null);
		const r2 = reminders.list(user.id, 'planner_item', row.id)[0]!;
		expect(r2.dueAt).toBe(localToUtc(date, '06:00', KL));
	});
});

describe('Pass 2 review fixes', () => {
	it('Must fix 1 (#724): COUNT series spanning >50 years keeps all occurrences', () => {
		const rrule = 'FREQ=YEARLY;INTERVAL=10;COUNT=10';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_y10@2028-02-29',
						seriesId: 'itm_y10',
						date: '2028-02-29',
						seriesDate: '2028-02-29',
						time: null,
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		const expected = expandRRule('2028-02-29', rrule, [], '2028-01-01', '2130-01-01');
		expect(expected).toHaveLength(10);
		expect(expandFeedDates(raw, KL)).toEqual(expected);
	});

	it('Pass 4 Must fix 3 (#698): cross-midnight MONTHLY;BYDAY=nWD skips instead of drifting (even within the same month)', () => {
		const crossMonth = ics(
			ev([
				'UID:last-tue-cross',
				'SUMMARY:Last Tue cross',
				'DTSTART;TZID=Europe/Berlin:20260630T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=-1TU',
			]),
		);
		const p1 = parseIcs(crossMonth, KL);
		expect(p1.events).toHaveLength(0);
		expect(p1.skipped).toEqual([
			{ title: 'Last Tue cross', reason: 'repeat rule shifts across midnight, not supported' },
		]);

		const sameMonth = ics(
			ev([
				'UID:last-tue-same',
				'SUMMARY:Last Tue same',
				'DTSTART;TZID=Europe/Berlin:20260728T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=-1TU',
			]),
		);
		const p2 = parseIcs(sameMonth, KL);
		expect(p2.events).toHaveLength(0);
		expect(p2.skipped).toEqual([
			{ title: 'Last Tue same', reason: 'repeat rule shifts across midnight, not supported' },
		]);

		const fifthSameMonth = ics(
			ev([
				'UID:fifth-tue-same',
				'SUMMARY:Fifth Tue same',
				'DTSTART;TZID=Europe/Berlin:20260929T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=5TU',
			]),
		);
		const p3 = parseIcs(fifthSameMonth, KL);
		expect(p3.events).toHaveLength(0);
		expect(p3.skipped).toEqual([
			{ title: 'Fifth Tue same', reason: 'repeat rule shifts across midnight, not supported' },
		]);

		const unaligned = ics(
			ev([
				'UID:first-tue-unaligned',
				'SUMMARY:First Tue unaligned',
				'DTSTART;TZID=Europe/Berlin:20260708T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=1TU',
			]),
		);
		const p4 = parseIcs(unaligned, KL);
		expect(p4.events).toHaveLength(0);
		expect(p4.skipped).toEqual([
			{ title: 'First Tue unaligned', reason: 'repeat rule shifts across midnight, not supported' },
		]);
	});

	it('Pass 3 Must fix 1 (#698): MONTHLY;BYDAY=1..5 skips when crossing a month boundary in either direction', () => {
		const backward = ics(
			ev([
				'UID:first-wed-back',
				'SUMMARY:First Wed back',
				'DTSTART;TZID=Asia/Kuala_Lumpur:20260701T050000',
				'RRULE:FREQ=MONTHLY;BYDAY=1WE',
			]),
		);
		const p1 = parseIcs(backward, BERLIN);
		expect(p1.events).toHaveLength(0);
		expect(p1.skipped).toEqual([
			{ title: 'First Wed back', reason: 'repeat rule shifts across midnight, not supported' },
		]);

		const forward = ics(
			ev([
				'UID:fifth-tue-fwd',
				'SUMMARY:Fifth Tue fwd',
				'DTSTART;TZID=Europe/Berlin:20260630T230000',
				'RRULE:FREQ=MONTHLY;BYDAY=5TU',
			]),
		);
		const p2 = parseIcs(forward, KL);
		expect(p2.events).toHaveLength(0);
		expect(p2.skipped).toEqual([
			{ title: 'Fifth Tue fwd', reason: 'repeat rule shifts across midnight, not supported' },
		]);
	});

	it('Must fix 3 (#716): EXDATE across spring-forward uses DTSTART UTC offset so skipped day stays excluded', () => {
		const rrule = 'FREQ=DAILY;UNTIL=2027-03-16';
		const raw = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_exdst@2027-03-13',
						seriesId: 'itm_exdst',
						date: '2027-03-13',
						seriesDate: '2027-03-13',
						time: '09:00',
						rrule,
						exdates: ['2027-03-15'],
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(raw)).toContain('EXDATE:20270315T140000Z');
		// Strict RFC 5545 timestamp matching (not local date matching)
		const lines = unfold(raw);
		const ex = new Set(lines.filter((l) => l.startsWith('EXDATE:')).map((l) => l.slice(7)));
		const gen = ['20270313T140000Z', '20270314T140000Z', '20270315T140000Z', '20270316T140000Z'].filter(
			(ts) => !ex.has(ts),
		);
		expect(gen).toEqual(['20270313T140000Z', '20270314T140000Z', '20270316T140000Z']);
	});

	it('Must fix 4 (#724): MONTHLY;BYMONTHDAY=31 crossing UTC midnight matches app dates exactly', () => {
		const rrule = 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=2027-05-31';
		const rawKL = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_kl2@2027-01-31',
						seriesId: 'itm_kl2',
						date: '2027-01-31',
						seriesDate: '2027-01-31',
						time: '02:00',
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(expandFeedDates(rawKL, KL)).toEqual([
			'2027-01-31',
			'2027-02-28',
			'2027-03-31',
			'2027-04-30',
			'2027-05-31',
		]);

		const rawNY = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_ny23@2027-01-31',
						seriesId: 'itm_ny23',
						date: '2027-01-31',
						seriesDate: '2027-01-31',
						time: '23:00',
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		const nyLines = unfold(rawNY);
		// 23:00 EST = 04:00Z the next day -> UTC BYMONTHDAY=1; after spring-forward 04:00Z is 00:00 EDT (D-V4-08 1h shift)
		expect(nyLines).toContain('DTSTART:20270201T040000Z');
		expect(nyLines).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=1;UNTIL=20270601T040000Z');
		expect(nyLines.filter((l) => l.startsWith('RDATE'))).toEqual([]);
		expect(nyLines.filter((l) => l.startsWith('EXDATE'))).toEqual([]);
		expect(expandFeedDates(rawNY, 'UTC')).toEqual([
			'2027-02-01',
			'2027-03-01',
			'2027-04-01',
			'2027-05-01',
			'2027-06-01',
		]);
	});

	it('Small notes: sorts shifted weekly BYDAY, accepts lowercase z UNTIL, skips redundant UTC-shifted Feb 29 RDATE', () => {
		const multi = ics(
			ev(['UID:sort-wd', 'SUMMARY:Sort wd', 'DTSTART:20260719T220000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO,SU']),
		);
		expect(parseIcs(multi, KL).events[0]?.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,TU');

		const lowerZ = ics(
			ev([
				'UID:lower-z',
				'SUMMARY:Lower z',
				'DTSTART:20260714T220000z',
				'RRULE:FREQ=DAILY;UNTIL=20260714T220000z',
			]),
		);
		expect(parseIcs(lowerZ, KL).skipped).toEqual([]);
		expect(parseIcs(lowerZ, KL).events[0]).toMatchObject({
			date: '2026-07-15',
			rrule: 'FREQ=DAILY;UNTIL=2026-07-15',
		});

		const nyLeap = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_leap23@2028-02-29',
						seriesId: 'itm_leap23',
						date: '2028-02-29',
						seriesDate: '2028-02-29',
						time: '23:30',
						rrule: 'FREQ=YEARLY;UNTIL=2030-03-01',
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(nyLeap).filter((l) => l.startsWith('RDATE'))).toEqual([]);
	});

	it('Pass 4 Must fix 1 (#724): YEARLY local 03-01 crossing UTC midnight back to 02-29 keeps non-leap years', () => {
		const rrule = 'FREQ=YEARLY;UNTIL=2031-03-01';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_mar1@2028-03-01',
						seriesId: 'itm_mar1',
						date: '2028-03-01',
						seriesDate: '2028-03-01',
						time: '02:00',
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(expandFeedDates(raw, KL)).toEqual(['2028-03-01', '2029-03-01', '2030-03-01', '2031-03-01']);
	});

	it('Pass 4 Must fix 2 (#698): MONTHLY;BYMONTHDAY crossing 28 <-> 1 and unaligned 31+1 shift cleanly', () => {
		const feb28 = ics(
			ev([
				'UID:m28-fwd',
				'SUMMARY:Feb 28 fwd',
				'DTSTART;TZID=Europe/Berlin:20260228T230000',
				'RRULE:FREQ=MONTHLY;BYMONTHDAY=28',
			]),
		);
		expect(parseIcs(feb28, KL).events[0]).toMatchObject({
			date: '2026-03-01',
			rrule: 'FREQ=MONTHLY;BYMONTHDAY=29',
		});

		const mar1 = ics(
			ev([
				'UID:m1-back',
				'SUMMARY:Mar 1 back',
				'DTSTART;TZID=Asia/Kuala_Lumpur:20260301T050000',
				'RRULE:FREQ=MONTHLY;BYMONTHDAY=1',
			]),
		);
		expect(parseIcs(mar1, BERLIN).events[0]).toMatchObject({
			date: '2026-02-28',
			rrule: 'FREQ=MONTHLY;BYMONTHDAY=31',
		});

		const unaligned31 = ics(
			ev([
				'UID:m31-unaligned',
				'SUMMARY:Jan 30 BYMONTHDAY 31',
				'DTSTART;TZID=Europe/Berlin:20260130T230000',
				'RRULE:FREQ=MONTHLY;BYMONTHDAY=31',
			]),
		);
		expect(parseIcs(unaligned31, KL).events[0]).toMatchObject({
			date: '2026-01-31',
			rrule: 'FREQ=MONTHLY;BYMONTHDAY=1',
		});
	});

	it('Pass 4 Small note 1 (#724): YEARLY;INTERVAL>=40;COUNT on 02-29 clamps horizon to 9999-12-31', () => {
		const rrule = 'FREQ=YEARLY;INTERVAL=42;COUNT=5';
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_y42@2028-02-29',
						seriesId: 'itm_y42',
						date: '2028-02-29',
						seriesDate: '2028-02-29',
						time: null,
						rrule,
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(expandFeedDates(raw, KL)).toEqual([
			'2028-02-29',
			'2070-02-28',
			'2112-02-29',
			'2154-02-28',
			'2196-02-29',
		]);
	});

	it('Pass 5 Must fix 1 (#724): YEARLY;INTERVAL=99;COUNT=200 on 02-29 never emits >9999 EXDATE lines', () => {
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_y99@2028-02-29',
						seriesId: 'itm_y99',
						date: '2028-02-29',
						seriesDate: '2028-02-29',
						time: null,
						rrule: 'FREQ=YEARLY;INTERVAL=99;COUNT=200',
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		const lines = unfold(raw);
		expect(lines.filter((l) => l.includes('+'))).toEqual([]);
	});

	it('Pass 5 Must fix 2 (#698): skips multi-token, bare, and combined BYMONTHDAY+BYDAY monthly rules crossing midnight', () => {
		for (const [uid, rule] of [
			['m-multi-ord', 'FREQ=MONTHLY;BYDAY=1TU,3TU'],
			['m-multi-bare', 'FREQ=MONTHLY;BYDAY=TU,TH'],
			['m-bare', 'FREQ=MONTHLY;BYDAY=TU'],
			['m-combined', 'FREQ=MONTHLY;BYMONTHDAY=7;BYDAY=1TU'],
		]) {
			const p = parseIcs(
				ics(
					ev([`UID:${uid}`, `SUMMARY:${uid}`, 'DTSTART;TZID=Europe/Berlin:20260707T230000', `RRULE:${rule}`]),
				),
				KL,
			);
			expect(p.events, rule).toHaveLength(0);
			expect(p.skipped, rule).toEqual([
				{ title: uid, reason: 'repeat rule shifts across midnight, not supported' },
			]);
		}
	});

	it('Pass 5 Must fix 3 (#724): unaligned MONTHLY;BYMONTHDAY wraps utcTarget across 1..31', () => {
		const raw = buildIcs(
			{
				timezone: KL,
				rows: [
					dto({
						id: 'itm_m1u@2027-01-02',
						seriesId: 'itm_m1u',
						date: '2027-01-02',
						seriesDate: '2027-01-02',
						time: '02:00',
						rrule: 'FREQ=MONTHLY;BYMONTHDAY=1',
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(raw)).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=31');

		const rawNy = buildIcs(
			{
				timezone: NY,
				rows: [
					dto({
						id: 'itm_m31u@2027-01-30',
						seriesId: 'itm_m31u',
						date: '2027-01-30',
						seriesDate: '2027-01-30',
						time: '23:00',
						rrule: 'FREQ=MONTHLY;BYMONTHDAY=31',
					}),
				],
				notes: new Map(),
			},
			NOW,
		);
		expect(unfold(rawNy)).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=1');
	});
});
