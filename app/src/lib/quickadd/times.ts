// Quick add: clock times, ranges and "for 2h".
import { RANGE_SEP } from './words';
import { durationAt, soonest, timeAt, timeOf, wrap } from './when';
import { range, type Scan } from './scan';

export function matchTime(s: Scan, i: number): number | null {
	const { low, times } = s;
	const t = low[i] ?? '';
	// --- duration: for 2h ---
	if (t === 'for') {
		const d = durationAt(low, i + 1);
		if (d) {
			s.dur = d[0];
			s.use('time', ...range(i, d[1] + 1));
			i += d[1];
			return i;
		}
	}

	// --- time ranges ---
	const dash = t.split(/[-–—]/);
	if (dash.length === 2 && dash[0] && dash[1]) {
		let b = timeOf(dash[1]);
		const a0 = timeOf(dash[0]);
		if (b === null && a0 !== null) {
			const r = soonest(a0, wrap(timeOf(dash[1], 'am')), wrap(timeOf(dash[1], 'pm')), 'after');
			b = r ? r[0] : null;
		}
		const a =
			b === null
				? null
				: (a0 ?? soonest(b, wrap(timeOf(dash[0], 'am')), wrap(timeOf(dash[0], 'pm')), 'before')?.[0] ?? null);
		if (a !== null && b !== null) {
			times.push({ idx: [i], start: a, end: b });
			return i;
		}
	}
	// "6pm to 10pm" · "6 to 10pm" · "6 pm - 10 pm" · "between 6 and 8pm"
	{
		const aProbe = timeAt(low, i);
		const aLen = aProbe ? aProbe[1] : 1;
		const sep = low[i + aLen];
		const isSep = sep && (RANGE_SEP.has(sep) || (sep === 'and' && low[i - 1] === 'between'));
		if (isSep) {
			const j = i + aLen + 1;
			let b = timeAt(low, j);
			// bare end ("6pm to 8"): am or pm, whichever comes soonest after the start
			if (!b && aProbe) b = soonest(aProbe[0], timeAt(low, j, 'am'), timeAt(low, j, 'pm'), 'after');
			if (b) {
				// bare start ("9 to 5pm", "6 to 8pm"): am or pm, whichever ends soonest before the end
				const a = aProbe ?? soonest(b[0], timeAt(low, i, 'am'), timeAt(low, i, 'pm'), 'before');
				if (a) {
					const len = a[1] + 1 + b[1];
					times.push({ idx: range(i, len), start: a[0], end: b[0] });
					i += len - 1;
					return i;
				}
			}
		}
		if (aProbe) {
			times.push({ idx: range(i, aProbe[1]), start: aProbe[0], end: null });
			i += aProbe[1] - 1;
			return i;
		}
	}
	return null;
}

export function matchAllDay(s: Scan, i: number): number | null {
	const { low } = s;
	const t = low[i] ?? '';
	// --- all day ---
	if ((t === 'all' && low[i + 1] === 'day') || t === 'allday' || t === 'all-day') {
		s.allDay = true;
		const len = t === 'all' ? 2 : 1;
		s.use('time', ...range(i, len));
		return i + len - 1;
	}
	return null;
}
