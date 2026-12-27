// ONLY place for date/tz math (TECHNICAL §3). Shared client + server. Pure.
// Items: local 'YYYY-MM-DD' + optional 'HH:MM' + inclusive end_date. Blocks/instants: UTC 'YYYY-MM-DDTHH:MM:SSZ'.
// Never new Date('YYYY-MM-DD').
import { TZDate } from '@date-fns/tz';
import { format, getISOWeek, getISOWeekYear } from 'date-fns';

export const DEFAULT_TZ = 'Asia/Kuala_Lumpur';
const MIN = 60_000;
const DAY_MIN = 1440;

// ---------- instants ----------
export function toIsoZ(ms: number): string {
	return new Date(ms).toISOString().slice(0, 19) + 'Z';
}
export function nowUtcIso(now: number = Date.now()): string {
	return toIsoZ(now);
}
export function isoPlus(iso: string, ms: number): string {
	return toIsoZ(Date.parse(iso) + ms);
}
export function durationMin(startZ: string, endZ: string): number {
	return Math.round((Date.parse(endZ) - Date.parse(startZ)) / MIN);
}

// ---------- local calendar dates (pure, no tz) ----------
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function isDate(s: string): boolean {
	const m = DATE_RE.exec(s);
	if (!m) return false;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const t = new Date(Date.UTC(y, mo - 1, d));
	return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}
