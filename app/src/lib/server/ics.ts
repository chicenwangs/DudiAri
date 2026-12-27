// Read-only calendar feed (card 07, D-V4-08 / D-V4-25 / D-V4-37). Pure: no DB, no clock of its own.
// One VEVENT per series. Timed values are UTC instants (no TZID / VTIMEZONE); all-day values are VALUE=DATE.
// The rule is written in UTC dates; a date the clock change moved gets a RECURRENCE-ID event of its own.
import { addDays, diffDays, localToUtc, makeDate, todayLocal, toIsoZ } from '$lib/time';
import { expandRRule, needsWkst, parseRRule, shiftWeek, type ParsedRRule } from '$lib/rrule';
import type { ItemDTO } from '$lib/types';

const PRODID = '-//Life Tracker//Calendar feed//EN';
/** D-V4-08: a timed item without a linked planner block runs 60 minutes */
export const DEFAULT_MIN = 60;

export interface FeedInput {
	timezone: string;
	/** agenda() rows: the expanded occurrences of the user's own items (range already applied) */
	rows: ItemDTO[];
	/** series/item id -> notes, one batched itemsRepo.notesFor call (D-V4-37) */
	notes: Map<string, string | null>;
	/** minutes of the series' earliest linked planner block; undefined = the 60-minute default */
	blockMin?: (seriesId: string) => number | undefined;
}

/** RFC 5545 TEXT: backslash, comma, semicolon and newlines */
const esc = (s: string): string =>
	s
		.replace(/\\/g, '\\\\')
		.replace(/;/g, '\\;')
		.replace(/,/g, '\\,')
		.replace(/\r\n|\r|\n/g, '\\n');

/** 2026-11-13 -> 20261113 */
const icsDate = (d: string): string => d.replace(/-/g, '');
/** 2026-11-13T10:00:00Z -> 20261113T100000Z (localToUtc/toIsoZ output) */
const icsStamp = (iso: string): string => iso.replace(/[-:]/g, '');
/** instant on local date `d` keeping DTSTART's fixed UTC offset (matches RFC 5545 24h UTC stepping) */
const sameOffsetIso = (start: string, startIso: string, d: string): string =>
	toIsoZ(Date.parse(startIso) + diffDays(start, d) * 86_400_000);
