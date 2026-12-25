<!-- Keep (FEATURES §5): side nav (notes, binders, labels, archive, trash) · search · New note · Pinned · notes · Select mode. -->
<script lang="ts">
	import GestureHint from '$lib/components/GestureHint.svelte';
	import { rowGestures } from '$lib/client/rowGestures';
	import { isPhone } from '$lib/client/phone';
	import { askConfirm, askText } from '$lib/client/dialog.svelte';
	import { afterNavigate, goto, pushState, replaceState } from '$app/navigation';
	import { invalidateAll, refreshing } from '$lib/client/refresh';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { apiFetch, ApiError, del, get, patch, post } from '$lib/client/api';
	import { queuedNotes, type Op } from '$lib/client/offline';
	import { shareSeed, takeShare } from '$lib/client/share';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { keepFocus } from '$lib/client/modal';
	import { undoLast } from '$lib/client/undo.svelte';
	import KeepNote from '$lib/components/KeepNote.svelte';
	import type { ChecklistItem, NoteDTO, UndoRef } from '$lib/types';

	let { data } = $props();
	type DisplayNote = NoteDTO & { _queuedKey?: string; _queuedFailed?: boolean; _queuedExisting?: boolean };
	let queuedOps = $state<Op[]>([]);
	function opToNote(op: Op): DisplayNote {
		const p = op.payload as Partial<NoteDTO> & { items?: ChecklistItem[] };
		const now = op.editedAt ?? new Date().toISOString();
		return {
			id: (p.id as string) || op.noteId || op.key,
			type: p.type === 'checklist' ? 'checklist' : 'text',
			title: p.title ?? '',
			body: p.body ?? '',
			color: (p.color as NoteDTO['color']) ?? null,
			pinned: !!p.pinned,
			archived: false,
			trashed: false,
			revision: op.revision ?? 0,
			createdAt: now,
			updatedAt: now,
			items: Array.isArray(p.items) ? p.items : [],
			labels: Array.isArray(p.labels) ? p.labels : [],
			binders: Array.isArray(p.binders) ? p.binders : [],
			images: [],
			_queuedKey: op.key,
			_queuedFailed: !!op.failed,
			_queuedExisting: op.noteId !== null,
		};
	}
	function mergeQueued(n: DisplayNote, op: Op): DisplayNote {
		const p = op.payload as Partial<NoteDTO> & { items?: ChecklistItem[] };
		return {
			...n,
			...(p.type !== undefined ? { type: p.type === 'checklist' ? 'checklist' : 'text' } : {}),
			...(p.title !== undefined ? { title: p.title } : {}),
			...(p.body !== undefined ? { body: p.body } : {}),
			...(p.color !== undefined ? { color: (p.color as NoteDTO['color']) ?? null } : {}),
			...(p.pinned !== undefined ? { pinned: !!p.pinned } : {}),
			...(Array.isArray(p.items) ? { items: p.items } : {}),
			...(Array.isArray(p.labels) ? { labels: p.labels } : {}),
			...(Array.isArray(p.binders) ? { binders: p.binders } : {}),
			_queuedKey: op.key,
			_queuedFailed: !!op.failed,
			_queuedExisting: true,
		};
	}
	const notes = $derived.by((): DisplayNote[] => {
		const byId = new Map(queuedOps.filter((o) => o.noteId).map((o) => [o.noteId as string, o]));
		// #818: overlay pending offline edits onto cached server notes across every scope (incl. shared)
		const server = (data.notes as DisplayNote[]).map((n) => {
			const op = byId.get(n.id);
			return op ? mergeQueued(n, op) : n;
		});
		if (data.scope !== 'active' || data.q || data.labelFilter.length || data.binder) return server;
		const ids = new Set(server.map((n) => n.id));
		// #664: include queued new notes AND any failed existing-note ops whose server note is gone (trashed/unshared)
		const pending = queuedOps
			.filter((o) => o.noteId === null || (o.failed && !ids.has(o.noteId)))
			.map(opToNote)
			.filter((n) => !ids.has(n.id));
		return [...pending, ...server];
	});
	const pinned = $derived(notes.filter((n) => n.pinned));
	const rest = $derived(notes.filter((n) => !n.pinned));
	const labelName = (id: string) => data.labels.find((l) => l.id === id)?.name ?? '';
	const binderName = $derived(data.binders.find((b) => b.id === data.binder)?.name ?? '');
	const title = $derived(
		data.scope === 'archive'
			? 'Archive'
			: data.scope === 'trash'
				? 'Trash'
				: data.scope === 'shared'
					? 'Shared with me'
					: binderName || 'Notes',
	);

	// ---------- url state ----------
	function go(p: Record<string, string | string[] | null>) {
		const u = new URL(page.url);
		for (const [k, v] of Object.entries(p)) {
			u.searchParams.delete(k);
			for (const x of Array.isArray(v) ? v : v ? [v] : []) u.searchParams.append(k, x);
		}
		u.searchParams.delete('note');
		return goto(u.pathname + u.search, { keepFocus: true, noScroll: true });
	}
	let q = $derived(data.q);
	let qt: ReturnType<typeof setTimeout> | null = null;
	function search() {
		if (qt) clearTimeout(qt);
		qt = setTimeout(() => go({ q: q.trim() || null }), 300);
	}

	// ---------- open note ----------
	let open = $state<DisplayNote | 'new' | null>(null);
	type Seed = { title: string; body: string; cut?: boolean; id?: string; done?: () => void };
	let seed = $state<Seed | undefined>(undefined);
	let fresh = $state(0); // a second share replaces an open new note: its own editor (#732)
	// an open note = one history entry: Back / edge swipe closes it and stays on Keep (owner 2026-11-14)
	let pushed = false;
	// #678: hide() clears `pushed` before calling history.back(), so remember to redo an in-flight refresh on popstate
	let closingBack = false;
	let refreshAfterBack = false;
	function show(n: DisplayNote | 'new', initial?: Seed) {
		seed = initial;
		if (n === 'new') fresh++;
		if (initial?.cut)
			showToast('Shared text was too long for one note: only the first 20,000 characters are here', {
				kind: 'error',
			});
		open = n;
		// after a reload we can already be on a note's entry: a second one would make Back do nothing
		if (!pushed && !history.state?.['sveltekit:states']?.keepNote)
			pushState('', { keepNote: n === 'new' ? 'new' : n.id });
		pushed = true;
	}
	function hide() {
		open = null;
		seed = undefined;
		deepShared = undefined;
		if (!pushed) return;
		const st = history.state?.['sveltekit:states'];
		if (st?.keepNote) {
			pushed = false;
			closingBack = true;
			refreshAfterBack = refreshing();
			history.back();
		} else if (!st?.layer) {
			pushed = false;
		}
	}
	function parseShared(u: URL): Seed | undefined {
		const [title, text, url] = ['title', 'text', 'url'].map((k) => u.searchParams.get(k));
		if (!u.searchParams.has('share') && title === null && text === null && url === null) return undefined;
		return shareSeed(title ?? '', text ?? '', url ?? '');
	}
	// what the Android app holds (#732 #734): one note at a time, the next one when this one closes
	async function openShare() {
		if (location.pathname !== '/keep') return;
		const s = await takeShare();
		if (!s) return;
		show('new', s);
		if (!s.title && !s.body) s.done();
	}
	// Back closes it. popstate, not page.state: saving refreshes the page data, which drops page.state
	onMount(() => {
		const pop = () => {
			if (closingBack) {
				const redo = refreshAfterBack || refreshing();
				closingBack = false;
				refreshAfterBack = false;
				if (redo) setTimeout(() => void invalidateAll());
				return;
			}
			// back onto the note's own entry or a layer above it = a sheet on top of it closed (#107): the note stays
			const st = history.state?.['sveltekit:states'];
			if (!st?.keepNote && !st?.layer) setTimeout(() => !open && void openShare()); // the next one waiting
			if (pushed && !open && st?.keepNote) {
				pushed = false;
				history.back();
				return;
			}
			if (!pushed || st?.keepNote || st?.layer) return;
			pushed = false;
			open = null;
			seed = undefined;
			deepShared = undefined;
			if (refreshing()) setTimeout(() => void invalidateAll());
		};
		const syncQueued = () => (queuedOps = queuedNotes());
		syncQueued();
		addEventListener('popstate', pop);
		addEventListener('lt:queue', syncQueued);
		addEventListener('lt:share', openShare);
		return () => {
			removeEventListener('lt:share', openShare);
			removeEventListener('popstate', pop);
			removeEventListener('lt:queue', syncQueued);
		};
	}); // ?note=… (search, reminders, widget), ?new (Ctrl+K, widget +, shortcut) and ?share/title/text/url (#117)
	let deepShared = $state<'view' | 'edit' | undefined>(undefined);
	afterNavigate(() => {
		const id = page.url.searchParams.get('note');
		const isNew = page.url.searchParams.has('new');
		const shared = parseShared(page.url);
		const applyDeep = (target: DisplayNote | 'new', perm?: 'view' | 'edit') => {
			const u = new URL(page.url);
			for (const k of ['note', 'new', 'share', 'title', 'text', 'url']) u.searchParams.delete(k);
			deepShared = perm;
			setTimeout(() => {
				replaceState(u, {});
				show(target, shared);
			}); // first load: afterNavigate runs before the router is ready for shallow routing
		};
		const inList = id ? notes.find((x) => x.id === id) : undefined;
		if (inList) {
			applyDeep(inList, data.shared[inList.id]?.permission);
			return;
		}
		// #705: server-loaded deepNote covers notes outside the 1000-note window (or another scope)
		if (id && data.deepNote && data.deepNote.id === id) {
			const qOp = queuedOps.find((o) => o.noteId === id);
			const dn: DisplayNote = qOp ? mergeQueued(data.deepNote, qOp) : data.deepNote;
			applyDeep(dn, data.shared[id]?.permission);
			return;
		}
		if (id && !isNew && !shared) {
			// Client-side navigation without server load fallback
			void get<{ note: NoteDTO; access: 'owner' | 'edit' | 'view' }>(`/api/keep/notes/${id}`)
				.then((r) => {
					const qOp = queuedOps.find((o) => o.noteId === r.note.id);
					const dn: DisplayNote = qOp ? mergeQueued(r.note, qOp) : r.note;
					applyDeep(dn, r.access === 'owner' ? undefined : r.access);
				})
				.catch(() => void setTimeout(() => !open && void openShare()));
			return;
		}
		if (!isNew && !shared) return void setTimeout(() => !open && void openShare());
		applyDeep('new');
	});
	const refresh = () => invalidateAll();

	// ---------- select mode (bulk) ----------
	let selecting = $state(false);
	let picked = $state<string[]>([]);
	// another list = nothing selected: what was picked may not be on screen, or not mine to change
	const listKey = $derived(JSON.stringify([data.scope, data.binder, data.labelFilter, data.q]));
	$effect(() => {
		void listKey;
		selecting = false;
		picked = [];
	});
	async function bulk(p: { archived?: boolean; trashed?: boolean }, msg: string) {
		// a note still waiting to sync is not on the server yet
		const ids = picked.filter((id) => !notes.find((n) => n.id === id)?._queuedKey);
		const skipped = picked.length - ids.length;
		const waiting = skipped ? ` · ${skipped} skipped, waiting to sync` : '';
		if (!ids.length) return showToast(`Nothing done${waiting}`);
		const titles = new Map(notes.map((n) => [n.id, n.title || 'Untitled note']));
		try {
			const { undo, count } = await post<{ undo?: UndoRef; count: number }>('/api/keep/notes/bulk', {
				ids,
				...p,
			});
			picked = [];
			selecting = false;
			await refresh();
			if (!count) return showToast(`Nothing done${waiting}`);
			showToast(`${msg} ${count}${waiting}`, {
				undo: undo
					? async () => void ((await undoLast(undo.id)) && (await refresh()))
					: undefined,
			});
		} catch (e) {
			const failed =
				e instanceof ApiError && Array.isArray((e.data as { failedIds?: unknown })?.failedIds)
					? (e.data as { failedIds: string[] }).failedIds
					: [];
			if (failed.length) {
				const drop = new Set(failed);
				picked = picked.filter((id) => !drop.has(id));
				const names = failed
					.slice(0, 3)
					.map((id) => `"${titles.get(id) ?? 'note'}"`)
					.join(', ');
				const extra = failed.length > 3 ? ` +${failed.length - 3} more` : '';
				const remaining = picked.length;
				if (!remaining) selecting = false;
				await refresh();
				showToast(`Nothing changed. Couldn't find ${names}${extra}.`, {
					kind: 'error',
					ms: 8000,
					actions: remaining ? [{ label: 'Retry', run: () => bulk(p, msg) }] : undefined,
				});
				return;
			}
			showError(e);
			await refresh();
		}
	}

	async function quick(n: NoteDTO, p: Record<string, unknown>, msg: string, undo: Record<string, unknown>) {
		try {
			const r = await patch<{ note: NoteDTO; undo?: UndoRef }>(`/api/keep/notes/${n.id}`, p);
			await refresh();
			showToast(msg, {
				undo: async () => {
					// Keep Trash Restore toast Undo sends PATCH {trashed:true} directly (retiring the journal entry)
					if (r.undo && p.trashed !== false) {
						let conflicted = false;
						if (await undoLast(r.undo.id, { onConflict: () => (conflicted = true) })) {
							await refresh();
							return;
						}
						if (!conflicted) return;
					}
					try {
						await apiFetch(
							'PATCH',
							`/api/keep/notes/${n.id}`,
							undo,
							r.undo ? { 'x-undo-retire': r.undo.id } : undefined,
						);
						await refresh();
					} catch (e) {
						showError(e);
					}
				},
			});
		} catch (e) {
			showError(e);
		}
	}
	async function forever(n: NoteDTO) {
		const msg = `Delete "${n.title || 'this note'}" for good? This can't be undone.`;
		if (!(await askConfirm(msg, { ok: 'Delete', danger: true }))) return;
		try {
			await del(`/api/keep/notes/${n.id}`);
			await refresh();
			showToast('Deleted for good');
		} catch (e) {
			showError(e);
		}
	}
	// ---------- phone gestures (#97): swipe = archive, hold = select, hold + drag = reorder ----------
	const pick = (n: NoteDTO) =>
		(picked = picked.includes(n.id) ? picked.filter((x) => x !== n.id) : [...picked, n.id]);
	// under the finger, looking through the lifted card itself
	const noteAt = (x: number, y: number) =>
		(
			document
				.elementsFromPoint(x, y)
				.map((e) => e.closest('article.note'))
				.find((e) => e && !e.classList.contains('lt-lifted')) as HTMLElement | undefined
		)?.dataset.id;
	function cardGestures(n: NoteDTO) {
		if (!isPhone() || data.scope === 'shared' || selecting) return {}; // desktop keeps its own drag + menus
		// #684: Archive and Trash support long-press to enter select mode (no swipe/drag outside active)
		if (data.scope !== 'active') {
			return {
				hold: () => {
					selecting = true;
					picked = [n.id];
				},
			};
		}
		const archive = () => quick(n, { archived: true }, 'Archived', { archived: false });
		return {
			done: archive,
			remove: archive,
			labels: { right: 'Archive', left: 'Archive' },
			hold: () => {
				selecting = true;
				picked = [n.id];
			},
			drop: async (_dy: number, x: number, y: number) => {
				const to = noteAt(x, y);
				if (!to || to === n.id) return;
				try {
					await post(`/api/keep/notes/${n.id}/move`, { before: to, binder: data.binder || undefined });
					await refresh();
				} catch (e) {
					showError(e);
				}
			},
		};
	}
	async function move(n: NoteDTO, dir: -1 | 1) {
		const list = n.pinned ? pinned : rest;
		const i = list.findIndex((x) => x.id === n.id);
		const target = dir === -1 ? list[i - 1] : list[i + 2];
		if (dir === -1 && !target) return;
		try {
			await post(`/api/keep/notes/${n.id}/move`, {
				before: target?.id ?? null,
				binder: data.binder || undefined,
			});
			await refresh();
		} catch (e) {
			showError(e);
		}
	}

	// ---------- binders + labels ----------
	async function newBinder() {
		const name = await askText('Binder name', { ok: 'Add' });
		if (!name) return;
		try {
			const r = await post<{ binder: { id: string } }>('/api/keep/binders', { name });
			await go({ binder: r.binder.id, scope: null, label: null, q: null });
		} catch (e) {
			showError(e);
		}
	}
	async function editThing(kind: 'binders' | 'labels', id: string, name: string) {
		const v = await askText(`Rename (empty = delete; notes are kept)`, { value: name, ok: 'Save' });
		if (v === null) return;
		try {
			let undo: UndoRef | undefined;
			if (v.trim()) {
				await patch(`/api/keep/${kind}/${id}`, { name: v });
				await refresh();
			} else if (await askConfirm(`Delete "${name}"? Notes stay.`, { ok: 'Delete', danger: true })) {
				undo = (await del<{ undo: UndoRef }>(`/api/keep/${kind}/${id}`)).undo;
				// #727: await filter-clearing navigation instead of calling refresh() against the old URL
				if (kind === 'binders' && data.binder === id) await go({ binder: null });
				else if (kind === 'labels' && data.labelFilter.includes(id))
					await go({ label: data.labelFilter.filter((x: string) => x !== id) });
				else await refresh();
			}
			if (undo)
				showToast(`Deleted ${kind === 'binders' ? 'binder' : 'label'} "${name}"`, {
					undo: async () => void ((await undoLast(undo.id)) && (await refresh())),
				});
		} catch (e) {
			showError(e);
		}
	}
	const toggleLabel = (id: string) =>
		go(
			// #730: like binders, picking a label from Shared switches to active scope with that label
			data.scope === 'shared'
				? { scope: null, binder: null, label: [id] }
				: {
						label: data.labelFilter.includes(id)
							? data.labelFilter.filter((x: string) => x !== id)
							: [...data.labelFilter, id],
					},
		);
