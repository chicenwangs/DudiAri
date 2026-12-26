// Card 27 (D-V4-43, DESIGN §2.11): Markdown import — POST a .md file with mode=preview|import (the browser posts
// it again on Import, card 11 precedent) and DELETE {ids} for the toast Undo (every created page, one batch).
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { ApiFail, api, body, me } from '$lib/server/http';
import { lookupIdempotency } from '$lib/server/idempotency';
import { importMarkdown, MAX_BYTES, previewMarkdown } from '$lib/server/markdown-import';
import * as pages from '$lib/server/repo/pages';

const undoSchema = z.object({ ids: z.array(z.string().max(40)).min(1).max(500) }).strict();

/** Verify whether a POST /api/pages/import with X-Idempotency-Key already committed after a lost reply. */
export const GET = api(async (e) => {
	const u = me(e);
	const key = e.url.searchParams.get('key');
	const hit = await lookupIdempotency(u.id, 'POST', '/api/pages/import', key);
	const result = hit ? (JSON.parse(hit.body) as Record<string, unknown>) : null;
	return json({ result }, { headers: { 'cache-control': 'no-store' } });
});

export const POST = api(async (e) => {
	const u = me(e);
	try {
		const fd = await e.request.formData().catch(() => null);
		if (!fd) throw new ApiFail(400, 'bad_request', 'Body must be form data');
		const f = fd.get('file');
		if (!(f instanceof File) || !f.name)
			throw new ApiFail(400, 'bad_request', 'Choose a Markdown file first.');
		// the client refuses over 1 MB before upload; the server re-checks the posted file itself
		if (f.size > MAX_BYTES) throw new ApiFail(400, 'too_large', 'The file is over 1 MB.');
		const rawParent = fd.get('parentId');
		if (rawParent !== null && typeof rawParent !== 'string')
			throw new ApiFail(400, 'bad_request', 'Invalid parent page.');
		const parentId = rawParent?.trim() || null;
		const rawMode = fd.get('mode');
		if (rawMode !== null && rawMode !== '' && rawMode !== 'preview' && rawMode !== 'import')
			throw new ApiFail(400, 'bad_request', 'Invalid import mode.');
		const text = await f.text().catch(() => {
			throw new ApiFail(400, 'bad_request', 'Could not read that file.');
		});
		if (rawMode === 'import') return json(importMarkdown(u.id, f.name, text, parentId));
		return json({ preview: previewMarkdown(u.id, f.name, text) });
	} catch (err) {
		if (err instanceof ApiFail) throw err;
		if (
			err &&
			typeof err === 'object' &&
			'code' in err &&
			typeof (err as { code?: unknown }).code === 'string' &&
			(err as { code: string }).code.startsWith('SQLITE_')
		)
			throw err;
		console.error('[markdown-import]', err instanceof Error ? err.message : String(err));
		throw new ApiFail(400, 'import_failed', 'Import failed. Details are in the server log.');
	}
});

export const DELETE = api(async (e) => {
	const u = me(e);
	const b = await body(e, undoSchema);
	return json(pages.trash(u.id, b.ids));
});
