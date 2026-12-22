import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as rem from '$lib/server/reminders';

export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const { undo } = undoable(u.id, 'Remove reminder', [{ t: 'reminders', id }], () => ({
		result: rem.remove(u.id, id),
	}));
	return json({ ok: true, undo });
});

export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, rem.actSchema);
	const { reminder, undo } = rem.actWithUndo(u.id, e.params.id ?? '', p.action);
	return json({ ok: true, reminder, ...(undo ? { undo } : {}) });
});
