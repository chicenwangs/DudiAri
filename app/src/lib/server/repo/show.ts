// "Show on" (docs/v4.2/ITEM-SHEET.md). Nothing is stored: a date = Calendar, a block = Planner, both = Both.
// Run it inside the route's undo entry: every refusal is a throw, so nothing half-changes.
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db, handle } from '../db';
import { blocks, items } from '../schema';
import { newId } from '../crypto';
import { ApiFail, bad } from '../http';
import { zIsoZ } from '../validate';
import * as blocksRepo from './blocks';
import * as itemsRepo from './items';
import * as reminders from '../reminders';
import type { Target } from '../undo';
import { itemRef } from '$lib/remind';
import { formatRRule, parseExdates, parseRRule } from '$lib/rrule';
import { durationMin, isoPlus, localToUtc, nowUtcIso, utcToLocal } from '$lib/time';

export const showSchema = z
	.object({
		on: z.enum(['calendar', 'planner', 'both']),
		startAt: zIsoZ.optional(),
		endAt: zIsoZ.optional(),
		/** "yes, remove the planned times" */
		confirm: z.boolean().optional(),
	})
	.strict()
	.refine((p) => !p.endAt || !!p.startAt, 'an end needs a start');
export type Show = z.infer<typeof showSchema>;

type Item = itemsRepo.ItemRow;
type Block = blocksRepo.BlockRow;

const cannot = (message: string) => bad(message, 'repeat_cannot_move');
const noAfterFinish = () =>
	bad('A repeat counted from when you finish cannot go to Planner.', 'repeat_after_finish');
const needsTime = () => bad('Pick a time first.', 'needs_time');

/** the same repeat: rule, first day and skipped dates */
const repeatKey = (date: string, rrule: string, exdates: unknown) => {
	const r = parseRRule(rrule);
	return JSON.stringify([date, r ? formatRRule(r) : rrule, parseExdates(exdates as string[]).sort()]);
};
const blockKey = (b: Block, tz: string) =>
	repeatKey(utcToLocal(b.startAt, tz).date, b.rrule as string, b.exdates);

const set = (meId: string, id: string, values: Partial<typeof items.$inferInsert>) =>
	db()
		.update(items)
		.set({ ...values, updatedAt: nowUtcIso(), updatedBy: meId })
		.where(eq(items.id, id))
		.run();

const liveBlocks = (meId: string, id: string): Block[] => blocksRepo.forItem(meId, id);

/** the block that speaks for the item: the first one not over yet, else the last */
const nextOrLast = (list: Block[], tz: string, today: string) =>
	list.find((b) => utcToLocal(b.endAt, tz).date >= today) ?? list[list.length - 1];

/** a date (and, where it says so, the repeat) for the item, taken from its blocks. Returns the block used. */
function addDate(u: App.SafeUser, it: Item, list: Block[]): Block | undefined {
	const tz = u.timezone;
	const series = list.filter((b) => b.rrule);
	const src = series[0] ?? nextOrLast(list, tz, utcToLocal(nowUtcIso(), tz).date);
	if (!src) {
		if (it.date) return undefined;
		return bad('Pick a date first.', 'needs_date');
	}
	const start = utcToLocal(src.startAt, tz);
	const lastDay =
		durationMin(src.startAt, src.endAt) >= 24 * 60 ? utcToLocal(isoPlus(src.endAt, -1000), tz).date : null;

	if (series.length) {
		if (it.parentId) cannot('Steps cannot repeat, and this time does.');
		if (series.length > 1) cannot('This has two repeating times, and a date can only repeat one way.');
		if (it.rrule) {
			if (repeatKey(it.date as string, it.rrule, it.exdates) !== blockKey(src, tz))
				cannot('The date and the planned time repeat differently. Make them the same first.');
			return src;
		}
		if (it.date && (it.date !== start.date || it.endDate))
			cannot('The planned time repeats from another day than this date. Remove one of them first.');
		set(u.id, it.id, {
			date: start.date,
			time: it.time ?? start.time,
			endDate: lastDay === start.date ? null : lastDay,
			rrule: src.rrule,
			exdates: parseExdates(src.exdates).length ? parseExdates(src.exdates) : null,
		});
		return src;
	}
	if (!it.date) {
		set(u.id, it.id, {
			date: start.date,
			time: start.time,
			endDate: lastDay === start.date ? null : lastDay,
		});
		return src;
	}
	// the date stays: only a time on that very day says something about it
	const sameDay = list.filter((b) => utcToLocal(b.startAt, tz).date === it.date);
	const match = sameDay.find((b) => utcToLocal(b.startAt, tz).time === it.time) ?? sameDay[0];
	if (match && !it.time) set(u.id, it.id, { time: utcToLocal(match.startAt, tz).time });
	return match;
}

