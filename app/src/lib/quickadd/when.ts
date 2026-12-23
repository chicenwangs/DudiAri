// Quick add date and clock helpers.
import { addDays, isDate, makeDate, weekdayOf } from '../time';
import { DUR_H, DUR_M, HM_NOSUFFIX, NUMBER_WORDS, T12, T24, ampmOf, own } from './words';

export function ymd(y: number, m: number, d: number): string | null {
	const s = makeDate(y, m, d);
	return isDate(s) && s === `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? s : null;
}
export function parts(date: string): [number, number, number] {
	return [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))];
}
export function lastDayOfMonth(y: number, m: number): string {
	for (let d = 31; d >= 28; d--) {
		const s = ymd(y, m, d);
		if (s) return s;
	}
	return makeDate(y, m, 28);
}
export function addMonths(date: string, n: number): string {
	const [y, m, d] = parts(date);
	const t = y * 12 + (m - 1) + n;
	const ny = Math.floor(t / 12);
	const nm = (t % 12) + 1;
	return ymd(ny, nm, d) ?? lastDayOfMonth(ny, nm);
}
export const mondayOfWeek = (date: string) => addDays(date, 1 - weekdayOf(date));

/** one time token -> minutes. `fallback` am/pm lets "6 to 10pm" read the 6 as 6pm. */
export function timeOf(raw: string, fallback?: 'am' | 'pm' | null): number | null {
	const t = raw.replace(/(\d)([ap])\.m\.?$/, '$1$2m');
	let m: RegExpExecArray | null;
	if ((m = T12.exec(t))) return ((Number(m[1]) % 12) + (m[3] === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? 0);
	if ((m = T24.exec(t))) return Number(m[1]) * 60 + Number(m[2]);
	if (t === 'noon' || t === 'midday' || t === '12noon') return 720;
	if (t === 'midnight') return 0;
	if (fallback && (m = HM_NOSUFFIX.exec(t)))
		return ((Number(m[1]) % 12) + (fallback === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? 0);
	return null;
}
/** time starting at token i: "6pm" | "6 pm" | "6:30 p.m." -> [minutes, tokens used] */
export function timeAt(low: string[], i: number, fallback?: 'am' | 'pm' | null): [number, number] | null {
	const t = low[i] ?? '';
	const ap = ampmOf(low[i + 1]);
	if (ap && HM_NOSUFFIX.test(t)) {
		const v = timeOf(t + ap);
		if (v !== null) return [v, 2];
	}
	const v = timeOf(t, fallback);
	return v === null ? null : [v, 1];
}
export const wrap = (v: number | null): [number, number] | null => (v === null ? null : [v, 1]);
/** forward gap in minutes on a 24 h clock (0 counts as a full day) */
export const fwd = (from: number, to: number) => (((to - from) % 1440) + 1440) % 1440 || 1440;
/** of two readings of a bare time, the one closest to `ref` (after it, or before it) */
export function soonest(
	ref: number,
	am: [number, number] | null,
	pm: [number, number] | null,
	dir: 'after' | 'before',
): [number, number] | null {
	if (!am || !pm) return am ?? pm;
	const g = (x: [number, number]) => (dir === 'after' ? fwd(ref, x[0]) : fwd(x[0], ref));
	return g(am) <= g(pm) ? am : pm;
}
/** "for 2h" "for 90m" "for 1h30" "for 2 hours" "for an hour" "for half an hour" -> [minutes, tokens after "for"] */
export function durationAt(low: string[], i: number): [number, number] | null {
	const a = low[i] ?? '';
	const b = low[i + 1];
	let m: RegExpExecArray | null;
	if ((m = DUR_H.exec(a))) return [Math.round(Number(m[1]) * 60 + Number(m[2] ?? 0)), 1];
	if ((m = DUR_M.exec(a))) return [Number(m[1]), 1];
	if (a === 'half' && (b === 'an' || b === 'a') && /^(hour|hr)$/.test(low[i + 2] ?? '')) return [30, 3];
	const n = /^\d+(\.\d+)?$/.test(a) ? Number(a) : own(NUMBER_WORDS, a);
	if (n && b) {
		if (/^(h|hr|hrs|hour|hours)$/.test(b)) return [Math.round(n * 60), 2];
		if (/^(m|min|mins|minute|minutes)$/.test(b)) return [Math.round(n), 2];
	}
	return null;
}
export const snap = (min: number) => Math.round(min / 15) * 15;
