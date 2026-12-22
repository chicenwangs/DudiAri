// GET · PATCH (any fields, whole lists for items/labels/binders/images, optional revision) · DELETE = forever (Trash only)
// Shared notes (P7): view = GET only; edit = title, body, type, checklist. Labels, binders, colour, pin, files, archive
// and trash stay the owner's (their labels mean nothing to someone else).
import { json } from '@sveltejs/kit';
import { api, body, me, notFound } from '$lib/server/http';
import * as keep from '$lib/server/repo/keep';
import { level, need } from '$lib/server/repo/shares';
import { recalcOwner } from '$lib/server/reminders';
import { undoable, retire, type UndoRef } from '$lib/server/undo';

export const GET = api((e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const a = level('note', u.id, id);
	if (!a) return notFound();
	const note = keep.get(a.ownerId, id);
	return json({ note: a.access === 'owner' ? note : { ...note, labels: [], binders: [] }, access: a.access });
});
export const PATCH = api(async (e) => {
	const u = me(e);
	const id = e.params.id ?? '';
	const p = await body(e, keep.noteSchema);
	// #244: level() hides trashed rows, so restoring the owner's own note must not go through need()
	let owner: string;
	if (p.trashed === false) {
		keep.get(u.id, id); // 404 unless this is the owner's note
		owner = u.id;
	} else owner = need('note', u.id, id, 'edit');
	const retireId = e.request.headers.get('x-undo-retire');
	const flagOnly =
		!retireId &&
		owner === u.id &&
		(p.archived !== undefined || p.trashed !== undefined || p.pinned !== undefined) &&
		p.title === undefined &&
		p.body === undefined &&
		p.type === undefined &&
		p.items === undefined &&
		p.labels === undefined &&
		p.binders === undefined &&
		p.images === undefined &&
		p.color === undefined;
	let note: keep.NoteDTO;
	let undo: UndoRef | undefined;
	if (flagOnly) {
		const label =
			p.trashed === true
				? 'Delete note'
				: p.trashed === false
					? 'Restore note'
					: p.archived === true
						? 'Archive note'
						: p.archived === false
							? 'Unarchive note'
							: p.pinned
								? 'Pin note'
								: 'Unpin note';
		const r = undoable(u.id, label, [{ t: 'keep_notes', id }], () => ({
			result: keep.update(owner, id, p),
		}));
		note = r.result;
		undo = r.undo;
	} else {
		const save = () => keep.update(owner, id, owner === u.id ? p : { title: p.title, body: p.body, type: p.type, items: p.items, revision: p.revision, editedAt: p.editedAt }); // prettier-ignore
		// colour, pin, labels, binders: an entry only for what really changes; typing makes none
		const changed = !retireId && owner === u.id ? keep.flagTargets(owner, id, p) : [];
		if (changed.length) {
			const r = undoable(u.id, 'Change note', changed, () => ({ result: save() }));
			note = r.result;
			undo = r.undo;
		} else note = save();
		if (retireId && owner === u.id) retire(u.id, retireId);
	}
	recalcOwner(owner);
	return json({
		note: owner === u.id ? note : { ...note, labels: [], binders: [] },
		...(undo ? { undo } : {}),
	});
});
export const DELETE = api((e) => {
	keep.destroy(me(e).id, e.params.id ?? '');
	return json({ ok: true });
});
