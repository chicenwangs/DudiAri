<!-- Keep note editor (FEATURES §5 K-NOTE, K-CHECK, K-IMG, K-LABEL, K-BINDER, K-PIN). Autosave ~600 ms + on close.
     A new note is only created once it has content; an empty one is simply dropped on close. -->
<script module lang="ts">
	import type { DeletedRows } from './keep/keepNoteHelpers';
	/** the editors on screen: an Undo from one that was closed since hands its rows to the same note here */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- nothing renders from it
	const editors = new Set<{ key: () => string; takeBack: (d: DeletedRows) => boolean }>();
</script>

<script lang="ts">
	import { askConfirm } from '$lib/client/dialog.svelte';
	import { modal } from '$lib/client/modal';
	import Reminders from './Reminders.svelte';
	import ShareDialog from './ShareDialog.svelte';
	import KeepNoteBody from './keep/KeepNoteBody.svelte';
	import KeepNoteChecklist from './keep/KeepNoteChecklist.svelte';
	import KeepNoteImages from './keep/KeepNoteImages.svelte';
	import KeepNoteBar from './keep/KeepNoteBar.svelte';
	import KeepNoteSheets from './keep/KeepNoteSheets.svelte';
	import KeepNoteTags from './keep/KeepNoteTags.svelte';
	import {
		groupedRows,
		hasNoteContent,
		indentRows,
		isAllowedImageName,
		isRefusedStatus,
		moveRows,
		resolveInitialNewNoteId,
		type ChecklistRow,
		type NoteSeed,
		type SaveState,
		type SheetKind,
	} from './keep/keepNoteHelpers';
	import { page } from '$app/state';
	import { prettyDay, prettyInstant } from '$lib/time';
	import { onDestroy, onMount, tick } from 'svelte';
	import { apiFetch, ApiError, onSignedOut, get, patch, post, apiRaw } from '$lib/client/api';
	import { isPhone } from '$lib/client/phone';
	import { dropQueued, enqueue, isOffline, noteQueued, queuedOp, syncedNote } from '$lib/client/offline';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { openEditors, undoLast } from '$lib/client/undo.svelte';
	import type { BinderDTO, ChecklistItem, LabelDTO, NoteDTO, UndoRef } from '$lib/types';
	import { uid } from '$lib/client/uid';
	import { BODY_MAX, putBack, ROWS_MAX, textToRows, toLine } from '$lib/keep-rows';

	let {
		note,
		seed,
		labels,
		binders,
		colors,
		onclose,
		onchanged,
		shared,
		queuedKey,
		queuedExisting,
	}: {
		/** null = new note */
		note: NoteDTO | null;
		/** initial title/body when opened from Android / PWA Share Target (#117); id + done: from the app's inbox */
		seed?: NoteSeed;
		labels: LabelDTO[];
		binders: BinderDTO[];
		colors: readonly string[];
		onclose: () => void;
		onchanged: () => void;
		/** someone else's note shared with me: edit = text + checklist only; view = read only */
		shared?: 'view' | 'edit';
		/** #547: queue key when editing an offline-created note or existing note with queued edit */
		queuedKey?: string;
		/** #818: true when queuedKey belongs to an existing server note rather than a new offline draft */
		queuedExisting?: boolean;
	} = $props();
	let sharing = $state(false);
	// phone (#107): top bar Back · Pin · bell · ⋮, bottom + · colour; the rest in sheets
	let sheet = $state<SheetKind>(null);
	let fileInput: HTMLInputElement | undefined = $state();
	let bodyComp: ReturnType<typeof KeepNoteBody> | undefined = $state();
	let canSpeak = $state(false);
	let noteEl: HTMLDivElement | undefined = $state();
	let gone = false;

	// svelte-ignore state_referenced_locally
	const start = note;
	// svelte-ignore state_referenced_locally
	const initialSeed = seed;
	// svelte-ignore state_referenced_locally
	const initialQueuedKey = queuedKey;
	// svelte-ignore state_referenced_locally
	const initialQueuedExisting = queuedExisting;
	// svelte-ignore state_referenced_locally
	const sharedAs = shared; // a save that ends after another note took this one's place must not read its prop
	// #818: if an existing note has a pending offline edit in the queue, always open from that queued text
	const initialOp = initialQueuedKey
		? queuedOp(initialQueuedKey)
		: start?.id
			? queuedOp(start.id)
			: undefined;
	const initPayload = (initialOp?.payload ?? {}) as Partial<NoteDTO> & { items?: ChecklistItem[] };
	const isQueuedNew = !!initialQueuedKey && !initialQueuedExisting && initialOp?.noteId === null;
	let id = $state(isQueuedNew ? null : (start?.id ?? null));
	let revision = $state(initialOp?.revision ?? start?.revision ?? 0);
	let type = $state<'text' | 'checklist'>(
		initPayload.type === 'checklist' || initPayload.type === 'text'
			? initPayload.type
			: (start?.type ?? 'text'),
	);
	let title = $state(initPayload.title ?? start?.title ?? initialSeed?.title ?? '');
	let body = $state(initPayload.body ?? start?.body ?? initialSeed?.body ?? '');
	let color = $state<string | null>(
		initPayload.color !== undefined ? ((initPayload.color as string | null) ?? null) : (start?.color ?? null),
	);
	let pinned = $state(initPayload.pinned !== undefined ? !!initPayload.pinned : (start?.pinned ?? false));
	let items = $state(
		groupedRows(Array.isArray(initPayload.items) ? initPayload.items : (start?.items ?? [])),
	);
	let noteLabels = $state<string[]>(
		Array.isArray(initPayload.labels) ? initPayload.labels : (start?.labels ?? []),
	);
	let noteBinders = $state<string[]>(
		Array.isArray(initPayload.binders) ? initPayload.binders : (start?.binders ?? []),
	);
	let images = $state(start?.images ?? []);
	let saveState = $state<SaveState>(
		initialOp ? (initialOp.failed ? 'failed' : 'offline') : initialQueuedKey ? 'offline' : 'idle',
	);
	const localKey = initialQueuedKey ?? `new_${Math.random().toString(36).slice(2)}`; // a note made offline has no id yet
	const newNoteId = resolveInitialNewNoteId(isQueuedNew, start?.id, initialSeed?.id, uid);
	let queuedFailed = $state(!!initialOp?.failed);
	let lastSaveStatus = $state(0);
	const unsyncedLabel = $derived(queuedFailed ? "Couldn't sync" : 'Waiting to sync');
	let timer: ReturnType<typeof setTimeout> | null = null;
	let dirty = false;
	let deleted = false;
	let saving: Promise<void> | null = null;
	let lastSaved: NoteDTO | undefined; // the server's copy as of this editor's last save
	// a row keeps its id on screen for good (#729 #740); this says what the server calls it
	let serverIds: Record<string, string> = {};
	let copied = false; // "Save as new note": the row ids of the old note stay with the old note
	const serverId = (row: string) => (serverIds[row] ??= copied ? uid() : row);
	const rows = () =>
		items.map(({ id, text, checked, parentId }) => ({
			id: serverId(id),
			text,
			checked,
			parentId: parentId ? serverId(parentId) : parentId,
		}));
	/** the reply lists the rows in the order they were SENT, whatever is on screen by now */
	const remember = (sent: string[], saved: ChecklistItem[]) =>
		sent.forEach((row, i) => saved[i] && (serverIds[row] = saved[i].id));

	const hasContent = () => hasNoteContent({ title, body, items, images });
	const payload = () => sharedAs ? { type, title, body, items: rows() } : ({
		type,
		title,
		body,
		color: color as never,
		pinned,
		items: rows(),
		labels: noteLabels,
		binders: noteBinders,
		images: images.map((i) => i.id),
	}); // prettier-ignore

	function changed() {
		if (deleted) return;
		dirty = true;
		saveState = 'saving';
		if (timer) clearTimeout(timer);
		timer = setTimeout(flush, 600);
	}
	async function flush(): Promise<void> {
		if (timer) clearTimeout(timer);
		timer = null;
		if (deleted) return;
		if (saving) await saving; // one request at a time: never two creates
		if (deleted || !dirty) return;
		dirty = false;
		if (!id && !hasContent()) {
			saveState = 'idle';
			initialSeed?.done?.();
			return;
		}
		saving = (async () => {
			try {
				const sent = items.map((i) => i.id);
				const r = id
					? await patch<{ note: NoteDTO }>(`/api/keep/notes/${id}`, { ...payload(), revision })
					: await post<{ note: NoteDTO }>('/api/keep/notes', { ...payload(), id: newNoteId });
				id = r.note.id;
				revision = r.note.revision;
				lastSaved = r.note;
				// #547: clear any superseded offline draft so a later queue retry cannot overwrite this save
				dropQueued(localKey);
				dropQueued(r.note.id);
				initialSeed?.done?.();
				remember(sent, r.note.items);
				saveState = dirty ? 'saving' : 'saved';
				queuedFailed = false;
				lastSaveStatus = 0;
				onchanged();
			} catch (e) {
				// D-06: kept on this device, sent when back online (clash = both copies kept)
				if (
					isOffline(e) &&
					enqueue({
						key: id ?? localKey,
						noteId: id,
						revision,
						payload: id ? payload() : { ...payload(), id: newNoteId },
					})
				) {
					initialSeed?.done?.();
					saveState = 'offline';
					queuedFailed = false;
					return;
				}
				lastSaveStatus = e instanceof ApiError ? e.status : 0;
				saveState = 'failed'; // text stays in the editor; Retry or keep typing
				dirty = true;
				showError(e);
			} finally {
				saving = null;
			}
		})();
		await saving;
	}
	/** an Undo ran while the note is open: take the server's copy, or the next autosave writes the undone text back */
	async function reload() {
		if (!id || deleted || saveState === 'failed' || saveState === 'offline') return;
		try {
			const n = (await get<{ note: NoteDTO }>(`/api/keep/notes/${id}`)).note;
			// typed while the undo ran: keep the old revision, so that save conflicts instead of overwriting
			if (dirty || saving) return;
			revision = n.revision;
			type = n.type;
			title = n.title;
			body = n.body;
			color = n.color;
			pinned = n.pinned;
			items = groupedRows(n.items);
			serverIds = Object.fromEntries(items.map((i) => [i.id, i.id]));
			images = n.images;
			if (!shared) {
				noteLabels = n.labels;
				noteBinders = n.binders;
			}
			saveState = 'idle';
		} catch (e) {
			if (!(e instanceof ApiError && e.status === 404)) return showError(e);
			deleted = true; // the undone step was "Add note"
			onclose();
		}
	}
	/** #664: save a refused or conflicting edit as a brand-new note so the user never loses text */
	async function saveAsNewNote() {
		if (deleted || !hasContent()) return;
		if (timer) clearTimeout(timer);
		timer = null;
		if (saving) await saving;
		const freshId = `kn_${uid().replaceAll('-', '').slice(0, 26)}`;
		saveState = 'saving';
		dirty = false; // typing from here on goes to the new note with the next save
		const sent = items.map((i) => i.id);
		saving = (async () => {
			try {
				const r = await post<{ note: NoteDTO }>('/api/keep/notes', {
					type,
					title,
					body,
					color: color as never,
					pinned,
					items: rows(),
					labels: shared ? [] : noteLabels,
					binders: shared ? [] : noteBinders,
					images: shared ? [] : images.map((i) => i.id),
					id: freshId,
				});
				const oldKey = id ?? localKey;
				dropQueued(oldKey);
				dropQueued(localKey);
				id = r.note.id;
				revision = r.note.revision;
				serverIds = {};
				copied = true;
				remember(sent, r.note.items);
				queuedFailed = false;
				saveState = dirty ? 'saving' : 'saved';
				onchanged();
				showToast('Saved as new note');
			} catch (e) {
				dirty = true;
				saveState = 'failed';
				showError(e);
			} finally {
				saving = null;
			}
		})();
		await saving;
	}
	// the queue sent our text (back online): pick up the synced id (#739), revision (even while typing), or refused state (#664)
	$effect(() => {
		const key = id ?? localKey;
		const sent = async () => {
			const curOp = queuedOp(key);
			if (curOp) {
				if (curOp.failed) {
					queuedFailed = true;
					saveState = 'failed';
				}
				return;
			}
			const synced = syncedNote(key);
			if (synced) {
				if (!id) id = synced.id;
				if (synced.revision > revision) revision = synced.revision;
				if (saveState === 'offline') {
					saveState = 'saved';
					queuedFailed = false;
					onchanged();
				}
				return;
			}
			if (saveState !== 'offline') return;
			saveState = 'saved';
			queuedFailed = false;
			if (!id) return;
			try {
				revision = (await get<{ note: NoteDTO }>(`/api/keep/notes/${id}`)).note.revision;
			} catch {
				/* the next save reports it */
			}
		};
		addEventListener('lt:queue', sent);
		return () => removeEventListener('lt:queue', sent);
	});
	async function close() {
		await flush();
		// #664: a refused offline note is already safely kept on this device marked "Couldn't sync"; no discard prompt
		if (
			saveState === 'failed' &&
			!(queuedFailed && !dirty) &&
			!(await askConfirm('Saving failed. Close and lose the last changes?', { ok: 'Close', danger: true }))
		)
			return;
		if (!gone) onclose(); // gone: a newer share already took its place
	}
	let closing: Promise<void> | null = null; // the last save of a closed editor, or its queueing
	// Shared text / link (#117): opens filled in, saved when you close it (Back too) or type, like any new note.
	// Not on open: a link to /keep?text=… must not plant a note nobody looked at.
	$effect(() => {
		if (!start && !id && (initialSeed?.title || initialSeed?.body)) dirty = true;
		return () => {
			// #664: if the note is already kept locally as refused (Couldn't sync) with no new edits, leave it failed
			if (deleted || (queuedFailed && !dirty)) return;
			// closed without close() (Android Back unmounts it, #209): a save that still fails waits on this device
			if (dirty || saving || saveState === 'failed')
				closing = flush().then(() => {
					if (deleted || saveState !== 'failed') return;
					const refused = queuedFailed || isRefusedStatus(lastSaveStatus);
					enqueue({
						key: id ?? localKey,
						noteId: id,
						revision,
						...(refused ? { failed: true } : {}),
						payload: id ? payload() : { ...payload(), id: newNoteId },
					});
					initialSeed?.done?.();
					showToast(
						refused
							? "Couldn't sync note · kept on this device"
							: 'Note not saved yet · kept on this device, tries again later',
						refused ? { kind: 'error' } : undefined,
					);
				});
		};
	});

	// ---------- checklist limits, undo, and phone row sheet ----------
	/** true = over the server's limit: say so, and the caller changes nothing (`undo` = still on offer) */
	const tooManyRows = (count: number, undo?: () => void) => {
		if (count <= ROWS_MAX) return false;
		showToast(`A checklist holds ${ROWS_MAX} rows at most.`, { kind: 'error', undo });
		return true;
	};
	/** `putBack`, with the refusal said out loud */
	function fit(note: Parameters<typeof putBack<ChecklistItem>>[0], d: DeletedRows) {
		const r = putBack(note, d.rows, d.above, d.at);
		if (r === 'rows') tooManyRows(ROWS_MAX + 1, d.undo);
		else if (r === 'long') tooLong(' '.repeat(BODY_MAX + 1), d.undo);
		else return r;
		return null;
	}
	const tooLong = (text: string, undo?: () => void) => {
		if (text.length <= BODY_MAX) return false;
		showToast(
			`Too long for plain text (${BODY_MAX.toLocaleString('en')} characters at most). Nothing changed.`,
			{ kind: 'error', undo },
		);
		return true;
	};
	let phone = $state(false); // desktop keeps the grip out of the Tab order and the a11y tree (#281); after mount so hydration agrees
	let moving = $state<string | null>(null); // row id whose Move / Indent sheet is open (phone tap path, #285)
	// closures over the plain id: the sheet clears `moving` before run() fires (#324)
	const rowActions = (rowId: string) => {
		const at = () => items.findIndex((x) => x.id === rowId);
		const runMove = (dir: -1 | 1) => {
			if (moveRows(items, at(), dir)) changed();
		};
		const runIndent = (dir: 1 | -1) => {
			const res = indentRows(items, at(), dir);
			if (res === 'max-depth') showToast('Checklists nest 4 levels deep at most.', { kind: 'error' });
			else if (res === 'moved') changed();
		};
		return [
			{ label: 'Move up', run: () => runMove(-1) },
			{ label: 'Move down', run: () => runMove(1) },
			{ label: 'Indent', run: () => runIndent(1) },
			{ label: 'Outdent', run: () => runIndent(-1) },
		];
	};
	function handleRowRemoved(removed: ChecklistRow[], above: string | undefined, at: number) {
		// #616: offer Undo when deleting a non-empty checklist item
		if (removed.some((x) => x.text.trim())) {
			let used = false; // a second press adds nothing; a refused one stays on offer
			const undo = async () => {
				if (used) return;
				used = true;
				const d = { rows: removed, above, at, undo };
				used = gone ? await takeBackClosed(d) : takeBack(d);
			};
			showToast('Item removed', { undo });
		}
	}
	// #618: publish the composer's real bottom-control height so UndoToast sits 8 px above Speak / the bottom bar
	function syncKeepBot() {
		if (typeof document === 'undefined' || !noteEl) return;
		const root = document.documentElement;
		root.dataset.keepNote = '';
		const vh = window.innerHeight;
		let bot = 0;
		for (const sel of ['.mic', '.bar', '.meta', '.pbot']) {
			const el = noteEl.querySelector<HTMLElement>(sel);
			if (!el) continue;
			const r = el.getBoundingClientRect();
			if (r.height > 0 && r.bottom > vh / 2 && r.top < vh && r.top > 120) {
				bot = Math.max(bot, Math.ceil(vh - r.top));
			}
		}
		root.style.setProperty('--keep-bot', `${Math.max(bot, 76)}px`);
	}
	onMount(() => {
		const me = { key: noteKey, takeBack };
		editors.add(me);
		phone = isPhone();
		const syncFailed = () => {
			const curOp = queuedOp(id ?? localKey);
			queuedFailed = !!curOp?.failed;
			if (queuedFailed && saveState === 'offline') saveState = 'failed';
		};
		syncFailed();
		// the session ended: what the server may not have goes into the queue before the page leaves
		const keep = () => {
			if (deleted || !(dirty || saving || saveState === 'failed') || (queuedFailed && !dirty)) return true;
			if (!id && !hasContent()) return true;
			const stored = enqueue({ key: id ?? localKey, noteId: id, revision, attempted: !!saving, payload: id ? payload() : { ...payload(), id: newNoteId } }); // prettier-ignore
			if (stored) initialSeed?.done?.();
			return stored;
		};
		onSignedOut.add(keep);
		const editor = { save: flush, reload };
		openEditors.add(editor);
		window.addEventListener('lt:queue', syncFailed);
		syncKeepBot();
		const ro = noteEl ? new ResizeObserver(syncKeepBot) : null;
		if (noteEl) ro?.observe(noteEl);
		window.addEventListener('resize', syncKeepBot);
		return () => {
			openEditors.delete(editor);
			onSignedOut.delete(keep);
			editors.delete(me);
			window.removeEventListener('lt:queue', syncFailed);
			ro?.disconnect();
			window.removeEventListener('resize', syncKeepBot);
			const root = document.documentElement;
			delete root.dataset.keepNote;
			root.style.removeProperty('--keep-bot');
		};
	});
	$effect(() => {
		void [type, canSpeak, saveState, images.length, start];
		void tick().then(syncKeepBot);
	});
	onDestroy(() => {
		gone = true;
	});

	/** opened while the closed editor's save was on its way: untouched here, so take what that save stored */
	function catchUp(n: NoteDTO) {
		if (n.id !== id || n.revision <= revision || (saveState !== 'idle' && saveState !== 'saved')) return;
		({ type, title, body, color, revision, images } = n);
		pinned = !!n.pinned;
		items = groupedRows(n.items);
		noteLabels = n.labels;
		noteBinders = n.binders;
	}
	function takeBack(d: DeletedRows) {
		if (d.saved) catchUp(d.saved);
		const r = fit({ type, items, body }, d);
		if (!r) return false;
		({ items, body } = r);
		changed();
		return true;
	}
	/** #616: an offline-made note is known by the id it will get, so both editors name it alike */
	const noteKey = () => id ?? newNoteId;
	/**
	 * Undo after this editor was closed. What it holds is old, so it never saves that: the rows go into the editor
	 * that has the note open now, else into the queued draft, else into the server's copy.
	 */
	async function takeBackClosed(d: DeletedRows): Promise<boolean> {
		await closing;
		await saving;
		// another editor knows the rows only by what the server calls them
		const theirs: DeletedRows = {
			...d,
			saved: lastSaved,
			above: d.above && serverId(d.above),
			rows: d.rows.map((x) => ({
				id: serverId(x.id),
				text: x.text,
				checked: x.checked,
				parentId: x.parentId && serverId(x.parentId),
			})),
		};
		const reopened = () => [...editors].find((e) => e.key() === noteKey());
		let editor = reopened();
		if (editor) return editor.takeBack(theirs);
		const op = queuedOp(noteKey()) ?? queuedOp(localKey);
		if (op) {
			const r = fit({ type, items: rows(), body, ...op.payload }, theirs);
			if (!r) return false;
			enqueue({ ...op, editedAt: undefined, payload: { ...op.payload, ...r } });
		} else {
			try {
				const n = (await get<{ note: NoteDTO }>(`/api/keep/notes/${noteKey()}`)).note;
				editor = reopened(); // opened while we asked
				if (editor) return editor.takeBack(theirs);
				const r = fit(n, theirs);
				if (!r) return false;
				const p = { type: n.type, title: n.title, ...r, revision: n.revision };
				await patch(`/api/keep/notes/${n.id}`, p);
			} catch (e) {
				if (!isOffline(e)) {
					showToast(e instanceof Error ? e.message : 'Something went wrong', { kind: 'error', undo: d.undo });
					return false;
				}
				// with no revision to check against, a queued create could replace newer text
				if (!id) {
					showToast("You're offline. Undo again when you're back online.", { kind: 'error', undo: d.undo });
					return false;
				}
				// no fresh copy to be had: what this editor last saved waits on this device
				const r = fit({ type, items: rows(), body }, theirs);
				if (!r) return false;
				enqueue({ key: id, noteId: id, revision, payload: { ...payload(), ...r } });
			}
		}
		onchanged();
		return true;
	}
	// past the server's limits the switch is refused: a note that can never save is worse (#681)
	function toChecklist() {
		if (type === 'checklist') {
			const text = items.map(toLine).join('\n');
			if (tooLong(text)) return;
			body = text;
			items = [];
			type = 'text';
		} else {
			const found = textToRows(body);
			if (found.length > ROWS_MAX)
				return showToast(`Too many lines for a checklist (${ROWS_MAX} rows at most). Nothing changed.`, {
					kind: 'error',
				});
			items = found.map((r) => ({ id: uid(), ...r, parentId: null }));
			body = '';
			type = 'checklist';
		}
		changed();
	}

	// ---------- images ----------
	let limits: { maxBytes: number; types: string[] } | null = null;
	let uploading = $state(0);
	async function addImages(files: FileList | null) {
		if (!files?.length) return;
		limits ??= await apiRaw('/api/attachments')
			.then((r) => r.json())
			.catch(() => null); // offline: skip the size pre-check, the upload below reports it (#311)
		for (const f of Array.from(files)) {
			if (!isAllowedImageName(f.name)) {
				showToast(`${f.name}: pick a png, jpg, gif or webp image.`, { kind: 'error' });
				continue;
			}
			if (limits && f.size > limits.maxBytes) {
				showToast(`${f.name} is too big (max ${Math.round(limits.maxBytes / 1048576)} MB).`, {
					kind: 'error',
				});
				continue;
			}
			uploading++;
			try {
				const r = await apiRaw(`/api/attachments?name=${encodeURIComponent(f.name)}`, {
					method: 'POST',
					headers: { 'content-type': f.type || 'application/octet-stream' },
					body: f,
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j?.error?.message ?? 'Upload failed');
				images = [...images, j.attachment];
				changed();
			} catch (e) {
				// note itself is kept; pick the file again to retry
				showError(e instanceof TypeError ? new Error('Upload failed: no connection. The note is safe, pick the image again.') : e); // prettier-ignore
			} finally {
				uploading--;
			}
		}
	}

	async function act(p: { archived?: boolean; trashed?: boolean }, msg: string) {
		// #664: deleting a refused ("Couldn't sync") note discards the local failed entry instead of hitting 404/403
		if (p.trashed && (!id || queuedFailed)) {
			const hadEdits = dirty;
			deleted = true;
			initialSeed?.done?.();
			dirty = false;
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			if (saving) await saving;
			// #739: if this queued new note synced while open (in this tab or another), adopt its server id before deleting
			if (!id && !queuedFailed) {
				const synced = syncedNote(localKey);
				if (synced) {
					id = synced.id;
					revision = synced.revision;
				} else if (initialQueuedKey && !noteQueued(localKey) && /^kn_[0-9a-z]{8,40}$/.test(newNoteId)) {
					try {
						const found = await get<{ note: NoteDTO }>(`/api/keep/notes/${newNoteId}`);
						id = found.note.id;
						revision = found.note.revision;
					} catch {
						/* still local-only */
					}
				}
			}
			if (!id || queuedFailed) {
				const qKey = id ?? localKey;
				const snap = queuedOp(qKey) ?? queuedOp(localKey);
				dropQueued(qKey);
				dropQueued(localKey);
				if (snap) {
					showToast('Deleted offline draft', {
						undo: () => void enqueue(snap),
					});
				}
				return onclose();
			}
			deleted = false;
			if (hadEdits) dirty = true;
		}
		await flush();
		if (!id) return onclose();
		try {
			const r = await patch<{ note: NoteDTO; undo?: UndoRef }>(`/api/keep/notes/${id}`, p);
			if (p.trashed) {
				deleted = true;
				dirty = false;
			}
			const nid = id;
			const opp = {
				...('archived' in p ? { archived: !p.archived } : {}),
				...('trashed' in p ? { trashed: !p.trashed } : {}),
			};
			showToast(msg, {
				undo: async () => {
					if (r.undo) {
						let conflicted = false;
						if (await undoLast(r.undo.id, { onConflict: () => (conflicted = true) })) {
							onchanged();
							return;
						}
						if (!conflicted) return;
					}
					// the opposite of each field sent (#211: Unarchive sends archived:false, its Undo archives again)
					try {
						await apiFetch(
							'PATCH',
							`/api/keep/notes/${nid}`,
							opp,
							r.undo ? { 'x-undo-retire': r.undo.id } : undefined,
						);
						onchanged();
					} catch (e) {
						showError(e);
					}
				},
			});
			onchanged();
			onclose();
		} catch (e) {
			showError(e);
		}
	}
	async function duplicate() {
		await flush();
		if (!id) return;
		try {
			await post(`/api/keep/notes/${id}/duplicate`);
			showToast('Copied');
			onchanged();
		} catch (e) {
			showError(e);
		}
	}
	const tz = $derived(page.data.user?.timezone ?? 'Asia/Kuala_Lumpur');
</script>

{#snippet tags()}
	<KeepNoteTags
		{labels}
		{binders}
		bind:noteLabels
		bind:noteBinders
		onchange={changed}
		onlabelcreated={(label) => {
			labels = [...labels, label];
			noteLabels = [...noteLabels, label.id];
			changed();
		}}
	/>
{/snippet}
<div class="scrim" role="presentation" onclick={close}></div>
<div
	class="note card"
	role="dialog"
	aria-modal="true"
	bind:this={noteEl}
	use:modal={close}
	aria-label={title || 'Note'}
	style:--note-bg={color ?? 'var(--card)'}
	class:tinted={!!color}
>
	<div class="ptop">
		<button class="pb" type="button" aria-label="Back" onclick={close}
			><svg
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg
			></button
		>
		<span class="grow"></span>
		{#if !shared}
			<button
				class="pb"
				type="button"
				aria-label="Pin"
				aria-pressed={pinned}
				onclick={() => ((pinned = !pinned), changed())}
				><svg
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill={pinned ? 'currentColor' : 'none'}
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"><path d="M12 17v5M9 10.8V4h6v6.8l3 3.2H6z" /></svg
				></button
			>
			{#if id}<button class="pb" type="button" aria-label="Reminders" onclick={() => (sheet = 'remind')}
					><svg
						width="20"
						height="20"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" /></svg
					></button
				>{/if}
			<button class="pb" type="button" aria-label="Note menu" onclick={() => (sheet = 'more')}>⋮</button>
		{/if}
	</div>
	{#if shared}<p class="hint">
			Shared with you · {shared === 'edit' ? 'you can edit the text' : 'view only'}
		</p>{/if}
	<fieldset class="plain" disabled={shared === 'view'}>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			class="title"
			autocomplete="off"
			placeholder="Title"
			bind:value={title}
			oninput={changed}
			maxlength="300"
			autofocus={!start}
		/>
		{#if type === 'text'}
			<KeepNoteBody
				bind:this={bodyComp}
				bind:body
				readonly={shared === 'view'}
				onchange={changed}
				onrationale={() => (sheet = 'speak')}
				oncanspeak={(can) => (canSpeak = can)}
			/>
		{:else}
			<KeepNoteChecklist
				bind:items
				{phone}
				onchange={changed}
				onremoved={handleRowRemoved}
				onmovemenu={(rowId) => (moving = rowId)}
				toomany={(count) => tooManyRows(count)}
			/>
		{/if}
	</fieldset>

	<KeepNoteImages
		{images}
		{uploading}
		readonly={!!shared}
		onremove={(imgId) => ((images = images.filter((x) => x.id !== imgId)), changed())}
	/>

	{#if !shared}<div class="desk">{@render tags()}</div>{/if}
	<KeepNoteBar
		{shared}
		{start}
		{id}
		{color}
		{colors}
		{pinned}
		{type}
		{saveState}
		{queuedFailed}
		{unsyncedLabel}
		{lastSaveStatus}
		bind:fileInput
		oncolor={(c) => ((color = c), changed())}
		onpin={() => ((pinned = !pinned), changed())}
		ontogglechecklist={toChecklist}
		onaddimages={addImages}
		onshare={() => (sharing = true)}
		onduplicate={duplicate}
		onact={act}
		onsaveasnew={saveAsNewNote}
		onretry={() => ((dirty = true), flush())}
		onclose={close}
	/>
	{#if sharing && id}<ShareDialog kind="note" {id} name={title} onclose={() => (sharing = false)} />{/if}
	{#if id && !shared}<div class="desk">
			<Reminders source="keep_note" sourceId={id} {tz} relative={false} />
		</div>{/if}
	{#if start}<span class="hint meta"
			>Edited {prettyInstant(start.updatedAt, tz, page.data.user?.region === 'us')} · Created {prettyDay(
				start.createdAt,
				tz,
			)}</span
		>{/if}
	{#if shared !== 'view'}
		<div class="pbot" role="toolbar" aria-label="Note tools">
			<button class="pb" type="button" aria-label="Add to note" onclick={() => (sheet = 'add')}
				><svg
					width="22"
					height="22"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg
				></button
			>
			{#if !shared}<button class="pb" type="button" aria-label="Colour" onclick={() => (sheet = 'colour')}
					><span class="swatch" style:background={color ?? 'var(--card)'}></span></button
				>{/if}
		</div>
	{/if}
</div>
<KeepNoteSheets
	bind:sheet
	{moving}
	movingTitle={items.find((x) => x.id === moving)?.text || 'item'}
	movingActions={moving ? rowActions(moving) : []}
	onclosemoving={() => (moving = null)}
	{shared}
	{start}
	{id}
	{title}
	{type}
	{color}
	{colors}
	{tz}
	{queuedFailed}
	{unsyncedLabel}
	{tags}
	ontogglechecklist={toChecklist}
	onpickimage={() => fileInput?.click()}
	onshare={() => (sharing = true)}
	onduplicate={duplicate}
	onact={act}
	oncolor={(c) => ((color = c), changed())}
	onstartdictation={() => {
		sheet = null;
		bodyComp?.startDictation();
	}}
/>
<svelte:window onbeforeunload={(e) => (dirty || saving) && e.preventDefault()} />

<style>
	.plain {
		border: 0;
		padding: 0;
		margin: 0;
		min-width: 0;
		display: contents;
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 70;
		background: rgb(0 0 0 / 0.3);
	}
	.note {
		position: fixed;
		top: 8vh;
		top: 8dvh; /* shrinks with the on-screen keyboard (#118) */
		left: 50%;
		translate: -50% 0;
		z-index: 71;
		width: min(620px, 94vw);
		max-height: 84vh;
		max-height: 84dvh;
		overflow: auto;
		overscroll-behavior: contain; /* #227: scrolling past the end doesn't drag the sheet / page */
		padding: 18px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--note-bg);
	}
	.note.tinted {
		color: #00003d;
		/* #299: palette colours stay light in dark theme, so hints and controls inside take light-theme tokens */
		--ink: #00003d;
		--quiet: #43436b;
		--card: rgb(255 255 255 / 0.6);
	}
	.title {
		font: inherit;
		border: 0;
		background: transparent;
		color: inherit;
		outline-offset: 2px;
		font-size: 18px;
		font-weight: 600;
	}
	/* desktop: a big writing area (owner 2026-11-16: was small in the middle) */
	@media (min-width: 700px) and (not (pointer: coarse)), (min-width: 700px) and (min-height: 501px) {
		.note {
			top: 5vh;
			width: min(960px, 92vw);
			max-height: 90vh;
			padding: 24px 28px;
		}
		.title {
			font-size: 22px;
		}
	}
	.ptop,
	.pbot {
		display: none;
	}
	.pb {
		flex: none;
		width: 48px;
		height: 48px;
		display: grid;
		place-items: center;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 20px;
		cursor: pointer;
	}
	.pb[aria-pressed='true'] {
		background: color-mix(in srgb, currentColor 14%, transparent);
	}
	.swatch {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 1.5px solid var(--border);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.ptop,
		.pbot {
			display: flex;
			align-items: center;
			gap: 4px;
		}
		.ptop {
			margin: -10px -10px 0;
		}
		.grow {
			flex: 1;
		}
		.pbot {
			margin: 0 -10px -10px;
		}
		/* desktop tools: on phone they live in the bars and sheets above */
		.desk {
			display: none;
		}
		.note {
			top: 0;
			left: 0;
			translate: none;
			width: 100vw;
			height: 100dvh;
			max-height: none;
			border-radius: 0;
			padding: calc(18px + env(safe-area-inset-top)) calc(18px + env(safe-area-inset-right))
				calc(18px + env(safe-area-inset-bottom)) calc(18px + env(safe-area-inset-left));
		}
	}
</style>
