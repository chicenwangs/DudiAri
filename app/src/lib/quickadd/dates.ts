// Quick add: days. Relative phrases, weekdays and explicit dates.
import { addDays, isDate, makeDate } from '../time';
import {
	DAYNUM,
	DM,
	ORDINAL,
	PART_OF_DAY,
	UNIT_WORDS,
	YEAR,
	YMD,
	isToday,
	isTomorrow,
	isYesterday,
	monthOfWord,
	numberOf,
	own,
	weekdayOfWord,
	type Unit,
} from './words';
import { addMonths, lastDayOfMonth, mondayOfWeek, parts } from './when';
import { range, type Scan } from './scan';

/** an explicit date right after "until" (same forms as the main loop) */
export function dateAt(s: Scan, at: number): { date: string; idx: number[] } | null {
	const { low, ctx, today, calendarDate } = s;
	const t = low[at] ?? '';
	let m: RegExpExecArray | null;
	if (YMD.test(t) && isDate(t)) return { date: t, idx: [at] };
	if (isToday(t)) return { date: today, idx: [at] };
	if (isTomorrow(t)) return { date: addDays(today, 1), idx: [at] };
	if ((m = DM.exec(t))) {
		let d = Number(m[1]);
		let mo = Number(m[2]);
		if (ctx.region === 'us') [d, mo] = [mo, d];
		if (mo > 12 && d <= 12) [d, mo] = [mo, d];
		const y = m[3] ? Number(m[3]) : undefined;
		const date = calendarDate(d, mo, y);
		if (date) return { date, idx: [at] };
	}
	if (DAYNUM.test(t)) {
		const ofSkip = low[at + 1] === 'of' ? 1 : 0;
		const mo = monthOfWord(low[at + 1 + ofSkip]);
		if (mo) {
			const d = Number(DAYNUM.exec(t)?.[1]);
			let len = 2 + ofSkip;
			const yTok = low[at + len];
			const y = yTok && YEAR.test(yTok) ? Number(yTok) : undefined;
			if (y !== undefined) len++;
			const date = calendarDate(d, mo, y);
			if (date) return { date, idx: range(at, len) };
		}
	}
	const mo = monthOfWord(t);
	if (mo && DAYNUM.test(low[at + 1] ?? '')) {
		const d = Number(DAYNUM.exec(low[at + 1] ?? '')?.[1]);
		let len = 2;
		const y = low[at + 2] && YEAR.test(low[at + 2] ?? '') ? Number(low[at + 2]) : undefined;
		if (y !== undefined) len++;
		const date = calendarDate(d, mo, y);
		if (date) return { date, idx: range(at, len) };
	}
	return null;
}

