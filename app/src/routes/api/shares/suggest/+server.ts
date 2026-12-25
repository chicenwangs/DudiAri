// GET /api/shares/suggest?q=...&kind=page|note&id=... — authenticated username suggestions for ShareDialog.
// Returns only { username, name } for active non-self accounts (never disabled users, ids, emails, or secrets).
import { json } from '@sveltejs/kit';
import { api, me, notFound } from '$lib/server/http';
import * as shares from '$lib/server/repo/shares';

export const GET = api((e) => {
	const u = me(e);
	const q = e.url.searchParams.get('q') ?? '';
	const kind = e.url.searchParams.get('kind');
	const id = e.url.searchParams.get('id');
	let target: { kind: shares.Kind; id: string } | undefined;
	if (kind || id) {
		if ((kind !== 'page' && kind !== 'note') || !id) return notFound();
		target = { kind, id };
	}
	return json({ users: shares.suggestUsers(u.id, q, target) });
});
