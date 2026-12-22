// Card 22 (D-V4-34): make a page from one of my templates - "Untitled <template name>", database schema only.
import * as pages from '$lib/server/repo/pages';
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
	const make = () => createFromTemplate(u.id, id, p.parentId);
	// a template with a database: its undo waits for the database work (PR 880)
	if (pages.hasDatabase(id)) return json({ page: make() }, { status: 201 });
	const r = undoable(u.id, 'New page from template', [], () => {
		const page = make();
		return { result: page, created: pages.createdTargets(page.id) };
	});
	return json({ page: r.result, undo: r.undo }, { status: 201 });
});
