// 4.2 planner polish (PR 888 A): week start setting, week start of repeat rules, "this and following" on the
// first date, open items whose block has passed, hidden hours on a clock-change day.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import { handle } from '../../src/lib/server/db';
import { PATCH } from '../../src/routes/api/me/prefs/+server';
import {
	expandRRule,
	formatRRule,
	moveSeries,
	parseRRule,
	retargetRRule,
	WD_CODES,
} from '../../src/lib/rrule';
import { parseIcs } from '../../src/lib/server/ics-import';
import { buildIcs } from '../../src/lib/server/ics';
import { layoutDay } from '../../src/lib/planner-layout';
import { addDays, localToUtc, toIsoZ, weekdayOf, weekStartDay } from '../../src/lib/time';
import type { BlockDTO } from '../../src/lib/types';

let me: App.SafeUser;
const safe = (id: string) => usersRepo.safe(usersRepo.byId(id) as usersRepo.UserRow);
const item = (input: Record<string, unknown>) => items.create(me.id, items.itemCreateSchema.parse(input));
const block = (input: Record<string, unknown>) => blocks.create(me.id, blocks.blockCreateSchema.parse(input));
const patchItem = (id: string, p: Record<string, unknown>) =>
	items.patch(me.id, id, items.itemPatchSchema.parse(p));
const patchBlock = (id: string, p: Record<string, unknown>) =>
	blocks.patch(me.id, id, blocks.blockPatchSchema.parse(p));

beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	me = safe(usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id); // prettier-ignore
});

