import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { needDb } from '$lib/server/repo/shares';
import { undoable } from '$lib/server/undo';

const schema = z.object({ values: z.record(z.string().max(40), z.unknown()).default({}) }).strict();
export const POST = api(async (e) => {
	const u = me(e);
	const owner = needDb(u.id, e.params.id ?? '', 'edit');
	const { values } = await body(e, schema);
	const r = undoable(u.id, 'Add row', [], () => {
		const row = dbs.addRecord(owner, e.params.id ?? '', values);
		const cells = Object.keys(row.values).map((p) => ({
			t: 'database_values' as const,
			id: `${row.id}:${p}`,
		}));
		return { result: row, created: [{ t: 'database_records', id: row.id }, ...cells] };
	});
	return json({ row: r.result, undo: r.undo }, { status: 201 });
});
