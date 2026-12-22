// {before: noteId | null, binder?: binderId}: place just above `before` (null = bottom), in a binder if given
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';

export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(
		e,
		z.object({ before: z.string().max(40).nullable(), binder: z.string().max(40).optional() }).strict(),
	);
	const id = e.params.id ?? '';
	const cols = ['position'];
	const target = p.binder
		? { t: 'keep_note_binders' as const, id: `${id}:${p.binder}`, cols }
		: { t: 'keep_notes' as const, id, cols };
	const { undo } = undoable(u.id, 'Move note', [target], () => ({
		result: keep.move(u.id, id, p.before, p.binder),
	}));
	return json({ ok: true, undo });
});
