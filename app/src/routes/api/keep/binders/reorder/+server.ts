import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const POST = api(async (e) => {
	const u = me(e);
	const { ids } = await body(e, z.object({ ids: z.array(z.string().max(40)).max(200) }).strict());
	const { undo } = undoable(u.id, 'Reorder binders', keep.binderOrder(u.id), () => ({
		result: keep.reorderBinders(u.id, ids),
	}));
	return json({ ok: true, undo });
});