describe('week starts on', () => {
	const prefs = async (body: unknown) => {
		const res = await PATCH({
			locals: { user: me },
			request: new Request('http://localhost:5173/api/me/prefs', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
		} as never);
		return { status: res.status, body: await res.json() };
	};

	it('follows Region until set', () => {
		expect(weekStartDay(null)).toBe(1);
		expect(weekStartDay({ region: 'my' })).toBe(1);
		expect(weekStartDay({ region: 'us', weekStart: null })).toBe(7);
		expect(weekStartDay({ region: 'us', weekStart: 'mon' })).toBe(1);
		expect(weekStartDay({ region: 'my', weekStart: 'sun' })).toBe(7);
	});

	it('is saved, read back and can return to From region; other words are refused', async () => {
		expect(me.weekStart).toBeNull();
		expect((await prefs({ weekStart: 'sun' })).body.user.weekStart).toBe('sun');
		expect(safe(me.id).weekStart).toBe('sun');
		expect((await prefs({ weekStart: null })).body.user.weekStart).toBeNull();
		expect((await prefs({ weekStart: 'tue' })).status).toBe(400);
	});

	it('changing it never moves a series', () => {
		const rule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU';
		const i = item({ title: 's', date: '2031-06-02', rrule: rule });
		const dates = () => expandRRule(i.date!, items.mustOwn(me.id, i.id).rrule!, [], '2031-06-01', '2031-09-01'); // prettier-ignore
		const before = dates();
		usersRepo.setPrefs(me.id, { weekStart: 'sun' });
		expect(items.mustOwn(me.id, i.id).rrule).toBe(rule);
		expect(dates()).toEqual(before);
	});
});

/** the weekly expansion as it was before rules could carry a week start */
function oldWeekly(start: string, interval: number, days: number[], n: number) {
	const out: string[] = [];
	const monday = addDays(start, 1 - weekdayOf(start));
	for (let wk = 0; out.length < n; wk++)
		for (const wd of days) {
			const d = addDays(monday, wk * 7 * interval + wd - 1);
			if (d >= start && out.length < n) out.push(d);
		}
	return out;
}

describe('week start of a repeat rule', () => {
	const dates = (start: string, rule: string, n = 12) =>
		expandRRule(start, rule, [], start, addDays(start, 400)).slice(0, n);

	it('every old rule gives the same dates as before', () => {
		let rules = 0;
		for (let mask = 1; mask < 128; mask++) {
			const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => mask & (1 << (d - 1)));
			for (const interval of [1, 2, 3, 5]) {
				const raw = formatRRule({ freq: 'WEEKLY', interval, byday: days.map((d) => WD_CODES[d - 1]!) });
				expect(raw).not.toContain('WKST');
				for (let s = 0; s < 7; s++) {
					const start = addDays('2031-12-22', s);
					expect(dates(start, raw, 9)).toEqual(oldWeekly(start, interval, days, 9));
					rules++;
				}
			}
		}
		expect(rules).toBe(127 * 4 * 7);
	}, 60_000);

	it('is written only for every 2+ weeks on several days, never MO', () => {
		const f = (s: string) => formatRRule(parseRRule(s)!);
		expect(f('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU'); // prettier-ignore
		expect(f('FREQ=WEEKLY;BYDAY=MO,SU;WKST=SU')).toBe('FREQ=WEEKLY;BYDAY=MO,SU');
		expect(f('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU');
		expect(f('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=MO')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU');
		expect(parseRRule('FREQ=WEEKLY;WKST=XX')).toBeNull();
	});

	it('is honoured when dates are listed', () => {
		const days = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;COUNT=4';
		// 2031-06-01 is a Sunday
		expect(dates('2031-06-01', days)).toEqual(['2031-06-01', '2031-06-10', '2031-06-15', '2031-06-24']);
		expect(dates('2031-06-01', `${days};WKST=SU`)).toEqual(['2031-06-01', '2031-06-03', '2031-06-15', '2031-06-17']); // prettier-ignore
	});

	it('a series moved across a week border keeps every date, by any number of days', () => {
		for (const byday of ['MO,FR', 'SA,SU', 'MO,WE,SU', 'TU,TH']) {
			const raw = `FREQ=WEEKLY;INTERVAL=2;BYDAY=${byday};COUNT=8`;
			const first = expandRRule('2031-06-02', raw, [], '2031-06-02', '9999-12-31')[0]!;
			const old = dates(first, raw);
			for (let by = -8; by <= 8; by++) {
				const from = old[2]!;
				const to = addDays(from, by);
				const m = moveSeries(raw, first, first, from, to, addDays(first, by), [], true);
				expect(dates(m.start, m.rrule), `${byday} by ${by}`).toEqual(old.map((d) => addDays(d, by)));
				const again = moveSeries(m.rrule, m.start, m.start, to, from, first, [], true);
				expect(dates(again.start, again.rrule), `${byday} back ${by}`).toEqual(old);
			}
		}
		expect(retargetRRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU', '2031-06-07', '2031-06-09')).toContain('BYDAY=MO,TU'); // prettier-ignore
	});

	it('Mon + Fri moved by one day each way, "this and following"', () => {
		const i = item({ title: 's', date: '2031-06-02', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;COUNT=6' });
		const old = dates('2031-06-02', i.rrule!);
		const made = patchItem(`${i.id}@${old[2]}`, { date: addDays(old[2]!, 1), scope: 'following' });
		expect(dates(made.date!, made.rrule!)).toEqual(old.slice(2).map((d) => addDays(d, 1)));
	});

	const ics = (rule: string, start = '20310601T090000') =>
		['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:a', 'SUMMARY:A', `DTSTART:${start}`, `RRULE:${rule}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'); // prettier-ignore

	it('is read from a calendar file, and shifted with a start that crosses midnight', () => {
		const tz = 'Asia/Kuala_Lumpur';
		const rule = (s: string, start?: string) => parseIcs(ics(s, start), tz).events[0]?.rrule;
		expect(rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU'); // prettier-ignore
		expect(rule('FREQ=WEEKLY;BYDAY=MO;WKST=SU')).toBe('FREQ=WEEKLY;BYDAY=MO');
		// Sun 20:00 UTC = Mon 04:00 in KL: the source's Monday weeks start on Tuesday here
		expect(rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU', '20310601T200000Z')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=TU'); // prettier-ignore
	});

	it('goes out in the calendar feed', () => {
		const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU';
		const row = { id: 'itm_a', title: 'A', date: '2031-06-01', seriesDate: '2031-06-01', time: null, endDate: null, rrule, exdates: [], type: null }; // prettier-ignore
		const feed = buildIcs({ timezone: 'Asia/Kuala_Lumpur', rows: [row], notes: new Map() } as never);
		expect(feed).toContain(`RRULE:${rrule}`);
	});
});

describe('"this and following" on the first date of a series', () => {
	// Monday start, repeats Wednesday: the first date is after the start
	const rule = 'FREQ=WEEKLY;BYDAY=WE;COUNT=3';
	const rows = async () => {
		const { db } = await import('../../src/lib/server/db');
		const s = await import('../../src/lib/server/schema');
		const live = <T extends { deletedAt: string | null; rrule: string | null }>(r: T[]) =>
			r.filter((x) => !x.deletedAt && x.rrule);
		return {
			items: live(db().select().from(s.items).all()),
			blocks: live(db().select().from(s.blocks).all()),
		};
	};

	it('items: moving it moves the series, no second row', async () => {
		const i = item({ title: 's', date: '2031-06-02', rrule: rule });
		patchItem(`${i.id}@2031-06-04`, { date: '2031-06-05', scope: 'following' });
		const r = (await rows()).items;
		expect(r).toHaveLength(1);
		expect(expandRRule(r[0]!.date!, r[0]!.rrule!, [], '2031-06-01', '2031-08-01')).toEqual(['2031-06-05', '2031-06-12', '2031-06-19']); // prettier-ignore
	});

	it('items: a new title on it leaves the dates alone', async () => {
		const i = item({ title: 's', date: '2031-06-02', rrule: rule });
		patchItem(`${i.id}@2031-06-04`, { title: 't', date: '2031-06-04', scope: 'following' });
		const r = (await rows()).items;
		expect(r.map((x) => [x.title, x.date, x.rrule])).toEqual([['t', '2031-06-02', rule]]);
	});

	it('items: a new end date alone, on the first date left, gives the length and not a stretch', async () => {
		const i = item({ title: 's', date: '2031-06-04', rrule: rule });
		items.softDelete(me.id, `${i.id}@2031-06-04`, 'this');
		patchItem(`${i.id}@2031-06-11`, { endDate: '2031-06-12', scope: 'following' });
		expect((await rows()).items.map((x) => [x.date, x.endDate])).toEqual([['2031-06-04', '2031-06-05']]);
	});

	it('items: the first date left after a deleted one, deleting it takes the whole series', async () => {
		const i = item({ title: 's', date: '2031-06-04', rrule: rule });
		items.softDelete(me.id, `${i.id}@2031-06-04`, 'this');
		items.softDelete(me.id, `${i.id}@2031-06-11`, 'following');
		expect((await rows()).items).toEqual([]);
	});

	const at = (d: string, m: number) => localToUtc(d, m, 'Asia/Kuala_Lumpur');
	const weekly = () =>
		block({ label: 'b', startAt: at('2031-06-02', 600), endAt: at('2031-06-02', 660), rrule: rule });
	const starts = (b: { startAt: string; rrule: string | null; exdates: unknown }) =>
		expandRRule(b.startAt.slice(0, 10), b.rrule!, [], '2031-06-01', '2031-08-01');

	it('blocks: moving it moves the series, no second row', async () => {
		const b = weekly();
		patchBlock(`${b.id}@2031-06-04`, { startAt: at('2031-06-05', 600), endAt: at('2031-06-05', 660), scope: 'following' }); // prettier-ignore
		const r = (await rows()).blocks;
		expect(r).toHaveLength(1);
		expect(starts(r[0]!)).toEqual(['2031-06-05', '2031-06-12', '2031-06-19']);
	});

	it('blocks: a new time on it keeps the three dates', async () => {
		const b = weekly();
		patchBlock(`${b.id}@2031-06-04`, { startAt: at('2031-06-04', 720), endAt: at('2031-06-04', 780), scope: 'following' }); // prettier-ignore
		const r = (await rows()).blocks;
		expect(r).toHaveLength(1);
		expect(starts(r[0]!)).toEqual(['2031-06-04', '2031-06-11', '2031-06-18']);
		expect(r[0]!.startAt).toContain('T04:00');
	});

	it('blocks: deleting it takes the whole series', async () => {
		const b = weekly();
		blocks.softDelete(me.id, `${b.id}@2031-06-04`, 'following');
		expect((await rows()).blocks).toEqual([]);
	});
});

describe('an open item without a date whose block has passed', () => {
	const ago = (days: number, hours = 0) => toIsoZ(Date.now() - days * 86_400_000 - hours * 3_600_000);
	const past = (label: string, o: Record<string, unknown> = {}) =>
		block({ label, startAt: ago(3, 2), endAt: ago(3, 1), ...o });
	const listed = () => items.unscheduled(me.id).map((i) => i.title);

	it('is listed; done, repeating, dated and still planned ones are not', () => {
		past('lost');
		const done = past('done');
		patchBlock(done.id, { status: 'done' });
		past('repeating', { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
		const dated = item({ title: 'dated', date: '2020-01-06' });
		past('x', { itemId: dated.id });
		const again = past('planned again');
		block({ itemId: again.itemId, startAt: '2090-01-01T01:00:00Z' });
		item({ title: 'no block' });
		expect(listed().sort()).toEqual(['lost', 'no block']);
	});

	it('leaves the list when ticked or planned again', () => {
		const a = past('a');
		const b = past('b');
		patchItem(a.itemId!, { status: 'done' });
		block({ itemId: b.itemId, startAt: '2090-01-01T01:00:00Z' });
		expect(listed()).toEqual([]);
	});

	// a fixed clock: 22:00 on 9 June in Los Angeles (10 June in UTC), 13:00 on 10 June in Kuala Lumpur
	it.each([
		['Asia/Kuala_Lumpur', '2031-06-10T05:30:00Z', '2031-06-10'],
		['America/Los_Angeles', '2031-06-10T05:00:00Z', '2031-06-09'],
	])('%s: listed once the day of its last block is over, not the same day', (tz, now, today) => {
		handle().sqlite.prepare('UPDATE users SET timezone = ? WHERE id = ?').run(tz, me.id);
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date(now));
			const on = (label: string, day: string, from: number, to: number) =>
				block({ label, startAt: localToUtc(day, from, tz), endAt: localToUtc(day, to, tz) });
			on('earlier today', today, 720, 780);
			on('just after midnight', today, 0, 30);
			on('yesterday', addDays(today, -1), 720, 780);
			on('until midnight', addDays(today, -1), 1380, 1440);
			expect(listed()).toEqual(['until midnight', 'yesterday']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('is listed for 14 days, newest first, after the items that never had a time', () => {
		past('13 days', { startAt: ago(13, 2), endAt: ago(13, 1) });
		past('15 days', { startAt: ago(15, 2), endAt: ago(15, 1) });
		past('3 days');
		item({ title: 'no block' });
		expect(listed()).toEqual(['no block', '3 days', '13 days']);
	});
});

// already right since #728: proof that the "N hidden" count of a rolled edge is by the clock on the ruler
it('a clock-change day does not count a visible block as hidden', () => {
	const tz = 'America/New_York';
	const b = { id: 'b', label: 'b', startAt: localToUtc('2031-03-09', 300, tz), endAt: localToUtc('2031-03-09', 360, tz) } as BlockDTO; // prettier-ignore
	const [p] = layoutDay([b], '2031-03-09', tz);
	expect([p!.top, p!.bottom]).toEqual([300, 360]);
});