/** a first block from the sheet's times, else from the item's date and time */
function addBlock(u: App.SafeUser, it: Item, p: Show): Block {
	const tz = u.timezone;
	if (it.rrule && it.repeatFromCompletion) noAfterFinish();
	let startAt = p.startAt;
	if (!startAt) {
		if (!it.date || !it.time) return needsTime();
		startAt = localToUtc(it.date, it.time, tz);
		// a clock change skips this time on the first day: the block would repeat an hour late for good
		if (it.rrule && utcToLocal(startAt, tz).time !== it.time)
			cannot(`${it.time} does not exist on ${it.date} (clock change), so the repeat cannot move as it is.`);
	}
	if (it.rrule && utcToLocal(startAt, tz).date !== it.date)
		cannot('This repeats from its own date. Pick a time on that day.');
	const made = blocksRepo.create(u.id, {
		type: it.type,
		itemId: it.id,
		startAt,
		endAt: p.endAt ?? isoPlus(startAt, u.blockMin * 60_000),
		rrule: it.rrule,
		status: it.status === 'done' && !it.rrule ? 'done' : undefined,
	});
	const skipped = parseExdates(it.exdates);
	if (it.rrule && skipped.length)
		db().update(blocks).set({ exdates: skipped }).where(eq(blocks.id, made.id)).run();
	return blocksRepo.mustOwn(u.id, made.id);
}

/** reminders follow the thing: `from` rows go to `to`. A twin already there makes the moved one spare. */
type Move = { from: [reminders.Source, string]; to: [reminders.Source, string]; which: 'all' | 'relative' | 'absolute' }; // prettier-ignore

type Rem = { id: string; source_type: reminders.Source; source_id: string; rule_kind: string; due_at: string | null; status: string }; // prettier-ignore

function remindersOf(meId: string, sources: string[]): Rem[] {
	const q = sources.map(() => '?').join(',');
	return handle()
		.sqlite.prepare(
			`SELECT id, source_type, source_id, rule_kind, due_at, status FROM reminders
			 WHERE owner_id = ? AND source_type IN ('planner_item', 'planner_block') AND source_id IN (${q})`,
		)
		.all(meId, ...sources) as Rem[];
}

/** move, re-time, and count what the user has to be told */
function carryReminders(meId: string, before: Rem[], moves: Move[], sources: [reminders.Source, string][]) {
	const open = before.filter((r) => r.status === 'scheduled');
	const moved = new Set<string>();
	for (const m of moves) {
		const ids = open
			.filter((r) => r.source_type === m.from[0] && r.source_id === m.from[1])
			.filter((r) => m.which === 'all' || r.rule_kind === m.which)
			.map((r) => r.id);
		reminders.moveIds(meId, ids, ...m.to);
		for (const id of ids) moved.add(id);
	}
	for (const s of sources) reminders.recalc(meId, ...s);
	const after = new Map(remindersOf(meId, sources.map((s) => s[1])).map((r) => [r.id, r])); // prettier-ignore
	const told = { changed: 0, dropped: 0 };
	const spare: string[] = [];
	for (const was of open) {
		const now = after.get(was.id);
		if (!now || now.status !== 'scheduled') {
			told.dropped++;
			continue;
		}
		const twin =
			moved.has(was.id) &&
			[...after.values()].find(
				(x) =>
					x.id !== now.id &&
					!spare.includes(x.id) &&
					x.status === 'scheduled' &&
					x.source_type === now.source_type &&
					x.source_id === now.source_id &&
					x.due_at === now.due_at,
			);
		if (twin) spare.push(now.id);
		if (now.due_at !== was.due_at) told.changed++;
	}
	reminders.cancelIds(meId, spare);
	return told;
}