const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** every physical line at most 75 octets; continuation lines start with one space (which counts) */
function fold(line: string): string {
	const bytes = Buffer.from(line, 'utf8');
	if (bytes.length <= 75) return line;
	const out: string[] = [];
	let i = 0;
	while (i < bytes.length) {
		let end = Math.min(i + (i === 0 ? 75 : 74), bytes.length);
		while (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--; // never split a UTF-8 codepoint
		out.push((i === 0 ? '' : ' ') + bytes.subarray(i, end).toString('utf8'));
		i = end;
	}
	return out.join('\r\n');
}

/** #716: keep the final occurrence across spring-forward by never placing UNTIL before DTSTART + N*24h UTC */
function untilStamp(start: string, startIso: string, until: string, time: string, tz: string): string {
	const untilLocal = localToUtc(until, time, tz);
	const untilSame = sameOffsetIso(start, startIso, until);
	return icsStamp(Date.parse(untilLocal) >= Date.parse(untilSame) ? untilLocal : untilSame);
}

/** UTC calendar dates RFC 5545 generates for FREQ=MONTHLY;BYMONTHDAY=target in [startUtc, endUtc] */
function rfcMonthlyDates(startUtc: string, target: number, interval: number, endUtc: string): string[] {
	const y0 = Number(startUtc.slice(0, 4));
	const m0 = Number(startUtc.slice(5, 7));
	const out: string[] = [];
	for (let k = 0; k < 600; k++) {
		const tot = y0 * 12 + (m0 - 1) + k * interval;
		const y = Math.floor(tot / 12);
		if (y > 9999) break;
		const m = (tot % 12) + 1;
		if (target > daysInMonth(y, m)) continue;
		const d = makeDate(y, m, target);
		if (d < startUtc) continue;
		if (d > endUtc) break;
		out.push(d);
	}
	return out;
}

/** UTC calendar dates RFC 5545 generates for FREQ=YEARLY in [startUtc, endUtc] (skips non-leap Feb 29) */
function rfcYearlyDates(startUtc: string, interval: number, endUtc: string): string[] {
	const y0 = Number(startUtc.slice(0, 4));
	const m0 = Number(startUtc.slice(5, 7));
	const d0 = Number(startUtc.slice(8, 10));
	const out: string[] = [];
	for (let k = 0; k < 200; k++) {
		const y = y0 + k * interval;
		if (y > 9999) break;
		if (d0 > daysInMonth(y, m0)) continue;
		const d = makeDate(y, m0, d0);
		if (d > endUtc) break;
		out.push(d);
	}
	return out;
}

interface FeedAdjust {
	bymonthday?: number;
	rdates: string[];
	extraExdates: string[];
	untilOverride?: string;
	/** no UTC rule lists these dates: DTSTART and RDATE only */
	noRule?: boolean;
}

/** #724: reconcile RFC 5545 monthly/yearly UTC expansion with app clamping and UTC-midnight shifts */
function feedAdjust(
	start: string,
	startIso: string,
	rawRule: string,
	rule: ParsedRRule,
	exdates: readonly string[],
	maxDate: string,
	allDay: boolean,
	tz: string,
	now: number,
): FeedAdjust {
	const none: FeedAdjust = { bymonthday: rule.bymonthday, rdates: [], extraExdates: [] };
	const startDay = Number(start.slice(8, 10));
	const isMonthlyDom = rule.freq === 'MONTHLY' && !rule.byday?.length;
	const localTarget = isMonthlyDom ? (rule.bymonthday ?? startDay) : 0;
	const startRef = allDay ? start : startIso.slice(0, 10);
	const utcShift = allDay ? 0 : diffDays(start, startRef);
	// 29 February, and any day whose UTC date is another one (1 March in Kuala Lumpur is 28 or 29 February)
	const isYearlyLeap = rule.freq === 'YEARLY' && (utcShift !== 0 || start.slice(5, 10) === '02-29');
	// "1st Monday" one day earlier is no nth weekday
	const isShiftedNth = rule.freq === 'MONTHLY' && !!rule.byday?.length && utcShift !== 0;

	if (!isYearlyLeap && !isShiftedNth && !(isMonthlyDom && (localTarget >= 29 || utcShift !== 0))) return none;

	// expandRRule already caps iterations (200 yearly / 600 monthly) and stops at COUNT; '9999-12-31' avoids 5-digit ISO years
	const all = rule.count
		? expandRRule(start, rawRule, [], start, '9999-12-31')
		: expandRRule(
				start,
				rawRule,
				[],
				start,
				addDays(rule.until ?? (maxDate > start ? maxDate : addDays(todayLocal(tz, now), 366)), 1),
			);
	const last = all.at(-1);
	if (!last) return none;
	const toRef = (d: string) => (allDay ? d : sameOffsetIso(start, startIso, d).slice(0, 10));
	const ex = new Set(exdates);
	if (isShiftedNth)
		return {
			noRule: true,
			rdates: all.slice(1).flatMap((d) => (ex.has(d) ? [] : [toRef(d)])),
			extraExdates: [],
		};
	const endLocal = rule.until ?? last;
	const endRef = allDay ? endLocal : sameOffsetIso(start, startIso, endLocal).slice(0, 10);

	const utcStartDay = Number(startRef.slice(8, 10));
	const moved = localTarget + utcShift;
	const utcTarget = isMonthlyDom
		? localTarget === startDay
			? utcStartDay
			: moved > 31
				? moved - 31
				: moved < 1
					? 31 + moved
					: moved
		: 0;
	const rfcDates = isMonthlyDom
		? rfcMonthlyDates(startRef, utcTarget, rule.interval, endRef)
		: rfcYearlyDates(startRef, rule.interval, endRef);

	const appAllRef = all.map(toRef);
	const appAllSet = new Set(appAllRef);
	const rfcSet = new Set(rfcDates);
	const rdates = all.flatMap((d, i) => {
		const ref = appAllRef[i];
		return ref && !ex.has(d) && !rfcSet.has(ref) ? [ref] : [];
	});
	const extraExdates = rfcDates.filter((d) => !appAllSet.has(d));
	const needsUntil = !!rule.count && (extraExdates.length > 0 || appAllRef.some((d) => !rfcSet.has(d)));

	return {
		bymonthday: rule.bymonthday ? (isMonthlyDom ? utcTarget : rule.bymonthday) : undefined,
		rdates,
		extraExdates,
		untilOverride: needsUntil ? all.at(-1) : undefined,
	};
}

/** the VEVENTs of one series: DTSTART = its series date (a one-off: its date), UID = the series id */
function event(
	key: string,
	r: ItemDTO,
	maxDate: string,
	input: FeedInput,
	stamp: string,
	now: number,
): string[] {
	let start = r.seriesDate ?? r.date;
	if (!start) return [];
	// card 09 C10 (D-V4-27): a from-completion series is one event at its date — no RRULE, no EXDATE
	const once = !!r.repeatFromCompletion;
	const rule = once ? null : parseRRule(r.rrule);
	// RFC 5545 always counts DTSTART: start on the first date the rule itself holds
	if (rule && r.rrule) start = expandRRule(start, r.rrule, [], start, '9999-12-31')[0] ?? start;
	const allDay = !r.time;
	const span = r.date && r.endDate ? diffDays(r.date, r.endDate) : 0;
	const head = ['BEGIN:VEVENT', `UID:${key}@lifetracker`, `DTSTAMP:${stamp}`];
	const lines = [...head];
	let startIso = '';
	const min = input.blockMin?.(key) ?? DEFAULT_MIN;
	const timed = (iso: string) => [
		`DTSTART:${icsStamp(iso)}`,
		`DTEND:${icsStamp(toIsoZ(Date.parse(iso) + min * 60_000))}`,
	];
	if (allDay) {
		lines.push(`DTSTART;VALUE=DATE:${icsDate(start)}`);
		if (r.endDate) lines.push(`DTEND;VALUE=DATE:${icsDate(addDays(start, span + 1))}`);
	} else {
		startIso = localToUtc(start, r.time as string, input.timezone);
		lines.push(...timed(startIso));
	}
	const utcTimeSuffix = allDay ? '' : `T${icsStamp(startIso).slice(9)}`;
	const exLines = new Set<string>();
	if (rule && r.rrule) {
		const adj = feedAdjust(
			start,
			startIso,
			r.rrule,
			rule,
			r.exdates ?? [],
			maxDate,
			allDay,
			input.timezone,
			now,
		);
		const effUntil = adj.untilOverride ?? rule.until;
		const parts = [`FREQ=${rule.freq}`];
		if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
		// only what the app reads of a rule; weekdays move with the UTC date
		const shift = allDay ? 0 : diffDays(start, startIso.slice(0, 10));
		const week = shift ? shiftWeek(rule, shift) : rule;
		const nth = rule.freq === 'MONTHLY' ? rule.byday?.[0] : undefined;
		if (rule.freq === 'WEEKLY' && week.byday?.length) parts.push(`BYDAY=${week.byday.join(',')}`);
		if (nth) parts.push(`BYDAY=${nth.slice(0, -2) || 1}${nth.slice(-2)}`);
		if (rule.freq === 'MONTHLY' && !nth && adj.bymonthday) parts.push(`BYMONTHDAY=${adj.bymonthday}`);
		if (effUntil)
			parts.push(
				`UNTIL=${allDay ? icsDate(effUntil) : untilStamp(start, startIso, effUntil, r.time as string, input.timezone)}`,
			);
		else if (rule.count) parts.push(`COUNT=${rule.count}`);
		if (needsWkst(week)) parts.push(`WKST=${week.wkst}`);
		if (!adj.noRule) lines.push(`RRULE:${parts.join(';')}`);
		for (const d of adj.rdates)
			lines.push(allDay ? `RDATE;VALUE=DATE:${icsDate(d)}` : `RDATE:${icsDate(d)}${utcTimeSuffix}`);
		for (const d of adj.extraExdates)
			exLines.add(allDay ? `EXDATE;VALUE=DATE:${icsDate(d)}` : `EXDATE:${icsDate(d)}${utcTimeSuffix}`);
	}
	if (!once)
		for (const d of r.exdates ?? [])
			exLines.add(
				allDay ? `EXDATE;VALUE=DATE:${icsDate(d)}` : `EXDATE:${icsStamp(sameOffsetIso(start, startIso, d))}`,
			);
	lines.push(...exLines);
	const notes = input.notes.get(key);
	const tail = [`SUMMARY:${r.private ? 'Busy' : esc(r.title)}`];
	if (!r.private && notes) tail.push(`DESCRIPTION:${esc(notes)}`);
	tail.push('END:VEVENT');
	lines.push(...tail);
	if (rule && r.rrule && !allDay) {
		// the rule repeats DTSTART's UTC time; the app repeats the local time. Say so for each date that differs.
		// shortcut: only the dates of the feed's range; dates outside it keep DTSTART's offset
		const today = todayLocal(input.timezone, now);
		const end = maxDate > addDays(today, 365) ? maxDate : addDays(today, 365);
		for (const d of expandRRule(start, r.rrule, r.exdates ?? [], addDays(today, -30), addDays(end, 1))) {
			const real = localToUtc(d, r.time as string, input.timezone);
			const ref = sameOffsetIso(start, startIso, d);
			if (real !== ref) lines.push(...head, `RECURRENCE-ID:${icsStamp(ref)}`, ...timed(real), ...tail);
		}
	}
	return lines;
}

/** the whole feed: one series each, grouped by seriesId (a one-off: its id) */
export function buildIcs(input: FeedInput, now: number = Date.now()): string {
	const seen = new Map<string, { r: ItemDTO; maxDate: string }>();
	for (const r of input.rows) {
		const key = r.seriesId ?? r.id;
		const prev = seen.get(key);
		if (!prev) seen.set(key, { r, maxDate: r.date ?? '' });
		else if (r.date && r.date > prev.maxDate) prev.maxDate = r.date;
	}
	const stamp = icsStamp(toIsoZ(now));
	const events = [...seen]
		.map(([key, { r, maxDate }]) => ({ key, r, maxDate, start: r.seriesDate ?? r.date ?? '' }))
		.sort((a, b) => (a.start === b.start ? a.key.localeCompare(b.key) : a.start < b.start ? -1 : 1))
		.map(({ key, r, maxDate }) => event(key, r, maxDate, input, stamp, now));
	const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, ...events.flat(), 'END:VCALENDAR'];
	return lines.map(fold).join('\r\n') + '\r\n';
}
