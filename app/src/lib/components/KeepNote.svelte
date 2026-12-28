<!-- Keep note editor (FEATURES §5 K-NOTE, K-CHECK, K-IMG, K-LABEL, K-BINDER, K-PIN). Autosave ~600 ms + on close.
     A new note is only created once it has content; an empty one is simply dropped on close. -->
<script module lang="ts">
	import type { ChecklistItem as Item, NoteDTO } from '$lib/types';
	type Deleted = { rows: Item[]; above: string | undefined; at: number; undo: () => void; saved?: NoteDTO };
	type Sent = Omit<Partial<NoteDTO>, 'images' | 'items'> & { items: Pick<Item, 'id'>[] };
	type Running = {
		payload: Sent;
		images: NoteDTO['images'];
		/** all its saving is over: its revision, and what the server calls the rows of `payload` now */
		end: Promise<{ revision: number; rows: Pick<Item, 'id'>[] }>;
	};
	/** closed notes that are still being saved, by note id */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- nothing renders from it
	const onTheWay = new Map<string, Running>();
	/** the editors on screen: an Undo from one that was closed since hands its rows to the same note here */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- nothing renders from it
	const editors = new Set<{ key: () => string; takeBack: (d: Deleted) => boolean }>();
</script>

<script lang="ts">
	const OFFLINE = "Offline: will save when you're back"; // one line: tests match it whole
	import { goto } from '$app/navigation';
	import { askConfirm } from '$lib/client/dialog.svelte';
	import { modal } from '$lib/client/modal';
	import KeepPlanSheet from './KeepPlanSheet.svelte';
	import Reminders from './Reminders.svelte';
	import ShareDialog from './ShareDialog.svelte';
	import ActionSheet from './ActionSheet.svelte';
	import BottomSheet from './BottomSheet.svelte';
	import ImageLightbox from './ImageLightbox.svelte';
	import { page } from '$app/state';
	import { prettyDay, prettyInstant } from '$lib/time';
	import { onDestroy, onMount, tick } from 'svelte';
	import { apiFetch, ApiError, onSignedOut, get, patch, post, apiRaw } from '$lib/client/api';
	import { isPhone } from '$lib/client/phone';
	import {
		dropQueued,
		enqueue,
		isOffline,
		noteQueued,
		queuedOp,
		resolveQueuedImages,
		syncedNote,
	} from '$lib/client/offline';
	import {
		canDictate,
		dictate,
		isPermissionError,
		markRationale,
		needsRationale,
		stopDictation,
	} from '$lib/client/speech';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { openEditors, undoLast } from '$lib/client/undo.svelte';
	import type { AttachmentDTO, BinderDTO, ChecklistItem, LabelDTO, UndoRef } from '$lib/types';
	import { uid } from '$lib/client/uid';
	import { clampTitle } from '$lib/page-rules';
	import { BODY_MAX, putBack, regroup, ROWS_MAX, textToRows, toLine } from '$lib/keep-rows';

	let {
		note,
		seed,
		labels,
		binders,
		colors,
		onclose,
		onchanged,
		onmoved,
		shared,
		queuedKey,
		queuedExisting,
	}: {
		/** null = new note */
		note: NoteDTO | null;
		/** initial title/body when opened from Android / PWA Share Target (#117); id + done: from the app's inbox */
		seed?: { title: string; body: string; id?: string; done?: () => void };
		labels: LabelDTO[];
		binders: BinderDTO[];
		colors: readonly string[];
		onclose: () => void;
		onchanged: () => void;
		/** called after moving the note out of Keep (avoids history.back() racing with goto) */
		onmoved?: (to?: string) => void;
		/** someone else's note shared with me: edit = text + checklist only; view = read only */
		shared?: 'view' | 'edit';
		/** #547: queue key when editing an offline-created note or existing note with queued edit */
		queuedKey?: string;
		/** #818: true when queuedKey belongs to an existing server note rather than a new offline draft */
		queuedExisting?: boolean;
	} = $props();
	let sharing = $state(false);
	let planning = $state(false);
	let movingOut = $state(false);
	// phone (#107): top bar Back · Pin · bell · ⋮, bottom + · colour; the rest in sheets
	let sheet = $state<'add' | 'more' | 'colour' | 'labels' | 'remind' | 'speak' | null>(null);
	let fileInput: HTMLInputElement | undefined = $state();
	// voice note (card 13): app only, own text notes
	let canSpeak = $state(false);
	let listening = $state(false);
	let denied = $state(false);
	let bodyEl: HTMLTextAreaElement | undefined = $state();
	let noteEl: HTMLDivElement | undefined = $state();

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
	/** opened again while its last save is still running: start from that text, and let its revision be ours */
	const before = !initialOp && !initialQueuedKey && start?.id ? onTheWay.get(start.id) : undefined;
	const initPayload = (initialOp?.payload ?? before?.payload ?? {}) as Partial<NoteDTO> & {
		items?: ChecklistItem[];
	};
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
	const grouped = (list: ChecklistItem[]) => {
		const own: (ChecklistItem & { open?: boolean })[] = list.map((i) => ({ ...i }));
		regroup(own);
		return own;
	};
	let items = $state(grouped(Array.isArray(initPayload.items) ? initPayload.items : (start?.items ?? [])));
	let noteLabels = $state<string[]>(
		Array.isArray(initPayload.labels) ? initPayload.labels : (start?.labels ?? []),
	);
	let noteBinders = $state<string[]>(
		Array.isArray(initPayload.binders) ? initPayload.binders : (start?.binders ?? []),
	);
	let images = $state<AttachmentDTO[]>(
		initialOp ? resolveQueuedImages(initialOp, start?.images ?? []) : (before?.images ?? start?.images ?? []),
	);
	let viewing = $state<{ url: string; name: string }>();
	let brokenImgs = $state<string[]>([]); // previews that failed to load: filename card (#312)
	let saveState = $state<'idle' | 'saving' | 'saved' | 'failed' | 'offline'>(
		initialOp ? (initialOp.failed ? 'failed' : 'offline') : initialQueuedKey ? 'offline' : 'idle',
	);
	const localKey = initialQueuedKey ?? `new_${Math.random().toString(36).slice(2)}`; // a note made offline has no id yet
	const newNoteId =
		isQueuedNew && start?.id && /^kn_[0-9a-z]{8,40}$/.test(start.id)
			? start.id
			: `kn_${initialSeed?.id ?? uid().replaceAll('-', '').slice(0, 26)}`; // same id on every create attempt: no duplicate (#308 #309)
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
	const remember = (sent: string[], saved: Pick<ChecklistItem, 'id'>[]) =>
		sent.forEach((row, i) => saved[i] && (serverIds[row] = saved[i].id));

	/** the closed editor has saved, or queued, all it had: go on from there */
	const caughtUp = before?.end.then((n) => {
		revision = n.revision; // not a newer one from the list: this text never saw that
		remember(
			before.payload.items.map((i) => i.id),
			n.rows,
		);
	});

	const hasContent = () =>
		!!(title.trim() || body.trim() || items.some((i) => i.text.trim()) || images.length);
	const imageMeta = () => ({
		images: images.map(({ id, name, mime, size, url }) => ({ id, name, mime, size, url })),
	});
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
	/** at most 300 characters as a person counts them: `maxlength` counts an emoji twice */
	function onTitle(e: Event & { currentTarget: HTMLInputElement }) {
		const el = e.currentTarget;
		if (!(e as Partial<InputEvent>).isComposing) {
			const [fit, caret] = clampTitle(el.value, el.selectionStart ?? el.value.length);
			if (fit !== el.value) {
				title = el.value = fit;
				el.setSelectionRange(caret, caret);
			}
		}
		changed();
	}
	async function flush(): Promise<void> {
		if (timer) clearTimeout(timer);
		timer = null;
		if (deleted) return;
		if (caughtUp) await caughtUp;
		while (saving) await saving; // one request at a time, also when two calls waited: never two creates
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
						...(sharedAs ? {} : { meta: imageMeta() }),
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
	let reloadSeq = 0;
	async function reload() {
		if (!id || gone || deleted || saveState === 'failed' || saveState === 'offline') return;
		if (caughtUp) await caughtUp;
		const reqId = id;
		const seq = ++reloadSeq;
		try {
			const n = (await get<{ note: NoteDTO }>(`/api/keep/notes/${reqId}`)).note;
			// typed while the undo ran, or note closed/switched: keep the old revision
			if (gone || seq !== reloadSeq || id !== reqId || dirty || saving) return;
			revision = n.revision;
			type = n.type;
			title = n.title;
			body = n.body;
			color = n.color;
			pinned = n.pinned;
			items = grouped(n.items);
			serverIds = Object.fromEntries(items.map((i) => [i.id, i.id]));
			images = n.images;
			if (!shared) {
				noteLabels = n.labels;
				noteBinders = n.binders;
			}
			saveState = 'idle';
		} catch (e) {
			if (gone || seq !== reloadSeq || id !== reqId) return;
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
			const reqId = id;
			try {
				const rev = (await get<{ note: NoteDTO }>(`/api/keep/notes/${reqId}`)).note.revision;
				if (!gone && id === reqId && rev > revision) revision = rev;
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
	function keepClosed() {
		const noteId = noteKey();
		const sent = payload();
		closing = flush().then(() => {
			if (deleted || saveState !== 'failed') return;
			// a clear no from the server stays on the device as "Couldn't sync"; 409 goes on to keep both copies
			const refused =
				queuedFailed ||
				(lastSaveStatus >= 400 && lastSaveStatus < 500 && ![401, 408, 409, 429].includes(lastSaveStatus));
			enqueue({
				key: id ?? localKey,
				noteId: id,
				revision,
				...(refused ? { failed: true } : {}),
				...(sharedAs ? {} : { meta: imageMeta() }),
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
		const mine: Running = {
			payload: sent,
			images: [...images],
			end: closing.then(() => ({ revision, rows: rows() })),
		};
		onTheWay.set(noteId, mine);
		void mine.end.then(() => onTheWay.get(noteId) === mine && onTheWay.delete(noteId));
	}
	// Shared text / link (#117): opens filled in, saved when you close it (Back too) or type, like any new note.
	// Not on open: a link to /notes?text=… must not plant a note nobody looked at.
	$effect(() => {
		if (!start && !id && (initialSeed?.title || initialSeed?.body)) dirty = true;
		return () => {
			// #664: if the note is already kept locally as refused (Couldn't sync) with no new edits, leave it failed
			if (deleted || (queuedFailed && !dirty)) return;
			// closed without close() (Android Back unmounts it, #209): a save that still fails waits on this device
			if (dirty || saving || saveState === 'failed') keepClosed();
		};
	});

	// ---------- checklist ----------
	const depthOf = (i: number): number => {
		let d = 1;
		let p = items[i]?.parentId;
		while (p) {
			d++;
			p = items.find((x) => x.id === p)?.parentId ?? null;
		}
		return d;
	};
	const hiddenBy = (i: number): boolean => {
		let p = items[i]?.parentId;
		while (p) {
			const par = items.find((x) => x.id === p);
			if (par?.open === false) return true;
			p = par?.parentId ?? null;
		}
		return false;
	};
	const hasKids = (id: string) => items.some((x) => x.parentId === id);
	/** the item plus everything under it */
	const subtree = (i: number) => {
		let j = i + 1;
		const d = depthOf(i);
		while (j < items.length && depthOf(j) > d) j++;
		return [i, j] as const;
	};
	/** true = over the server's limit: say so, and the caller changes nothing (`undo` = still on offer) */
	const tooManyRows = (count: number, undo?: () => void) => {
		if (count <= ROWS_MAX) return false;
		showToast(`A checklist holds ${ROWS_MAX} rows at most.`, { kind: 'error', undo });
		return true;
	};
	/** `putBack`, with the refusal said out loud */
	function fit(note: Parameters<typeof putBack<Item>>[0], d: Deleted) {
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
	async function addItem(after = items.length - 1) {
		if (tooManyRows(items.length + 1)) return;
		const parentId = after >= 0 ? (items[after]?.parentId ?? null) : null;
		const at = after >= 0 ? subtree(after)[1] : items.length;
		items.splice(at, 0, { id: uid(), text: '', checked: false, parentId }); // unique: a queued note reopens with its rows
		changed();
		await tick();
		(document.getElementById(`ci-${at}`) as HTMLInputElement | null)?.focus();
	}
	function indent(i: number, dir: 1 | -1) {
		const it = items[i];
		if (!it) return false;
		if (dir === 1) {
			// becomes a child of the item above at the same level
			let k = i - 1;
			while (k >= 0 && depthOf(k) > depthOf(i)) k--;
			if (k < 0 || depthOf(k) !== depthOf(i)) return false;
			let maxSub = 0;
			for (let j = i; j < subtree(i)[1]; j++) maxSub = Math.max(maxSub, depthOf(j) - depthOf(i) + 1);
			if (depthOf(i) + maxSub > 4)
				return (showToast('Checklists nest 4 levels deep at most.', { kind: 'error' }), true);
			it.parentId = items[k]?.id ?? null;
		} else {
			if (!it.parentId) return false;
			it.parentId = items.find((x) => x.id === it.parentId)?.parentId ?? null;
			regroup(items);
		}
		changed();
		return true; // false = nothing to indent: Tab moves focus on instead of trapping it (#281)
	}
	function moveItem(i: number, dir: -1 | 1) {
		const [a, b] = subtree(i);
		const block = items.slice(a, b);
		const d = depthOf(i);
		// sibling to swap with
		let k = dir === -1 ? a - 1 : b;
		if (dir === -1) while (k >= 0 && depthOf(k) > d) k--;
		if (k < 0 || k >= items.length || depthOf(k) !== d || items[k]?.parentId !== items[i]?.parentId) return;
		const [ka, kb] = subtree(k);
		const other = items.slice(ka, kb);
		const lo = Math.min(a, ka);
		items.splice(
			lo,
			block.length + other.length,
			...(dir === -1 ? [...block, ...other] : [...other, ...block]),
		);
		changed();
	}
	async function moveFocus(i: number, dir: -1 | 1) {
		const id = items[i]?.id;
		moveItem(i, dir);
		await tick();
		const at = items.findIndex((x) => x.id === id);
		(document.getElementById(`ci-${at}`) as HTMLInputElement | null)?.focus();
	}

	// ---------- drag a row by its handle (mouse + touch, Keep-style) ----------
	// up/down = reorder among its siblings, sideways ≥ 40 px = indent / outdent. Keys: Alt+↑/↓, Tab/Shift+Tab.
	let drag = $state<{ id: string; x0: number; y0: number } | null>(null);
	let phone = $state(false); // desktop keeps the grip out of the Tab order and the a11y tree (#281); after mount so hydration agrees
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
		canSpeak = canDictate(); // C4: a browser has no plugin, so no mic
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
			const stored = enqueue({ key: id ?? localKey, noteId: id, revision, attempted: !!saving, ...(sharedAs ? {} : { meta: imageMeta() }), payload: id ? payload() : { ...payload(), id: newNoteId } }); // prettier-ignore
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
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		if (listening) stopDictation(); // C5: closing the note takes the microphone with it
	});
	let dragged = false; // a real drag must not also count as a tap on the grip
	let moving = $state<string | null>(null); // row id whose Move / Indent sheet is open (phone tap path, #285)
	// closures over the plain id: the sheet clears `moving` before run() fires (#324)
	const rowActions = (id: string) => {
		const at = () => items.findIndex((x) => x.id === id);
		return [
			{ label: 'Move up', run: () => moveItem(at(), -1) },
			{ label: 'Move down', run: () => moveItem(at(), 1) },
			{ label: 'Indent', run: () => indent(at(), 1) },
			{ label: 'Outdent', run: () => indent(at(), -1) },
		];
	};
	function gripTap(id: string) {
		if (dragged) dragged = false;
		else if (phone) moving = id;
	}
	function grab(e: PointerEvent, i: number) {
		const id = items[i]?.id;
		if (!id) return;
		dragged = false;
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		drag = { id, x0: e.clientX, y0: e.clientY };
	}
	function dragMove(e: PointerEvent) {
		if (!drag) return;
		if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 8) dragged = true;
		const i = items.findIndex((x) => x.id === drag?.id);
		const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
		const over = el?.closest<HTMLElement>('li[data-i]');
		const j = over ? Number(over.dataset.i) : i;
		if (i < 0 || j === i) return;
		moveItem(i, j < i ? -1 : 1);
		drag.y0 = e.clientY; // a swap resets the vertical part, so a sideways flick after it still indents
	}
	function drop(e: PointerEvent) {
		if (!drag) return;
		const i = items.findIndex((x) => x.id === drag?.id);
		const dx = e.clientX - drag.x0;
		if (i >= 0 && Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(e.clientY - drag.y0))
			indent(i, dx > 0 ? 1 : -1);
		drag = null;
	}

	function removeItem(i: number) {
		const [a, b] = subtree(i);
		const above = items[a - 1]?.id;
		// the caret moves before the row goes: end of the row above, else start of the one below
		const fields = [...(noteEl?.querySelectorAll<HTMLInputElement>('.items input.it') ?? [])];
		const row = (el: HTMLElement) => Number(el.closest('li')?.dataset.i);
		const prev = fields.findLast((el) => row(el) < a);
		const field = prev ?? fields.find((el) => row(el) >= b);
		// phone: only from the keyboard itself, a tap on × must not raise it
		if (field && (!phone || document.activeElement?.matches('.items input.it'))) {
			const caret = prev ? prev.value.length : 0;
			field.focus();
			field.setSelectionRange(caret, caret);
		}
		if (!field) noteEl?.querySelector<HTMLElement>('.items + button')?.focus();
		const removed = items.splice(a, b - a);
		changed();
		// #616: offer Undo when deleting a non-empty checklist item
		if (removed.some((x) => x.text.trim())) {
			let used = false; // a second press adds nothing; a refused one stays on offer
			const undo = async () => {
				if (used) return;
				used = true;
				const d = { rows: removed, above, at: a, undo };
				used = gone ? await takeBackClosed(d) : takeBack(d);
			};
			showToast('Item removed', { undo });
		}
	}
	/** opened while the closed editor's save was on its way: untouched here, so take what that save stored */
	function catchUp(n: NoteDTO) {
		if (n.id !== id || n.revision <= revision || (saveState !== 'idle' && saveState !== 'saved')) return;
		({ type, title, body, color, revision, images } = n);
		pinned = !!n.pinned;
		items = grouped(n.items);
		noteLabels = n.labels;
		noteBinders = n.binders;
	}
	function takeBack(d: Deleted) {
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
	async function takeBackClosed(d: Deleted): Promise<boolean> {
		await closing;
		await saving;
		// another editor knows the rows only by what the server calls them
		const theirs: Deleted = {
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
				enqueue({
					key: id,
					noteId: id,
					revision,
					...(sharedAs ? {} : { meta: imageMeta() }),
					payload: { ...payload(), ...r },
				});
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
	async function addImages(files: FileList | File[] | null) {
		if (!files?.length) return;
		limits ??= await apiRaw('/api/attachments')
			.then((r) => r.json())
			.catch(() => null); // offline: skip the size pre-check, the upload below reports it (#311)
		for (const f of Array.from(files)) {
			const ext = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? '').toLowerCase();
			if (!['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) {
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
				if (deleted) return;
				if (!r.ok) throw new Error(j?.error?.message ?? 'Upload failed');
				images = [...images, j.attachment];
				if (!gone) changed();
				else {
					// closed while the photo was on its way: save it now, no one is left to run the autosave
					dirty = true;
					keepClosed();
				}
			} catch (e) {
				// note itself is kept; pick the file again to retry
				showError(e instanceof TypeError ? new Error('Upload failed: no connection. The note is safe, pick the image again.') : e); // prettier-ignore
			} finally {
				uploading--;
			}
		}
	}

	// #852: a copied picture attaches. A paste that also carries text stays a text paste (a sheet's cells do)
	function paste(e: ClipboardEvent) {
		if (shared || e.clipboardData?.getData('text/plain')) return;
		const pics = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
		if (!pics.length) return;
		e.preventDefault();
		// a picture with no file name extension gets one from its type
		void addImages(
			pics.map((f) =>
				/\.\w+$/.test(f.name) ? f : new File([f], `pasted.${f.type.slice(6)}`, { type: f.type }),
			),
		);
	}

	// ---------- voice note (card 13, app only) ----------
	let gone = false; // the note closed while the phone was still finishing
	let seq = 0; // taps can overlap: only the newest sets the button state back to idle
	async function dictateTap() {
		if (needsRationale()) {
			markRationale(); // C6/C7: first tap of a session, before Android's own dialog, never again after a denial
			sheet = 'speak';
			return;
		}
		const mine = ++seq;
		listening = !listening; // a second tap stops: the plugin resolves with whatever arrived
		try {
			const text = await dictate();
			if (!text.trim()) return; // nothing heard: the note stays as it was (C8)
			insertSpeech(text);
			denied = false;
		} catch (e) {
			if (isPermissionError(e)) denied = true; // C7: greyed, never disabled — the next tap still calls listen()
		} finally {
			if (mine === seq) listening = false;
		}
	}
	function startDictation() {
		sheet = null;
		void dictateTap();
	}
	/** the words go in at the caret; nothing around them changes (C8) */
	function insertSpeech(text: string) {
		if (gone) return;
		const el = bodyEl;
		const at = el?.selectionStart ?? body.length;
		const words = text.slice(0, Math.max(0, BODY_MAX - body.length));
		if (!words) return;
		el?.focus();
		el?.setSelectionRange(at, at); // collapse: dictation never replaces the selected text
		// C11: execCommand inserts as a real edit, so the textarea's own Ctrl+Z removes the dictated words
		if (!el || !document.execCommand('insertText', false, words)) {
			body = body.slice(0, at) + words + body.slice(at); // fallback: no editing command (old WebView)
			changed();
			void tick().then(() => el?.setSelectionRange(at + words.length, at + words.length));
		}
	}

	const toggle = (list: string[], v: string) =>
		list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
	let newLabel = $state('');
	async function addLabel() {
		const name = newLabel.trim();
		if (!name) return;
		try {
			const r = await post<{ label: LabelDTO }>('/api/keep/labels', { name });
			labels = [...labels, r.label];
			noteLabels = [...noteLabels, r.label.id];
			newLabel = '';
			changed();
		} catch (e) {
			showError(e);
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
				// back where it was: a restore on its own would leave Archive (#679)
				...(p.trashed && (lastSaved ?? note)?.archived ? { archived: true } : {}),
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
	function lostNoteMessage(names: string[]): string {
		if (names.length === 1) return `${names[0]} will lose this note.`;
		if (names.length === 2) return `${names[0]} and ${names[1]} will lose this note.`;
		return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length - 2 === 1 ? '' : 's'} will lose this note.`;
	}
	async function confirmIfShared(noteId: string): Promise<boolean> {
		const { shares } = await get<{ shares: { name: string; username: string }[] }>(
			`/api/shares/note/${noteId}`,
		);
		if (!shares.length) return true;
		const names = shares.map((s) => s.name || s.username);
		return !!(await askConfirm(lostNoteMessage(names), { ok: 'Move note', danger: true }));
	}
	function unsavedAfterFlush(): boolean {
		if (!dirty && saveState !== 'failed' && saveState !== 'offline') return false;
		if (saveState !== 'failed') showToast('Save your changes before moving this note.', { kind: 'error' });
		return true;
	}
	async function openPlan() {
		if (movingOut || !id || queuedFailed || shared || start?.trashed) return;
		if (uploading > 0) {
			showToast('Wait for image upload to finish before moving this note.', { kind: 'error' });
			return;
		}
		movingOut = true;
		try {
			await flush();
			if (!id || unsavedAfterFlush()) return;
			if (!(await confirmIfShared(id))) return;
			planning = true;
		} catch (e) {
			showError(e);
		} finally {
			movingOut = false;
		}
	}
	function onPlanned(r: { reminderSkipped?: boolean; reminderOff: boolean; undo: UndoRef }) {
		deleted = true;
		dirty = false;
		planning = false;
		const msg = `Moved out of Keep${r.reminderSkipped ? ' · reminder time already passed' : r.reminderOff ? ' · its reminder is off' : ''}`;
		showToast(msg, {
			undo: async () => {
				if (await undoLast(r.undo.id)) onchanged();
			},
		});
		if (onmoved) onmoved();
		else {
			onchanged();
			onclose();
		}
	}
	async function makePage() {
		if (movingOut || !id || queuedFailed || shared || start?.trashed) return;
		if (uploading > 0) {
			showToast('Wait for image upload to finish before moving this note.', { kind: 'error' });
			return;
		}
		movingOut = true;
		try {
			await flush();
			if (!id || unsavedAfterFlush()) return;
			if (!(await confirmIfShared(id))) return;
			const r = await post<{ page: { id: string }; reminderOff: boolean; undo: UndoRef }>(
				`/api/keep/notes/${id}/page`,
			);
			deleted = true;
			dirty = false;
			const target = `/pages/${r.page.id}`;
			showToast(`Note is now a page${r.reminderOff ? ' · its reminder is off' : ''}`, {
				undo: async () => {
					if (await undoLast(r.undo.id)) {
						if (typeof location !== 'undefined' && location.pathname === target) void goto('/notes');
						else onchanged();
					}
				},
			});
			if (onmoved) onmoved(target);
			else {
				onchanged();
				onclose();
				void goto(target);
			}
		} catch (e) {
			showError(e);
		} finally {
			movingOut = false;
		}
	}
</script>

{#snippet tags()}
	<div class="chips" aria-label="Labels">
		{#each labels as l (l.id)}
			<button
				type="button"
				class="chip"
				aria-pressed={noteLabels.includes(l.id)}
				onclick={() => ((noteLabels = toggle(noteLabels, l.id)), changed())}>#{l.name}</button
			>
		{/each}
		<input
			class="newl"
			autocomplete="off"
			placeholder="+ label"
			bind:value={newLabel}
			maxlength="60"
			onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addLabel())}
			aria-label="New label"
		/>
	</div>
	{#if binders.length}
		<div class="chips" aria-label="Binders">
			{#each binders as b (b.id)}
				<button
					type="button"
					class="chip bd"
					aria-pressed={noteBinders.includes(b.id)}
					onclick={() => ((noteBinders = toggle(noteBinders, b.id)), changed())}>▣ {b.name}</button
				>
			{/each}
		</div>
	{/if}
{/snippet}
<div class="scrim" role="presentation" onclick={close}></div>
<div
	class="note card"
	role="dialog"
	aria-modal="true"
	bind:this={noteEl}
	use:modal={close}
	onpaste={paste}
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
	<!-- while the note is becoming something else, new text would land nowhere -->
	<fieldset class="plain" disabled={shared === 'view' || movingOut}>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			class="title"
			autocomplete="off"
			placeholder="Title"
			bind:value={title}
			oninput={onTitle}
			oncompositionend={onTitle}
			autofocus={!start}
		/>
		{#if type === 'text'}
			<div class="composer">
				<textarea
					class="body"
					placeholder={listening ? 'Listening…' : 'Note'}
					bind:value={body}
					bind:this={bodyEl}
					oninput={changed}
					maxlength={BODY_MAX}
					rows="6"></textarea>
				{#if canSpeak && shared !== 'view'}
					<button
						class="mic"
						class:listening
						class:denied
						type="button"
						aria-label="Speak note"
						aria-pressed={listening}
						onclick={dictateTap}
						><svg
							width="22"
							height="22"
							viewBox="0 0 24 24"
							fill={listening ? 'currentColor' : 'none'}
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
							><rect x="9" y="3" width="6" height="11" rx="3" /><path
								d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"
							/></svg
						></button
					>
				{/if}
			</div>
		{:else}
			<ul class="items" class:nested={items.some((x) => hasKids(x.id))} aria-label="Checklist">
				{#each items as it, i (it.id)}
					{#if !hiddenBy(i)}
						<li
							data-i={i}
							style:padding-left="{(depthOf(i) - 1) * 22}px"
							class:done={it.checked}
							class:dragging={drag?.id === it.id}
						>
							<button
								class="grip"
								type="button"
								aria-label="Move or indent {it.text || 'item'}"
								tabindex={phone ? 0 : -1}
								aria-hidden={phone ? undefined : 'true'}
								title="Drag to move · sideways to indent"
								onclick={() => gripTap(it.id)}
								onpointerdown={(e) => grab(e, i)}
								onpointermove={dragMove}
								onpointerup={drop}
								onpointercancel={() => (drag = null)}>⋮⋮</button
							>
							{#if hasKids(it.id)}
								<button
									class="mini"
									type="button"
									aria-label="{it.open === false ? 'Expand' : 'Collapse'} {it.text}"
									aria-expanded={it.open !== false}
									onclick={() => (it.open = it.open === false)}>{it.open === false ? '▸' : '▾'}</button
								>
							{:else}<span class="sp"></span>{/if}
							<label class="tick"
								><input
									type="checkbox"
									data-undo
									bind:checked={it.checked}
									onchange={changed}
									aria-label="Done: {it.text || 'item'}"
								/></label
							>
							<input
								id="ci-{i}"
								class="it"
								autocomplete="off"
								bind:value={it.text}
								oninput={changed}
								maxlength="1000"
								placeholder="List item"
								onkeydown={(e) => {
									if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
										e.preventDefault();
										void moveFocus(i, e.key === 'ArrowUp' ? -1 : 1);
									} else if (e.key === 'Enter') {
										e.preventDefault();
										addItem(i);
									} else if (e.key === 'Tab') {
										if (indent(i, e.shiftKey ? -1 : 1)) e.preventDefault();
									} else if (e.key === 'Backspace' && !it.text && items.length > 1) {
										e.preventDefault();
										removeItem(i);
									}
								}}
							/>
							<span class="ops">
								<button
									class="mini mv"
									type="button"
									aria-label="Move {it.text} up (Alt+↑)"
									onclick={() => moveItem(i, -1)}>↑</button
								>
								<button
									class="mini mv"
									type="button"
									aria-label="Move {it.text} down (Alt+↓)"
									onclick={() => moveItem(i, 1)}>↓</button
								>
								<button
									class="mini mv ind"
									type="button"
									aria-label="Indent {it.text}"
									onclick={() => indent(i, 1)}>→</button
								>
								<button
									class="mini mv ind"
									type="button"
									aria-label="Outdent {it.text}"
									onclick={() => indent(i, -1)}>←</button
								>
								<button class="mini" type="button" aria-label="Delete {it.text}" onclick={() => removeItem(i)}
									>×</button
								>
							</span>
						</li>
					{/if}
				{/each}
			</ul>
			<button class="btn sm ghost" type="button" onclick={() => addItem()}>+ List item</button>
		{/if}
	</fieldset>

	{#if images.length || uploading}
		<div class="imgs">
			{#each images as im (im.id)}
				<figure>
					{#if brokenImgs.includes(im.id)}
						<span class="gone" title="Image unavailable">{im.name} · unavailable</span>
					{:else}
						<button type="button" class="view" aria-label="View {im.name}" onclick={() => (viewing = im)}
							><img
								src={im.url}
								alt={im.name}
								loading="lazy"
								onerror={() => (brokenImgs = [...brokenImgs, im.id])}
							/></button
						>
					{/if}
					{#if !shared}<button
							class="mini"
							type="button"
							aria-label="Remove {im.name}"
							onclick={() => ((images = images.filter((x) => x.id !== im.id)), changed())}>×</button
						>{/if}
				</figure>
			{/each}
			{#if uploading}<span class="hint">Uploading {uploading}…</span>{/if}
		</div>
	{/if}

	{#if !shared && start && !start.trashed}
		<div class="move-row">
			<button
				class="btn primary move-btn"
				type="button"
				disabled={!id || queuedFailed || movingOut}
				title={!id || queuedFailed ? unsyncedLabel : undefined}
				onclick={openPlan}>Plan this</button
			>
			<button
				class="btn move-btn"
				type="button"
				disabled={!id || queuedFailed || movingOut}
				title={!id || queuedFailed ? unsyncedLabel : undefined}
				onclick={makePage}>Make page</button
			>
		</div>
	{/if}
	{#if !shared}<div class="desk">{@render tags()}</div>{/if}
	<div class="bar">
		{#if !shared}
			<div class="colors" role="radiogroup" aria-label="Colour">
				<button
					type="button"
					role="radio"
					class="sw"
					aria-checked={color === null}
					aria-label="No colour"
					style:background="var(--card)"
					onclick={() => ((color = null), changed())}
				></button>
				{#each colors as c (c)}
					<button
						type="button"
						role="radio"
						class="sw"
						aria-checked={color === c}
						aria-label="Colour {c}"
						style:background={c}
						onclick={() => ((color = c), changed())}
					></button>
				{/each}
			</div>
			<button
				class="mini wide"
				type="button"
				aria-pressed={pinned}
				onclick={() => ((pinned = !pinned), changed())}>{pinned ? 'Pinned' : 'Pin'}</button
			>
		{/if}
		{#if shared !== 'view'}<button class="mini wide" type="button" onclick={toChecklist}
				>{type === 'checklist' ? 'Plain text' : 'Checklist'}</button
			>{/if}
		{#if !shared}
			<label class="mini wide file"
				>Image<input
					type="file"
					bind:this={fileInput}
					accept="image/png,image/jpeg,image/gif,image/webp"
					multiple
					onchange={(e) => addImages(e.currentTarget.files)}
				/></label
			>
			{#if start}
				<button
					class="mini wide"
					type="button"
					disabled={!id || queuedFailed}
					title={!id || queuedFailed ? unsyncedLabel : undefined}
					onclick={() => (sharing = true)}>Share…</button
				>
				<button
					class="mini wide"
					type="button"
					disabled={!id || queuedFailed}
					title={!id || queuedFailed ? unsyncedLabel : undefined}
					onclick={duplicate}>Duplicate</button
				>
				<button
					class="mini wide"
					type="button"
					disabled={!id || queuedFailed}
					title={!id || queuedFailed ? unsyncedLabel : undefined}
					onclick={() =>
						act(
							{ archived: !start.archived },
							start.archived ? 'Unarchived' : start.pinned ? 'Note archived and unpinned' : 'Note archived',
						)}>{start.archived ? 'Unarchive' : 'Archive'}</button
				>
				<button class="mini wide" type="button" onclick={() => act({ trashed: true }, 'Moved to Trash')}
					>Delete</button
				>
			{/if}
		{/if}
		<span class="state" role="status">
			{#if saveState === 'saving'}Saving…{:else if saveState === 'saved'}Saved{:else if saveState === 'offline'}{OFFLINE}{:else if queuedFailed}<span
					>Couldn't sync</span
				>
				<button class="mini wide" type="button" onclick={saveAsNewNote}>Save as new note</button
				>{:else if saveState === 'failed'}<button
					class="mini wide"
					type="button"
					onclick={() => ((dirty = true), flush())}>Save failed · Retry</button
				>
				{#if lastSaveStatus === 409}<button class="mini wide" type="button" onclick={saveAsNewNote}
						>Save as new note</button
					>{/if}{/if}
		</span>
		<button class="btn sm" type="button" onclick={close} title="Esc">Close</button>
	</div>
	{#if sharing && id}<ShareDialog kind="note" {id} name={title} onclose={() => (sharing = false)} />{/if}
	{#if id && !shared}<div class="desk">
			<Reminders
				source="keep_note"
				sourceId={id}
				tz={page.data.user?.timezone ?? 'Asia/Kuala_Lumpur'}
				relative={false}
			/>
		</div>{/if}
	{#if start}<span class="hint meta"
			>Edited {prettyInstant(
				start.updatedAt,
				page.data.user?.timezone ?? 'Asia/Kuala_Lumpur',
				page.data.user?.region === 'us',
			)} · Created {prettyDay(start.createdAt, page.data.user?.timezone ?? 'Asia/Kuala_Lumpur')}</span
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
{#if planning && id}
	<KeepPlanSheet
		noteId={id}
		{title}
		tz={page.data.user?.timezone ?? 'Asia/Kuala_Lumpur'}
		onclose={() => (planning = false)}
		onmoved={onPlanned}
	/>
{/if}
{#if moving}
	<ActionSheet
		title={items.find((x) => x.id === moving)?.text || 'item'}
		actions={rowActions(moving)}
		onclose={() => (moving = null)}
	/>
{/if}
{#if sheet === 'add'}
	<ActionSheet
		title="Add"
		actions={[
			{ label: type === 'checklist' ? 'Plain text' : 'Checklist', run: toChecklist },
			...(shared ? [] : [{ label: 'Image', run: () => fileInput?.click() }]),
		]}
		onclose={() => (sheet = null)}
	/>
{:else if sheet === 'more'}
	<ActionSheet
		title={title || 'Note'}
		actions={[
			...(start && !start.trashed && !shared
				? [
						{
							label: 'Plan this',
							disabled: !id || queuedFailed || movingOut,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: openPlan,
						},
						{
							label: 'Make page',
							disabled: !id || queuedFailed || movingOut,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: makePage,
						},
					]
				: []),
			{ label: 'Labels and binders', run: () => (sheet = 'labels') },
			...(start
				? [
						{
							label: 'Share…',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: () => (sharing = true),
						},
						{
							label: 'Duplicate',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: duplicate,
						},
						{
							label: start.archived ? 'Unarchive' : 'Archive',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: () =>
								act(
									{ archived: !start.archived },
									start.archived
										? 'Unarchived'
										: start.pinned
											? 'Note archived and unpinned'
											: 'Note archived',
								),
						},
						{ label: 'Delete', danger: true, run: () => act({ trashed: true }, 'Moved to Trash') },
					]
				: []),
		]}
		onclose={() => sheet === 'more' && (sheet = null)}
	/>
{:else if sheet === 'colour'}
	<BottomSheet label="Colour" onclose={() => (sheet = null)}>
		<h2 class="sh">Colour</h2>
		<div class="colors big" role="radiogroup" aria-label="Colour">
			{#each [null, ...colors] as c (c)}
				<button
					type="button"
					role="radio"
					class="sw"
					aria-checked={color === c}
					aria-label={c ? `Colour ${c}` : 'No colour'}
					style:background={c ?? 'var(--card)'}
					onclick={() => ((color = c), changed(), (sheet = null))}
				></button>
			{/each}
		</div>
	</BottomSheet>
{:else if sheet === 'labels'}
	<BottomSheet label="Labels and binders" onclose={() => (sheet = null)}>
		<h2 class="sh">Labels and binders</h2>
		{@render tags()}
	</BottomSheet>
{:else if sheet === 'remind' && id}
	<BottomSheet label="Reminders" onclose={() => (sheet = null)}>
		<Reminders
			source="keep_note"
			sourceId={id}
			tz={page.data.user?.timezone ?? 'Asia/Kuala_Lumpur'}
			relative={false}
			quick
		/>
	</BottomSheet>
{:else if sheet === 'speak'}
	<BottomSheet label="Use the microphone?" onclose={() => (sheet = null)}>
		<h2 class="sh">Use the microphone?</h2>
		<p class="micnote">DudiAri only listens while this button is on.</p>
		<p class="micnote">Speech is turned into text by Android's speech service, on your phone when it can.</p>
		<div class="microw">
			<button class="btn ghost" type="button" onclick={() => (sheet = null)}>Not now</button>
			<button class="btn primary" type="button" onclick={startDictation}>Continue</button>
		</div>
	</BottomSheet>
{/if}
{#if viewing}
	<ImageLightbox src={viewing.url} alt={viewing.name} onclose={() => (viewing = undefined)} />
{/if}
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
	.title,
	.body,
	.it,
	.newl {
		font: inherit;
		border: 0;
		background: transparent;
		color: inherit;
		outline-offset: 2px;
	}
	.title {
		font-size: 18px;
		font-weight: 600;
	}
	.body {
		resize: vertical;
		overscroll-behavior: contain;
		min-height: 120px;
		font-size: 14px;
		line-height: 1.5;
	}
	/* card 13: the body keeps the full width whether or not the app shows a mic beside it */
	.composer {
		display: flex;
		gap: 8px;
		align-items: flex-end;
	}
	.composer .body {
		flex: 1;
		min-width: 0;
	}
	.mic {
		flex: none;
		width: 48px;
		height: 48px;
		border-radius: 50%;
		border: 1.5px solid var(--rule);
		background: var(--card);
		color: inherit;
		display: grid;
		place-items: center;
		cursor: pointer;
	}
	.mic.listening {
		background: var(--ink);
		border-color: var(--ink);
		color: var(--card);
		animation: mic-listen 1.2s ease-out infinite;
	}
	.mic.denied {
		opacity: 0.45;
	}
	@keyframes mic-listen {
		from {
			box-shadow: 0 0 0 0 color-mix(in srgb, var(--ink) 50%, transparent);
		}
		to {
			box-shadow: 0 0 0 12px transparent;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.mic.listening {
			animation: none;
		}
	}
	.micnote {
		margin: 0 4px;
		font-size: 14px;
		color: var(--quiet);
	}
	.microw {
		display: flex;
		gap: 10px;
		justify-content: flex-end;
		padding: 4px 4px 0;
	}
	.items {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.items li {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.items li.done .it {
		text-decoration: line-through;
		opacity: 0.7;
	}
	.it {
		flex: 1;
		min-width: 0;
		font-size: 14px;
	}
	.sp {
		flex: none;
		width: 24px;
	}
	.ops {
		display: flex;
		gap: 2px;
		opacity: 0;
		pointer-events: none;
	}
	li:hover .ops,
	li:focus-within .ops {
		opacity: 1;
		pointer-events: auto;
	}
	.grip {
		border: 0;
		background: none;
		color: inherit;
		padding: 0;
		font-family: inherit;
		flex: none;
		width: 24px;
		min-height: 28px;
		display: grid;
		place-items: center;
		font-size: 12px;
		letter-spacing: -3px;
		opacity: 0.35;
		cursor: grab;
		touch-action: none; /* the finger drags the row, not the page */
		user-select: none;
	}
	li:hover .grip,
	li.dragging .grip {
		opacity: 0.8;
	}
	li.dragging {
		background: color-mix(in srgb, currentColor 8%, transparent);
		border-radius: 6px;
	}
	/* touch: rows are just text (Keep-style); drag the handle to move/indent, × on the row being edited (#616 #617) */
	@media (hover: none) {
		.sp {
			display: none;
		}
		.items.nested .sp {
			display: inline-block;
			width: 48px;
		}
		.ops {
			display: none;
		}
		.ops .mv {
			display: none;
		}
		li:focus-within .ops {
			display: flex;
			opacity: 1;
			pointer-events: auto;
		}
		.grip {
			opacity: 0.6;
			width: 48px;
			min-height: 48px;
		}
		.tick {
			display: grid;
			place-items: center;
			min-width: 48px;
		}
		.it {
			font-size: 16px;
		}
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
		.body {
			min-height: 45vh;
			font-size: 17px;
		}
		.it {
			font-size: 16px;
		}
	}
	.mini {
		min-width: 24px;
		min-height: 24px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		font: inherit;
		font-size: 12px;
	}
	.mini.wide {
		padding: 0 8px;
	}
	.mini[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
	}
	.mini:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.chip {
		min-height: 24px;
		padding: 0 10px;
		border-radius: 999px;
		border: 1px solid #6b6b8f;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
		border-color: var(--ink);
	}
	.newl {
		font-size: 12px;
		width: 90px;
		min-height: 24px;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.colors {
		display: flex;
		gap: 4px;
	}
	.sw {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 1.5px solid var(--rule);
		cursor: pointer;
	}
	.sw[aria-checked='true'] {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.file input {
		display: none;
	}
	.file {
		display: inline-flex;
		align-items: center;
	}
	.state {
		margin-left: auto;
		font-size: 12px;
		color: var(--muted);
	}
	.imgs {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	figure {
		margin: 0;
		position: relative;
	}
	figure .gone {
		display: block;
		max-width: 180px;
		padding: 12px 36px 12px 12px;
		border: 1.5px dashed var(--rule);
		border-radius: 8px;
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	/* wide enough that the × in the corner never covers a small picture */
	figure .view {
		display: grid;
		place-items: center;
		min-width: 128px;
		min-height: 48px;
		padding: 0;
		border: 0;
		background: none;
		cursor: zoom-in;
	}
	figure img {
		max-width: 180px;
		max-height: 140px;
		border-radius: 8px;
		display: block;
	}
	figure .mini {
		position: absolute;
		top: 4px;
		right: 4px;
		background: var(--card);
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
	.sh {
		margin: 0 4px 8px;
		font-size: 16px;
	}
	.colors.big {
		flex-wrap: wrap;
		gap: 8px;
	}
	.colors.big .sw {
		width: 48px;
		height: 48px;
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
		.desk,
		.bar > :not(.state) {
			display: none;
		}
		.bar:not(:has(.state:not(:empty))) {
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
		/* phone: the text fills the screen and the tools sit at the bottom, under the thumb (was all packed at the top) */
		.body {
			flex: 1 1 auto;
			resize: none;
		}
		.composer {
			flex: 1 1 auto;
			min-height: 0;
		}
		.composer .body {
			align-self: stretch;
		}
		.bar {
			margin-top: auto;
		}
	}
	.move-row {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.move-btn {
		min-height: 40px;
		padding: 0 16px;
		font-weight: 600;
	}
	/* labels and binders: 48 dp (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.move-btn {
			min-height: 48px;
			flex: 1 1 0;
		}
		.chip,
		.newl {
			min-height: 48px;
		}
	}
</style>
