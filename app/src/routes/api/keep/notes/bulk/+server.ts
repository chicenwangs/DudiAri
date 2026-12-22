// Select mode: several notes archived or trashed (or back) in one request = one undo entry, all or nothing.
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';
import { recalcOwner } from '$lib/server/reminders';
import { undoable } from '$lib/server/undo';

const schema = z
	.object({
		// 1000 = the whole list (keep.list), so one selection is always one entry
		ids: z.array(z.string().max(40)).min(1).max(1000),
		archived: z.boolean().optional(),
		trashed: z.boolean().optional(),
	})
	.strict()
	.refine((p) => (p.archived === undefined) !== (p.trashed === undefined), 'give archived or trashed');

export const POST = api(async (e) => {
	const u = me(e);
	const { ids: sent, ...flag } = await body(e, schema);
	const ids = [...new Set(sent)];
	const verb =
		flag.trashed === true ? 'Delete' : flag.archived === true ? 'Archive' : flag.archived === false ? 'Unarchive' : 'Restore'; // prettier-ignore
	const { undo } = undoable(
		u.id,
		`${verb} ${ids.length} note${ids.length === 1 ? '' : 's'}`,
		ids.map((id) => ({ t: 'keep_notes' as const, id })),
		// update() answers 404 for an id that is not mine, which rolls the whole request back
		() => ({ result: ids.forEach((id) => keep.update(u.id, id, flag)) }),
	);
	recalcOwner(u.id);
	return json({ count: ids.length, undo });
});
