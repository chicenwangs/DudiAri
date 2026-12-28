import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { ApiFail } from '$lib/server/http';
import { loadPrintablePages, parsePrintOptions, printPageCss } from '$lib/server/page-print';
import { need } from '$lib/server/repo/shares';

export const load: PageServerLoad = ({ locals, params, url }) => {
	const user = locals.user as App.SafeUser | null;
	if (!user) error(403, { code: 'forbidden', message: 'Sign in required' });
	try {
		const owner = need('page', user.id, params.id);
		const opts = parsePrintOptions(url.searchParams);
		const loaded = loadPrintablePages(owner, params.id, user.id, opts);
		return {
			pageId: params.id,
			opts,
			pageCss: printPageCss(opts.paper),
			pages: loaded.pages,
			dbs: loaded.dbs,
		};
	} catch (e) {
		if (e instanceof ApiFail && (e.status === 404 || e.status === 403)) {
			error(e.status, {
				code: e.status === 404 ? 'not_found' : 'forbidden',
				message: e.status === 404 ? 'Page not found' : 'Not allowed',
			});
		}
		throw e;
	}
};
