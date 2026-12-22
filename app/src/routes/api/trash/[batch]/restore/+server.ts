import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, me, notFound } from '$lib/server/http';
import * as items from '$lib/server/repo/items';
import { recalcOwner } from '$lib/server/reminders';

export const POST = api((e) => {
	const u = me(e);
	const batch = e.params.batch ?? '';
	const targets = items.restoreTargets(u.id, batch);
	if (!targets.length) notFound();
	const r = undoable(u.id, 'Restore from Trash', targets, () => ({ result: items.restore(u.id, batch) }));
	recalcOwner(u.id);
	return json({ restored: r.result, undo: r.undo });
});
