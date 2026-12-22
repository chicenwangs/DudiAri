// GET ?scope=active|archive|trash&q=&label=<id>(repeat)&binder=<id> · POST new note (empty = 400)
import { noteSave, undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const GET = api((e) => {
	const q = e.url.searchParams;
	const scope = q.get('scope');
	return json({
		notes: keep.list(me(e).id, {
			scope: scope === 'archive' || scope === 'trash' ? scope : 'active',
			q: q.get('q')?.slice(0, 200) ?? undefined,
			labels: q.getAll('label').slice(0, 10),
			binder: q.get('binder') ?? undefined,
		}),
	});
});
export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, keep.noteSchema);
	// a repeated create (lost reply, queue replay) is a save of that note, not a new one
	if (p.id && keep.exists(u.id, p.id)) {
		const again = noteSave(u.id, p.id, () => keep.create(u.id, p));
		return json({ note: again.result, undo: again.undo }, { status: 201 });
	}
	const r = undoable(u.id, 'Add note', [], () => {
		const note = keep.create(u.id, p);
		return { result: note, created: keep.noteRows(note.id) };
	});
	return json({ note: r.result, undo: r.undo }, { status: 201 });
});
