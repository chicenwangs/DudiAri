import type { PageServerLoad } from './$types';
import * as pagesRepo from '$lib/server/repo/pages';

export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user as App.SafeUser;
	return { pageCount: pagesRepo.countLive(me.id) };
};
