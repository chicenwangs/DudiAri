// Alt-drag copy (FEATURES §3, D-09): new item at the target date, one undo entry.
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as items from '$lib/server/repo/items';
import * as blocks from '$lib/server/repo/blocks';
import { zDate, zIsoZ } from '$lib/server/validate';
import { undoable, type Target } from '$lib/server/undo';

export const POST = api(async (e) => {
	const u = me(e);
	// a date, or (Planner-only) the times of the copy's one planner block
	const to = await body(
		e,
		z.union([z.object({ date: zDate }).strict(), z.object({ startAt: zIsoZ, endAt: zIsoZ }).strict()]),
	);
	const src = items.mustOwn(u.id, e.params.id ?? '');
	const r = undoable(u.id, `Copy "${src.title}"`, [], () => {
		const row = items.duplicateTo(u.id, src.id, 'date' in to ? to.date : null);
		const made: Target[] = [{ t: 'items', id: row.id }];
		if ('startAt' in to) {
			const block = blocks.blockCreateSchema.parse({ itemId: row.id, type: src.type, ...to });
			made.push({ t: 'blocks', id: blocks.create(u.id, block).id });
		}
		return { result: row, created: made };
	});
	return json({ item: items.one(u.id, r.result), undo: r.undo }, { status: 201 });
});
