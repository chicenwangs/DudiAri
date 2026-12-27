// The item sheet's pure rules (docs/v4.2/ITEM-SHEET.md): which time is shown, what an edit of it saves, its words.
import {
	addDays,
	diffDays,
	isoPlus,
	localToUtc,
	minutesOf,
	prettyDate,
	prettyTime,
	utcToLocal,
} from './time';
import { describeRRule, expandRRule, parseExdates, splitOccId } from './rrule';
import type { BlockDTO, ReminderDTO } from './types';

export type ViewBlock = BlockDTO & { exdates?: string[] };
export type ShowOn = 'calendar' | 'planner' | 'both';

export const showState = (date: string | null, blocks: number): ShowOn | null =>
	date ? (blocks ? 'both' : 'calendar') : blocks ? 'planner' : null;

export function blockFields(b: BlockDTO, tz: string) {
	const s = utcToLocal(b.startAt, tz);
	const e = utcToLocal(b.endAt, tz);
	return { day: s.date, start: s.time, end: e.time, endDay: e.date };
}

/** what a changed row saves; null = a field was emptied, which is refused */
export function editBlock(b: BlockDTO, tz: string, change: Partial<ReturnType<typeof blockFields>>) {
	const was = blockFields(b, tz);
	const f = { ...was, ...change };
	if (!f.day || !f.start || !f.end || !f.endDay) return null;
	// an untouched field keeps its instant: a second 01:30 must not become the first one
	const startAt = f.day === was.day && f.start === was.start ? b.startAt : localToUtc(f.day, f.start, tz);
	const len = minutesOf(f.end) - minutesOf(f.start);
	// 24 h and more: the shown end day is the user's. Shorter: an end at or before the start is the next day
	const long = Date.parse(b.endAt) - Date.parse(b.startAt) >= 86_400_000;
	const endDay =
		change.endDay ?? (long ? addDays(was.endDay, diffDays(was.day, f.day)) : addDays(f.day, len > 0 ? 0 : 1));
	let endAt =
		startAt === b.startAt && endDay === was.endDay && f.end === was.end ? b.endAt : localToUtc(endDay, f.end, tz); // prettier-ignore
	// the hour the clock repeats: 01:45 after the second 01:30 is the second 01:45, not tomorrow's
	if (endAt <= startAt && endDay === f.day && len > 0) endAt = isoPlus(startAt, len * 60_000);
	return { startAt, endAt };
}

/** one date of a repeating block, as the block row it stands for */
function onDate(b: ViewBlock, date: string, tz: string): ViewBlock {
	const startAt = localToUtc(date, utcToLocal(b.startAt, tz).minutes, tz);
	return { ...b, id: `${b.id}@${date}`, seriesId: b.id, startAt, endAt: isoPlus(startAt, Date.parse(b.endAt) - Date.parse(b.startAt)) }; // prettier-ignore
}

/** a repeating row shows one date: the wanted one, else the next that is not skipped, else its first */
export function occurrenceOf(b: ViewBlock, tz: string, today: string, wanted?: string | null): ViewBlock {
	if (!b.rrule) return b;
	const w = wanted ? splitOccId(wanted) : null;
	const first = utcToLocal(b.startAt, tz).date;
	const from = w?.id === b.id && w.occDate ? w.occDate : today;
	const next = expandRRule(first, b.rrule, parseExdates(b.exdates), from, addDays(from, 3660))[0];
	return onDate(b, next ?? first, tz);
}

/** the id the sheet shows once a change of `sent` is saved. `made` = the row the server answered with; a series
 *  is named by the local day the sent start is on, else by the date that was sent */
export function savedId(
	made: Pick<ViewBlock, 'id' | 'rrule'>,
	sent: string,
	startAt: string | undefined,
	tz: string,
): string {
	if (!made.rrule) return made.id;
	const day = startAt ? utcToLocal(startAt, tz).date : splitOccId(sent).occDate;
	return day ? `${made.id}@${day}` : made.id;
}

/** the time the sheet speaks about: the tapped one, else the first not over, else the last */
export function shownBlock(
	list: ViewBlock[],
	tz: string,
	today: string,
	wanted?: string | null,
): ViewBlock | null {
	const all = list
		.map((b) => occurrenceOf(b, tz, today, wanted))
		.sort((a, b) => a.startAt.localeCompare(b.startAt));
	const tapped = wanted ? all.find((b) => splitOccId(b.id).id === splitOccId(wanted).id) : undefined;
	return tapped ?? all.find((b) => utcToLocal(b.endAt, tz).date >= today) ?? all[all.length - 1] ?? null;
}

/** "Wed 4 Jun" */
export const shortDay = (date: string) => prettyDate(date).replace(/ \d{4}$/, '');
/** "10–13", "10:15–11", "10am–1pm" */
export function shortHours(start: string, end: string, h12: boolean): string {
	const one = (t: string) => (h12 ? prettyTime(t, true) : t.replace(/:00$/, ''));
	return `${one(start)}–${one(end)}`;
}

/** the toast after a change in the item sheet: what changed, not just "Saved" */
export function changedText(
	p: Record<string, unknown>,
	typeName: (key: string | null) => string | null,
	h12 = false,
) {
	const str = (k: string) => p[k] as string | null;
	if ('rrule' in p) {
		const rule = str('rrule');
		if (!rule) return 'Does not repeat';
		const said = describeRRule(rule);
		return `Repeats ${said.charAt(0).toLowerCase()}${said.slice(1)}`;
	}
	if ('title' in p) return 'Renamed';
	if ('date' in p) return str('date') ? `Date: ${shortDay(str('date') as string)}` : 'Date removed';
	if ('time' in p) return str('time') ? `Time: ${prettyTime(str('time') as string, h12)}` : 'Time removed';
	if ('endDate' in p)
		return str('endDate') ? `Last day: ${shortDay(str('endDate') as string)}` : 'Last day removed';
	if ('type' in p) return `Type: ${typeName(str('type')) ?? 'No type'}`;
	if ('private' in p) return p.private ? 'Kept secret' : 'No longer secret';
	if ('repeatFromCompletion' in p)
		return `Next one counts from ${p.repeatFromCompletion ? 'when you finish' : 'the scheduled date'}`;
	return 'Saved';
}

/** the toast for one of several times ticked done */
export function doneText(list: BlockDTO[], tz: string, ticked: string): string {
	const left = list.filter((b) => b.id !== ticked && b.status !== 'done').sort((a, b) => a.startAt.localeCompare(b.startAt)); // prettier-ignore
	return left[0]
		? `Done. ${left.length} left, ${shortDay(utcToLocal(left[0].startAt, tz).date)}`
		: 'Done. All times done';
}

/** the reminders of an item and of its planner times as one list, next due first */
export function allReminders(parts: { day?: string; reminders: ReminderDTO[] }[]) {
	const due = (r: ReminderDTO) => r.dueAt ?? '9';
	return parts
		.flatMap((p) => p.reminders.map((r) => ({ ...r, day: p.day })))
		.sort((a, b) => due(a).localeCompare(due(b)));
}
