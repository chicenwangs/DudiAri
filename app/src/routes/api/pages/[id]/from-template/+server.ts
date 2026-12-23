// Card 22 (D-V4-34): make a page from one of my templates - "Untitled <template name>", database schema only.
import * as pages from '$lib/server/repo/pages';
import { databasesOn } from '$lib/server/repo/databases';
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import { createFromTemplate } from '$lib/server/repo/duplicate';

const fromTemplateSchema = z.object({ parentId: z.string().max(40).nullable().default(null) }).strict();

export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, fromTemplateSchema);
	const id = e.params.id ?? '';
	const r = undoable(u.id, 'New page from template', [], () => {
		const page = createFromTemplate(u.id, id, p.parentId);
		return { result: page, created: [...pages.createdTargets(page.id), ...databasesOn(page.id)] };
	});
	return json({ page: r.result, undo: r.undo }, { status: 201 });
});
