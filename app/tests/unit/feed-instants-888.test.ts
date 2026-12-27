// The feed, expanded in UTC as a subscriber does (RFC 5545), gives the instants the app shows.
import { TZDate } from '@date-fns/tz';
import { describe, expect, it } from 'vitest';
import { buildIcs } from '../../src/lib/server/ics';
import { expandRRule } from '../../src/lib/rrule';
import { addDays, localToUtc } from '../../src/lib/time';
import type { ItemDTO } from '../../src/lib/types';

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY = 86_400_000;
const ms = (v: string) =>
	Date.UTC(
		+v.slice(0, 4),
		+v.slice(4, 6) - 1,
		+v.slice(6, 8),
		+(v.slice(9, 11) || 0),
		+(v.slice(11, 13) || 0),
	);

/** every instant a subscriber sees. Written from the RFC, day by day: it shares no code with the app */
function subscriber(raw: string, until: number): number[] {
	const events = raw
		.replace(/\r\n /g, '')
		.split('BEGIN:VEVENT')
		.slice(1)
		.map((e) => e.split('\r\n'));
	const val = (e: string[], name: string) =>
		e.filter((l) => l.startsWith(name)).map((l) => l.slice(l.indexOf(':') + 1));
	// one event per series: no per-date RECURRENCE-ID copies (4.1.1; clock changes wait for TZID)
	expect(events).toHaveLength(1);
	expect(raw).not.toContain('RECURRENCE-ID');
	const master = events[0] as string[];
	const start = ms(val(master, 'DTSTART')[0] as string);
	const out = new Set<number>([start]);
	const rule = val(master, 'RRULE')[0];
	if (rule) {
		const p = Object.fromEntries(rule.split(';').map((x) => x.split('=')));
		const every = Number(p.INTERVAL ?? 1);
		const s = new Date(start);
		const wkst = WD.indexOf(p.WKST ?? 'MO');
		const weekOf = (t: number) => Math.floor(t / DAY) - ((new Date(t).getUTCDay() - wkst + 7) % 7);
		let n = 1;
		for (let t = start + DAY; t <= Math.min(until, p.UNTIL ? ms(p.UNTIL) : Infinity); t += DAY) {
			if (p.COUNT && n >= Number(p.COUNT)) break;
			const d = new Date(t);
			const months = (d.getUTCFullYear() - s.getUTCFullYear()) * 12 + d.getUTCMonth() - s.getUTCMonth();
			const days = p.BYDAY?.split(',') as string[] | undefined;
			const monthDays = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
			const token = (b: string) => {
				const nth = parseInt(b) || 0;
				if (b.slice(-2) !== WD[d.getUTCDay()]) return false;
				if (!nth) return true;
				return nth > 0
					? Math.ceil(d.getUTCDate() / 7) === nth
					: Math.ceil((monthDays - d.getUTCDate() + 1) / 7) === -nth;
			};
			let hit: boolean;
			if (p.FREQ === 'DAILY')
				hit = Math.round((t - start) / DAY) % every === 0 && (!days || days.some(token));
			else if (p.FREQ === 'WEEKLY')
				hit =
					((weekOf(t) - weekOf(start)) / 7) % every === 0 &&
					(days ? days.some(token) : d.getUTCDay() === s.getUTCDay());
			else if (p.FREQ === 'MONTHLY')
				hit =
					months % every === 0 &&
					(!p.BYMONTHDAY || d.getUTCDate() === Number(p.BYMONTHDAY)) &&
					(days ? days.some(token) : !!p.BYMONTHDAY || d.getUTCDate() === s.getUTCDate());
			else
				hit = months % (12 * every) === 0 && d.getUTCDate() === s.getUTCDate() && (!days || days.some(token));
			if (!hit) continue;
			n++;
			out.add(t);
		}
	}
	for (const v of val(master, 'RDATE')) out.add(ms(v));
	for (const v of val(master, 'EXDATE')) out.delete(ms(v));
	return [...out].sort((a, b) => a - b);
}

const NOW = Date.parse('2027-01-02T00:00:00Z');
const FROM = '2027-01-01';
const TO = '2028-01-01';

function series(start: string, time: string, rrule: string, exdates: string[] = []): ItemDTO {
	return {
		id: `itm_x@${start}`,
		seriesId: 'itm_x',
		seriesDate: start,
		date: start,
		time,
		title: 'X',
		type: null,
		status: 'todo',
		endDate: null,
		parentId: null,
		private: false,
		stepsDone: 0,
		stepsTotal: 0,
		editable: true,
		rrule,
		exdates,
	};
}

