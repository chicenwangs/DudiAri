import type { PageServerLoad } from './$types';
import * as pages from '$lib/server/repo/pages';
import * as dbs from '$lib/server/repo/databases';
import * as reminders from '$lib/server/reminders';
import { ApiFail } from '$lib/server/http';
import { accessOf, need } from '$lib/server/repo/shares';
import { error } from '@sveltejs/kit';

export const load: PageServerLoad = ({ locals, params }) => {
	try {
		const uid = (locals.user as App.SafeUser).id;
		const owner = need('page', uid, params.id); // mine, or shared with me
		const rec = dbs.recordOfPage(owner, params.id);
		const page = pages.get(owner, params.id, true, uid);
		// a record's page shows its values above the editor (PG-RECORDS: same identity, not a copy)
		let record = null;
		if (rec) {
			const wide = !!accessOf('page', uid, rec.dbPageId);
			const where: Partial<typeof rec> & { recordId: string } = wide ? rec : { recordId: rec.recordId };
			const fields = wide
				? dbs.getRecord(owner, rec.recordId)
				: dbs.recordAlone(owner, rec.recordId, page.access !== 'view');
			record = { ...where, ...fields };
		}
		return {
			page,
			// card 30: the to-do chip paints with the page load (owner only; reminders are owner-only)
			todoReminders: page.access === 'owner' ? reminders.pageTodoReminders(owner, params.id) : {},
			// card 28 (D-V4-44): does this page have descendants the viewer can open? drives the subtree export row
			exportChildren: pages.exportDescendants(owner, params.id, uid).length,
			// card 20: the panel paints with the page, viewer-filtered (no client fetch)
			backlinks: pages.backlinks(owner, params.id, uid),
			record,
		};
	} catch (e) {
		if (e instanceof ApiFail && e.status === 404)
			error(404, { code: 'not_found', message: 'Page not found' });
		throw e;
	}
};