export function matchDate(s: Scan, i: number): number | null {
	const { low, ctx, today, todayWd, calendarDate, dayOfMonth, nextOccurrence } = s;
	const t = low[i] ?? '';
	const n1 = low[i + 1];
	const n2 = low[i + 2];
	const n3 = low[i + 3];
	// --- relative phrases ---
	if (t === 'the' && n1 === 'day' && n2 === 'after' && isTomorrow(n3)) {
		s.dates.push({ idx: range(i, 4), resolve: () => addDays(today, 2) });
		i += 3;
		return i;
	}
	if (t === 'day' && n1 === 'after' && isTomorrow(n2)) {
		s.dates.push({ idx: range(i, 3), resolve: () => addDays(today, 2) });
		i += 2;
		return i;
	}
	if (t === 'overmorrow') {
		s.dates.push({ idx: [i], resolve: () => addDays(today, 2) });
		return i;
	}
	if (t === 'this' && n1 && PART_OF_DAY.has(n1)) {
		s.dates.push({ idx: [i, i + 1], resolve: () => today });
		i++;
		return i;
	}
	if ((isTomorrow(t) || isToday(t)) && n1 && PART_OF_DAY.has(n1)) {
		const d = isTomorrow(t) ? addDays(today, 1) : today;
		s.dates.push({ idx: [i, i + 1], resolve: () => d });
		i++;
		return i;
	}
	if (t === 'in' && numberOf(n1) !== null && n2 && own(UNIT_WORDS, n2)) {
		const [u, mult] = own(UNIT_WORDS, n2) as [Unit, number];
		const n = (numberOf(n1) as number) * mult;
		const d = u === 'month' ? addMonths(today, n) : addDays(today, u === 'week' ? 7 * n : n);
		s.dates.push({ idx: range(i, 3), resolve: () => d });
		i += 2;
		return i;
	}
	if (numberOf(t) !== null && n1 && own(UNIT_WORDS, n1) && n2 === 'from' && n3) {
		const base = n3 === 'now' || isToday(n3) ? today : isTomorrow(n3) ? addDays(today, 1) : null;
		if (base) {
			const [u, mult] = own(UNIT_WORDS, n1) as [Unit, number];
			const n = (numberOf(t) as number) * mult;
			const d = u === 'month' ? addMonths(base, n) : addDays(base, u === 'week' ? 7 * n : n);
			s.dates.push({ idx: range(i, 4), resolve: () => d });
			i += 3;
			return i;
		}
	}
	// next week [wd] · this week [wd] · next weekend · (this) weekend · next month · end of (the) month
	if ((t === 'next' || t === 'this') && n1 === 'week') {
		const wd = weekdayOfWord(n2);
		const mon = addDays(mondayOfWeek(today), t === 'next' ? 7 : 0);
		if (wd) {
			s.dates.push({ idx: range(i, 3), resolve: () => addDays(mon, wd - 1) });
			i += 2;
			return i;
		}
		if (t === 'next') {
			s.dates.push({ idx: [i, i + 1], resolve: () => mon });
			i++;
			return i;
		}
	}
	{
		const wd = weekdayOfWord(t);
		if (wd && (n1 === 'next' || n1 === 'this') && n2 === 'week') {
			const mon = addDays(mondayOfWeek(today), n1 === 'next' ? 7 : 0);
			s.dates.push({ idx: range(i, 3), resolve: () => addDays(mon, wd - 1) });
			i += 2;
			return i;
		}
	}
	if (t === 'next' && n1 === 'weekend') {
		s.dates.push({ idx: [i, i + 1], resolve: () => addDays(mondayOfWeek(today), 12) });
		i++;
		return i;
	}
	if ((t === 'this' || t === 'the') && n1 === 'weekend') {
		s.dates.push({ idx: [i, i + 1], resolve: () => (todayWd === 7 ? today : nextOccurrence(6, false)) });
		i++;
		return i;
	}
	if (t === 'weekend') {
		s.dates.push({ idx: [i], resolve: () => (todayWd === 7 ? today : nextOccurrence(6, false)) });
		return i;
	}
	if (t === 'next' && n1 === 'month') {
		const [y, m] = parts(addMonths(today, 1));
		s.dates.push({ idx: [i, i + 1], resolve: () => makeDate(y, m, 1) });
		i++;
		return i;
	}
	if (t === 'end' && n1 === 'of' && (n2 === 'month' || (n2 === 'the' && n3 === 'month'))) {
		const len = n2 === 'the' ? 4 : 3;
		const [y, m] = parts(today);
		s.dates.push({ idx: range(i, len), resolve: () => lastDayOfMonth(y, m) });
		i += len - 1;
		return i;
	}
	if (t === 'eom') {
		const [y, m] = parts(today);
		s.dates.push({ idx: [i], resolve: () => lastDayOfMonth(y, m) });
		return i;
	}

	// --- next/this weekday ---
	if (t === 'next' || t === 'this') {
		let j = i;
		let n = 0;
		if (t === 'this') j = i + 1;
		else
			while (low[j] === 'next') {
				n++;
				j++;
			}
		const wd = weekdayOfWord(low[j]);
		if (wd) {
			const nexts = n;
			s.dates.push({
				idx: range(i, j - i + 1),
				resolve: (passed) => {
					if (!nexts) return nextOccurrence(wd, passed);
					let delta = (wd - todayWd + 7) % 7;
					if (delta === 0) delta = 7;
					return addDays(today, delta + 7 * (nexts - 1));
				},
			});
			i = j;
			return i;
		}
	}

	// --- single day words ---
	if (isToday(t)) {
		s.dates.push({ idx: [i], resolve: () => today });
		return i;
	}
	if (isTomorrow(t)) {
		s.dates.push({ idx: [i], resolve: () => addDays(today, 1) });
		return i;
	}
	if (isYesterday(t)) {
		s.dates.push({ idx: [i], resolve: () => addDays(today, -1) });
		return i;
	}

	// --- explicit dates ---
	if (YMD.test(t) && isDate(t)) {
		s.dates.push({ idx: [i], resolve: () => t, explicit: true });
		return i;
	}
	let m: RegExpExecArray | null;
	if ((m = DM.exec(t))) {
		let d = Number(m[1]);
		let mo = Number(m[2]);
		if (ctx.region === 'us') [d, mo] = [mo, d]; // read M/D first
		if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // the other order when this one can't be valid
		const y = m[3] ? Number(m[3]) : undefined;
		if (calendarDate(d, mo, y)) {
			s.dates.push({ idx: [i], resolve: () => calendarDate(d, mo, y), explicit: true });
			return i;
		}
	}
	// 16 nov · 16th nov · 16th of november · (+ 2027)
	if (DAYNUM.test(t)) {
		const ofSkip = n1 === 'of' ? 1 : 0;
		const mo = monthOfWord(low[i + 1 + ofSkip]);
		if (mo) {
			const d = Number(DAYNUM.exec(t)?.[1]);
			let len = 2 + ofSkip;
			const yTok = low[i + len];
			const y = yTok && YEAR.test(yTok) ? Number(yTok) : undefined;
			if (y !== undefined) len++;
			if (calendarDate(d, mo, y)) {
				s.dates.push({ idx: range(i, len), resolve: () => calendarDate(d, mo, y), explicit: true });
				i += len - 1;
				return i;
			}
		}
	}
	// nov 16 · november 16th · nov 16 2027
	{
		const mo = monthOfWord(t);
		if (mo && n1 && DAYNUM.test(n1)) {
			const d = Number(DAYNUM.exec(n1)?.[1]);
			let len = 2;
			const y = n2 && YEAR.test(n2) ? Number(n2) : undefined;
			if (y !== undefined) len++;
			if (calendarDate(d, mo, y)) {
				s.dates.push({ idx: range(i, len), resolve: () => calendarDate(d, mo, y), explicit: true });
				i += len - 1;
				return i;
			}
		}
	}
	// the 16th (of november) · on 16th
	if ((t === 'the' && n1 && ORDINAL.test(n1)) || (ORDINAL.test(t) && low[i - 1] === 'on')) {
		const k = t === 'the' ? i + 1 : i;
		const d = Number(ORDINAL.exec(low[k] ?? '')?.[1]);
		const mo = low[k + 1] === 'of' ? monthOfWord(low[k + 2]) : null;
		const len = k - i + 1 + (mo ? 2 : 0);
		const res = mo ? () => calendarDate(d, mo) : () => dayOfMonth(d);
		if (res()) {
			s.dates.push({ idx: range(i, len), resolve: res, explicit: true });
			i += len - 1;
			return i;
		}
	}

	// --- weekday ---
	{
		const wd = weekdayOfWord(t);
		if (wd) {
			s.dates.push({ idx: [i], resolve: (passed) => nextOccurrence(wd, passed), weekday: wd });
			return i;
		}
	}
	return null;
}
