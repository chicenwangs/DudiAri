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
	const trashed = uid === owner ? dbs.trashedPageTargets(owner, id) : [];
	const label = trashed.length ? 'Restore row page' : 'New row page';
	const { result, undo } = undoable(uid, label, [{ t: 'database_records', id, cols: ['page_id'] }, ...trashed], () => {
		let made = false;
		const pageId = dbs.recordPage(owner, id, () => {
			needRecord(uid, id, 'edit');
			made = !trashed.length;
		}, uid);
		return { result: pageId, created: made ? pages.createdTargets(pageId) : [] };
	}, { skipNoop: true }); // prettier-ignore
	return json({ pageId: result, undo });
});