</script>

<svelte:head><title>{title} · Keep · Life Tracker</title></svelte:head>

<main class="keep">
	<div class="top">
		<h1>{title}</h1>
		{#if data.scope !== 'shared'}<input
				class="search"
				type="search"
				placeholder="Search notes and checklists"
				aria-label="Search notes"
				bind:value={q}
				oninput={search}
			/>{/if}
		{#if data.scope === 'active'}<button class="btn primary newnote" type="button" onclick={() => show('new')}
				>New note</button
			>{/if}
		{#if data.scope !== 'shared'}<button
				class="btn sm selbtn"
				type="button"
				aria-pressed={selecting}
				onclick={() => ((selecting = !selecting), (picked = []))}
				>{selecting ? 'Done' : 'Select notes'}</button
			>{/if}
	</div>
	<nav class="side card" aria-label="Keep">
		<a href="/keep" class:on={data.scope === 'active' && !data.binder}>Notes</a>
		<div class="grp">
			<span class="label">Binders</span>
			{#each data.binders as b (b.id)}
				<div class="row">
					<a href="/keep?binder={b.id}" class:on={data.binder === b.id}
						>▣ {b.name} <span class="n">{b.count}</span></a
					>
					<button
						class="mini"
						type="button"
						aria-label="Rename or delete binder {b.name}"
						onclick={() => editThing('binders', b.id, b.name)}>⋯</button
					>
				</div>
			{/each}
			<button
				class="mini wide"
				type="button"
				title="A binder groups notes, like a folder."
				onclick={newBinder}>New binder</button
			>
		</div>
		<div class="grp">
			<span class="label">Labels</span>
			{#each data.labels as l (l.id)}
				<div class="row">
					<button
						type="button"
						class="lab"
						aria-pressed={data.labelFilter.includes(l.id)}
						onclick={() => toggleLabel(l.id)}>#{l.name} <span class="n">{l.count}</span></button
					>
					<button
						class="mini"
						type="button"
						aria-label="Rename or delete label {l.name}"
						onclick={() => editThing('labels', l.id, l.name)}>⋯</button
					>
				</div>
			{:else}<span class="hint">Add labels inside a note.</span>{/each}
		</div>
		<a href="/keep?scope=shared" class:on={data.scope === 'shared'}>Shared with me</a>
		<a href="/keep?scope=archive" class:on={data.scope === 'archive'}>Archive</a>
		<a href="/keep?scope=trash" class:on={data.scope === 'trash'}>Trash</a>
	</nav>

	<section class="main" use:keepFocus={'article.note'}>
		<!-- top of the notes, not a grid child: an unplaced child lands below the notes (#224) -->
		<GestureHint
			id="keep"
			text="Swipe a note sideways to archive it. Hold a note to select it; hold and drag to reorder."
		/>
		{#if data.q || data.labelFilter.length}
			<p class="filters">
				{#if data.q}Matching "{data.q}"{/if}
				{#each data.labelFilter as l (l)}<span class="tag">#{labelName(l)}</span>{/each}
				<button class="mini wide" type="button" onclick={() => ((q = ''), go({ q: null, label: null }))}
					>Clear</button
				>
				<span class="hint">· newest first</span>
			</p>
		{/if}
		{#if selecting}
			<div class="bulkbar" role="toolbar" aria-label="Selected notes">
				<span>{picked.length ? `${picked.length} selected` : 'Tap notes to select them'}</span>
				<button class="btn sm phoneonly" type="button" onclick={() => ((selecting = false), (picked = []))}
					>Done</button
				>
				{#if data.scope === 'trash'}
					<button
						class="btn sm"
						type="button"
						disabled={!picked.length}
						onclick={() => bulk({ trashed: false }, 'Restored')}>Restore</button
					>
				{:else}
					<button
						class="btn sm"
						type="button"
						disabled={!picked.length}
						onclick={() =>
							bulk(
								{ archived: data.scope !== 'archive' },
								data.scope === 'archive' ? 'Unarchived' : 'Archived',
							)}>{data.scope === 'archive' ? 'Unarchive' : 'Archive'}</button
					>
					<button
						class="btn sm"
						type="button"
						disabled={!picked.length}
						onclick={() => bulk({ trashed: true }, 'Moved to Trash:')}>Delete</button
					>
				{/if}
			</div>
		{/if}

		{#if !notes.length}
			<div class="empty card">
				{#if data.q || data.labelFilter.length}No notes match. <button
						class="mini wide"
						type="button"
						onclick={() => ((q = ''), go({ q: null, label: null }))}>Clear</button
					>
				{:else if data.scope === 'trash'}Trash is empty. Notes here are deleted for good after 30 days.
				{:else if data.scope === 'archive'}Nothing archived.
				{:else if data.scope === 'shared'}No notes shared with you yet. When someone shares one, it shows
					here.
				{:else if data.binder}This binder is empty. Open a note and tick "Binder: {binderName}" to add it.
				{:else}No notes yet. <button class="btn sm primary" type="button" onclick={() => show('new')}
						>Create one</button
					>{/if}
			</div>
		{/if}

		{#snippet card(n: DisplayNote)}
			<article
				class="note"
				data-id={n.id}
				style:--nbg={n.color ?? 'var(--card)'}
				class:tinted={!!n.color}
				class:sel={picked.includes(n.id)}
				use:rowGestures={cardGestures(n)}
			>
				{#if selecting}
					<label class="pick"
						><input
							type="checkbox"
							data-undo
							checked={picked.includes(n.id)}
							onchange={() =>
								(picked = picked.includes(n.id) ? picked.filter((x) => x !== n.id) : [...picked, n.id])}
						/> Select</label
					>
				{/if}
				<button
					type="button"
					class="open"
					onclick={() => (selecting ? pick(n) : data.scope === 'trash' ? null : show(n))}
					disabled={data.scope === 'trash' && !selecting}
				>
					<!-- not aria-label: the name must contain the visible title and text (label-in-name) -->
					<span class="sr-only">Open note </span>
					{#if n.images[0]}<img src={n.images[0].url} alt="" loading="lazy" />{/if}
					{#if n.title}<h3>{n.title}</h3>{/if}
					{#if n.type === 'checklist'}
						<ul>
							{#each n.items.slice(0, 8) as i (i.id)}<li
									class:done={i.checked}
									style:padding-left="{i.parentId ? 14 : 0}px"
								>
									{i.checked ? '☑' : '☐'}
									{i.text}
								</li>{/each}
							{#if n.items.length > 8}<li class="hint">+{n.items.length - 8} more</li>{/if}
						</ul>
					{:else}<p>{n.body.slice(0, 400)}</p>{/if}
				</button>
				{#if data.shared[n.id]}<p class="hint from">
						from {data.shared[n.id]?.owner} · {data.shared[n.id]?.permission === 'edit'
							? 'can edit'
							: 'view only'}
					</p>{/if}
				{#if n._queuedKey}<div>
						<span class="tag waiting">{n._queuedFailed ? "Couldn't sync" : 'Waiting to sync'}</span>
					</div>{/if}
				{#if n.labels.length}<div>
						{#each n.labels as l (l)}<span class="tag">#{labelName(l)}</span>{/each}
					</div>{/if}
				{#if data.scope !== 'shared' && !n._queuedKey}<div class="acts" class:trash={data.scope === 'trash'}>
						{#if data.scope === 'trash'}
							<button
								class="mini wide"
								type="button"
								onclick={() => quick(n, { trashed: false }, 'Restored', { trashed: true })}>Restore</button
							>
							<button class="mini wide" type="button" onclick={() => forever(n)}>Delete forever</button>
						{:else}
							{#if data.scope === 'active'}
								<button
									class="mini ud"
									type="button"
									aria-label="Move {n.title || 'note'} up"
									onclick={() => move(n, -1)}>↑</button
								>
								<button
									class="mini ud"
									type="button"
									aria-label="Move {n.title || 'note'} down"
									onclick={() => move(n, 1)}>↓</button
								>
								<button
									class="mini wide"
									type="button"
									aria-pressed={n.pinned}
									onclick={() =>
										quick(n, { pinned: !n.pinned }, n.pinned ? 'Unpinned' : 'Pinned', { pinned: n.pinned })}
									>{n.pinned ? 'Unpin' : 'Pin'}</button
								>
							{/if}
							<button
								class="mini wide"
								type="button"
								onclick={() =>
									quick(n, { archived: !n.archived }, n.archived ? 'Unarchived' : 'Note archived', {
										archived: n.archived,
									})}>{n.archived ? 'Unarchive' : 'Archive'}</button
							>
							<button
								class="mini wide"
								type="button"
								onclick={() => quick(n, { trashed: true }, 'Moved to Trash', { trashed: false })}
								>Delete</button
							>
						{/if}
					</div>{/if}
			</article>
		{/snippet}

		{#if pinned.length}
			<h2 class="label">Pinned</h2>
			<div class="grid">
				{#each pinned as n (n.id)}{@render card(n)}{/each}
			</div>
			{#if rest.length}<h2 class="label">Others</h2>{/if}
		{/if}
		<div class="grid">
			{#each rest as n (n.id)}{@render card(n)}{/each}
		</div>
	</section>
</main>

{#if open}
	{#key open === 'new' ? `new ${fresh}` : open.id}
		<KeepNote
			note={open === 'new' ? null : open}
			seed={open === 'new' ? seed : undefined}
			queuedKey={open !== 'new' ? open._queuedKey : undefined}
			queuedExisting={open !== 'new' ? open._queuedExisting : undefined}
			labels={data.labels}
			binders={data.binders}
			colors={data.colors}
			shared={open !== 'new' ? (data.shared[open.id]?.permission ?? deepShared) : undefined}
			onclose={hide}
			onchanged={refresh}
		/>
	{/key}
{/if}

<style>
	/* desktop: tree left, title + list right · phone (wireframe MKeep): title, search, chip row, notes */
	.keep {
		display: grid;
		grid-template-columns: 240px minmax(0, 1fr);
		grid-template-areas: 'side top' 'side main';
		grid-template-rows: auto 1fr;
		gap: 12px 24px;
		padding: 8px 24px 40px;
		max-width: none;
		margin: 0 auto;
		align-items: start;
	}
	.top {
		grid-area: top;
	}
	.side {
		grid-area: side;
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		position: sticky;
		top: 80px;
	}
	.side a,
	.lab {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: 1;
		min-height: 28px;
		padding: 4px 10px;
		border-radius: 999px;
		font-size: 14px;
		color: var(--ink);
		text-decoration: none;
		background: none;
		border: 0;
		font: inherit;
		cursor: pointer;
		text-align: left;
		overflow-wrap: anywhere;
	}
	.side a.on,
	.lab[aria-pressed='true'] {
		background: var(--pill);
		color: var(--pill-ink);
		font-weight: 600;
	}
	.grp {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 8px 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.n {
		margin-left: auto;
		font-size: max(var(--fs-min), 11px);
		color: var(--muted);
	}
	.main {
		grid-area: main;
		min-width: 0;
	}
	.top {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}
	.top h1 {
		margin: 0 8px 0 0;
		font-size: 22px;
	}
	.search {
		flex: 1;
		min-width: 180px;
		min-height: 36px;
		padding: 0 12px;
		border-radius: 999px;
		border: 1.5px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
	}
	.phoneonly {
		display: none;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.phoneonly {
			display: inline-flex;
		}
	}
	.filters,
	.bulkbar {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
		font-size: 13px;
	}
	.grid {
		columns: 240px;
		column-gap: 16px;
		margin-top: 12px;
	}
	.note {
		break-inside: avoid;
		margin: 0 0 16px;
		border: 1.5px solid var(--border);
		border-radius: 12px;
		padding: 10px 12px;
		background: var(--nbg);
		font-size: 13px;
		line-height: 1.45;
	}
	.note.tinted {
		color: #00003d;
		--ink: #00003d;
		--quiet: #43436b;
		--card: rgb(255 255 255 / 0.6);
	}
	.note.sel {
		outline: 3px solid var(--accent);
	}
	.open {
		display: block;
		width: 100%;
		text-align: left;
		background: none;
		border: 0;
		padding: 0;
		min-height: 24px; /* #299: a title-only card is one 18 px line */
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.open:disabled {
		cursor: default;
	}
	.note {
		transition: transform var(--t-fast) var(--ease);
	}
	.note:has(.open:active:not(:disabled)) {
		transform: scale(0.98); /* press feedback before the editor opens */
	}
	.open img {
		width: 100%;
		border-radius: 8px;
		margin-bottom: 6px;
	}
	.open h3 {
		margin: 0 0 4px;
		font-size: 14px;
		overflow-wrap: anywhere; /* #226: a long unbroken title wraps inside the card */
	}
	.open p {
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.open ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.open li {
		overflow-wrap: anywhere; /* #615: long unbroken checklist words wrap inside the card at 320 px */
	}
	.open li.done {
		text-decoration: line-through;
		opacity: 0.7;
	}
	.tag {
		display: inline-block;
		font-size: max(var(--fs-min), 11px);
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid #6b6b8f;
		margin: 6px 4px 0 0;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 8px;
		opacity: 0;
	}
	.note:hover .acts,
	.note:focus-within .acts {
		opacity: 1;
	}
	@media (hover: none) {
		.acts {
			opacity: 1;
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
	.pick {
		display: flex;
		gap: 6px;
		font-size: 12px;
		margin-bottom: 4px;
	}
	.empty {
		padding: 24px;
		margin-top: 16px;
		text-align: center;
	}
	h2.label {
		margin: 16px 0 0;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		/* the bar's + makes the note on phone (#93): one create button per screen */
		.newnote,
		/* hold a card selects (#97) */
		.selbtn {
			display: none;
		}
		/* ↑ ↓: hold + drag on phone; kept for TalkBack (#97) */
		.ud {
			position: absolute !important;
			width: 1px !important;
			min-width: 0 !important;
			height: 1px !important;
			min-height: 0 !important;
			padding: 0;
			overflow: hidden;
			clip-path: inset(50%);
			border: 0 !important;
		}
		.open {
			min-height: 48px;
		}
		.keep {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: 'top' 'side' 'main';
			grid-template-rows: auto;
			gap: 10px;
			padding: 4px 16px 24px;
		}
		.top h1 {
			flex: 1;
			font-size: 28px;
		}
		.top .search {
			order: 3;
			flex: 1 1 100%;
			min-height: 48px;
		}
		/* one swipe row of chips: Notes · binders · labels · Shared · Archive · Trash */
		.side {
			position: static;
			width: auto;
			flex-direction: row;
			flex-wrap: nowrap;
			align-items: center;
			gap: 6px;
			overflow-x: auto;
			margin: 0 -16px;
			padding: 2px 16px 4px;
			background: none;
			border: 0;
			box-shadow: none;
			border-radius: 0;
		}
		.grp {
			flex-direction: row;
			flex-wrap: nowrap;
			gap: 6px;
			margin: 0;
		}
		.grp .label,
		.grp .hint {
			display: none;
		}
		.side a,
		.lab,
		.mini.wide {
			flex: none;
			white-space: nowrap;
			min-height: 48px;
			padding: 0 14px;
			border: 1.5px solid var(--border);
			border-radius: 999px;
			background: var(--card);
			font-size: 13px;
			font-weight: 600;
			overflow-wrap: normal;
		}
		.side a.on,
		.lab[aria-pressed='true'] {
			background: var(--pill-card);
		}
		.row {
			flex: none;
		}
		.grid {
			columns: 2;
			column-gap: 10px;
		}
		.note {
			margin-bottom: 10px;
		}
		/* phone: Pin / Archive / Delete live inside the note; the card keeps ↑ ↓ only */
		.acts:not(.trash) .wide {
			display: none;
		}
	}
	/* a long binder or label name ends in "…" inside its chip */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.side a,
		.lab {
			display: block;
			max-width: 75vw;
			line-height: 45px; /* one line in the 48 dp chip, a long name ends in "…" */
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}
</style>
