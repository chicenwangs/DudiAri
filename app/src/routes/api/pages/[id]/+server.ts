// GET page + doc · PATCH {title?, icon?, doc?, revision} · DELETE = Trash (page + subpages, 30 d, restorable)
import { retireCreated } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { api, ApiFail, body, me } from '$lib/server/http';
import * as attachments from '$lib/server/attachments';
import { txImmediate } from '$lib/server/db';
import * as pages from '$lib/server/repo/pages';
import { checkTitleSeen, syncTitleFromPage, titleTargets } from '$lib/server/repo/databases';
import { need } from '$lib/server/repo/shares';
import { undoable, type Target } from '$lib/server/undo';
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
		if (p.title !== undefined) {
			const prev = pages.get(owner, id, false).coverAttachmentId;
			const oldRef = attachments.refId('page_cover', id);
			const targets: Target[] = [{ t: 'pages', id }, ...titleTargets(u.id, id)];
			if (oldRef) targets.push({ t: 'attachment_refs', id: oldRef });
			const label = cover === null ? 'Cover removed' : prev ? 'Cover changed' : 'Cover set';
			const r = undoable(u.id, label, targets, () => {
				const result = pages.update(owner, id, { ...p, coverAttachmentId: cover }, u.id);
				syncTitleFromPage(result.id, p.title as string);
				const newRef = attachments.refId('page_cover', id);
				return {
					result,
					created: newRef && newRef !== oldRef ? [{ t: 'attachment_refs' as const, id: newRef }] : [],
				};
			});
			page = r.result;
			undo = r.undo;
		} else {
			const r = pages.setCover(owner, id, { ...p, coverAttachmentId: cover }, u.id);
			page = r.page;
			undo = r.undo;
		}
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
					syncTitleFromPage(result.id, p.title as string);
					return { result };
				},
				{ coalesceKey: p.editSession ? `title:${id}:${p.editSession}` : undefined },
			);
			page = r.result;
			undo = r.undo;
		} else {
			page = txImmediate(() => {
				const result = pages.update(owner, id, p, u.id);
				syncTitleFromPage(result.id, p.title as string);
				return result;
			});
		}
	} else if (p.icon === undefined) {
		// card 30: the save settles the page's to-do reminders (ticked = one undo entry, deleted = cancelled)
		if (p.title !== undefined) {
			const tt = titleTargets(u.id, id);
			if (tt.length) {
				const oldTitle = pages.get(owner, id, false).title || 'Untitled';
				const r = undoable(
					u.id,
					`Rename "${oldTitle}"`,
					[{ t: 'pages', id, cols: ['title'] }, ...tt],
					() => {
						const out = pages.updateWithTodoReminders(owner, id, p, u.id);
						syncTitleFromPage(out.page.id, p.title as string);
						return { result: out };
					},
					{ skipNoop: true },
				);
				page = r.result.page;
				undo = r.result.undo ?? r.undo;
				todoCancelled = r.result.todoCancelled;
				todoReminders = r.result.todoReminders;
			} else {
				const saved = txImmediate(() => {
					const out = pages.updateWithTodoReminders(owner, id, p, u.id);
					syncTitleFromPage(out.page.id, p.title as string);
					return out;
				});
				page = saved.page;
				undo = saved.undo;
				todoCancelled = saved.todoCancelled;
				todoReminders = saved.todoReminders;
			}
		} else {
			const saved = pages.updateWithTodoReminders(owner, id, p, u.id);
			page = saved.page;
			undo = saved.undo;
			todoCancelled = saved.todoCancelled;
			todoReminders = saved.todoReminders;
		}
	} else {
		// card 16 (D-V4-22): an icon change is one undo entry over the pages row; undo keeps `revision`
		const title = pages.get(owner, id, false).title || 'Untitled';
		const targets: Target[] = [{ t: 'pages', id }, ...(p.title !== undefined ? titleTargets(u.id, id) : [])];
		const r = undoable(u.id, `Icon "${title}"`, targets, () => {
			const result = pages.update(owner, id, p, u.id);
			if (p.title !== undefined) syncTitleFromPage(result.id, p.title);
			return { result };
		});
		page = r.result;
		undo = r.undo;
	}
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
