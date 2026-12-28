// 4.2 Add (docs/v4.2/ADD-SHEET.md): typed text + picks + where you started -> what is saved.
// PURE. The screens only draw what this returns; POST /api/quickadd { add } saves `add` as it is.
import { addDays, clock, diffDays, localToUtc, prettyDate, prettyInstant } from './time';
import { parseQuickAdd, type QAContext, type QASpan, type QATarget } from './quickadd';
import { canonicalOffset, itemRef, offsetLabel, offsetMs, parseOffset } from './remind';
import { describeRRule } from './rrule';
import type { ItemType } from './types';

export type AddReminder = { offset: string } | { at: string };

/** what was chosen by hand. A key that is present wins over typed words; delete it to clear it. */
export interface AddPicks {
	date?: string;
	/** minutes from the start day's 00:00 */
	time?: { start: number; end?: number } | 'allDay';
	on?: QATarget;
	type?: ItemType | null;
	rrule?: string | null;
	reminders?: AddReminder[];
	notes?: string;
	page?: { id: string; title: string } | null;
}

/** where Add was opened from; none = plain Add */
export type AddStart =
	| { kind: 'month'; date: string }
	| { kind: 'range'; date: string; start: number; end: number }
	| { kind: 'day'; date: string; planner?: boolean };

export type AddPrefs = Pick<
	QAContext,
	'today' | 'nowMinutes' | 'types' | 'qaTarget' | 'blockMin' | 'region'
> & {
	tz: string;
	defaultReminder: string | null;
};

/** the `add` body of POST /api/quickadd, without its key */
export interface AddFields {
	title: string;
	date: string;
	start?: number;
	end?: number;
	on: QATarget;
	type: ItemType | null;
	rrule?: string;
	reminders: AddReminder[];
	notes?: string;
	pageId?: string;
}

export const TITLE_MAX = 200;
export const TEXT_MAX = 500;
const NOTES_MAX = 20_000;
const DAY = 1440;
const ON_LABEL: Record<QATarget, string> = { planner: 'Planner', calendar: 'Calendar', both: 'Both' };
/** parser problems that only mean "something is still missing": `missing` says those */
const MISSING = /^(`\/both` also adds|Planner entries need a time|Add a title first|Type something)/;

const snap = (min: number) => Math.round(min / 15) * 15;
const blank = (text: string, spans: QASpan[]) =>
	spans.reduce((t, s) => t.slice(0, s.from) + ' '.repeat(s.to - s.from) + t.slice(s.to), text);

/** one choice made in a picker: "All day" and a Planner / Both destination rule each other out */
export function choose(picks: AddPicks, patch: AddPicks): AddPicks {
	const next = { ...picks, ...patch };
	if (patch.time === 'allDay') delete next.on;
	if (patch.on && patch.on !== 'calendar' && next.time === 'allDay') delete next.time;
	return next;
}

const same = (r: AddReminder, offset: string) =>
	'offset' in r && canonicalOffset(r.offset) === canonicalOffset(offset);

export function toggleReminder(list: AddReminder[], offset: string): AddReminder[] {
	const rest = list.filter((r) => !same(r, offset));
	return rest.length < list.length ? rest : [...list, { offset }];
}

/** number + unit from the Remind picker; null = not a reminder time */
export function addOffset(
	list: AddReminder[],
	value: string,
	unit: 'min' | 'h' | 'd' | 'w',
): AddReminder[] | null {
	const offset = canonicalOffset(`${value}${unit}`);
	if (!offset) return null;
	return list.some((r) => same(r, offset)) ? list : [...list, { offset }];
}

