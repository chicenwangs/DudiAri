import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as itemTypes from '$lib/server/repo/itemtypes';

export const POST = api(async (e) => {
	const u = me(e);
	const { ids } = await body(e, z.object({ ids: z.array(z.string().max(40)).max(20) }).strict());
	const targets = itemTypes.list(u.id).map((t) => ({ t: 'item_types' as const, id: t.id, cols: ['position'] })); // prettier-ignore
	const { undo } = undoable(u.id, 'Reorder types', targets, () => ({ result: itemTypes.reorder(u.id, ids) }));
	return json({ ok: true, undo });
});
