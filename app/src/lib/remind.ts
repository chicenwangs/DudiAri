// Reminder offsets (PRD §8, FEATURES §9, D-15). Pure, shared: quick-add preview + server truth.
// Any whole number of min, h, d or w, from 0 ("at start") to 4 weeks. Anything else = a clear error, never a guess.
import { localToUtc } from './time';

export type Unit = 'minute' | 'hour' | 'day' | 'week';
/** largest first; size in minutes */
const UNITS: [Unit, string, number][] = [
	['week', 'w', 10_080],
	['day', 'd', 1440],
	['hour', 'h', 60],
	['minute', 'min', 1],
];
const MAX_MIN = 4 * 10_080;
export const OFFSET_HELP = 'Use "at start" or up to 4 weeks, like 15min, 2h or 1d.';

/** the canonical reading: the largest unit that holds it exactly (60min = 1h, 7d = 1w), 0 = 0 minutes */
export function parseOffset(s: string): { value: number; unit: Unit } | null {
	const t = s.trim().toLowerCase();
	const m = /^(\d+)(min|h|d|w)$/.exec(t === 'at start' ? '0min' : t);
	if (!m) return null;
	const min = Number(m[1]) * (UNITS.find((u) => u[1] === m[2]) as (typeof UNITS)[number])[2];
	if (min > MAX_MIN) return null;
	const [unit, , size] = UNITS.find((u) => min && min % u[2] === 0) ?? (UNITS[3] as (typeof UNITS)[number]);
	return { value: min / size, unit };
}
/** one spelling per instant: "60min" -> "1h", "at start" -> "0min" */
export function canonicalOffset(s: string): string | null {
	const p = parseOffset(s);
	return p && `${p.value}${UNITS.find((u) => u[0] === p.unit)?.[1]}`;
}
export function offsetLabel(s: string): string {
	const p = parseOffset(s);
	if (!p) return s;
	if (!p.value) return 'At start';
	const word = p.unit === 'minute' ? 'min' : p.value === 1 ? p.unit : `${p.unit}s`;
	return `${p.value} ${word} before`;
}

/** a saved reminder's rule (ReminderDTO.offset, "90 minute"), in the words the item shows */
export function ruleLabel(offset: string): string {
	const [n, unit] = offset.split(' ');
	return n === '0' ? 'At start' : `${n} ${unit}${n === '1' ? '' : 's'} before`;
}

/** the choices the pickers and Settings offer */
export const OFFSETS = ['1w', '3d', '2d', '1d', '2h', '15min'] as const;
export type Offset = (typeof OFFSETS)[number];
export const OFFSET_LABEL = Object.fromEntries(OFFSETS.map((o) => [o, offsetLabel(o)])) as Record<
	Offset,
	string
>;

const MS: Record<Unit, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
export const offsetMs = (value: number, unit: Unit) => value * MS[unit];

/** D-13: an all-day item's reference time is 09:00 local on its date, so "1d" = 09:00 the day before */
export const ALL_DAY_REF = '09:00';

/** the instant an item "happens" (UTC Z): its date + time in the owner's tz, all-day = 09:00 */
export function itemRef(date: string, time: string | null, tz: string): string {
	return localToUtc(date, time ?? ALL_DAY_REF, tz);
}
