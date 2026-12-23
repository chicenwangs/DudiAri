// POST /api/quickadd. Server re-parses = truth (FR-Q2).
// default (planner) -> block only · /calendar -> item only · /both -> item + linked block (one transaction).
import { clip, parseQuickAdd, type QAContext, type QASlot } from '$lib/quickadd';
import * as items from './repo/items';
import * as blocks from './repo/blocks';
import { undoable } from './undo';
import * as reminders from './reminders';
import { bad } from './http';
import { localToUtc, nowLocalMinutes, todayLocal } from '$lib/time';
import * as itemTypes from './repo/itemtypes';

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
		for (const o of src ? rems : []) {
			try {
				reminders.add(
					me.id,
					(src as { t: reminders.Source }).t,
					(src as { id: string }).id,
					{ offset: o },
					now,
				);
			} catch (e) {
				warnings.push(`Reminder ${o}: ${(e as Error).message}`);
			}
		}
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
