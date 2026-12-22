// PATCH {name} · DELETE (notes keep everything else)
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
		`Rename label "${name}"`,
		[{ t: 'keep_labels', id, cols: ['name'] }],
		() => ({
			result: keep.renameLabel(u.id, id, name),
		}),
	);
	return json({ ok: true, undo });
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const targets = [{ t: 'keep_labels' as const, id }, ...keep.labelLinks(id)];
	const { undo } = undoable(u.id, 'Delete label', targets, () => ({ result: keep.deleteLabel(u.id, id) }));
	return json({ ok: true, undo });
});
