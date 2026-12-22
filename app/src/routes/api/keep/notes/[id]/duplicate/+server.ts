import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const POST = api((e) => {
	const u = me(e);
	const r = undoable(u.id, 'Copy note', [], () => {
		const note = keep.duplicate(u.id, e.params.id ?? '');
		return { result: note, created: keep.noteRows(note.id) };
	});
	return json({ note: r.result, undo: r.undo }, { status: 201 });
});
