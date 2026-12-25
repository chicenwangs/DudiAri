// POST {pageId?, title?}: new database as a block on a page I own, or on a new page of its own
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import * as pages from '$lib/server/repo/pages';
import { undoable } from '$lib/server/undo';

const schema = z
	.object({ pageId: z.string().max(40).nullable().default(null), title: z.string().max(300).default('') })
	.strict();
export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, schema);
	const r = undoable(u.id, 'New database', [], () => {
		const database = dbs.create(u.id, p);
		const page = p.pageId ? [] : pages.createdTargets(database.pageId);
		return { result: database, created: [...page, ...dbs.createdTargets(database.id)] };
	});
	return json({ database: r.result, undo: r.undo }, { status: 201 });
});
