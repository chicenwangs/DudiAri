import { json } from '@sveltejs/kit';
import { api, body, me, notFound } from '$lib/server/http';
import * as items from '$lib/server/repo/items';
import { undoable } from '$lib/server/undo';
import {
	afterCompletion,
	cancelIds,
	completionReminderIds,
	recalcOwner,
	splitSeries,
} from '$lib/server/reminders';
import { queuedInfo } from '$lib/server/queued';
import { splitOccId } from '$lib/rrule';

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
	const stale = !!p.editedAt && cur.updatedAt > p.editedAt;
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
			if (result.doneCopyId) {
				// standing relative rules move with the new date; recreate the next reminder, then cancel the finished set
				recalcOwner(u.id);
				afterCompletion(u.id, cur.id);
				cancelIds(u.id, siblings);
			}
			return { result, created: made.map((i) => ({ t: 'items' as const, id: i })) };
		},
	);
	if (p.scope === 'following' && r.result.id !== cur.id) splitSeries(u.id, cur.id, r.result.id); // #296
	if (!r.result.doneCopyId) recalcOwner(u.id);
	const day = p.date !== undefined ? p.date : splitOccId(id).occDate;
	// nothing was written where the server's row was newer: nothing to follow
	const queued = stale ? undefined : queuedInfo(id, cur, items.mustOwn(u.id, cur.id), r.result, day);
	return json({ item: items.one(u.id, r.result), undo: r.undo, queued });
});

export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const cur = items.mustOwn(u.id, id);
	const rawScope = e.url.searchParams.get('scope');
	const scope = rawScope === 'this' || rawScope === 'following' || rawScope === 'all' ? rawScope : undefined;
	const r = undoable(u.id, `Delete "${cur.title}"`, items.deleteSet(u.id, cur.id), () => ({
		result: items.softDelete(u.id, id, scope),
	}));
	recalcOwner(u.id);
	return json({ ...r.result, undo: r.undo });
});
