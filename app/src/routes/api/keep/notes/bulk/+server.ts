// Select mode: several notes archived or trashed (or back) in one request = one undo entry, all or nothing.
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, ApiFail, body, me } from '$lib/server/http';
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
	const notes = [...new Set(sent)].map((id) => (keep.exists(u.id, id) ? keep.get(u.id, id) : null));
	// #685: deleted for good, or (archiving) moved to Trash meanwhile; someone else's id reads the same
	const gone = notes.filter((n) => !n || (flag.trashed === undefined && n.trashed)).length;
	if (gone)
		throw new ApiFail(
			404,
			'gone',
			`Nothing changed: ${gone} selected note${gone === 1 ? ' is' : 's are'} no longer here.`,
		);
	// only the notes that really change are counted and journalled
	const ids = (notes as keep.NoteDTO[])
		.filter((n) => (flag.trashed === undefined ? n.archived !== flag.archived : n.trashed !== flag.trashed))
		.map((n) => n.id);
	if (!ids.length) return json({ count: 0 });
	const verb =
		flag.trashed === true ? 'Delete' : flag.archived === true ? 'Archive' : flag.archived === false ? 'Unarchive' : 'Restore'; // prettier-ignore
	const { undo } = undoable(
		u.id,
		`${verb} ${ids.length} note${ids.length === 1 ? '' : 's'}`,
		ids.map((id) => ({ t: 'keep_notes' as const, id })),
		() => ({ result: ids.forEach((id) => keep.update(u.id, id, flag)) }),
	);
	recalcOwner(u.id);
	return json({ count: ids.length, undo });
});
