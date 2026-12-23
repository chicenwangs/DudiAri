import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import { getCalendar } from '$lib/server/calendar';
import { withDetails } from '$lib/server/repo/blocks';

export const GET = api((e) => {
	const u = me(e);
	const cal = getCalendar(u, e.url.searchParams.get('from') ?? '', e.url.searchParams.get('to') ?? '');
	return json({ ...cal, blocks: withDetails(u.id, cal.blocks) });
});
