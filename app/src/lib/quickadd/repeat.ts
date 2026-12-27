// Quick add: repeat phrases ("every mon,wed") and how they end ("until may", "for 6 weeks").
import { addDays, weekdayOf } from '../time';
import { WD_CODES } from '../rrule';
import { numberOf, weekdayOfWord } from './words';
import { addMonths } from './when';
import { dateAt } from './dates';
import { range, type Scan } from './scan';

/** `until` / `for` phrases, taken before anything else can read their date as the start */
export function scanRepeatEnd(s: Scan) {
	const { low } = s;
	// #262: `until <date>` / `for N weeks|months` close a repeat instead of becoming the start date
	let repeatUntil: string | null = null;
	let repeatUntilWeekday: number | null = null;
	let repeatFor: { n: number; unit: 'day' | 'week' | 'month' | 'year' } | null = null;
	const hasRepeat = low.some(
		(t) =>
			t === 'every' ||
			t === 'daily' ||
			t === 'weekly' ||
			t === 'monthly' ||
			t === 'yearly' ||
			t === 'annually',
	);
	for (let i = 0; i < low.length; i++) {
		const t = low[i] ?? '';
		if ((t === 'until' || t === 'till' || t === 'til') && hasRepeat && !s.used.has(i)) {
			const d = dateAt(s, i + 1);
			if (d) {
				repeatUntil = d.date;
				s.use('repeat', i);
				s.use('repeat', ...d.idx);
				i = Math.max(i, ...d.idx);
			} else if (weekdayOfWord(low[i + 1])) {
				repeatUntilWeekday = weekdayOfWord(low[i + 1]);
				s.use('repeat', i);
				s.use('repeat', i + 1);
				i += 1;
			}
			continue;
		}
		if (t === 'for' && hasRepeat && !s.used.has(i)) {
			const n = numberOf(low[i + 1]);
			const u = low[i + 2] ?? '';
			if (n !== null && n > 0 && /^(days?|weeks?|wks?|months?|years?|yrs?)$/.test(u)) {
				repeatFor = {
					n,
					unit: u.startsWith('d') ? 'day' : u.startsWith('w') ? 'week' : u.startsWith('m') ? 'month' : 'year',
				};
				s.use('repeat', ...range(i, 3));
				i += 2;
			}
		}
	}

	return { repeatUntil, repeatUntilWeekday, repeatFor };
}

