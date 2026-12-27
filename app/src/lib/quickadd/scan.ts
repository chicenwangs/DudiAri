// Quick add: what one pass over the typed words has found so far.
import { addDays, weekdayOf } from '../time';
import { defaultTypes, slugMap } from '../itemtypes';
import type { ItemType } from '../types';
import type { QAContext, QAField, QASpan, QATarget } from './types';
import { norm } from './words';
import { parts, ymd } from './when';

export type DateHit = {
	idx: number[];
	resolve: (timePassed: boolean) => string | null;
	explicit?: boolean; // names a calendar date (16 nov, 16/11, 2026-11-16, the 16th)
	weekday?: number; // weekday-only hit (mergeable into an explicit date: "mon 16 nov")
	checkWeekday?: number;
	repeat?: boolean; // from a repeat phrase: consumed even when an explicit date wins
};
export type TimeHit = { idx: number[]; start: number; end: number | null };
export const range = (from: number, len: number) => Array.from({ length: len }, (_, k) => from + k);

/** stands in for a kept word while matching: no rule knows it */
const KEPT = '\u0001';

export function scan(text: string, ctx: QAContext) {
	// \S+ = the words of text.trim().split(/\s+/), with their positions
	const words = [...text.matchAll(/\S+/g)];
	const keep = new Set(ctx.keep);
	const tokens = words.map((w) => (keep.has(w.index) ? KEPT : w[0]));
	const used = new Map<number, QAField>(); // tokens that are NOT title
	const today = ctx.today;
	const todayWd = weekdayOf(today);
	const types = ctx.types ?? defaultTypes();

	const nextOccurrence = (wd: number, timePassed: boolean) => {
		let delta = (wd - todayWd + 7) % 7;
		if (delta === 0 && timePassed) delta = 7;
		return addDays(today, delta);
	};
	const dayOfMonth = (d: number) => {
		const [y, m] = parts(today);
		for (let k = 0; k < 13; k++) {
			const t = (y * 12 + (m - 1) + k) as number;
			const s = ymd(Math.floor(t / 12), (t % 12) + 1, d);
			if (s && s >= today) return s;
		}
		return null;
	};
	const calendarDate = (d: number, m: number, y?: number) => {
		if (y !== undefined) return ymd(y < 100 ? 2000 + y : y, m, d);
		const y0 = Number(today.slice(0, 4));
		let s = ymd(y0, m, d);
		if (s && s < today) s = ymd(y0 + 1, m, d);
		// leap years can be 8 apart (2096 -> 2104)
		if (m === 2 && d === 29) for (let k = 1; !s && k <= 8; k++) s = ymd(y0 + k, 2, 29);
		return s;
	};

	return {
		ctx,
		today,
		todayWd,
		tokens,
		low: tokens.map(norm),
		used,
		use: (field: QAField, ...idx: number[]) => idx.forEach((i) => used.set(i, field)),
		spans: (): QASpan[] =>
			[...used]
				.sort(([a], [b]) => a - b)
				.flatMap(([i, field]) => {
					const w = words[i];
					return w ? [{ from: w.index, to: w.index + w[0].length, field }] : [];
				}),
		/** the words as typed that nothing took, joined and tidied */
		title: () =>
			words
				.filter((_, i) => !used.has(i))
				.map((w) => w[0])
				.join(' ')
				.replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, '')
				.trim(),
		TYPE_WORDS: slugMap(types),
		nextOccurrence,
		dayOfMonth,
		calendarDate,
		problems: [] as string[],
		reminders: [] as string[],
		type: null as ItemType | null,
		targets: new Set<QATarget>(),
		dur: null as number | null,
		allDay: false,
		rrule: null as string | null,
		dates: [] as DateHit[],
		times: [] as TimeHit[],
	};
}
export type Scan = ReturnType<typeof scan>;
