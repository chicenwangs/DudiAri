// POST /api/keep/notes/[id]/page — move a Keep note to a top-level Page (atomic + Undo).
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import { makePage } from '$lib/server/repo/keep-move';

export const POST = api((e) => {
	const u = me(e);
	const r = makePage(u, e.params.id ?? '');
	return json({ page: r.page, undo: r.undo }, { status: 201 });
});
