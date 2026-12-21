// Read-only calendar feed (card 07, D-V4-08 / D-V4-25 / D-V4-37). Pure: no DB, no clock of its own.
// One VEVENT per series. Timed values are UTC instants (no TZID / VTIMEZONE); all-day values are VALUE=DATE.
import { addDays, addMonths, diffDays, localToUtc, todayLocal, toIsoZ } from '$lib/time';
import { expandRRule, parseRRule, type ParsedRRule } from '$lib/rrule';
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
	const untilSameOffset = toIsoZ(Date.parse(startIso) + diffDays(start, until) * 86_400_000);
	return icsStamp(Date.parse(untilLocal) >= Date.parse(untilSameOffset) ? untilLocal : untilSameOffset);
}

/** #724: emit RDATE for clamped month-end / leap-day occurrences that RFC 5545 RRULE skips */
function clampedRdates(
	start: string,
	rawRule: string,
	rule: ParsedRRule,
	exdates: readonly string[],
	maxDate: string,
	tz: string,
	now: number,
): { rdates: string[]; untilOverride?: string } {
	const startDay = Number(start.slice(8, 10));
	const monthlyTarget = rule.freq === 'MONTHLY' && !rule.byday?.length ? (rule.bymonthday ?? startDay) : 0;
	const yearlyLeap = rule.freq === 'YEARLY' && start.slice(5, 10) === '02-29';
	if (monthlyTarget < 29 && !yearlyLeap) return { rdates: [] };

	const isClamped = (d: string) =>
		d > start && (yearlyLeap ? d.slice(5, 10) === '02-28' : Number(d.slice(8, 10)) !== monthlyTarget);

	if (rule.count) {
		const all = expandRRule(start, rawRule, [], start, addMonths(start, 600));
		const clampedAll = all.filter(isClamped);
		if (!clampedAll.length) return { rdates: [] };
		const ex = new Set(exdates);
		return { rdates: clampedAll.filter((d) => !ex.has(d)), untilOverride: all.at(-1) };
	}
	const end = rule.until
		? addDays(rule.until, 1)
		: addDays(maxDate > start ? maxDate : addDays(todayLocal(tz, now), 366), 1);
	const all = expandRRule(start, rawRule, exdates, start, end);
	return { rdates: all.filter(isClamped) };
}

/** one VEVENT for a series: DTSTART = its series date (a one-off: its date), UID = the series id */
function event(
	key: string,
	r: ItemDTO,
	maxDate: string,
	input: FeedInput,
	stamp: string,
	now: number,
): string[] {
	const start = r.seriesDate ?? r.date;
	if (!start) return [];
	// card 09 C10 (D-V4-27): a from-completion series is one event at its date — no RRULE, no EXDATE
	const once = !!r.repeatFromCompletion;
	const allDay = !r.time;
	const span = r.date && r.endDate ? diffDays(r.date, r.endDate) : 0;
	const lines = ['BEGIN:VEVENT', `UID:${key}@lifetracker`, `DTSTAMP:${stamp}`];
	let startIso = '';
	if (allDay) {
		lines.push(`DTSTART;VALUE=DATE:${icsDate(start)}`);
		if (r.endDate) lines.push(`DTEND;VALUE=DATE:${icsDate(addDays(start, span + 1))}`);
	} else {
		startIso = localToUtc(start, r.time as string, input.timezone);
		const min = input.blockMin?.(key) ?? DEFAULT_MIN;
		lines.push(
			`DTSTART:${icsStamp(startIso)}`,
			`DTEND:${icsStamp(toIsoZ(Date.parse(startIso) + min * 60_000))}`,
		);
	}
	const rule = once ? null : parseRRule(r.rrule);
	if (rule && r.rrule) {
		const extra = clampedRdates(start, r.rrule, rule, r.exdates ?? [], maxDate, input.timezone, now);
		const effUntil = extra.untilOverride ?? rule.until;
		const parts = [`FREQ=${rule.freq}`];
		if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
		if (rule.byday?.length) parts.push(`BYDAY=${rule.byday.join(',')}`);
		if (rule.bymonthday) parts.push(`BYMONTHDAY=${rule.bymonthday}`);
		if (effUntil)
			parts.push(
				`UNTIL=${allDay ? icsDate(effUntil) : untilStamp(start, startIso, effUntil, r.time as string, input.timezone)}`,
			);
		else if (rule.count) parts.push(`COUNT=${rule.count}`);
		lines.push(`RRULE:${parts.join(';')}`);
		for (const d of extra.rdates)
			lines.push(
				allDay
					? `RDATE;VALUE=DATE:${icsDate(d)}`
					: `RDATE:${icsStamp(localToUtc(d, r.time as string, input.timezone))}`,
			);
	}
	if (!once)
		for (const d of r.exdates ?? [])
			lines.push(
				allDay
					? `EXDATE;VALUE=DATE:${icsDate(d)}`
					: `EXDATE:${icsStamp(localToUtc(d, r.time as string, input.timezone))}`,
			);
	lines.push(`SUMMARY:${r.private ? 'Busy' : esc(r.title)}`);
	const notes = input.notes.get(key);
	if (!r.private && notes) lines.push(`DESCRIPTION:${esc(notes)}`);
	lines.push('END:VEVENT');
	return lines;
}

/** the whole feed: one VEVENT per series, grouped by seriesId (a one-off: its id) */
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
