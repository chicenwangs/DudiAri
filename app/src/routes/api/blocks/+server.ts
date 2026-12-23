import { json } from '@sveltejs/kit';
import { api, body, me } from '$lib/server/http';
import * as blocks from '$lib/server/repo/blocks';
import { familyTargets } from '$lib/server/repo/items';
import { undoable } from '$lib/server/undo';

export const POST = api(async (e) => {
	const u = me(e);
	const input = await body(e, blocks.blockCreateSchema);
	const r = undoable(u.id, 'Add block', familyTargets(input.itemId ?? null), () => {
		const b = blocks.create(u.id, input);
		// a block without an item made its own: one Undo takes both
		const own = input.itemId ? [] : [{ t: 'items' as const, id: b.itemId as string }];
		return { result: b, created: [{ t: 'blocks', id: b.id }, ...own] };
	});
	return json({ block: blocks.toDTO(r.result, blocks.itemTypeOf(r.result)), undo: r.undo }, { status: 201 });
});
