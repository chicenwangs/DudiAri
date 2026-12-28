// ICS file import (card 11, D-V4-12 / D-V4-29 / D-V4-37): our own RFC 5545 VEVENT subset.
// One VEVENT = one ordinary planner item. Nothing is fetched and nothing is guessed: a value we cannot
// understand skips that event with a plain-words reason instead of importing something wrong.
import { TZDate } from '@date-fns/tz';
import { addDays, diffDays, isDate, toIsoZ, utcToLocal } from '$lib/time';
import { endsBeforeFirst, formatRRule, parseRRule, shiftWeek, type ParsedRRule } from '$lib/rrule';
import { undoable, type Target, type UndoRef } from './undo';
import { bad } from './http';
import { recalcOwner } from './reminders';
import * as calendarsRepo from './repo/calendars';
import * as itemsRepo from './repo/items';
import * as itemTypesRepo from './repo/itemtypes';
import type { IcsRow } from './repo/items';

/** C1: client and server refuse a file part over this many bytes */
export const MAX_BYTES = 1_000_000;
/** C8: more VEVENTs than this in one file refuses the whole import */
export const MAX_EVENTS = 2_000;

export type IcsEvent = Omit<IcsRow, 'type'>;
export interface IcsSkipped {
	title: string;
	reason: string;
}
export interface IcsParse {
	/** every VEVENT in the file, imported or not (C8 counts them all) */
	total: number;
	events: IcsEvent[];
	skipped: IcsSkipped[];
	/** importable events with a rule */
	repeating: number;
	/** importable titles cut from over 300 characters (reported in the preview) */
	shortened: number;
}

interface Prop {
	name: string;
	params: Record<string, string>;
	value: string;
}

const MAX_TITLE = 300;

/** cut by code points, not UTF-16 units (an emoji must never be split in half) */
function cut(s: string, n: number): string {
	const chars = [...s];
	return chars.length > n ? chars.slice(0, n).join('') : s;
}

/** first colon outside a quoted parameter value; -1 = not a content line */
function colonAt(line: string): number {
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (c === '"') quoted = !quoted;
		else if (c === ':' && !quoted) return i;
	}
	return -1;
}

function splitParams(s: string): string[] {
	const out: string[] = [];
	let start = 0;
	let quoted = false;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === '"') quoted = !quoted;
		else if (c === ';' && !quoted) {
			out.push(s.slice(start, i));
			start = i + 1;
		}
	}
	out.push(s.slice(start));
	return out;
}

function prop(line: string): Prop | null {
	const at = colonAt(line);
	if (at < 0) return null;
	const head = line.slice(0, at);
	const semi = head.indexOf(';');
	const name = (semi < 0 ? head : head.slice(0, semi)).trim().toUpperCase();
	const params: Record<string, string> = {};
	if (semi >= 0)
		for (const p of splitParams(head.slice(semi + 1))) {
			const eq = p.indexOf('=');
			if (eq < 0) continue;
			params[p.slice(0, eq).trim().toUpperCase()] = p
				.slice(eq + 1)
				.trim()
				.replace(/^"|"$/g, '');
		}
	return { name, params, value: line.slice(at + 1) };
}

