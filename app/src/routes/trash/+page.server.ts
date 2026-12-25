import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import * as items from '$lib/server/repo/items';
import { recalcOwner } from '$lib/server/reminders';
import { undoable } from '$lib/server/undo';
import { utcToLocal } from '$lib/time';

export const load: PageServerLoad = ({ locals }) => {
	const rows = items.trash((locals.user as App.SafeUser).id);
	// group by batch; show the top-level (or first) row per batch
	const batches = new Map<
		string,
		{
			batch: string;
			title: string;
			type: string | null;
			date: string | null;
			deletedAt: string | null;
			count: number;
		}
	>();
	for (const r of rows) {
		if (!r.batch) continue;
		const b = batches.get(r.batch);
		if (!b)
			batches.set(r.batch, {
				batch: r.batch,
				title: r.title,
				type: r.type,
				date: r.date,
				deletedAt: r.deletedAt,
				count: 1,
			});
		else {
			b.count++;
			if (!r.parentId) b.title = r.title;
		}
	}
	// batches with only blocks (a planner block deleted on its own)
	for (const b of items.trashBlocks((locals.user as App.SafeUser).id)) {
		if (!b.batch) continue;
		const cur = batches.get(b.batch);
		if (cur) {
			// part of an item's batch: restored with it. An item without a date shows its block's day
			cur.date ??= utcToLocal(b.startAt, (locals.user as App.SafeUser).timezone).date;
			continue;
		}
		batches.set(b.batch, {
			batch: b.batch,
			title: b.label,
			type: b.type,
			date: utcToLocal(b.startAt, (locals.user as App.SafeUser).timezone).date,
			deletedAt: b.deletedAt,
			count: 1,
		});
	}
	return {
		batches: [...batches.values()].sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '')),
	};
};

export const actions: Actions = {
	restore: async ({ request, locals }) => {
		const batch = String((await request.formData()).get('batch') ?? '');
		const me = (locals.user as App.SafeUser).id;
		const targets = items.restoreTargets(me, batch);
		if (!targets.length) return fail(404, { message: 'Not found' });
		const r = undoable(me, 'Restore from Trash', targets, () => ({ result: items.restore(me, batch) }));
		recalcOwner(me);
		return { restored: r.result, undo: r.undo };
	},
};
