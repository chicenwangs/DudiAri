import { json } from '@sveltejs/kit';
import { api, body, me, notFound } from '$lib/server/http';
import * as items from '$lib/server/repo/items';
import { undoable, type Target } from '$lib/server/undo';
import {
	absoluteInRange,
	afterCompletion,
	cancelIds,
	completionReminderIds,
	recalcOwner,
	removeIds,
	splitSeries,
} from '$lib/server/reminders';
import { splitOccId } from '$lib/rrule';
import { addDays, diffDays } from '$lib/time';

export const GET = api((e) => {
	const u = me(e);
	const raw = e.params.id ?? '';
	const { id, occDate } = splitOccId(raw);
	const cur = items.mustOwn(u.id, id);
	// card 09 C4: id@date is only valid for a date the row really has (a from-completion series: its date)
	if (occDate && cur.rrule && !items.isOccurrence(cur, occDate)) notFound();
	return json({ item: items.one(u.id, cur) });
});

/** short undo label for what a patch changed */
const what = (p: items.ItemPatch) =>
	p.date !== undefined || p.endDate !== undefined
		? 'Move'
		: p.title !== undefined
			? 'Rename'
			: p.status
				? 'Status'
				: 'Edit';

export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const p = await body(e, items.itemPatchSchema);
	const cur = items.mustOwn(u.id, id);
	// card 09 MUST 2: a replayed completion changes nothing — answer with the refreshed row, no journal entry
	if (items.isStaleCompletion(cur, p.status, p.seenDate))
		return json({ item: items.one(u.id, items.mustOwn(u.id, id)), stale: true });
	const completing = !!cur.rrule && cur.date !== null && cur.repeatFromCompletion && p.status === 'done';
	// the finished occurrence's reminders go with it, in this action's undo entry. A request without
	// `seenDate` is an older/API caller (the optional residual): it completes but keeps the old reminder set.
	const siblings = completing && p.seenDate !== undefined ? completionReminderIds(u.id, cur.id) : [];
	const r = undoable(
		u.id,
		`${what(p)} "${cur.title}"`,
		[
			...items.familyTargets(cur.id),
			{ t: 'items', id: cur.id },
			...siblings.map((sid) => ({ t: 'reminders' as const, id: sid })),
		],
		() => {
			const result = items.patch(u.id, id, p);
			// card 09 C9: a completion creates the done copy — journal it with the series in the same entry
			const made = result.id !== cur.id ? [result.id] : [];
			if (result.doneCopyId) made.push(result.doneCopyId);
			let splitReminders: string[] = [];
			if (p.scope === 'following' && result.id !== cur.id)
				splitReminders = splitSeries(u.id, cur.id, result.id); // #296
			if (result.doneCopyId) {
				// standing relative rules move with the new date; recreate the next reminder, then cancel the finished set
				recalcOwner(u.id);
				afterCompletion(u.id, cur.id);
				cancelIds(u.id, siblings);
			}
			return {
				result,
				created: [
					...made.map((i) => ({ t: 'items' as const, id: i })),
					...splitReminders.map((rid) => ({ t: 'reminders' as const, id: rid })),
				],
			};
		},
	);
	if (!r.result.doneCopyId) recalcOwner(u.id);
	return json({ item: items.one(u.id, r.result), undo: r.undo });
});

export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const cur = items.mustOwn(u.id, id);
	const rawScope = e.url.searchParams.get('scope');
	const scope = rawScope === 'this' || rawScope === 'following' || rawScope === 'all' ? rawScope : undefined;
	const { occDate } = splitOccId(id);
	const targetOcc = cur.rrule && cur.date ? (occDate ?? cur.date) : null;
	const isSingleOcc = !!targetOcc && scope === 'this';
	const isSplitDelete = !!targetOcc && !!cur.date && scope === 'following' && targetOcc > cur.date;
	const span = cur.date && cur.endDate ? diffDays(cur.date, cur.endDate) : 0;
	const end = targetOcc ? (span > 0 ? addDays(targetOcc, span) : targetOcc) : null;
	const reminderIds = isSingleOcc && targetOcc && end ? absoluteInRange(u.id, cur.id, targetOcc, end) : [];
	const targets: Target[] =
		isSingleOcc || isSplitDelete
			? [{ t: 'items', id: cur.id }, ...reminderIds.map((rid) => ({ t: 'reminders' as const, id: rid }))]
			: items.deleteSet(u.id, cur.id);
	const r = undoable(u.id, `Delete "${cur.title}"`, targets, () => {
		const result = items.softDelete(u.id, id, scope); // non-occurrence throws: rolls back entry & reminder delete
		if (reminderIds.length) removeIds(u.id, reminderIds);
		recalcOwner(u.id);
		return { result };
	});
	return json({ ...r.result, undo: r.undo });
});
