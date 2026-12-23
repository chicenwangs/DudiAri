// Quick add vocabulary and word recognisers (typos included).
import type { QATarget } from './types';

// ---------- vocabulary ----------

export const TARGET_WORDS: Record<string, QATarget> = {
	planner: 'planner',
	plan: 'planner',
	timeline: 'planner',
	block: 'planner',
	calendar: 'calendar',
	cal: 'calendar',
	both: 'both',
};

export const W_TODAY = new Set([
	'today',
	'tdy',
	'tday',
	'2day',
	'todya',
	'tdoay',
	'tody',
	'todat',
	'tonight',
	'tonite',
	'tnite',
	'tonigh',
	'tonght',
]);
export const W_TMR = new Set(
	(
		'tmr tmrw tmw tmro tmrow tmrrw tmrw tomo tomoz tmoro 2moro 2morro 2morrow 2mrw 2mro tomorrow tomorow ' +
		'tommorow tommorrow tomorro tomrrow tomorrw tomarrow tommarow tomoro tomrw tommorw tomorrrow tomrow tmrww'
	).split(' '),
);
export const W_YDAY = new Set([
	'yesterday',
	'yday',
	'ystd',
	'yest',
	'yesterdy',
	'yesturday',
	'yestarday',
	'ytd',
]);
export const PART_OF_DAY = new Set(['morning', 'afternoon', 'evening', 'arvo', 'night']);

export const WEEKDAY_WORDS: Record<string, number> = {};
(
	[
		[1, 'mon monday mondy monady mnday mondya'],
		[2, 'tue tues tuesday tuseday teusday tusday tuesdy tueday'],
		[3, 'wed weds wednes wednesday wensday wendsday wedensday wednsday wednseday wedsday wednesdy wedneday'],
		[4, 'thu thur thurs thrs thursday thrusday thursady tursday thurday thurdsay thursdy'],
		[5, 'fri friday fridy firday frday fryday fridya'],
		[6, 'sat saturday saterday satruday saturaday satuday satday saturdy'],
		[7, 'sun sunday sundy sunady snday sundya'],
	] as const
).forEach(([n, words]) => words.split(' ').forEach((w) => (WEEKDAY_WORDS[w] = n)));
export const WEEKDAY_FUZZY: [string, number][] = [
	['tuesday', 2],
	['wednesday', 3],
	['thursday', 4],
	['saturday', 6],
];

export const MONTH_WORDS: Record<string, number> = {};
(
	[
		[1, 'jan january janurary janury januray'],
		[2, 'feb february febuary feburary febrary febraury'],
		[3, 'mar march'],
		[4, 'apr april'],
		[5, 'may'],
		[6, 'jun june'],
		[7, 'jul july'],
		[8, 'aug august agust augst auguest'],
		[9, 'sep sept september septmber setpember'],
		[10, 'oct october ocotber octobre'],
		[11, 'nov november novmber novemeber novembre'],
		[12, 'dec december decmber decemeber decembre'],
	] as const
).forEach(([n, words]) => words.split(' ').forEach((w) => (MONTH_WORDS[w] = n)));
export const MONTH_FUZZY: [string, number][] = [
	['january', 1],
	['february', 2],
	['september', 9],
	['october', 10],
	['november', 11],
	['december', 12],
];

export const NUMBER_WORDS: Record<string, number> = {
	a: 1,
	an: 1,
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
};
export type Unit = 'day' | 'week' | 'month';
export const UNIT_WORDS: Record<string, [Unit, number]> = {
	day: ['day', 1],
	days: ['day', 1],
	week: ['week', 1],
	weeks: ['week', 1],
	wk: ['week', 1],
	wks: ['week', 1],
	fortnight: ['week', 2],
	fortnights: ['week', 2],
	month: ['month', 1],
	months: ['month', 1],
};
export const RANGE_SEP = new Set(['to', 'till', 'til', 'until', '-', '–', '—']);
export const PREPS = new Set(['on', 'at', 'by', 'from', 'between', 'around', '@']);

