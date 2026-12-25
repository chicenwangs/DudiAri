// PATCH {name} · DELETE (notes stay)
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const { name } = await body(e, keep.nameSchema);
	const { undo } = undoable(
		u.id,
		`Rename binder "${name}"`,
		[{ t: 'keep_binders', id, cols: ['name'] }],
		() => ({
			result: keep.renameBinder(u.id, id, name),
		}),
	);
	return json({ ok: true, undo });
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const targets = [{ t: 'keep_binders' as const, id }, ...keep.binderLinks(id)];
	const { undo } = undoable(u.id, 'Delete binder', targets, () => ({ result: keep.deleteBinder(u.id, id) }));
	return json({ ok: true, undo });
});
