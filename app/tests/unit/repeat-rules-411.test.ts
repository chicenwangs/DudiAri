// #676 #694 #709: repeating items and blocks never lose a date.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as calendars from '../../src/lib/server/repo/calendars';
import { undo, undoable } from '../../src/lib/server/undo';
import { importIcs, parseIcs } from '../../src/lib/server/ics-import';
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
	it('following to a later day that is already in the rule moves every day, same number', () => {
		const id = series(kind, MON, `${WEEKDAYS};UNTIL=${d(11)}`);
		move(kind, id, d(2), d(4), 'following');
		expect(dates(kind)).toEqual([d(0), d(1), d(4), d(5), d(6), d(9), d(10), d(11), d(12), d(13)]);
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
	it('a deleted date moves with its place, also when the new day was already listed', () => {
		const id = series(kind, MON, `${WEEKDAYS};COUNT=6`);
		skip(kind, id, d(7)); // the 6th date
		move(kind, id, d(0), d(1), 'all');
		expect(dates(kind)).toEqual([d(1), d(2), d(3), d(4), d(5)]);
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

describe.each(['items', 'blocks'] as const)('#694 a move keeps every place (%s)', (kind) => {
	const day = (date: string) => `2031-03-${date}`;
	const march = (...n: string[]) => n.map(day);
	const all = () => {
		const list = kind === 'items' ? itemDates('2000-01-01', '2100-01-01') : null;
		if (list) return list;
		return blocks
			.inRange(cal, localToUtc('2000-01-01', '00:00', KL), localToUtc('2100-01-01', '00:00', KL))
			.map((b) => utcToLocal(b.startAt, KL).date)
			.sort();
	};

	it('onto a deleted date with "following": the moved date shows', () => {
		const id = series(kind, day('03'), `${WEEKDAYS};COUNT=10`);
		skip(kind, id, day('11'));
		move(kind, id, day('10'), day('11'), 'following');
		expect(all()).toEqual(march('03', '04', '05', '06', '07', '11', '13', '14', '15'));
	});
	it('MO,WE,FR moved Monday to Wednesday gives WE,FR,SU', () => {
		const id = series(kind, day('03'), 'FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=9');
		move(kind, id, day('03'), day('05'), 'all');
		expect(all()).toEqual(march('05', '07', '09', '12', '14', '16', '19', '21', '23'));
	});
	it('every 2 weeks with an end date, "following" back over the week: same number', () => {
		const id = series(kind, '2028-03-16', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,TH,FR,SA,SU;UNTIL=2028-04-13');
		expect(all()).toHaveLength(11);
		move(kind, id, '2028-03-30', '2028-03-26', 'following');
		expect(all()).toContain('2028-03-26');
		expect(all()).toHaveLength(11);
	});
	it('yearly "all" from a later date keeps the earlier years', () => {
		const id = series(kind, '2020-02-28', 'FREQ=YEARLY;COUNT=8');
		move(kind, id, '2026-02-28', '2026-03-01', 'all');
		expect(all()).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => `${2020 + n}-03-01`));
	});
	it('monthly "all" from a later date keeps the earlier months', () => {
		const id = series(kind, '2028-01-28', 'FREQ=MONTHLY;COUNT=5');
		move(kind, id, '2028-04-28', '2028-05-03', 'all');
		expect(all()).toEqual(['2028-02-03', '2028-03-03', '2028-04-03', '2028-05-03', '2028-06-03']);
	});
	it('day 31 "all" from a short month keeps January and starts on a date of the rule', () => {
		const id = series(kind, '2028-01-31', 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=5');
		move(kind, id, '2028-04-30', '2028-04-29', 'all');
		expect(all()).toEqual(['2028-01-29', '2028-02-29', '2028-03-29', '2028-04-29', '2028-05-29']);
	});
	it('a plain monthly day that gets clamped keeps the wanted day in later months', () => {
		const id = series(kind, '2028-01-29', 'FREQ=MONTHLY;COUNT=5');
		move(kind, id, '2028-04-29', '2028-05-31', 'all');
		expect(all()).toEqual(['2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31', '2028-06-30']);
	});
	it('yearly to 29 February: the earlier years stay, on the 28th', () => {
		const id = series(kind, '2027-03-01', 'FREQ=YEARLY;COUNT=3');
		move(kind, id, '2028-03-01', '2028-02-29', 'all');
		expect(all()).toEqual(['2027-02-28', '2028-02-28', '2029-02-28']);
	});
	it('yearly from 29 February, "all" from a short year keeps the earlier years', () => {
		const id = series(kind, '2024-02-29', 'FREQ=YEARLY;COUNT=4');
		move(kind, id, '2027-02-28', '2027-03-01', 'all');
		expect(all()).toEqual(['2024-03-01', '2025-03-01', '2026-03-01', '2027-03-01']);
	});
});

// generated rules and moves, checked against places in the old list. SEED=n picks another run
const CASES = Number(process.env.CASES ?? 60);
describe.each(['items', 'blocks'] as const)('#694 generated moves (%s)', (kind) => {
	it('keeps every place, shows the moved date, changes nothing before it, and Undo is exact', () => {
		let seed = Number(process.env.SEED ?? 878);
		const rnd = (n: number) => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n) | 0;
		};
		const pick = <T>(l: readonly T[]) => l[rnd(l.length)] as T;
		const END = '2200-01-01';
		const places = (first: string, rule: string) => expandRRule(first, rule, [], first, END);
		const sql = () => handle().sqlite;
		const rows = () => sql().prepare(`SELECT * FROM ${kind} ORDER BY id`).all() as Record<string, string>[];
		const read = (r: Record<string, string>) => ({
			first: kind === 'items' ? r.date! : utcToLocal(r.start_at!, KL).date,
			rrule: r.rrule!,
			ex: JSON.parse(r.exdates ?? '[]') as string[],
		});
		const bad: string[] = [];
		for (let n = 0; n < CASES && bad.length < 8; n++) {
			sql().prepare(`DELETE FROM ${kind}`).run();
			const freq = pick(['DAILY', 'WEEKLY', 'MONTHLY', 'MONTHLY', 'YEARLY']);
			const interval = 1 + rnd(3);
			let base = `FREQ=${freq};INTERVAL=${interval}`;
			let from = pick(['2028-01-03', '2028-01-29', '2028-01-30', '2028-01-31', '2028-02-29', '2027-02-28', '2028-03-16']); // prettier-ignore
			if (freq === 'WEEKLY') {
				const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].filter(() => rnd(3) === 0);
				if (days.length) base += `;BYDAY=${days.join(',')}`;
			}
			if (freq === 'MONTHLY') base += pick(['', '', `;BYMONTHDAY=${pick([7, 29, 30, 31])}`, `;BYDAY=${pick(['1MO', '3TU', '-1FR'])}`]); // prettier-ignore
			from = places(from, base)[0] as string;
			const end = pick(['COUNT', 'UNTIL', 'open']);
			const size = 4 + rnd(9);
			const rule =
				end === 'open' ? base : end === 'COUNT' ? `${base};COUNT=${size}` : `${base};UNTIL=${addDays(places(from, base)[size - 1] as string, rnd(2))}`; // prettier-ignore
			const id = series(kind, from, rule);
			const old = places(from, rule);
			const gone = old.slice(0, 8).filter(() => rnd(5) === 0).slice(0, old.length - 2); // prettier-ignore
			if (gone.length) sql().prepare(`UPDATE ${kind} SET exdates = ?`).run(JSON.stringify(gone));
			const seen = old.filter((x) => !gone.includes(x));
			const occ = seen[rnd(Math.min(7, seen.length))] as string;
			const mode = rnd(6);
			let to = mode === 0 && gone.length ? pick(gone) : mode === 1 ? pick(seen) : addDays(occ, pick([1, -1, 2, -2, 3, 7, -7, 10, -10, 14, 28, 29, 31, -31, 365, 366, -365])); // prettier-ignore
			if (to === occ) to = addDays(occ, 1);
			const scope = pick(['following', 'all'] as const);
			const split = to < occ ? to : occ;
			const later = scope === 'following' && occ > from;
			const cut = later && split > from; // else the whole series moves
			const moved = cut ? old.filter((x) => x >= split) : old;
			const at = later ? 0 : moved.indexOf(occ); // the place of `to` in the new list
			const lost = later ? moved.indexOf(occ) : 0; // places the move went back over
			const name = `#${n} ${from} ${rule} gone=${gone} ${scope} ${occ}->${to}`;
			const before = rows();
			let madeId: string;
			try {
				madeId = undoable(me, 'Move', [{ t: kind, id }], () => {
					const made = move(kind, id, occ, to, scope);
					return { result: made.id, created: made.id === id ? [] : [{ t: kind, id: made.id }] };
				}).result;
			} catch (e) {
				bad.push(`${name}: ${(e as Error).message}`);
				continue;
			}
			const stored = rows();
			const now = read(stored.find((r) => r.id === madeId)!);
			const list = places(now.first, now.rrule);
			const fail = (what: string) => bad.push(`${name} => ${now.first} ${now.rrule} ex=${now.ex}: ${what}`);
			if (list[0] !== now.first) fail('first date is not a date of the rule');
			// one yearly rule cannot hold 29 February after a 28 February start
			const feb = freq === 'YEARLY' && to.endsWith('-02-29') && list[at] === `${to.slice(0, 4)}-02-28`;
			const want = feb ? list[at]! : to;
			if (list[at] !== want || now.ex.includes(want)) fail('moved date is not there');
			// a deleted date the move went back over keeps its own day, if the new list has it (#566)
			const ex2 = [
				...new Set(
					gone.flatMap((x) => {
						const j = moved.indexOf(x);
						if (j < 0) return [];
						if (j >= lost) return list[j - lost] && j - lost < 30 ? [list[j - lost]!] : [];
						return x !== want && list.includes(x) ? [x] : [];
					}),
				),
			].sort();
			const near = (l: string[]) => l.filter((x) => x <= (list[29] ?? END)).join();
			if (near(now.ex) !== near(ex2)) fail(`deleted dates, wanted ${ex2}`);
			const total = moved.length - (gone.filter((x) => moved.includes(x)).length - ex2.length);
			if (end !== 'open' && list.length !== total) fail(`${list.length} dates, wanted ${total}`);
			if (cut) {
				const half = read(stored.find((r) => r.id === id)!);
				const shown = places(half.first, half.rrule).filter((x) => !half.ex.includes(x));
				if (shown.join() !== seen.filter((x) => x < split).join()) fail(`before the moved part ${shown}`);
			} else if (stored.length !== 1) fail('a second series');
			undo(me);
			if (JSON.stringify(rows()) !== JSON.stringify(before)) fail('Undo differs');
		}
		expect(bad).toEqual([]);
	}, 120_000);
});

describe('#694 editing only the start date', () => {
	it('keeps a list that already has the new weekday', () => {
		const i = mkItem(MON, `${WEEKDAYS};COUNT=6`);
		items.patch(me, i.id, { date: d(1) });
		expect(items.mustOwn(me, i.id).rrule).toBe(`${WEEKDAYS};COUNT=6`);
	});
});

describe('#694 counted from completion', () => {
	it('a new date takes the day of month with it, so turning it off keeps the date', () => {
		const i = mkItem('2028-01-03', 'FREQ=MONTHLY;BYMONTHDAY=3');
		items.patch(me, i.id, { repeatFromCompletion: true });
		items.patch(me, i.id, { date: '2028-01-10' });
		items.patch(me, i.id, { repeatFromCompletion: false });
		expect(items.mustOwn(me, i.id).rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=10');
		expect(itemDates('2028-01-01', '2028-03-01')).toEqual(['2028-01-10', '2028-02-10']);
	});
});

describe('#709 an import does not take over a rule that would hide the row', () => {
	const file = (title: string, hhmm: string) =>
		[
			'BEGIN:VCALENDAR',
			'BEGIN:VEVENT',
			'UID:daily',
			`SUMMARY:${title}`,
			`DTSTART:20280103T${hhmm}00`,
			'RRULE:FREQ=DAILY;UNTIL=20280106T235959',
			'EXDATE:20280104T090000',
			'END:VEVENT',
			'END:VCALENDAR',
		].join('\r\n');

	it('moved past its end, then imported again: still on the calendar', () => {
		const user = usersRepo.safe(usersRepo.byId(me)!);
		importIcs(user, parseIcs(file('Old', '0900'), KL), null);
		const id = items.inRange(cal, FROM, TO)[0]!.seriesId!;
		items.patch(me, id, { date: '2028-02-01', scope: 'all' });
		const rule = items.mustOwn(me, id).rrule;
		importIcs(user, parseIcs(file('New', '1100'), KL), null);
		expect(items.mustOwn(me, id)).toMatchObject({ title: 'New', time: '11:00', rrule: rule, date: '2028-02-01', exdates: ['2028-02-02'] }); // prettier-ignore
		expect(itemDates()).toEqual(['2028-02-01', '2028-02-03', '2028-02-04']);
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

describe('#709 #694 an end date of 31 December 9999', () => {
	const FAR = 'FREQ=DAILY;UNTIL=9999-12-31';
	it('is a normal end date: created, imported and shown, also over several days', () => {
		expect(mkItem(MON, FAR).rrule).toBe(FAR);
		expect(mkBlock(MON, FAR).rrule).toBe(FAR);
		mkItem(MON, 'FREQ=YEARLY;UNTIL=9999-12-31', { title: 'Trip', endDate: d(2) });
		expect(items.inRange(cal, d(1), d(2)).map((r) => r.title)).toContain('Trip');
		const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:far\r\nDTSTART;VALUE=DATE:20280103\r\nRRULE:FREQ=WEEKLY;UNTIL=99991231\r\nSUMMARY:Far\r\nEND:VEVENT\r\nEND:VCALENDAR'; // prettier-ignore
		importIcs(usersRepo.safe(usersRepo.byId(me)!), parseIcs(ics, KL), null);
		expect(items.inRange(cal, d(7), d(8)).map((r) => r.title)).toContain('Far');
	});
	it.each(['items', 'blocks'] as const)('stays when the series moves (%s)', (kind) => {
		for (const [to, scope] of [
			[d(6), 'all'],
			[d(4), 'all'],
			[d(6), 'following'],
		] as const) {
			reset();
			const id = series(kind, MON, FAR);
			move(kind, id, d(5), to, scope);
			const until = handle().sqlite.prepare(`SELECT rrule FROM ${kind} ORDER BY created_at DESC, id`).all() as { rrule: string }[]; // prettier-ignore
			expect(until.map((r) => r.rrule).join(' ')).toMatch(/UNTIL=9999-12-3[01]/);
		}
	});
});
