import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const GET = api((e) => json({ labels: keep.labels(me(e).id) }));
export const POST = api(async (e) => {
	const u = me(e);
	const { name } = await body(e, keep.nameSchema);
	const r = undoable(u.id, `Add label "${name}"`, [], () => {
		const label = keep.createLabel(u.id, name);
		return { result: label, created: [{ t: 'keep_labels', id: label.id }] };
	});
	return json({ label: r.result, undo: r.undo }, { status: 201 });
});
