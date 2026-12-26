// POST raw file body, ?name=<file name>, Content-Type required (SvelteKit drops bodies without one, ADR-005).
// GET = limits for the UI (check size + type before sending: an early refusal can look like a dropped connection).
import { json } from '@sveltejs/kit';
import { api, bad, me } from '$lib/server/http';
import { ALLOWED_EXT, INLINE_EXT, save } from '$lib/server/attachments';
import { env } from '$lib/server/env';

export const GET = api(() =>
	json({ maxBytes: env().MAX_UPLOAD_BYTES, types: ALLOWED_EXT, inlineTypes: INLINE_EXT }),
);

export const POST = api(async (e) => {
	const u = me(e);
	const len = e.request.headers.get('content-length');
	let declared: number | null = null;
	if (len !== null) {
		if (!/^\d+$/.test(len)) bad('Invalid Content-Length');
		const n = Number(len);
		if (!Number.isSafeInteger(n)) bad('Invalid Content-Length');
		declared = n;
	}
	const att = await save(u.id, e.request.body, e.url.searchParams.get('name') ?? '', declared);
	return json({ attachment: att }, { status: 201 });
});