/** kept words are positions in the text: move them with an edit, drop the ones the edit touched */
export function shiftKeep(keep: number[], before: string, after: string): number[] {
	const max = Math.min(before.length, after.length);
	let head = 0;
	while (head < max && before[head] === after[head]) head++;
	let tail = 0;
	while (tail < max - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
	return keep
		.map((k) => (k < head ? k : k >= before.length - tail ? k + after.length - before.length : -1))
		.filter(
			(k) => k >= 0 && k < after.length && !/\s/.test(after[k] ?? '') && /^\s?$/.test(after[k - 1] ?? ''),
		);
}

/** a block's end is minutes from its start day's 00:00: the day it ends, and changing day or time alone */
export const endDay = (date: string, end: number) => addDays(date, Math.floor(end / DAY));
export const withEndDay = (date: string, end: number, day: string) =>
	Math.max(0, diffDays(date, day)) * DAY + (end % DAY);
export const withEndTime = (end: number | undefined, time: number) =>
	Math.floor((end ?? 0) / DAY) * DAY + time;

/** the Day picker's quick choices */
export function dayChoices(today: string): { date: string; label: string }[] {
	return Array.from({ length: 7 }, (_, i) => {
		const date = addDays(today, i);
		const [weekday, day, month] = prettyDate(date).split(' ');
		return { date, label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : `${weekday} ${day} ${month}` };
	});
}

/** picked times: 15 min steps, end before start = next day, at least 15 min */
function pickedRange(p: { start: number; end?: number }, len: number) {
	const start = Math.min(snap(p.start), DAY - 15);
	let end = p.end === undefined ? start + len : snap(p.end);
	if (p.end !== undefined && p.end < p.start && end <= start) end += DAY;
	return { start, end: Math.max(end, start + 15) };
}

const shortDay = (date: string) => prettyDate(date).split(' ').slice(0, 3).join(' ');

function buttonFor(date: string, today: string): string {
	const away = diffDays(today, date);
	if (away === 0) return 'Add to today';
	const [weekday, day, month, year] = prettyDate(date).split(' ');
	if (away > 0 && away < 7) return `Add to ${weekday}`;
	return `Add to ${day} ${month}${date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${year}`}`;
}

export function addDraft(
	text: string,
	picks: AddPicks = {},
	from: AddStart | undefined,
	prefs: AddPrefs,
	keep: number[] = [],
) {
	const typed = parseQuickAdd(text, { ...prefs, keep });
	const pickedTime = typeof picks.time === 'object' ? picks.time : undefined;
	const allDay = picks.time === 'allDay' || (!picks.time && !!typed.allDay);

	const startOn: QATarget =
		from?.kind === 'month'
			? 'calendar'
			: from?.kind === 'range' || (from?.kind === 'day' && from.planner)
				? 'planner'
				: (prefs.qaTarget ?? 'planner');
	const typedOn = typed.targetSet ? typed.target : undefined;
	// a repeat with no time anywhere goes to the calendar, as typing it always has
	const noTime = !pickedTime && from?.kind !== 'range' && typed.startMinutes === null;
	const on =
		picks.time === 'allDay'
			? 'calendar'
			: (picks.on ?? (allDay ? 'calendar' : (typedOn ?? (typed.rrule && noTime ? 'calendar' : startOn))));

	// read the day and time again as `on` reads them, without the words a pick replaces
	const replaced = typed.used.filter(
		(u) => u.field === 'on' || (picks.time && u.field === 'time') || (picks.date && u.field === 'day'),
	);
	const baseDate = picks.date ?? from?.date ?? prefs.today;
	const slot = pickedTime
		? { date: baseDate, start: pickedTime.start, end: pickedTime.start + 15 }
		: !picks.time && from?.kind === 'range'
			? { date: baseDate, start: from.start, end: from.end }
			: undefined;
	// in front, so a half-typed last word ("every") is not read together with it
	const lead = on === 'calendar' ? '/calendar ' : '/both ';
	const read = parseQuickAdd(lead + blank(text, replaced), {
		...prefs,
		keep: keep.map((k) => k + lead.length),
		day: baseDate,
		slot,
	});

	const date = picks.date ?? (read.dateSet ? read.date : baseDate);
	let start: number | undefined;
	let end: number | undefined;
	if (pickedTime) {
		const r = on === 'calendar' ? pickedTime : pickedRange(pickedTime, prefs.blockMin ?? 60);
		start = r.start;
		if (on !== 'calendar') end = r.end;
	} else if (!allDay && read.startMinutes !== null) {
		start = read.startMinutes;
		if (on !== 'calendar' && read.endMinutes !== null) end = read.endMinutes;
	}
	const rrule = picks.rrule !== undefined ? picks.rrule : (read.rrule ?? null);
	const type = picks.type !== undefined ? picks.type : typed.type;
	// the default is for calendar items only: a planner-only add never got one
	const fallback = on !== 'planner' && prefs.defaultReminder ? [prefs.defaultReminder] : [];
	const chosen: AddReminder[] =
		picks.reminders ?? (typed.reminders.length ? typed.reminders : fallback).map((offset) => ({ offset }));
	const spelled = chosen.map((r) => ('at' in r ? r : { offset: canonicalOffset(r.offset) ?? r.offset }));
	const reminders = [...new Map(spelled.map((r) => [JSON.stringify(r), r])).values()];
	const title = typed.fullTitle;
	const notes = picks.notes?.trim() ? picks.notes : '';

	// said while typing; the rest of `errors` waits for the button (a word may be half typed)
	const errors: string[] = [];
	if (title.length > TITLE_MAX)
		errors.push(`Title can be at most ${TITLE_MAX} characters (${title.length} now).`);
	if (text.length > TEXT_MAX) errors.push(`Text can be at most ${TEXT_MAX} characters (${text.length} now).`);
	if (notes.length > NOTES_MAX) errors.push(`Notes can be at most ${NOTES_MAX} characters.`);
	if (start !== undefined && end !== undefined && end - start > 7 * DAY)
		errors.push('A block can be at most 7 days.');
	const live = [...errors];
	// the 24 h limit belongs to typing; a picked block may run for days
	for (const p of read.problems)
		if (!MISSING.test(p) && !(pickedTime && p.startsWith('A planner block')))
			errors.push(p.replace(/`/g, ''));

	const missing: ('title' | 'start')[] = [];
	if (!title) missing.push('title');
	if (on !== 'calendar' && start === undefined) missing.push('start');

	const h12 = prefs.region === 'us';
	const warnings = read.warnings.filter((w) => / is a .+, not a /.test(w));
	const past = date === prefs.today && start !== undefined && start <= prefs.nowMinutes;
	if (date < prefs.today) warnings.push('Date is in the past.');
	else if (past) warnings.push('Time already passed today.');
	// relative ones count from the start (all day = 09:00); a repeat still has later dates to remind for
	const ref = start === undefined ? itemRef(date, null, prefs.tz) : localToUtc(date, start, prefs.tz);
	const now = Date.parse(localToUtc(prefs.today, prefs.nowMinutes, prefs.tz));
	const remind = reminders.map((r) => {
		const off = 'offset' in r ? parseOffset(r.offset) : null;
		const label = 'at' in r ? prettyInstant(r.at, prefs.tz, h12) : offsetLabel(r.offset);
		const due =
			'at' in r ? Date.parse(r.at) : off && !rrule ? Date.parse(ref) - offsetMs(off.value, off.unit) : null;
		if (due !== null && due <= now && !missing.includes('start'))
			warnings.push(`${label}: that time has already passed.`);
		return label;
	});

	const add: AddFields = {
		title,
		date,
		...(start === undefined ? {} : { start }),
		...(end === undefined ? {} : { end }),
		on,
		type,
		...(rrule ? { rrule } : {}),
		reminders,
		...(notes ? { notes } : {}),
		...(picks.page ? { pageId: picks.page.id } : {}),
	};
	const time =
		start === undefined
			? on === 'calendar'
				? 'All day'
				: 'Pick a time'
			: end === undefined
				? clock(start, h12)
				: `${clock(start, h12)} – ${clock(end, h12)}${end - start > DAY ? ` (ends ${shortDay(endDay(date, end))})` : ''}`;
	return {
		add,
		missing,
		errors,
		live,
		warnings,
		/** the typed words understood, to mark in the title box */
		used: typed.used,
		/** the words kept as text */
		kept: keep
			.filter((k) => /\S/.test(text[k] ?? '') && /^\s?$/.test(text[k - 1] ?? ''))
			.map((from) => ({ from, to: from + (/^\S*/.exec(text.slice(from))?.[0].length ?? 0) })),
		button: buttonFor(date, prefs.today),
		shows: {
			day: prettyDate(date),
			time,
			on: ON_LABEL[on],
			type: type === null ? 'No type' : ((prefs.types?.find((t) => t.key === type)?.name ?? type) as string),
			remind: remind.join(', ') || 'None',
			repeat: describeRRule(rrule),
			notes: notes.split('\n')[0] ?? '',
			page: picks.page?.title ?? '',
		},
	};
}

