// Keep list: ?scope=archive|trash|shared · ?q= · ?label=<id> (repeat = all of them) · ?binder=<id> · ?note=<id> opens it
import type { PageServerLoad } from './$types';
import * as keep from '$lib/server/repo/keep';
import { level, sharedWithMe } from '$lib/server/repo/shares';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = (locals.user as App.SafeUser).id;
	const s = url.searchParams.get('scope');
	const scope = s === 'archive' || s === 'trash' || s === 'shared' ? s : 'active';
	// #730: Shared notes carry no viewer labels/binders and are not searched here, so ignore filter params in shared scope
	const q = scope === 'shared' ? '' : (url.searchParams.get('q')?.slice(0, 200) ?? '');
	const labels = scope === 'shared' ? [] : url.searchParams.getAll('label').slice(0, 10);
	const binder = scope === 'shared' ? '' : (url.searchParams.get('binder') ?? '');
	// shared with me (FEATURES §8): other people's notes, each re-checked; nothing else of theirs
	const shared =
		scope === 'shared'
			? sharedWithMe(me).notes.flatMap((n) => {
					const a = level('note', me, n.id);
					return a ? [{ note: { ...keep.get(a.ownerId, n.id), labels: [], binders: [] }, permission: n.permission, owner: n.owner }] : []; // prettier-ignore
				})
			: [];
	// #705: deep link ?note=<id> loads the exact note even when it falls outside the 1000-note window (or scope)
	const deepId = url.searchParams.get('note');
	let deepNote: keep.NoteDTO | null = null;
	const sharedMap: Record<string, { permission: 'view' | 'edit'; owner: string }> = Object.fromEntries(
		shared.map((x) => [x.note.id, { permission: x.permission, owner: x.owner }]),
	);
	if (deepId) {
		const a = level('note', me, deepId);
		if (a) {
			const raw = keep.get(a.ownerId, deepId);
			if (a.access === 'owner') {
				deepNote = raw;
			} else {
				deepNote = { ...raw, labels: [], binders: [] };
				const info = sharedWithMe(me).notes.find((n) => n.id === deepId);
				if (info) sharedMap[deepId] = { permission: info.permission, owner: info.owner };
				else sharedMap[deepId] = { permission: a.access, owner: '' };
			}
		}
	}
	return {
		scope,
		shared: sharedMap,
		deepNote,
		q,
		labelFilter: labels,
		binder,
		notes:
			scope === 'shared'
				? shared.map((x) => x.note)
				: keep.list(me, { scope, q, labels, binder: binder || undefined }),
		labels: keep.labels(me),
		binders: keep.binders(me),
		colors: keep.NOTE_COLORS,
	};
};
