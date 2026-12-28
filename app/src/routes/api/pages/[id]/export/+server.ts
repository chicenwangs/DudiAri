// Card 28 (D-V4-44, DESIGN §2.6 line 100): page -> Markdown download. The whole file is built before the response,
// so a failure is a JSON error and never a partial file. Nothing is written.
import { api, me } from '$lib/server/http';
import { need } from '$lib/server/repo/shares';
import { exportPage, exportSubtree } from '$lib/server/markdown-export';

export const GET = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const owner = need('page', u.id, id);
	const file =
		e.url.searchParams.get('tree') === '1' ? exportSubtree(owner, id, u.id) : exportPage(owner, id, u.id);
	// the title ride both ways: an ASCII fallback and the RFC 5987 form (emoji titles survive)
	const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	return new Response(file.body, {
		headers: {
			'content-type': 'text/markdown; charset=utf-8',
			'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff',
			...(file.hasColumns ? { 'x-export-columns': '1' } : {}),
		},
	});
});