// ---------- the computer: chips, the page's dashed block, drafts, the small popup ----------
export type ChipField = 'day' | 'time' | 'on' | 'type' | 'remind' | 'repeat' | 'notes' | 'page';
const CHIPS: [ChipField, string, keyof AddPicks][] = [
	['day', 'Day', 'date'],
	['time', 'Time', 'time'],
	['on', 'Show on', 'on'],
	['type', 'Type', 'type'],
	['remind', 'Remind', 'reminders'],
	['repeat', 'Repeat', 'rrule'],
	['notes', 'Details', 'notes'],
	['page', 'Page', 'page'],
];

/** one chip per field: its value, filled by typing (marked), or an empty optional one (dashed) */
export function deskChips(d: ReturnType<typeof addDraft>, picks: AddPicks, today: string) {
	const { add, shows } = d;
	const empty: Partial<Record<ChipField, boolean>> = {
		type: add.type === null,
		remind: !add.reminders.length,
		repeat: !add.rrule,
		notes: !add.notes,
		page: !add.pageId,
	};
	const day = add.date.startsWith(today.slice(0, 4)) ? shows.day.replace(/ \d{4}$/, '') : shows.day;
	return CHIPS.map(([field, label, key]) => ({
		field,
		label,
		value: empty[field] ? '' : field === 'day' ? day : shows[field],
		typed: picks[key] === undefined && d.used.some((u) => u.field === field),
		empty: !!empty[field],
	}));
}