/** RFC 5545 TEXT: \\ \, \; \n */
const unescape = (s: string) =>
	s.replace(/\\([\\,;nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

/** folded lines: a CRLF + one space/tab continues the previous physical line (C3) */
function unfold(raw: string): string[] {
	const lines = raw
		.replace(/^\uFEFF/, '')
		.replace(/\r\n?/g, '\n')
		.split('\n');
	const out: string[] = [];
	for (const line of lines) {
		if (/^[ \t]/.test(line) && out.length) out[out.length - 1] += line.slice(1);
		else out.push(line);
	}
	return out;
}

/** IANA check: Outlook's Windows names ("Pacific Standard Time") are not zones and must be skipped */
function knownZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat('en', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

type Dt = { ok: true; date: string; time: string | null; shift: number } | { ok: false; reason: string };

/** DTSTART/DTEND/EXDATE value -> the user's local date (+ time), D-V4-12 / D-V4-29 */
function parseDt(p: Prop, tz: string): Dt {
	const v = p.value.trim();
	const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
	if (d) {
		const date = `${d[1]}-${d[2]}-${d[3]}`;
		return isDate(date)
			? { ok: true, date, time: null, shift: 0 }
			: { ok: false, reason: 'start date not understood' };
	}
	const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(v);
	if (!m) return { ok: false, reason: 'start date not understood' };
	const date = `${m[1]}-${m[2]}-${m[3]}`;
	const [hh, mi] = [Number(m[4]), Number(m[5])];
	if (!isDate(date) || hh > 23 || mi > 59) return { ok: false, reason: 'start date not understood' };
	if (m[7]) {
		// UTC instant -> the user's zone
		const loc = utcToLocal(toIsoZ(Date.parse(`${date}T${m[4]}:${m[5]}:00Z`)), tz);
		return { ok: true, date: loc.date, time: loc.time, shift: diffDays(date, loc.date) };
	}
	const tzid = p.params.TZID;
	if (tzid) {
		if (!knownZone(tzid)) return { ok: false, reason: 'unknown time zone — not supported' };
		const ms = new TZDate(
			Number(m[1]),
			Number(m[2]) - 1,
			Number(m[3]),
			hh,
			mi,
			Number(m[6] ?? 0),
			tzid,
		).getTime();
		const loc = utcToLocal(toIsoZ(ms), tz);
		return { ok: true, date: loc.date, time: loc.time, shift: diffDays(date, loc.date) };
	}
	// floating: already the user's wall clock
	return { ok: true, date, time: `${m[4]}:${m[5]}`, shift: 0 };
}

/** plain-words reason for a rule parseRRule refused (C5) */
function ruleReason(parts: string[], dayShift = 0): string {
	const keys = parts.map((p) => p.slice(0, Math.max(0, p.indexOf('='))).toUpperCase());
	const val = (k: string) => {
		const hit = parts.find((p) => p.slice(0, p.indexOf('=')).toUpperCase() === k);
		return hit ? (hit.split('=')[1] ?? '').toUpperCase() : '';
	};
	if (keys.includes('BYSETPOS')) return 'repeats by set position, not supported';
	if (keys.includes('BYWEEKNO')) return 'repeats by week number, not supported';
	if (keys.includes('BYMONTH')) return 'repeats by month, not supported';
	if (keys.includes('WKST')) return 'uses a week start, not supported';
	const freq = val('FREQ');
	if (freq === 'HOURLY') return 'repeats hourly, not supported';
	if (freq === 'MINUTELY') return 'repeats by the minute, not supported';
	if (freq === 'SECONDLY') return 'repeats by the second, not supported';
	if (freq && !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq))
		return `repeats ${freq.toLowerCase()}, not supported`;
	const n = (k: string) => Number(val(k));
	if (
		keys.includes('INTERVAL') &&
		(!Number.isInteger(n('INTERVAL')) || n('INTERVAL') < 1 || n('INTERVAL') > 99)
	)
		return 'repeat interval out of range';
	if (keys.includes('COUNT') && (!Number.isInteger(n('COUNT')) || n('COUNT') < 1 || n('COUNT') > 999))
		return 'repeat count out of range';
	if (
		keys.includes('BYMONTHDAY') &&
		(!Number.isInteger(n('BYMONTHDAY')) || n('BYMONTHDAY') < 1 || n('BYMONTHDAY') > 31)
	)
		return 'repeat day out of range';
	if (keys.includes('BYMONTHDAY') && keys.includes('BYDAY'))
		return dayShift && freq === 'MONTHLY'
			? 'repeat rule shifts across midnight, not supported'
			: 'repeat rule not supported';
	if (keys.includes('BYDAY')) return 'repeat weekdays not understood';
	if (keys.includes('UNTIL')) return 'repeat end not understood';
	return 'repeat rule not supported';
}

/** shift weekday / month-day when DTSTART moved across midnight into the user's zone (#698) */
function shiftRRule(r: ParsedRRule, shift: number): { rule: ParsedRRule } | { reason: string } {
	if (!shift) return { rule: r };
	if (r.freq === 'WEEKLY' && r.byday?.length) {
		return { rule: shiftWeek(r, shift) };
	}
	if (r.freq === 'MONTHLY' && r.byday?.length) {
		// rrule.ts treats bare monthly BYDAY as 1st weekday, and multi/ordinal tokens cannot be shifted without drift
		return { reason: 'repeat rule shifts across midnight, not supported' };
	}
	if (r.freq === 'MONTHLY' && r.bymonthday) {
		const moved = r.bymonthday + shift;
		const wrapped = moved > 31 ? moved - 31 : moved < 1 ? 31 + moved : moved;
		return { rule: { ...r, bymonthday: wrapped } };
	}
	return { rule: r };
}

/** C5: a UTC UNTIL instant becomes the user's local date before parseRRule sees it; #698 shifts rule fields when DTSTART crosses midnight */
function ruleOf(raw: string, tz: string, dayShift = 0): { rrule: string | null; reason?: string } {
	const parts = raw.trim().split(';').filter(Boolean);
	const prepared: string[] = [];
	for (const p of parts) {
		const eq = p.indexOf('=');
		if (eq < 0) return { rrule: null, reason: 'repeat rule not supported' };
		const k = p.slice(0, eq).trim().toUpperCase();
		const v = p.slice(eq + 1).trim();
		const t = /^(\d{8})T(\d{2})(\d{2})(\d{2})Z$/i.exec(v);
		if (k === 'UNTIL' && t) {
			const d8 = t[1] ?? '';
			const date = `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}`;
			const [hh, mi, ss] = [Number(t[2]), Number(t[3]), Number(t[4])];
			// MUST 2: a bad calendar date (Feb 30, month 13) must not be normalised or throw
			if (!isDate(date) || hh > 23 || mi > 59 || ss > 59)
				return { rrule: null, reason: 'repeat end not understood' };
			const ms = Date.parse(`${date}T${t[2]}:${t[3]}:${t[4]}Z`);
			if (Number.isNaN(ms)) return { rrule: null, reason: 'repeat end not understood' };
			prepared.push(`UNTIL=${utcToLocal(toIsoZ(ms), tz).date.replace(/-/g, '')}`);
			continue;
		}
		if (k === 'UNTIL' && dayShift !== 0) {
			const d = /^(\d{4})(\d{2})(\d{2})(?:T\d{6})?$/.exec(v);
			if (d) {
				const date = `${d[1]}-${d[2]}-${d[3]}`;
				if (isDate(date)) {
					prepared.push(`UNTIL=${addDays(date, dayShift).replace(/-/g, '')}`);
					continue;
				}
			}
		}
		prepared.push(`${k}=${v}`);
	}
	const parsed = parseRRule(prepared.join(';'));
	if (!parsed) return { rrule: null, reason: ruleReason(parts, dayShift) };
	if (dayShift) {
		const shifted = shiftRRule(parsed, dayShift);
		if ('reason' in shifted) return { rrule: null, reason: shifted.reason };
		return { rrule: formatRRule(shifted.rule) };
	}
	return { rrule: formatRRule(parsed) };
}

function exdatesOf(props: Prop[], tz: string): string[] {
	const out = new Set<string>();
	for (const p of props)
		for (const one of p.value.split(',')) {
			const r = parseDt({ ...p, value: one.trim() }, tz);
			if (r.ok) out.add(r.date); // C6: an unparseable value is ignored, the rest of the event imports
		}
	return [...out].sort();
}

function addEvent(props: Prop[], tz: string, seen: Set<string>, out: IcsParse): void {
	const get = (name: string) => props.find((p) => p.name === name);
	const rawTitle = unescape(get('SUMMARY')?.value ?? '').trim() || 'Untitled';
	const title0 = cut(rawTitle, MAX_TITLE);
	const uidRaw = (get('UID')?.value ?? '').trim();
	if (!uidRaw) return void out.skipped.push({ title: title0, reason: 'no ID' }); // D-V4-37
	const uid = unescape(uidRaw);
	// D-V4-29: the first VEVENT with a UID wins, even when it is skipped for another reason
	if (seen.has(uid)) return void out.skipped.push({ title: title0, reason: 'duplicate UID' });
	seen.add(uid);

	const startProp = get('DTSTART');
	if (!startProp) return void out.skipped.push({ title: title0, reason: 'no start date' });
	const start = parseDt(startProp, tz);
	if (!start.ok) return void out.skipped.push({ title: title0, reason: start.reason });

	let rrule: string | null = null;
	const ruleProp = get('RRULE');
	if (ruleProp?.value.trim()) {
		const r = ruleOf(ruleProp.value, tz, start.shift);
		if (!r.rrule)
			return void out.skipped.push({ title: title0, reason: r.reason ?? 'repeat rule not supported' });
		// SHOULD 3 / #709: a rule that ends before its first date: never import an invisible series
		if (endsBeforeFirst(start.date, r.rrule))
			return void out.skipped.push({ title: title0, reason: 'repeat ends before it starts' });
		rrule = r.rrule;
	}

	// DTEND: all-day end is exclusive (end_date = DTEND - 1 day); a timed end at exact 00:00 is also exclusive end-of-day
	let endDate: string | null = null;
	const endProp = get('DTEND');
	if (endProp) {
		const end = parseDt(endProp, tz);
		if (end.ok) {
			if (start.time === null) {
				const last = addDays(end.date, -1);
				if (last > start.date) endDate = last;
			} else if (end.date > start.date) {
				const last = end.time === '00:00' ? addDays(end.date, -1) : end.date;
				if (last > start.date) endDate = last;
			}
		}
	}

	let title = rawTitle;
	if ([...rawTitle].length > MAX_TITLE) {
		title = cut(rawTitle, MAX_TITLE);
		out.shortened++;
	}
	out.events.push({
		uid,
		title,
		date: start.date,
		time: start.time,
		endDate,
		rrule,
		exdates: exdatesOf(
			props.filter((p) => p.name === 'EXDATE'),
			tz,
		),
	});
	if (rrule) out.repeating++;
}

function skipTruncated(props: Prop[], out: IcsParse): void {
	const rawTitle = unescape(props.find((p) => p.name === 'SUMMARY')?.value ?? '').trim() || 'Untitled';
	out.skipped.push({ title: cut(rawTitle, MAX_TITLE), reason: 'missing END:VEVENT' });
}

/** C3: parse one file. Pure: no DB, no clock, no network. */
/** real files nest 3 deep; every END looks through this list */
const MAX_NESTING = 20;
export function parseIcs(raw: string, tz: string): IcsParse {
	if (!/BEGIN:(?:VCALENDAR|VEVENT)\b/i.test(raw.replace(/^\uFEFF/, '')))
		bad('This does not look like a calendar (.ics) file.');
	const out: IcsParse = { total: 0, events: [], skipped: [], repeating: 0, shortened: 0 };
	const seen = new Set<string>();
	let current: Prop[] | null = null;
	const stack: string[] = [];
	for (const line of unfold(raw)) {
		if (!line.trim()) continue;
		const p = prop(line);
		if (!p) continue;
		if (p.name === 'BEGIN') {
			const kind = p.value.trim().toUpperCase();
			if (kind === 'VEVENT') {
				if (current) {
					// #703: an unclosed VEVENT (plus any unclosed nested component) must not swallow the next one
					skipTruncated(current, out);
					const openEv = stack.lastIndexOf('VEVENT');
					if (openEv >= 0) stack.length = openEv;
				}
				out.total++;
				current = [];
				stack.push('VEVENT');
				continue;
			}
			if (stack.length < MAX_NESTING) stack.push(kind);
			continue;
		}
		if (p.name === 'END') {
			const kind = p.value.trim().toUpperCase();
			const idx = stack.lastIndexOf(kind);
			if (kind === 'VEVENT' && current) {
				addEvent(current, tz, seen, out);
				current = null;
				if (idx >= 0) stack.length = idx;
				continue;
			}
			if (kind === 'VCALENDAR') {
				if (current) {
					skipTruncated(current, out);
					current = null;
				}
				if (idx >= 0) stack.length = idx;
				continue;
			}
			if (idx >= 0) stack.length = idx;
			continue;
		}
		// only the VEVENT's own properties: VALARM/VTODO/VJOURNAL and VTIMEZONE are ignored (C3)
		if (current && stack[stack.length - 1] === 'VEVENT') current.push(p);
	}
	if (current) skipTruncated(current, out);
	return out;
}

export interface IcsSample {
	title: string;
	date: string;
	time: string | null;
}
export interface IcsPreview {
	events: number;
	repeating: number;
	skipped: IcsSkipped[];
	shortened: number;
	/** first 5 importable events so the user can check what will be added */
	sample: IcsSample[];
	/** C2: importable UIDs that already have a live row in my calendar */
	willUpdate: number;
}
export interface IcsDone {
	/** importable events the file holds (the same number the Import button showed) */
	events: number;
	imported: number;
	updated: number;
	undo: UndoRef;
}

export function refuseTooMany(parsed: IcsParse): void {
	if (parsed.total > MAX_EVENTS)
		bad(`This file has ${parsed.total} events. The most you can import at once is ${MAX_EVENTS}.`);
}

/** preview counts for the signed-in user's own default calendar (never another calendar or owner) */
export function previewFor(meId: string, parsed: IcsParse): IcsPreview {
	refuseTooMany(parsed);
	const cal = calendarsRepo.defaultFor(meId);
	const ids = itemsRepo.icsIds(
		cal.id,
		parsed.events.map((e) => e.uid),
	);
	return {
		events: parsed.events.length,
		repeating: parsed.repeating,
		skipped: parsed.skipped,
		shortened: parsed.shortened,
		sample: parsed.events.slice(0, 5).map((e) => ({ title: e.title, date: e.date, time: e.time })),
		willUpdate: parsed.events.filter((e) => ids.has(e.uid)).length,
	};
}

/**
 * C7/C8/C9/C10: insert new UIDs, update title/time/rule(+exdates) of live UIDs (never their date), all in
 * one undo entry. A trashed row with the UID never matches (the partial index would not let it anyway).
 */
export function importIcs(me: App.SafeUser, parsed: IcsParse, type: string | null): IcsDone {
	refuseTooMany(parsed);
	if (!parsed.events.length) bad('No events to import.');
	const cal = calendarsRepo.defaultFor(me.id);
	itemTypesRepo.mustHave(me.id, type);
	const ids = itemsRepo.icsIds(
		cal.id,
		parsed.events.map((e) => e.uid),
	);
	itemsRepo.checkCapFor(cal.id, parsed.events.filter((e) => !ids.has(e.uid)).length);
	const targets: Target[] = parsed.events
		.filter((e) => ids.has(e.uid))
		.map((e) => ids.get(e.uid) as string)
		// a new title reaches the item's blocks
		.flatMap((id) => [...itemsRepo.familyTargets(id), { t: 'items', id }]);

	let imported = 0;
	let updated = 0;
	const r = undoable(me.id, `Import ${parsed.events.length} events`, targets, () => {
		const created: Target[] = [];
		for (const e of parsed.events) {
			const row = ids.get(e.uid);
			if (row) {
				itemsRepo.updateFromIcs(cal.id, me.id, row, e);
				updated++;
			} else {
				created.push({ t: 'items', id: itemsRepo.insertFromIcs(cal.id, me.id, { ...e, type }) });
				imported++;
			}
		}
		return { result: null, created };
	});
	// #847: keep relative reminders aligned when re-import changes an item's time or repeat rule
	if (updated > 0) recalcOwner(me.id);
	return { events: parsed.events.length, imported, updated, undo: r.undo };
}
