// Select mode: several notes archived or trashed (or back) in one request = one undo entry, all or nothing (#685).
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';
import { recalcOwner } from '$lib/server/reminders';
import { undoable } from '$lib/server/undo';

export const POST = api(async (e) => {
	const u = me(e);
	const { ids: sent, ...flag } = await body(e, keep.bulkSchema);
	const unique = [...new Set(sent)];
	try {
		// Validate every id before journaling; only notes that really change are counted and journalled.
		const ids = keep.bulkEligible(u.id, unique, flag);
		if (!ids.length) return json({ count: 0 });
		const verb =
			flag.trashed === true ? 'Delete' : flag.archived === true ? 'Archive' : flag.archived === false ? 'Unarchive' : 'Restore'; // prettier-ignore
		const { undo } = undoable(
			u.id,
			`${verb} ${ids.length} note${ids.length === 1 ? '' : 's'}`,
			ids.map((id) => ({ t: 'keep_notes' as const, id })),
			() => ({ result: keep.bulkUpdate(u.id, ids, flag) }),
		);
		recalcOwner(u.id);
		return json({ count: ids.length, undo });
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