export interface PreviewBlock {
	/** none = the dragged box stays where it is */
	start?: number;
	end?: number;
	thin: boolean;
	clippedEnd: boolean;
	note: string;
	type: ItemType | null;
}

/** the dashed block on a page's own timeline of `date` */
export function previewBlock(add: AddFields, date: string): PreviewBlock {
	const base = { thin: false, clippedEnd: false, type: add.type };
	if (add.date !== date) return { ...base, note: 'other day' };
	if (add.start === undefined)
		return add.on === 'calendar' ? { ...base, thin: true, note: 'all day' } : { ...base, note: '' };
	const thin = add.on === 'calendar';
	const end = thin ? add.start + 30 : (add.end ?? add.start + 60);
	return {
		...base,
		thin,
		start: add.start,
		end: Math.min(end, DAY),
		clippedEnd: end > DAY,
		note: thin ? 'calendar item' : '',
	};
}

/** a dragged range or a month day brings its own day, time and Show on: a stored draft's are set aside */
export function ownStartPicks(picks: AddPicks): [AddPicks, AddPicks] {
	const { date, time, on, ...rest } = picks;
	const aside = { date, time, on };
	return [rest, Object.fromEntries(Object.entries(aside).filter(([, v]) => v !== undefined))];
}

/** what a queued add keeps, to open again where there is no range or month day: the same fields */
export function queuedPicks(picks: AddPicks, add: AddFields, from: AddStart | undefined): AddPicks {
	const next: AddPicks = { ...picks, date: add.date, on: add.on };
	if (from?.kind === 'range' && !next.time && add.start !== undefined)
		next.time = { start: add.start, ...(add.end === undefined ? {} : { end: add.end }) };
	return next;
}

type Spot = { left: number; right: number; top: number; bottom: number };
/** below and right of the spot; else above / leftwards; always wholly on screen, 12 px from the edge (#663) */
export function placePopup(spot: Spot, size: { w: number; h: number }, view: { w: number; h: number }) {
	const fit = (first: number, flipped: number, len: number, room: number) =>
		Math.max(12, Math.min(first + len <= room - 12 ? first : flipped, room - 12 - len));
	return {
		left: fit(spot.left, spot.right - size.w, size.w, view.w),
		top: fit(spot.bottom, spot.top - size.h, size.h, view.h),
	};
}
