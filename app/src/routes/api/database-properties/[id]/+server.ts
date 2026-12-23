// PATCH rename/type/options/position (409 values_lost until confirm: true, D-19) · DELETE ?confirm=1
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { undoable } from '$lib/server/undo';

export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const p = await body(e, dbs.propPatchSchema);
	const r = undoable(u.id, 'Edit column', [{ t: 'database_properties', id }], () => ({ result: dbs.patchProp(u.id, id, p) }), { skipNoop: true }); // prettier-ignore
	return json({ prop: r.result, undo: r.undo });
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const confirm = e.url.searchParams.get('confirm') === '1';
	const { undo } = undoable(u.id, 'Delete column', dbs.propTargets(u.id, id), () => ({
		result: dbs.deleteProp(u.id, id, confirm),
	}));
	return json({ ok: true, undo });
});
