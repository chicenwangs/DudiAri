// POST /api/quickadd. Server re-parses = truth (FR-Q2).
// Typed text: default (planner) -> block only · /calendar -> item only · /both -> item + linked block.
// { add }: the fields the Add screen shows, saved as they are (docs/v4.2/ADD-SHEET.md). One transaction, one Undo.
import { z } from 'zod';
import { clip, parseQuickAdd, type QAContext, type QASlot } from '$lib/quickadd';
import * as items from './repo/items';
import * as blocks from './repo/blocks';
import { undoable } from './undo';
import * as reminders from './reminders';
import { bad } from './http';
import { hhmm, localToUtc, nowLocalMinutes, todayLocal } from '$lib/time';
import * as itemTypes from './repo/itemtypes';
import { KEY_RE } from './idempotency';
import { zDate, zId, zType } from './validate';
import { TITLE_MAX } from '$lib/add-draft';
import { parseRRule } from '$lib/rrule';
import { OFFSET_HELP, parseOffset } from '$lib/remind';

export function quickContext(me: App.SafeUser, now: number = Date.now()): QAContext {
	return {
		today: todayLocal(me.timezone, now),
		nowMinutes: nowLocalMinutes(me.timezone, now),
		types: itemTypes.list(me.id),
		qaTarget: me.qaTarget === 'calendar' ? 'calendar' : 'planner',
		blockMin: me.blockMin,
		region: me.region,
	};
}

