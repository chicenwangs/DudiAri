import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const GET = api((e) => json({ binders: keep.binders(me(e).id) }));
export const POST = api(async (e) => {
	const u = me(e);
	const { name } = await body(e, keep.nameSchema);
	const r = undoable(u.id, `Add binder "${name}"`, [], () => {
		const binder = keep.createBinder(u.id, name);
		return { result: binder, created: [{ t: 'keep_binders', id: binder.id }] };
	});
	return json({ binder: r.result, undo: r.undo }, { status: 201 });
});
