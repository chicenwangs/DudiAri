// in-app channel: reminders sent since I last looked (each shown once)
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import { inbox } from '$lib/server/reminders';

export const GET = api((e) => {
	// another site can link here: only the app's own request marks it seen (old browsers send no header)
	const site = e.request.headers.get('sec-fetch-site');
	const own = !site || (site === 'same-origin' && e.request.headers.get('sec-fetch-mode') !== 'navigate');
	return json({ reminders: inbox(me(e).id, own) });
});
