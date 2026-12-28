// POST /api/keep/notes/[id]/plan — move a Keep note to a Calendar/Planner Item (atomic + Undo).
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import { planNote, planSchema } from '$lib/server/repo/keep-move';

export const POST = api(async (e) => {
	const u = me(e);
	const input = await body(e, planSchema);
	const r = planNote(u, e.params.id ?? '', input);
	return json(
		{
			item: r.item,
			...(r.block ? { block: r.block } : {}),
			...(r.reminderSkipped ? { reminderSkipped: true } : {}),
			reminderOff: r.reminderOff,
			undo: r.undo,
		},
		{ status: 201 },
	);
});
