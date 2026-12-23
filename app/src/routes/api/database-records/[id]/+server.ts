// GET one record + props · PATCH {values} (each checked for its type) · DELETE (its page goes to Trash)
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { needCells, needRecord } from '$lib/server/repo/shares';
import { retireCreated, undoable } from '$lib/server/undo';

const schema = z
	.object({
		values: z.record(z.string().max(40), z.unknown()),
		revision: z.number().int().optional(),
		/** the title this writer saw: lets a rename through when only other cells changed since */
		titleWas: z.string().nullable().optional(),
	})
	.strict();
export const GET = api((e) =>
	json(dbs.getRecord(needRecord(me(e).id, e.params.id ?? ''), e.params.id ?? '')),
);
export const PATCH = api(async (e) => {
	const u = me(e);
	const b = await body(e, schema);
	const owner = needCells(u.id, e.params.id ?? '');
	const id = e.params.id ?? '';
	const cells = Object.keys(b.values);
	const { result, undo } = undoable(u.id, 'Edit row', dbs.valueTargets(owner, id, cells), () => ({ result: dbs.setValues(owner, id, b.values, b.revision, b.titleWas) }), { skipNoop: true }); // prettier-ignore
	const revision = dbs.getRecord(owner, id).row.revision;
	return json({ values: result, revision, undo });
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const owner = needRecord(u.id, id, 'edit');
	if (e.url.searchParams.get('noUndo') === '1') {
		dbs.deleteRecord(owner, id);
		retireCreated(u.id, 'database_records', id);
		return json({ ok: true });
	}
	const { undo } = undoable(u.id, 'Delete row', dbs.deleteTargets(owner, id), () => ({
		result: dbs.deleteRecord(owner, id),
	}));
	return json({ ok: true, undo });
});