export const DAYNUM = /^(\d{1,2})(st|nd|rd|th)?$/;
export const ORDINAL = /^(\d{1,2})(st|nd|rd|th)$/;
export const YEAR = /^(19|20)\d\d$/;
export const T12 = /^(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?(am|pm)$/;
export const T24 = /^([01]?\d|2[0-3])[:.h]([0-5]\d)$/;
export const HM_NOSUFFIX = /^(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?$/;
export const DM = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/;
export const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const DUR_H = /^(\d+(?:\.\d+)?)(?:h|hr|hrs|hour|hours)(?:(\d{1,2})(?:m|min|mins)?)?$/;
export const DUR_M = /^(\d+)(?:m|min|mins|minute|minutes)$/;

/** own-property lookup: "constructor" / "__proto__" are plain title words, never dictionary hits */
export function own<T>(map: Record<string, T>, k: string | undefined): T | undefined {
	return k !== undefined && Object.hasOwn(map, k) ? map[k] : undefined;
}
/** lower-case, strip wrapping punctuation: "Tomorrow," -> "tomorrow", "(fri)" -> "fri". Keeps inner dots (14.30). */
export function norm(t: string): string {
	return t
		.toLowerCase()
		.replace(/^[("'[]+/, '')
		.replace(/[)"'\],;:!?]+$/, '')
		.replace(/\.$/, '');
}
/** optimal string alignment distance (Levenshtein + adjacent swap) */
export function osa(a: string, b: string): number {
	const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
	);
	for (let i = 1; i <= a.length; i++)
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			const row = d[i] as number[];
			const prev = d[i - 1] as number[];
			row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				row[j] = Math.min(row[j] ?? 0, ((d[i - 2] as number[])[j - 2] ?? 0) + 1);
		}
	return (d[a.length] as number[])[b.length] ?? 99;
}
export function isTomorrow(t: string | undefined): boolean {
	if (!t) return false;
	if (W_TMR.has(t)) return true;
	return t.length >= 6 && t.length <= 10 && t[0] === 't' && osa(t, 'tomorrow') <= 2;
}
export function isToday(t: string | undefined): boolean {
	if (!t) return false;
	if (W_TODAY.has(t)) return true;
	return t.length >= 6 && t.length <= 8 && t.startsWith('to') && osa(t, 'tonight') <= 1;
}
export function isYesterday(t: string | undefined): boolean {
	if (!t) return false;
	if (W_YDAY.has(t)) return true;
	return t.length >= 7 && t.length <= 11 && t[0] === 'y' && osa(t, 'yesterday') <= 2;
}
export function weekdayOfWord(t: string | undefined): number | null {
	if (!t) return null;
	const w = own(WEEKDAY_WORDS, t);
	if (w) return w;
	if (t.length < 7) return null;
	if (t.endsWith('s') && own(WEEKDAY_WORDS, t.slice(0, -1))) return null; // plural "tuesdays" = not a date
	for (const [full, n] of WEEKDAY_FUZZY)
		if (t[0] === full[0] && osa(t, full) <= (full.length >= 9 ? 2 : 1)) return n;
	return null;
}
export function monthOfWord(t: string | undefined): number | null {
	if (!t) return null;
	const m = own(MONTH_WORDS, t);
	if (m) return m;
	if (t.length < 6) return null;
	for (const [full, n] of MONTH_FUZZY) if (t[0] === full[0] && osa(t, full) <= 1) return n;
	return null;
}
export function numberOf(t: string | undefined): number | null {
	if (!t) return null;
	if (/^\d{1,3}$/.test(t)) return Number(t);
	return own(NUMBER_WORDS, t) ?? null;
}
export const ampmOf = (t: string | undefined): 'am' | 'pm' | null => {
	const x = (t ?? '').replace(/\./g, '');
	return x === 'am' || x === 'pm' ? x : null;
};
