// GET page + doc · PATCH {title?, icon?, doc?, revision} · DELETE = Trash (page + subpages, 30 d, restorable)
import { retireCreated } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, ApiFail, body, me } from '$lib/server/http';
import * as pages from '$lib/server/repo/pages';
import { checkTitleSeen, syncTitleFromPage, titleTargets } from '$lib/server/repo/databases';
import { need } from '$lib/server/repo/shares';
import { undoable } from '$lib/server/undo';
import type { PageDTO, UndoRef } from '$lib/types';

export const GET = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const owner = need('page', u.id, id);
	return json({ page: pages.get(owner, id, true, u.id) });
});
export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const owner = need('page', u.id, id, 'edit');
	const p = await body(e, pages.patchSchema);
	// every writer says what it was based on, or it could overwrite a newer page
	if (p.revision === undefined)
		throw new ApiFail(400, 'revision_required', 'This page is out of date. Reload it, then try again.');
	if (p.doc && !p.columns && pages.hasColumns(id))
		throw new ApiFail(
			409,
			'conflict',
			'This page uses columns. Reload the app to edit it: copy what you typed first.',
		);
	if (p.title !== undefined && p.titleWas !== undefined && checkTitleSeen(id, p.titleWas, p.title)) {
		// the title matched, so a rename alone is not held to what happened to the text
		if (p.doc === undefined && p.icon === undefined && p.coverAttachmentId === undefined)
			p.revision = pages.get(owner, id, false).revision;
	}
	let page: PageDTO;
	let undo: UndoRef | undefined;
	let todoCancelled: string[] | undefined;
	let todoReminders: ReturnType<typeof pages.updateWithTodoReminders>['todoReminders'];
	if (p.coverAttachmentId !== undefined) {
		// card 31 (D-V4-22 special case): the cover + its page_cover ref are one journal entry; revision is kept
		const cover = p.coverAttachmentId;
		const r = pages.setCover(owner, id, { ...p, coverAttachmentId: cover }, u.id);
		page = r.page;
		undo = r.undo;
	} else if (p.title !== undefined && p.doc === undefined && p.icon === undefined) {
		// #575: a finished page rename is one undo entry over the pages row (coalesced per edit session)
		const oldTitle = pages.get(owner, id, false).title || 'Untitled';
		if (oldTitle !== (p.title || 'Untitled')) {
			const r = undoable(
				u.id,
				`Rename "${oldTitle}"`,
				[{ t: 'pages', id, cols: ['title'] }, ...titleTargets(u.id, id)],
				() => {
					const result = pages.update(owner, id, p, u.id);
					syncTitleFromPage(id, p.title as string);
					return { result };
				},
				{ coalesceKey: p.editSession ? `title:${id}:${p.editSession}` : undefined },
			);
			page = r.result;
			undo = r.undo;
		} else {
			page = pages.update(owner, id, p, u.id);
		}
	} else if (p.icon === undefined) {
		// card 30: the save settles the page's to-do reminders (ticked = one undo entry, deleted = cancelled)
		const saved = pages.updateWithTodoReminders(owner, id, p, u.id);
		page = saved.page;
		undo = saved.undo;
		todoCancelled = saved.todoCancelled;
		todoReminders = saved.todoReminders;
	} else {
		// card 16 (D-V4-22): an icon change is one undo entry over the pages row; undo keeps `revision`
		const title = pages.get(owner, id, false).title || 'Untitled';
		const r = undoable(u.id, `Icon "${title}"`, [{ t: 'pages', id }], () => ({
			result: pages.update(owner, id, p, u.id),
		}));
		page = r.result;
		undo = r.undo;
	}
	if (p.title !== undefined) syncTitleFromPage(page.id, p.title); // record page: the title value follows
	return json({
		page,
		...(undo ? { undo } : {}),
		...(todoCancelled ? { todoCancelled } : {}),
		...(todoReminders ? { todoReminders } : {}),
	});
});
export const DELETE = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	// x-no-undo: a message's own Undo of a new page or copy (D-V4-23), never a Ctrl+Z step
	if (e.request.headers.get('x-no-undo') === '1') {
		const out = pages.trash(u.id, id);
		retireCreated(u.id, 'pages', id);
		return json(out);
	}
	const targets = pages.trashTargets(u.id, id);
	const title = pages.get(u.id, id, false).title || 'Untitled';
	const r = undoable(u.id, `Delete "${title}"`, targets, () => ({ result: pages.trash(u.id, id) }));
	return json({ ...r.result, undo: r.undo });
});