export function matchRepeat(s: Scan, i: number, hasRepeatEnd: boolean): number | null {
	const { tokens, low, problems, today } = s;
	const t = low[i] ?? '';
	const n1 = low[i + 1];
	const n2 = low[i + 2];
	// --- repeat phrases (#72): every day/week/month/year/weekday, every N days/weeks/months/years, every mon,wed,fri ---
	if (t === 'every' && n1) {
		if (n1 === 'day') {
			s.rrule = 'FREQ=DAILY';
			s.use('repeat', i);
			s.use('repeat', i + 1);
			i += 1;
			return i;
		}
		if (n1 === 'weekday' || n1 === 'weekdays') {
			s.rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
			s.dates.push({
				idx: [i, i + 1],
				repeat: true,
				resolve: (passed) => {
					for (let k = 0; k < 7; k++) {
						const d = addDays(today, k);
						const wd = weekdayOf(d);
						if (wd <= 5 && (k > 0 || !passed)) return d;
					}
					return today;
				},
			});
			i += 1;
			return i;
		}
		if (n1 === 'week' || n1 === 'month' || n1 === 'year') {
			s.rrule = n1 === 'week' ? 'FREQ=WEEKLY' : n1 === 'month' ? 'FREQ=MONTHLY' : 'FREQ=YEARLY';
			s.use('repeat', i);
			s.use('repeat', i + 1);
			i += 1;
			return i;
		}
		const iv = numberOf(n1);
		if (iv && iv >= 1 && iv <= 99 && n2 && /^(days?|weeks?|wks?|months?|years?|yrs?)$/.test(n2)) {
			const f = n2.startsWith('d')
				? 'DAILY'
				: n2.startsWith('w')
					? 'WEEKLY'
					: n2.startsWith('m')
						? 'MONTHLY'
						: 'YEARLY';
			s.rrule = iv === 1 ? `FREQ=${f}` : `FREQ=${f};INTERVAL=${iv}`;
			s.use('repeat', ...range(i, 3));
			i += 2;
			return i;
		}
		// every mon,wed,fri · every mon and wed · every tue
		const wds: number[] = [];
		let j = i + 1;
		while (j < low.length) {
			const rawW = (tokens[j] ?? '').toLowerCase().replace(/^[("'[]+|[)"'\],;:!?]+$/g, '');
			if (rawW === 'and' && wds.length) {
				j++;
				continue;
			}
			const partsW = rawW.split(',').filter(Boolean);
			const mapped = partsW.map((p) => weekdayOfWord(p) ?? weekdayOfWord(p.replace(/s$/, '')));
			if (!mapped.length || mapped.some((x) => !x)) break;
			for (const x of mapped) if (x && !wds.includes(x)) wds.push(x);
			j++;
		}
		if (wds.length) {
			wds.sort((a, b) => a - b);
			s.rrule = `FREQ=WEEKLY;BYDAY=${wds.map((w) => WD_CODES[w - 1]).join(',')}`;
			const len = j - i;
			s.dates.push({
				idx: range(i, len),
				repeat: true,
				resolve: (passed) => {
					for (let k = 0; k < 8; k++) {
						const d = addDays(today, k);
						if (wds.includes(weekdayOf(d)) && (k > 0 || !passed)) return d;
					}
					return today;
				},
			});
			i = j - 1;
			return i;
		}
		problems.push('I do not understand that repeat. Try `every day`, `every week`, or `every mon,wed`.');
		s.use('repeat', i);
		return i;
	}
	// bare repeat words are common in class phrasing: "math weekly until May", but never a title word on its own
	if (
		hasRepeatEnd &&
		(t === 'daily' || t === 'weekly' || t === 'monthly' || t === 'yearly' || t === 'annually')
	) {
		s.rrule =
			t === 'daily'
				? 'FREQ=DAILY'
				: t === 'weekly'
					? 'FREQ=WEEKLY'
					: t === 'monthly'
						? 'FREQ=MONTHLY'
						: 'FREQ=YEARLY';
		s.use('repeat', i);
		return i;
	}
	return null;
}

/** the final rule, ended by what was typed; problems when the end makes no sense */
export function closeRepeat(s: Scan, ends: ReturnType<typeof scanRepeatEnd>, date: string): string | null {
	const { problems } = s;
	let rrule = s.rrule;
	let { repeatUntil } = ends;
	const { repeatUntilWeekday, repeatFor } = ends;
	if (rrule === 'FREQ=WEEKLY') rrule = `FREQ=WEEKLY;BYDAY=${WD_CODES[weekdayOf(date) - 1]}`;
	else if (rrule === 'FREQ=MONTHLY') rrule = `FREQ=MONTHLY;BYMONTHDAY=${Number(date.slice(8, 10))}`;

	// #262: close the repeat instead of letting the end date become the start date
	if (repeatUntilWeekday) {
		let end = date;
		for (let k = 0; k < 7 && weekdayOf(end) !== repeatUntilWeekday; k++) end = addDays(end, 1);
		repeatUntil = end;
	}
	if (repeatFor) {
		if (!rrule)
			problems.push(
				`\`for ${repeatFor.n} ${repeatFor.unit}s\` needs a repeat, like \`every week for ${repeatFor.n} weeks\`.`,
			);
		else {
			const span =
				repeatFor.unit === 'day'
					? addDays(date, repeatFor.n)
					: repeatFor.unit === 'week'
						? addDays(date, repeatFor.n * 7)
						: repeatFor.unit === 'month'
							? addMonths(date, repeatFor.n)
							: addMonths(date, repeatFor.n * 12);
			repeatUntil = addDays(span, -1); // the first day counts as one
		}
	}
	if (repeatUntil) {
		if (!rrule)
			problems.push(`\`until ${repeatUntil}\` needs a repeat, like \`every week until ${repeatUntil}\`.`);
		else if (repeatUntil < date) problems.push('The repeat end is before the start date.');
		else rrule += `;UNTIL=${repeatUntil}`;
	}
	return rrule;
}
