import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import * as pages from '$lib/server/repo/pages';

export const POST = api((e) => {
	const u = me(e);
	const batch = e.params.batch ?? '';
	const r = undoable(u.id, 'Restore page', pages.trashedTargets(u.id, batch), () => ({
		result: pages.restoreTrashed(u.id, batch),
	}));
	return json({ restored: r.result, undo: r.undo });
});
