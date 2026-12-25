// POST { ids, archived?, trashed? } -> atomic all-or-nothing bulk Keep update (#685) with one Undo entry.
import { json } from '@sveltejs/kit';
import { api, bad, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';
import { recalcOwner } from '$lib/server/reminders';
import { undoable } from '$lib/server/undo';

export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, keep.bulkSchema);
	const ids = [...new Set(p.ids)];
	const patch = {
		...(p.archived !== undefined ? { archived: p.archived } : {}),
		...(p.trashed !== undefined ? { trashed: p.trashed } : {}),
	};
	if (patch.archived === undefined && patch.trashed === undefined)
		bad('Choose Archive, Unarchive, Delete or Restore.');
	const label =
		patch.trashed === true
			? 'Delete notes'
			: patch.trashed === false
				? 'Restore notes'
				: patch.archived
					? 'Archive notes'
					: 'Unarchive notes';
	try {
		const r = undoable(
			u.id,
			label,
			ids.map((id) => ({ t: 'keep_notes', id })),
			() => ({ result: keep.bulkUpdate(u.id, ids, patch) }),
		);
		recalcOwner(u.id);
		return json({ notes: r.result, undo: r.undo });
	} catch (err) {
		if (err instanceof keep.BulkFail) {
			return json(
				{ error: { code: err.code, message: err.message, failedIds: err.failedIds } },
				{ status: err.status },
			);
		}
		throw err;
	}
});
