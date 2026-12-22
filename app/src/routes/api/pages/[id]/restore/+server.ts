// restore from Archive (with the subpages archived alongside)
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import * as pages from '$lib/server/repo/pages';

export const POST = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const targets = pages.archivedTargets(u.id, id);
	if (!targets.length) return json({ restored: 0 }); // not archived: nothing happens, nothing to undo
	const title = pages.get(u.id, id, false).title || 'Untitled';
	const r = undoable(u.id, `Restore "${title}"`, targets, () => ({
		result: pages.restoreArchived(u.id, id),
	}));
	return json({ restored: r.result, undo: r.undo });
});
