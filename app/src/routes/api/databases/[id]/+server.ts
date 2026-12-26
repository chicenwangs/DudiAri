// GET ?view=&offset=&limit= database with one view applied · PATCH {title}
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, bad, body, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import { needDb } from '$lib/server/repo/shares';
import { undoable } from '$lib/server/undo';

function parseIntParam(raw: string | null, name: string, min: number): number | undefined {
	if (raw === null || raw === '') return undefined;
	if (!/^\d+$/.test(raw)) bad(`${name} must be an integer >= ${min}`);
	const n = Number(raw);
	if (!Number.isSafeInteger(n) || n < min) bad(`${name} must be an integer >= ${min}`);
	return n;
}

export const GET = api((e) => {
	const q = e.url.searchParams;
	return json({
		database: dbs.get(needDb(me(e).id, e.params.id ?? ''), e.params.id ?? '', {
			viewId: q.get('view') ?? undefined,
			offset: parseIntParam(q.get('offset'), 'offset', 0) ?? 0,
			limit: parseIntParam(q.get('limit'), 'limit', 1),
		}),
	});
});
export const PATCH = api(async (e) => {
	const u = me(e);
	const p = await body(e, z.object({ title: z.string().max(300) }).strict());
	const id = e.params.id ?? '';
	const { undo } = undoable(u.id, 'Rename database', [{ t: 'page_databases', id, cols: ['title'] }], () => ({ result: dbs.rename(u.id, id, p.title) }), { skipNoop: true }); // prettier-ignore
	return json({ ok: true, undo });
});
