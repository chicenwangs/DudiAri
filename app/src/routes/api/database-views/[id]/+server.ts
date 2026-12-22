import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { undoable } from '$lib/server/undo';

export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const p = await body(e, dbs.viewPatchSchema);
	const { undo } = undoable(u.id, 'Edit view', [{ t: 'database_views', id }], () => ({ result: dbs.patchView(u.id, id, p) }), { skipNoop: true }); // prettier-ignore
	return json({ ok: true, undo });
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const { undo } = undoable(u.id, 'Delete view', [{ t: 'database_views', id }], () => ({
		result: dbs.deleteView(u.id, id),
	}));
	return json({ ok: true, undo });
});