/** the rows a switch can reach, for the undo journal (unchanged ones drop out) */
export function showTargets(meId: string, id: string): Target[] {
	const family = itemsRepo.familyTargets(id);
	const ids = [id, ...family.filter((t) => t.t === 'blocks').map((t) => t.id)];
	return [
		...family,
		...remindersOf(meId, ids).map((r) => ({ t: 'reminders' as const, id: r.id, opt: true })),
	];
}

export function show(u: App.SafeUser, id: string, p: Show) {
	const tz = u.timezone;
	const it = itemsRepo.mustOwn(u.id, id);
	const list = liveBlocks(u.id, id);
	const before = remindersOf(u.id, [id, ...list.map((b) => b.id)]);
	const sources: [reminders.Source, string][] = [['planner_item', id], ...list.map((b): [reminders.Source, string] => ['planner_block', b.id])]; // prettier-ignore
	const moves: Move[] = [];
	const created: string[] = [];
	const make = () => {
		const b = addBlock(u, itemsRepo.mustOwn(u.id, id), p);
		created.push(b.id);
		sources.push(['planner_block', b.id]);
		return b;
	};

	const there = {
		calendar: !!it.date && !list.length,
		planner: !it.date && !!list.length,
		both: !!it.date && !!list.length,
	}[p.on];
	if (there) return { created, reminders: { changed: 0, dropped: 0 } };

	if (p.on === 'calendar') {
		const src = addDate(u, it, list);
		if (list.length > 1 && !p.confirm)
			throw new ApiFail(409, 'confirm_remove', `Remove ${list.length} planned times?`, {
				count: list.length,
			});
		const repeats = !!itemsRepo.mustOwn(u.id, id).rrule;
		for (const b of list) {
			// a one-off's reminder on a repeating date would start repeating (and the other way round: stop)
			if (!!b.rrule !== repeats) continue;
			const from: Move['from'] = ['planner_block', b.id];
			if (b.id === src?.id) moves.push({ from, to: ['planner_item', id], which: 'all' });
			// an exact time stays exact wherever it hangs, as long as nothing repeats
			else if (!repeats) moves.push({ from, to: ['planner_item', id], which: 'absolute' });
		}
		const now = nowUtcIso();
		db()
			.update(blocks)
			.set({ deletedAt: now, deletedBatch: newId('del'), updatedAt: now, updatedBy: u.id })
			.where(
				inArray(
					blocks.id,
					list.map((b) => b.id),
				),
			)
			.run();
	} else if (p.on === 'planner') {
		if (it.rrule && it.repeatFromCompletion) noAfterFinish();
		let target: Block;
		if (!list.length) target = make();
		else if (it.rrule) {
			const key = repeatKey(it.date as string, it.rrule, it.exdates);
			target =
				list.find((b) => b.rrule && blockKey(b, tz) === key) ??
				cannot('This repeats and has planned times that repeat differently. Remove them first.');
		} else {
			const ref = it.date ? itemRef(it.date, it.time, tz) : '';
			target = list.find((b) => b.startAt === ref) ?? (nextOrLast(list, tz, utcToLocal(nowUtcIso(), tz).date) as Block); // prettier-ignore
		}
		// an exact time of a single date stays with the item: it does not count from the date
		moves.push({ from: ['planner_item', id], to: ['planner_block', target.id], which: it.rrule ? 'all' : 'relative' }); // prettier-ignore
		set(u.id, id, { date: null, time: null, endDate: null, rrule: null, exdates: null, repeatFromCompletion: false }); // prettier-ignore
	} else {
		if (!list.length) make();
		if (!it.date) addDate(u, it, liveBlocks(u.id, id));
	}
	// the series was ticked as a whole; on the planner its dates are ticked one by one
	if (p.on === 'planner' && it.rrule && it.status === 'done') itemsRepo.statusFromBlocks(u.id, id);
	else itemsRepo.settleStatus(u.id, id);
	const told = carryReminders(u.id, before, moves, sources);
	// an exact time left on an item that starts to repeat now repeats with it
	if (!it.rrule && itemsRepo.mustOwn(u.id, id).rrule)
		told.changed += before.filter((r) => r.source_id === id && r.rule_kind === 'absolute' && r.status === 'scheduled').length; // prettier-ignore
	return { created, reminders: told };
}
