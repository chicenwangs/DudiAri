// POST: the record's page (made on first open, same page every time after). Making it needs edit access.
import { json } from '@sveltejs/kit';
import { api, me } from '$lib/server/http';
import * as dbs from '$lib/server/repo/databases';
import * as pages from '$lib/server/repo/pages';
import { undoable } from '$lib/server/undo';
import { needRecord } from '$lib/server/repo/shares';

export const POST = api((e) => {
	const uid = me(e).id;
	const id = e.params.id ?? '';
	const owner = needRecord(uid, id);
	const { result, undo } = undoable(uid, 'New row page', [{ t: 'database_records', id, cols: ['page_id'] }], () => {
		let made = false;
		const pageId = dbs.recordPage(owner, id, () => {
			needRecord(uid, id, 'edit');
			made = true;
		});
		return { result: pageId, created: made ? pages.createdTargets(pageId) : [] };
	}, { skipNoop: true }); // prettier-ignore
	return json({ pageId: result, undo });
});
