// GET tree (live, not archived) · POST {parentId?, title?} new page
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as pages from '$lib/server/repo/pages';

export const GET = api((e) => json({ tree: pages.tree(me(e).id) }));
export const POST = api(async (e) => {
	const u = me(e);
	const input = await body(e, pages.createSchema);
	const r = undoable(u.id, 'New page', [], () => {
		const page = pages.create(u.id, input);
		return { result: page, created: pages.createdTargets(page.id) };
	});
	return json({ page: r.result, undo: r.undo }, { status: 201 });
});
