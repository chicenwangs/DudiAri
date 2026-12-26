// "Show on" (4.2 item sheet): Calendar, Planner or Both, in one change with one Undo.
import { json } from '@sveltejs/kit';
import { api, body, me, notFound } from '$lib/server/http';
import * as items from '$lib/server/repo/items';
import { show, showSchema, showTargets } from '$lib/server/repo/show';
import { undoable } from '$lib/server/undo';
import { splitOccId } from '$lib/rrule';

const NAME = { calendar: 'Calendar', planner: 'Planner', both: 'Calendar and Planner' };

export const POST = api(async (e) => {
	const u = me(e);
	const raw = e.params.id ?? '';
	const input = await body(e, showSchema);
	const cur = items.mustOwn(u.id, raw);
	// one date of a series stands for the whole series, but it has to be one of its dates
	const { occDate } = splitOccId(raw);
	if (occDate && (!cur.rrule || !items.isOccurrence(cur, occDate))) notFound();
	const r = undoable(
		u.id,
		`Show "${cur.title}" on ${NAME[input.on]}`,
		showTargets(u.id, cur.id),
		() => {
			const { created, reminders } = show(u, cur.id, input);
			return { result: reminders, created: created.map((id) => ({ t: 'blocks' as const, id })) };
		},
		{ skipNoop: true },
	);
	return json({ item: items.one(u.id, items.mustOwn(u.id, cur.id)), reminders: r.result, undo: r.undo });
});
