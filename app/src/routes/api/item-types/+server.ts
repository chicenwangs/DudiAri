// GET my types (+ usage) · POST new type (FEATURES §3b)
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as itemTypes from '$lib/server/repo/itemtypes';

export const GET = api((e) => json({ types: itemTypes.listWithUse(me(e).id) }));
export const POST = api(async (e) => {
	const u = me(e);
	const input = await body(e, itemTypes.createSchema);
	const r = undoable(u.id, `Add type "${input.name}"`, [], () => {
		const type = itemTypes.create(u.id, input);
		return { result: type, created: [{ t: 'item_types', id: type.id }] };
	});
	return json({ type: r.result, undo: r.undo }, { status: 201 });
});