function parts(date: string): [number, number, number] {
	const m = DATE_RE.exec(date);
	if (!m) throw new Error(`bad date ${date}`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function fromUtcMidnight(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}
export function makeDate(y: number, m: number, d: number): string {
	return fromUtcMidnight(Date.UTC(y, m - 1, d));
}
export function addDays(date: string, n: number): string {
	const [y, m, d] = parts(date);
	// never a five-digit year: dates are compared as text (an UNTIL of 9999-12-31 plus one day)
	return fromUtcMidnight(Math.min(Date.UTC(y, m - 1, d + n), Date.UTC(9999, 11, 31)));
}
export function diffDays(a: string, b: string): number {
	const [y1, m1, d1] = parts(a);
	const [y2, m2, d2] = parts(b);
	return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}
/** add N calendar months, clamped to the target month's last day (31 Jan + 1 = 28/29 Feb) */
export function addMonths(date: string, n: number): string {
	const [y, m, d] = parts(date);
	const total = y * 12 + (m - 1) + n;
	const ty = Math.floor(total / 12);
	const tm = total - ty * 12; // 0..11
	const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
	return makeDate(ty, tm + 1, Math.min(d, last));
}
/** Mon=1 .. Sun=7 */
export function weekdayOf(date: string): number {
	const [y, m, d] = parts(date);
	const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return w === 0 ? 7 : w;
}
export function mondayOf(date: string): string {
	return addDays(date, 1 - weekdayOf(date));
}
export function isoWeekKey(date: string): string {
	const [y, m, d] = parts(date);
	const t = new TZDate(y, m - 1, d, 'UTC');
	return `${getISOWeekYear(t)}-W${String(getISOWeek(t)).padStart(2, '0')}`;
}
export function monthOf(date: string): { year: number; month: number } {
	const [y, m] = parts(date);
	return { year: y, month: m };
}
/** the account's first day of the week: its own setting, else what Region says (US = Sunday) */
export function weekStartDay(u?: { region?: 'my' | 'us'; weekStart?: 'mon' | 'sun' | null } | null): 1 | 7 {
	if (u?.weekStart) return u.weekStart === 'sun' ? 7 : 1;
	return u?.region === 'us' ? 7 : 1;
}
/** first day of the week holding `date`: ws 1 = Monday (default), 7 = Sunday */
export function weekStartOf(date: string, ws: 1 | 7 = 1): string {
	return addDays(date, -((weekdayOf(date) - ws + 7) % 7));
}
/** 6-week grid around month. to = exclusive. */
export function monthGridRange(year: number, month: number, ws: 1 | 7 = 1): { from: string; to: string } {
	const from = weekStartOf(makeDate(year, month, 1), ws);
	return { from, to: addDays(from, 42) };
}
export function weekRange(date: string, ws: 1 | 7 = 1): { from: string; to: string } {
	const from = weekStartOf(date, ws);
	return { from, to: addDays(from, 7) };
}

// ---------- tz-aware ----------
export function todayLocal(tz: string, now: number = Date.now()): string {
	return format(new TZDate(now, tz), 'yyyy-MM-dd');
}
export function nowLocalMinutes(tz: string, now: number = Date.now()): number {
	const t = new TZDate(now, tz);
	return t.getHours() * 60 + t.getMinutes();
}
export function hhmm(min: number): string {
	const m = ((min % DAY_MIN) + DAY_MIN) % DAY_MIN;
	return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
export function minutesOf(time: string): number {
	const [h, m] = time.split(':').map(Number);
	return (h ?? 0) * 60 + (m ?? 0);
}
/** local date + minutes since 00:00 (may be >= 1440 -> next day) -> UTC Z */
export function localToUtc(date: string, minutes: number | string, tz: string): string {
	const min = typeof minutes === 'string' ? minutesOf(minutes) : minutes;
	const [y, m, d] = parts(addDays(date, Math.floor(min / DAY_MIN)));
	const r = ((min % DAY_MIN) + DAY_MIN) % DAY_MIN;
	const t = new TZDate(y, m - 1, d, Math.floor(r / 60), r % 60, tz);
	return toIsoZ(t.getTime());
}
export function utcToLocal(iso: string, tz: string): { date: string; time: string; minutes: number } {
	const t = new TZDate(Date.parse(iso), tz);
	const minutes = t.getHours() * 60 + t.getMinutes();
	return { date: format(t, 'yyyy-MM-dd'), time: hhmm(minutes), minutes };
}
const dayBoundsCache = new Map<string, { ds: number; de: number }>();
const DAY_BOUNDS_CACHE_MAX = 1024;

/** Cached epoch-ms bounds [ds, de) for local `date` in `tz`. DST-safe because key is (tz, date). */
export function dayBoundsMs(date: string, tz: string): { ds: number; de: number } {
	const key = `${tz}|${date}`;
	const hit = dayBoundsCache.get(key);
	if (hit) return hit;
	if (dayBoundsCache.size >= DAY_BOUNDS_CACHE_MAX) dayBoundsCache.clear();
	const val = {
		ds: Date.parse(localToUtc(date, 0, tz)),
		de: Date.parse(localToUtc(addDays(date, 1), 0, tz)),
	};
	dayBoundsCache.set(key, val);
	return val;
}

export function dayBoundsUtc(date: string, tz: string): { start: string; end: string } {
	return { start: localToUtc(date, 0, tz), end: localToUtc(addDays(date, 1), 0, tz) };
}

/** Piece of a pre-parsed [s, e) ms interval that falls on pre-parsed [ds, de) ms day bounds. */
export function clipBoundsMs(
	s: number,
	e: number,
	ds: number,
	de: number,
): { top: number; bottom: number; clippedStart: boolean; clippedEnd: boolean } | null {
	if (e <= ds || s >= de) return null;
	return {
		top: Math.round((Math.max(s, ds) - ds) / MIN),
		bottom: Math.round((Math.min(e, de) - ds) / MIN),
		clippedStart: s < ds,
		clippedEnd: e > de,
	};
}

/** Piece of a block that falls on local `date`, in wall-clock minutes (the planner ruler). null = not on day. */
export function clipToDay(
	startZ: string,
	endZ: string,
	date: string,
	tz: string,
): { top: number; bottom: number; clippedStart: boolean; clippedEnd: boolean } | null {
	const { ds, de } = dayBoundsMs(date, tz);
	const s = Date.parse(startZ);
	const e = Date.parse(endZ);
	const c = clipBoundsMs(s, e, ds, de);
	if (!c || de - ds === DAY_MIN * MIN) return c;
	// clock-change day: minutes elapsed since midnight are not where the ruler shows them
	const top = utcToLocal(toIsoZ(Math.max(s, ds)), tz).minutes;
	const bottom = e >= de ? DAY_MIN : utcToLocal(endZ, tz).minutes;
	// across the repeated hour the clock can end where it began: draw the real length, never nothing
	return { ...c, top, bottom: bottom > top ? bottom : top + (c.bottom - c.top) };
}

// ---------- planner snap ----------
export function snap15(min: number): number {
	return Math.round(min / 15) * 15;
}
export function fixRange(start: number, end: number): [number, number] {
	const s = snap15(start);
	let e = snap15(end);
	if (e <= s) e = s + 15;
	return [s, e];
}

// ---------- FullCalendar mapping (FC all-day end is exclusive) ----------
export interface DatedItem {
	date: string | null;
	time: string | null;
	endDate: string | null;
}
export function itemToFc(i: DatedItem): { start: string; end?: string; allDay: boolean } | null {
	if (!i.date) return null;
	const allDay = !i.time;
	const start = allDay ? i.date : `${i.date}T${i.time}`;
	if (!i.endDate || i.endDate === i.date) return { start, allDay };
	return { start, end: addDays(i.endDate, 1), allDay };
}
/** FC event after drag -> new date/end_date. Time NOT taken from FC (kept). */
export function fcDropToItem(orig: DatedItem, newStartStr: string): { date: string; endDate: string | null } {
	const date = newStartStr.slice(0, 10);
	if (!orig.date || !orig.endDate) return { date, endDate: null };
	return { date, endDate: addDays(orig.endDate, diffDays(orig.date, date)) };
}

// ---------- display ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** countdown badge. null = its type doesn't count down (item_types.counts_down), done, or no date. */
export function examCountdown(
	i: { status: string; date: string | null },
	today: string,
	countsDown: boolean,
): { days: number; short: string; long: string } | null {
	if (!countsDown || i.status === 'done' || !i.date) return null;
	const n = diffDays(today, i.date);
	if (n < 0) return { days: n, short: `${-n}d late`, long: `${-n} day${n === -1 ? '' : 's'} overdue` };
	if (n === 0) return { days: 0, short: 'Today', long: 'Due today' };
	return { days: n, short: `${n}d`, long: `${n} day${n === 1 ? '' : 's'} left` };
}

/** minutes -> clock text in the user's region: 24 h "14:30" (default) or 12 h "2:30pm" */
export function clock(min: number, h12 = false): string {
	return h12 ? prettyTime(hhmm(((min % 1440) + 1440) % 1440), true) : hhmm(min);
}

export function prettyDate(date: string): string {
	const [y, m, d] = parts(date);
	return `${WD[weekdayOf(date) - 1]} ${d} ${MONTHS[m - 1]} ${y}`;
}
/** the calendar day of a UTC instant in the account's zone, like prettyDate */
export function prettyDay(iso: string, tz: string): string {
	return prettyDate(utcToLocal(iso, tz).date);
}
/** "Wed 2 Dec 2026, 14:30" for a UTC instant in the account's zone and Region */
export function prettyInstant(iso: string, tz: string, h12 = false): string {
	const l = utcToLocal(iso, tz);
	return `${prettyDate(l.date)}, ${clock(l.minutes, h12)}`;
}
export function prettyTime(time: string, twelve = false): string {
	if (!twelve) return time; // 24 h regions (my) keep "14:30"; only region us reads "2:30pm"
	const min = minutesOf(time);
	const h = Math.floor(min / 60) % 24; // 24:00 = 12am
	const mm = min % 60;
	const ap = h < 12 ? 'am' : 'pm';
	const h12 = h % 12 === 0 ? 12 : h % 12;
	return mm ? `${h12}:${String(mm).padStart(2, '0')}${ap}` : `${h12}${ap}`;
}
export function monthLabel(year: number, month: number): string {
	return `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month - 1]} ${year}`;
}