function compare(tz: string, start: string, time: string, rrule: string, exdates: string[] = []) {
	const app = expandRRule(start, rrule, exdates, FROM, TO).map((d) => Date.parse(localToUtc(d, time, tz)));
	const row = series(start, time, rrule, exdates);
	const raw = buildIcs({ timezone: tz, rows: [row], notes: new Map() }, NOW);
	const lo = Date.parse(localToUtc(FROM, 0, tz));
	const hi = Date.parse(localToUtc(TO, 0, tz));
	const seen = subscriber(raw, Date.parse(`${addDays(TO, 40)}T00:00:00Z`)).filter((t) => t >= lo && t < hi);
	const iso = (l: number[]) => l.map((t) => new Date(t).toISOString().slice(0, 16));
	const what = `${tz} ${start} ${time} ${rrule}`;
	const slack = CLOCK_CHANGE[tz] ?? 0;
	if (!slack) return expect(iso(seen), what).toEqual(iso(app));
	// after a clock change the feed keeps DTSTART's UTC time: a date with DTSTART's offset is exact, only the
	// others are off, by the change at most. Same dates.
	expect(seen.length, what).toBe(app.length);
	const offset = (t: number) => Date.parse(`${new TZDate(t, tz).toISOString().slice(0, 19)}Z`) - t;
	const first = offset(
		Date.parse(localToUtc(expandRRule(start, rrule, [], start, '9999-12-31')[0]!, time, tz)),
	);
	const days = iso(app);
	seen.forEach((t, i) => {
		const off = Math.abs(t - app[i]!);
		if (offset(app[i]!) === first) expect(off, `${what} ${days[i]}`).toBe(0);
		else expect(off, `${what} ${days[i]}`).toBeLessThanOrEqual(slack);
	});
}

const RULES: [string, string][] = [
	['2027-01-04', 'FREQ=DAILY'],
	['2027-01-04', 'FREQ=DAILY;INTERVAL=3;COUNT=40'],
	['2027-01-04', 'FREQ=WEEKLY;BYDAY=MO'],
	['2027-01-04', 'FREQ=WEEKLY'],
	['2027-01-04', 'FREQ=WEEKLY;BYDAY=MO,WE,SU;UNTIL=2027-06-30'],
	['2027-01-03', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO,TU'],
	['2027-01-04', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU;COUNT=15'],
	['2027-01-06', 'FREQ=WEEKLY;BYDAY=MO,FR'], // the series date is not one of its days
	['2027-01-01', 'FREQ=MONTHLY;BYMONTHDAY=1'],
	['2027-01-15', 'FREQ=MONTHLY'],
	['2027-01-31', 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=9'],
	['2027-03-01', 'FREQ=MONTHLY'],
	['2027-01-04', 'FREQ=MONTHLY;BYDAY=1MO'],
	['2027-01-29', 'FREQ=MONTHLY;BYDAY=-1FR;UNTIL=2027-09-30'],
	['2027-01-07', 'FREQ=MONTHLY;INTERVAL=2;BYDAY=1TH;COUNT=5'],
	['2027-01-05', 'FREQ=MONTHLY;BYDAY=TU'], // the app reads the 1st Tuesday
	['2027-03-01', 'FREQ=YEARLY'],
	['2027-02-28', 'FREQ=YEARLY'],
	['2027-01-01', 'FREQ=YEARLY'],
];
const ZONES = [
	'Asia/Kuala_Lumpur',
	'America/New_York',
	'Pacific/Kiritimati',
	'Australia/Lord_Howe',
	'Europe/London',
];
const CLOCK_CHANGE: Record<string, number> = {
	'America/New_York': 3_600_000,
	'Australia/Lord_Howe': 1_800_000,
	'Europe/London': 3_600_000,
};
const TIMES = ['00:15', '07:00', '12:00', '19:30', '23:45'];

describe('#888 the feed shows the instants the app shows', () => {
	for (const tz of ZONES)
		it(tz, { timeout: 30_000 }, () => {
			for (const [start, rrule] of RULES)
				for (const time of TIMES) {
					compare(tz, start, time, rrule);
					const skip = expandRRule(start, rrule, [], FROM, TO).slice(1, 3);
					compare(tz, start, time, rrule, skip);
				}
		});

	it('the feed of 100 daily series with 2 kB notes stays near the size of the notes', () => {
		const rows = Array.from({ length: 100 }, (_, i) => ({ ...series('2027-01-04', '07:00', 'FREQ=DAILY'), id: `itm_${i}@2027-01-04`, seriesId: `itm_${i}` })); // prettier-ignore
		const notes = new Map(rows.map((r) => [r.seriesId, 'n'.repeat(2000)]));
		const raw = buildIcs({ timezone: 'Europe/London', rows, notes }, NOW);
		expect(raw.length).toBeLessThan(100 * 2600);
	});

	it('Kuala Lumpur, Monday 07:00 weekly, is Sunday 23:00 UTC every week', () => {
		compare('Asia/Kuala_Lumpur', '2027-01-04', '07:00', 'FREQ=WEEKLY;BYDAY=MO');
	});
});