export function quickAdd(
	me: App.SafeUser,
	text: string,
	now: number = Date.now(),
	slot?: QASlot,
	day?: string,
) {
	const r = parseQuickAdd(text, { ...quickContext(me, now), slot, day });
	if (!r.ok) bad((r.problems[0] ?? 'Could not add that.').replace(/`/g, ''));
	const made = undoable(me.id, `Add "${r.title}"`, [], () => {
		let item: ReturnType<typeof items.withCounts>[number] | null = null;
		let block: ReturnType<typeof blocks.toDTO> | null = null;
		if (r.target !== 'planner') {
			const row = items.create(
				me.id,
				items.itemCreateSchema.parse({
					title: r.title,
					type: r.type,
					date: r.date,
					time: r.time,
					rrule: r.rrule ?? null,
				}),
			);
			item = items.withCounts([row])[0] ?? null;
		}
		if (r.target !== 'calendar' && r.startMinutes !== null && r.endMinutes !== null) {
			const b = blocks.create(
				me.id,
				blocks.blockCreateSchema.parse({
					label: item ? undefined : clip(r.title, 200),
					type: item ? null : r.type,
					itemId: item?.id ?? null,
					startAt: localToUtc(r.date, r.startMinutes, me.timezone),
					endAt: localToUtc(r.date, r.endMinutes, me.timezone),
					rrule: r.rrule ?? null, // a repeat repeats the planner block too (timetable)
				}),
			);
			block = blocks.toDTO(b, item?.type ?? null);
		}
		// /remind: on the item when there is one, else on the block. A time that already passed = a warning, not a failure.
		const warnings = [...r.warnings];
		const src = item
			? ({ t: 'planner_item', id: item.id } as const)
			: block
				? ({ t: 'planner_block', id: block.id } as const)
				: null;
		const rems =
			r.reminders.length > 0 ? r.reminders : item && me.defaultReminder ? [me.defaultReminder] : [];
		if (src)
			addReminders(
				me.id,
				src,
				rems.map((offset) => ({ offset })),
				warnings,
				now,
			);
		return {
			result: { item, block, target: r.target, notes: r.notes, warnings, reminders: r.reminders },
			created: [
				...(item ? [{ t: 'items' as const, id: item.id }] : []),
				...(block ? [{ t: 'blocks' as const, id: block.id }] : []),
				// a planner-only add: the block made its own item
				...(block && !item ? [{ t: 'items' as const, id: block.itemId as string }] : []),
			],
		};
	});
	return { ...made.result, undo: made.undo };
}

/** a time that already passed (or a double) = a warning, not a failure; returns the ids made */
function addReminders(
	meId: string,
	src: { t: reminders.Source; id: string },
	list: z.infer<typeof reminders.addSchema>[],
	warnings: string[],
	now: number,
): string[] {
	const made: string[] = [];
	for (const r of list) {
		try {
			made.push(reminders.add(meId, src.t, src.id, r, now).id);
		} catch (e) {
			warnings.push(`Reminder ${r.offset ?? r.at}: ${(e as Error).message}`);
		}
	}
	return made;
}

export const addSchema = z
	.object({
		/** made by the client once per add: the same key again gets the first answer */
		key: z.string().regex(KEY_RE, 'bad key'),
		title: z.string().trim(),
		date: zDate,
		/** minutes from the start day's 00:00; `end` may pass 1440 */
		start: z.number().int().min(0).max(1439).optional(),
		end: z.number().int().min(0).max(43_200).optional(),
		on: z.enum(['planner', 'calendar', 'both']),
		type: zType,
		rrule: z
			.string()
			.max(200)
			.refine((s) => parseRRule(s) !== null, 'invalid repeat rule')
			.optional(),
		reminders: z.array(reminders.addSchema).max(20),
		notes: z.string().max(20_000).optional(),
		pageId: zId('pg').optional(),
	})
	.strict();

/** the screen already decided every field: nothing is read or guessed again */
export function add(me: App.SafeUser, a: z.infer<typeof addSchema>, now: number = Date.now()) {
	if (!a.title) bad('Title needed');
	if (a.title.length > TITLE_MAX) bad(`Title can be at most ${TITLE_MAX} characters.`);
	const { date, start, on } = a;
	for (const r of a.reminders)
		if (r.offset && !parseOffset(r.offset)) bad(`"${r.offset}" isn't a reminder time. ${OFFSET_HELP}`);
	let block: { startAt: string; endAt: string } | null = null;
	if (on !== 'calendar') {
		if (start === undefined) bad('Pick a start time: the planner needs one.');
		const from = start as number;
		const end = a.end ?? from + me.blockMin;
		if (end <= from) bad('The end must be after the start.');
		block = { startAt: localToUtc(date, from, me.timezone), endAt: localToUtc(date, end, me.timezone) };
	}
	const rrule = a.rrule ?? null;
	const made = undoable(me.id, `Add "${a.title}"`, [], () => {
		// planner = a block with its own item and no date on the item
		const dated = on !== 'planner';
		const row = items.create(
			me.id,
			items.itemCreateSchema.parse({
				title: a.title,
				type: a.type,
				date: dated ? date : null,
				time: dated && start !== undefined ? hhmm(start) : null,
				rrule: dated ? rrule : null,
				notes: a.notes ?? null,
				pageId: a.pageId ?? null,
			}),
		);
		const b =
			block &&
			blocks.create(
				me.id,
				blocks.blockCreateSchema.parse({
					...block,
					label: a.title,
					type: dated ? null : a.type, // a dated item's block follows the item's type
					itemId: row.id,
					rrule,
				}),
			);
		const warnings: string[] = [];
		const today = todayLocal(me.timezone, now);
		if (date < today) warnings.push('Date is in the past.');
		else if (date === today && start !== undefined && start <= nowLocalMinutes(me.timezone, now))
			warnings.push('Time already passed today.');
		// an undated item has nothing to count "before" from: its reminders go on the block
		const src =
			!dated && b
				? ({ t: 'planner_block', id: b.id } as const)
				: ({ t: 'planner_item', id: row.id } as const);
		const rems = addReminders(me.id, src, a.reminders, warnings, now);
		return {
			result: {
				item: items.withCounts([row])[0] ?? null,
				block: b ? blocks.toDTO(b, row.type) : null,
				target: on,
				notes: [] as string[],
				warnings,
				reminders: a.reminders.map((r) => (r.offset ?? r.at) as string),
			},
			created: [
				{ t: 'items' as const, id: row.id },
				...(b ? [{ t: 'blocks' as const, id: b.id }] : []),
				...rems.map((id) => ({ t: 'reminders' as const, id })),
			],
		};
	});
	return { ...made.result, undo: made.undo };
}
