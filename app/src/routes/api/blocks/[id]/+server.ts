import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as blocks from '$lib/server/repo/blocks';
import { familyTargets } from '$lib/server/repo/items';
import { undoable } from '$lib/server/undo';
import { recalcOwner, splitSeries } from '$lib/server/reminders';
import { queuedInfo } from '$lib/server/queued';
import { splitOccId } from '$lib/rrule';
import { utcToLocal } from '$lib/time';

/** a repeating block's occurrence may come back as a new single block (detach / split): journal it too */
const made = (seriesId: string, r: { id: string }) =>
	r.id !== seriesId ? [{ t: 'blocks' as const, id: r.id }] : [];

export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const p = await body(e, blocks.blockPatchSchema);
	const cur = blocks.mustOwn(u.id, id);
	const stale = !!p.editedAt && cur.updatedAt > p.editedAt;
	const verb = p.startAt || p.endAt ? 'Move' : p.label ? 'Rename' : 'Edit';
	const targets = [
		...familyTargets(cur.itemId),
		...familyTargets(p.itemId ?? null), // relinked: a tick in the same edit reaches that item
		{ t: 'blocks' as const, id: cur.id },
	];
	const r = undoable(u.id, `${verb} "${cur.label}"`, targets, () => {
		const result = blocks.patch(u.id, id, p);
		// unlinked = the block now has a new item of its own
		const own = p.itemId === null && result.itemId !== cur.itemId;
		return {
			result,
			created: [...made(cur.id, result), ...(own ? [{ t: 'items' as const, id: result.itemId as string }] : [])], // prettier-ignore
		};
	});
	if (p.scope === 'following' && r.result.id !== cur.id)
		splitSeries(u.id, cur.id, r.result.id, Date.now(), 'planner_block');
	recalcOwner(u.id);
	const { occDate } = splitOccId(id);
	const day = p.startAt ? utcToLocal(p.startAt, u.timezone).date : occDate;
	// nothing was written where the server's row was newer: nothing to follow
	const queued = stale ? undefined : queuedInfo(id, cur, blocks.mustOwn(u.id, cur.id), r.result, day);
	return json({ block: blocks.toDTO(r.result, blocks.itemTypeOf(r.result)), undo: r.undo, queued });
});

export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const cur = blocks.mustOwn(u.id, id);
	const raw = e.url.searchParams.get('scope');
	const scope = raw === 'this' || raw === 'following' || raw === 'all' ? raw : undefined;
	const keep = e.url.searchParams.get('keep') === 'item';
	const targets = [...familyTargets(cur.itemId), { t: 'blocks' as const, id: cur.id }];
	const r = undoable(u.id, `Delete "${cur.label}"`, targets, () => ({ result: blocks.softDelete(u.id, id, scope, keep) })); // prettier-ignore
	recalcOwner(u.id);
	return json({ ok: true, ...r.result, undo: r.undo });
});
