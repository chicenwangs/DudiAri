import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { undoable } from '$lib/server/undo';

export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, dbs.propCreateSchema);
	const r = undoable(u.id, 'Add column', [], () => {
		const prop = dbs.addProp(u.id, e.params.id ?? '', p);
		return { result: prop, created: [{ t: 'database_properties', id: prop.id }] };
	});
	return json({ prop: r.result, undo: r.undo }, { status: 201 });
});
