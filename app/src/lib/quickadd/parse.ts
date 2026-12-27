// The quick add parser: matchers take words in turn, then the pieces are put together.
import { addDays, hhmm, weekdayOf } from '../time';
import type { QAContext, QAParse, QATarget } from './types';
import { PREPS } from './words';
import { snap } from './when';
import { scan } from './scan';
import { matchOption } from './options';
import { closeRepeat, matchRepeat, scanRepeatEnd } from './repeat';
import { matchDate } from './dates';
import { matchAllDay, matchTime } from './times';

/** Cut to at most n UTF-16 units without splitting a surrogate pair (#306). */
export function clip(s: string, n: number): string {
	const hi = s.charCodeAt(n - 1);
	return s.length > n && hi >= 0xd800 && hi <= 0xdbff ? s.slice(0, n - 1) : s.slice(0, n);
}

export function parseQuickAdd(text: string, ctx: QAContext): QAParse {
	const s = scan(text, ctx);
	const { tokens, low, used, today, problems, reminders, targets, dates, times } = s;
	const warnings: string[] = [];
	const notes: string[] = [];

	const ends = scanRepeatEnd(s);
	// a bare repeat word is only a rule when the text actually has an end phrase (#268)
	const hasRepeatEnd =
		ends.repeatUntil !== null || ends.repeatUntilWeekday !== null || ends.repeatFor !== null;

	for (let i = 0; i < low.length; i++) {
		if (used.has(i)) continue;
		i =
			matchOption(s, i) ??
			matchAllDay(s, i) ??
			matchRepeat(s, i, hasRepeatEnd) ??
			matchDate(s, i) ??
			matchTime(s, i) ??
			i;
	}
	const { type, dur, allDay } = s;

	// --- weekday next to an explicit date belongs to it: "mon 16 nov", "Monday, 16 November" ---
	for (const e of dates.filter((h) => h.explicit)) {
		const lo = Math.min(...e.idx);
		const hi = Math.max(...e.idx);
		const w = dates.find(
			(h) => h.weekday && (Math.max(...h.idx) === lo - 1 || Math.min(...h.idx) === hi + 1),
		);
		if (w) {
			e.idx = [...e.idx, ...w.idx];
			e.checkWeekday = w.weekday;
			dates.splice(dates.indexOf(w), 1);
		}
	}

	// --- time: last wins ---
	const th = times[times.length - 1];
	if (th) s.use('time', ...th.idx);
	let start = th && !allDay ? th.start : null;
	let end = th && !allDay ? th.end : null;
	if (start !== null && end === null && dur !== null) end = start + dur;
	const fromSlot = start === null && !allDay && !!ctx.slot && !ctx.slot.day;
	if (fromSlot && ctx.slot) {
		start = ctx.slot.start;
		end = ctx.slot.end;
	}

	// --- date: last valid wins; an explicit date beats a weekday/relative one ---
	const timePassed = start !== null && start <= ctx.nowMinutes;
	let date: string | null = null;
	const pool = dates.some((h) => h.explicit) ? dates.filter((h) => h.explicit) : dates;
	for (let k = pool.length - 1; k >= 0 && !date; k--) {
		const h = pool[k];
		const d = h?.resolve(timePassed);
		if (h && d) {
			date = d;
			s.use(h.repeat ? 'repeat' : 'day', ...h.idx);
			if (h.checkWeekday && weekdayOf(d) !== h.checkWeekday) {
				const names = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
				warnings.push(
					`${d.slice(8)}/${d.slice(5, 7)} is a ${names[weekdayOf(d)]}, not a ${names[h.checkWeekday]}.`,
				);
			}
		}
	}
	// repeat words are consumed whether or not their weekday wins resolution (#262 cosmetic case)
	for (const h of dates.filter((h) => h.repeat)) s.use('repeat', ...h.idx);
	const dateSet = date !== null;
	date ??= ctx.slot?.date ?? ctx.day ?? today;
	const rrule = closeRepeat(s, ends, date);

	// --- little words glued to a day/time: "on fri", "at 6pm", "from 6 to 8" ---
	for (let i = 0; i < low.length; i++) {
		const next = used.get(i + 1);
		if (used.has(i) || !PREPS.has(low[i] ?? '') || !next) continue;
		if ((tokens[i + 1] ?? '').startsWith('/')) continue;
		s.use(next, i);
	}

	// --- where it goes ---
	// a month day (no time) defaults to the calendar; everything else to the planner
	// a month day defaults to the calendar, a dragged time range to the planner, plain typing to the user's pref
	let target: QATarget = ctx.slot ? (ctx.slot.day ? 'calendar' : 'planner') : (ctx.qaTarget ?? 'planner');
	if (targets.has('both') || (targets.has('calendar') && targets.has('planner'))) target = 'both';
	else if (targets.has('calendar')) target = 'calendar';
	else if (targets.has('planner')) target = 'planner';
	// owner timetable (2026-12-01): a repeat with a time stays a repeating planner block; no time = calendar
	else if (s.rrule && start === null) target = 'calendar';
	const makesBlock = target !== 'calendar';

	let endNextDay = false;
	if (makesBlock) {
		if (start === null) {
			problems.push(
				target === 'both'
					? '`/both` also adds a planner block, so it needs a time. Add one like `3pm` or `3pm to 5pm`, or use `/calendar` on its own.'
					: 'Planner entries need a time — and with no destination set, this is a planner entry. Add one like `3pm` or `3pm to 4pm`, or use `/calendar` to make a calendar event with no time.',
			);
		} else {
			const s0 = start;
			const e0 = end;
			start = snap(start);
			if (start >= 1440 && s0 < 1440) start = 1425; // 23:55 rounds down, stays on the same day
			if (end !== null) end = snap(end);
			if (s0 !== start || (e0 !== null && e0 !== end)) notes.push('rounded to 15 min');
			if (end === null) {
				const len = ctx.blockMin ?? 60;
				end = start + len;
				notes.push(`${len} min default`);
			}
			// crosses midnight only if the typed end is really before the start (not just snapped onto it)
			if (end <= start) end += e0 !== null && e0 <= s0 ? 1440 : 0;
			if (end - start < 15) end = start + 15;
			if (start >= 1440) {
				// 23:55 snapped to 24:00 = next day 00:00
				start -= 1440;
				end -= 1440;
				date = addDays(date, 1);
			}
			if (end - start > 1440)
				problems.push('A planner block can be at most 24 hours. Shorten it, or split it.');
			endNextDay = end > 1440;
		}
	} else if (end !== null) {
		if (!fromSlot) notes.push('end time needs /both');
		end = null;
	}

	if (date < today) warnings.push('Date is in the past.');
	else if (date === today && timePassed) warnings.push('Time already passed today.');

	const fullTitle = s.title();
	const title = clip(fullTitle, 300);
	// #636: the 300 cap never eats text without a word
	if (title !== fullTitle) warnings.push('Title shortened to 300 characters (the limit).');
	if (!/\S/.test(text)) problems.unshift('Type something to add, like `gym tmr 6pm to 8pm`.');
	else if (!title)
		problems.push(
			"Add a title first. Any words that aren't an option, day or time become the title, like `build planner website`.",
		);

	return {
		ok: problems.length === 0,
		title,
		fullTitle,
		type,
		typeSet: type !== null,
		target,
		targetSet: targets.size > 0,
		date,
		dateSet,
		time: start === null ? null : hhmm(start),
		startMinutes: start,
		endMinutes: makesBlock ? end : null,
		endTime: makesBlock && end !== null ? hhmm(end) : null,
		endNextDay,
		fromSlot,
		notes,
		warnings,
		reminders,
		...(rrule ? { rrule } : {}),
		problems,
		used: s.spans(),
		...(allDay ? { allDay: true as const } : {}),
	};
}
