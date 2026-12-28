<!-- Ctrl+K / Cmd+K (UX-AUDIT #9, UX-4): search pages, notes, planner items + jump to actions. Mine only. -->
<script lang="ts">
	import { backCloses, leave } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { goto } from '$app/navigation';
	import { ApiError, get, post } from '$lib/client/api';
	import { leavingSheet, openItem } from '$lib/client/peek.svelte';
	import { showError } from '$lib/client/toast.svelte';
	import { tick } from 'svelte';
	import { prettyDate } from '$lib/time';
	import { isPhone, finePointer } from '$lib/client/phone';
	import { page } from '$app/state';
	import { resolveFeatures } from '$lib/features';

	let { onquickadd, onopen }: { onquickadd?: () => void; onopen?: () => void } = $props();
	const features = $derived(resolveFeatures(page.data.user?.features));

	interface Row {
		group: 'Actions' | 'Pages' | 'Notes' | 'Planner' | 'Recent';
		label: string;
		sub?: string;
		run: () => void | Promise<void>;
		go?: { to?: string; item?: string }; // a result (not an action): remembered as a phone recent
	}
	let open = $state(false);
	let q = $state('');
	let sel = $state(0);
	let includeArchived = $state(false);
	let results = $state<Row[]>([]);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let settledKey = $state('');
	let pendingEnter = $state(false);
	let input: HTMLInputElement | undefined = $state();

	const queryKey = (term: string, arch: boolean) => `${arch ? '1' : '0'}:${term}`;
	const clampSel = (i: number, len: number) => (len <= 0 ? 0 : Math.max(0, Math.min(len - 1, i)));
	const safeSel = $derived(clampSel(sel, results.length));
	const activeId = $derived(results.length > 0 ? `cmdk-${safeSel}` : undefined);

	const ACTIONS = $derived(
		[
			{ group: 'Actions' as const, label: 'Quick add', sub: 'N', show: features.calendar, run: () => onquickadd?.() },
			{ group: 'Actions' as const, label: 'New note', show: features.notes, run: () => goto('/notes?new=1') },
			{ group: 'Actions' as const, label: 'New page', show: features.pages, run: async () => { const r = await post<{ page: { id: string } }>('/api/pages', { parentId: null }); await goto(`/pages/${r.page.id}`); } },
			{ group: 'Actions' as const, label: 'Go to Home', show: features.calendar, run: () => goto('/') },
			{ group: 'Actions' as const, label: 'Go to Week', show: features.calendar, run: () => goto('/week') },
			{ group: 'Actions' as const, label: 'Go to Notes', show: features.notes, run: () => goto('/notes') },
			{ group: 'Actions' as const, label: 'Go to Pages', show: features.pages, run: () => goto('/pages') },
			{ group: 'Actions' as const, label: 'Pages archive', show: features.pages, run: () => goto('/pages/archive') },
			{ group: 'Actions' as const, label: 'Knowledge graph', show: features.pages && features.graph, run: () => goto('/pages/graph') },
			{ group: 'Actions' as const, label: 'Settings', show: true, run: () => goto('/settings/preferences') },
		].filter((a) => a.show),
	); // prettier-ignore

	// phone (#99): full screen, no desktop actions or key hints; empty box = recent results, then
	// Planner · Keep · Pages
	let phone = $state(false);
	const RECENT = 'lt-search-recent';
	type Saved = Pick<Row, 'group' | 'label' | 'sub' | 'go'>;
	const revive = (r: Saved): Row => ({
		...r,
		run: () => (r.go?.item ? openItem(r.go.item) : goto(r.go?.to ?? '/')),
	});
	const visibleRecent = (r: Saved) =>
		r.go?.item
			? features.calendar
			: r.go?.to?.startsWith('/pages')
				? features.pages
				: r.go?.to?.startsWith('/notes')
					? features.notes
					: true;
	function readRecent(): Saved[] {
		try {
			return JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Saved[];
		} catch {
			return [];
		}
	}
	function recent(): Row[] {
		return readRecent().filter(visibleRecent).map(revive);
	}
	function remember(r: Row) {
		try {
			const keep = readRecent().filter((x) => x.label !== r.label || x.group !== r.group);
			const out = [r, ...keep].slice(0, 8).map(({ group, label, sub, go }) => ({ group, label, sub, go }));
			localStorage.setItem(RECENT, JSON.stringify(out));
		} catch {
			/* private mode: no recents */
		}
	}
	const start = () => (phone ? recent().map((r) => ({ ...r, group: 'Recent' as const })) : ACTIONS);

	let seq = 0;
	let t: ReturnType<typeof setTimeout> | null = null;
	function clearTimer() {
		if (t) {
			clearTimeout(t);
			t = null;
		}
	}
	function close() {
		clearTimer();
		seq++;
		pendingEnter = false;
		loading = false;
		open = false;
	}
	export async function show() {
		onopen?.();
		clearTimer();
		seq++;
		pendingEnter = false;
		loading = false;
		error = null;
		open = true;
		phone = isPhone();
		q = '';
		sel = 0;
		results = start();
		settledKey = queryKey('', includeArchived);
		await tick();
		input?.focus();
	}
	function onInput() {
		sel = 0;
		error = null;
		pendingEnter = false;
		clearTimer();
		const term = q.trim();
		if (!term) {
			seq++;
			loading = false;
			results = start();
			settledKey = queryKey('', includeArchived);
			return;
		}
		seq++;
		loading = true;
		t = setTimeout(() => {
			t = null;
			void run();
		}, 150);
	}
	function runNow() {
		clearTimer();
		error = null;
		pendingEnter = false;
		void run();
	}
	async function run() {
		const n = ++seq;
		const term = q.trim();
		const key = queryKey(term, includeArchived);
		const acts = phone ? [] : ACTIONS.filter((a) => a.label.toLowerCase().includes(term.toLowerCase()));
		if (!term) {
			loading = false;
			error = null;
			pendingEnter = false;
			results = start();
			settledKey = key;
			sel = clampSel(sel, results.length);
			return;
		}
		loading = true;
		error = null;
		try {
			const r = await get<{ hits: { kind: 'page' | 'note'; id: string; title: string; snippet: string; archived: boolean }[]; items: { id: string; title: string; date: string | null }[] }>(
				`/api/search?q=${encodeURIComponent(term)}${includeArchived ? '&archived=1' : ''}`,
			); // prettier-ignore
			if (n !== seq) return;
			const pages = r.hits
				.filter((h) => h.kind === 'page')
				.map((h): Row =>
					revive({
						group: 'Pages',
						label: h.title || 'Untitled',
						sub: (h.archived ? 'archived · ' : '') + h.snippet,
						go: { to: `/pages/${h.id}` },
					}),
				);
			const notes = r.hits
				.filter((h) => h.kind === 'note')
				.map((h): Row =>
					revive({
						group: 'Notes',
						label: h.title || h.snippet || 'Note',
						sub: h.archived ? 'archived' : h.title ? h.snippet : '',
						go: { to: `/notes?${h.archived ? 'scope=archive&' : ''}note=${h.id}` },
					}),
				);
			const plan = r.items.map((i): Row =>
				revive({
					group: 'Planner',
					label: i.title,
					sub: i.date ? prettyDate(i.date) : 'no date',
					go: { item: i.id },
				}),
			);
			const next = phone ? [...plan, ...notes, ...pages] : [...acts, ...pages, ...notes, ...plan];
			results = next;
			sel = clampSel(sel, next.length);
			settledKey = key;
			loading = false;
			error = null;
			if (pendingEnter) {
				pendingEnter = false;
				if (open && next.length > 0) void pick(next[sel]);
			}
		} catch (e) {
			if (n !== seq) return;
			results = [];
			sel = 0;
			pendingEnter = false;
			loading = false;
			settledKey = key;
			error =
				e instanceof ApiError && e.code === 'offline'
					? "You're offline. Could not search."
					: e instanceof Error
						? e.message
						: 'Search failed. Try again.';
		}
	}
	async function pick(r: Row | undefined) {
		if (!r) return;
		close();
		if (phone && r.go) remember(r);
		const away = r.go ? !!r.go.to : r.label !== 'Quick add';
		// another screen: an open item sheet goes first. Counted before `open = false` takes the palette's layer
		const run = away ? leavingSheet(() => void r.run()) : r.run;
		if (away) leave(); // a goto: its entry replaces the palette's Back entry
		try {
			await run();
		} catch (e) {
			showError(e);
		}
	}
	function onKey(e: KeyboardEvent) {
		if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
		e.preventDefault();
		if (e.key === 'ArrowDown') sel = clampSel(safeSel + 1, results.length);
		else if (e.key === 'ArrowUp') sel = clampSel(safeSel - 1, results.length);
		else if (error) runNow();
		else if (loading || settledKey !== queryKey(q.trim(), includeArchived)) {
			pendingEnter = true;
			if (t) {
				clearTimer();
				void run();
			}
		} else void pick(results[safeSel]);
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) {
			e.preventDefault(); // also inside text fields: browsers' own Ctrl+K is the address bar
			if (open) close();
			else void show();
		}
	}}
/>

{#if open}
	<div class="scrim" role="presentation" onclick={close}></div>
	<div
		use:backCloses={close}
		use:modal={close}
		class="pal card"
		role="dialog"
		aria-modal="true"
		aria-label="Search and go"
	>
		<div class="top">
			<button class="close" type="button" aria-label="Close search" onclick={close}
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
			<input
				bind:this={input}
				bind:value={q}
				oninput={onInput}
				onkeydown={onKey}
				placeholder={phone
					? 'Search planner, notes, pages'
					: 'Search pages, notes, planner… or type an action'}
				aria-label="Search"
				role="combobox"
				aria-expanded="true"
				aria-controls="cmdk-list"
				aria-activedescendant={activeId}
				enterkeyhint="search"
			/>
		</div>
		<label class="arch"
			><input type="checkbox" bind:checked={includeArchived} onchange={runNow} /> Include archived</label
		>
		{#if loading && q.trim()}<p class="hint status" role="status">Searching…</p>{/if}
		{#if error}
			<div class="err" role="alert">
				<span>{error}</span>
				<button class="btn sm retry" type="button" onclick={runNow}>Retry</button>
			</div>
		{/if}
		<div id="cmdk-list" role="listbox" aria-label="Results" aria-busy={loading} class:loading>
			{#each results as r, i (i)}
				{#if i === 0 || results[i - 1]?.group !== r.group}<div class="grp">
						{r.group}
					</div>{/if}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					id="cmdk-{i}"
					role="option"
					tabindex="-1"
					class:is-action={r.group === 'Actions'}
					aria-selected={i === safeSel}
					onmouseenter={() => (sel = i)}
					onclick={() => pick(r)}
				>
					<span class="l">{r.label}</span>{#if r.sub}<span class="s">{r.sub}</span>{/if}
				</div>
			{:else}
				{#if !error && !loading}
					<p class="hint">
						{phone && !q
							? 'Type to search planner, notes and pages. What you open shows up first next time.'
							: `Nothing found${q ? ` for "${q}"` : ''}.`}
					</p>
				{/if}
			{/each}
		</div>
		{#if $finePointer}<p class="hint keys">↑↓ move · Enter open · Esc close</p>{/if}
	</div>
{/if}

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 106;
		background: var(--scrim, rgb(0 0 0 / 0.3));
	}
	.pal {
		position: fixed;
		top: 12vh;
		left: 50%;
		translate: -50% 0;
		z-index: 107;
		width: min(620px, 94vw);
		max-height: 70vh;
		display: flex;
		flex-direction: column;
		padding: 12px;
		gap: 6px;
	}
	.top {
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.close {
		display: none;
	}
	.top > input {
		flex: 1;
		min-width: 0;
		box-sizing: border-box;
		min-height: 44px;
		padding: 0 14px;
		font: inherit;
		font-size: 16px;
		border-radius: 10px;
		border: 1.5px solid var(--border);
		background: var(--card);
		color: var(--ink);
	}
	.arch {
		min-height: 24px;
		font-size: 12px;
		display: flex;
		gap: 6px;
		align-items: center;
	}
	[role='listbox'] {
		overflow-y: auto;
	}
	[role='listbox'].loading {
		opacity: 0.55;
		pointer-events: none;
	}
	.status {
		margin: 0;
		padding: 0 4px;
	}
	.err {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 10px;
		border-radius: 8px;
		font-size: 13px;
		background: var(--exam-bg);
		color: var(--exam-ink);
	}
	.retry {
		flex: none;
		min-height: 32px;
	}
	.grp {
		font-size: max(var(--fs-min), 11px);
		font-weight: 700;
		text-transform: uppercase;
		color: var(--muted);
		padding: 8px 8px 2px;
	}
	[role='option'] {
		display: flex;
		flex-direction: column;
		padding: 6px 10px;
		border-radius: 8px;
		cursor: pointer;
	}
	[role='option'].is-action {
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	[aria-selected='true'] {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.l {
		font-size: 14px;
	}
	.s {
		font-size: 12px;
		color: var(--muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.keys {
		margin: 0;
	}
	/* phone (#99): a full screen of its own, over the tab bar; big rows for a thumb */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.pal {
			inset: 0;
			top: 0;
			translate: none;
			width: auto;
			max-height: none;
			border-radius: 0;
			border: 0;
			padding: calc(8px + env(safe-area-inset-top)) calc(12px + env(safe-area-inset-right))
				calc(8px + env(safe-area-inset-bottom)) calc(12px + env(safe-area-inset-left));
		}
		.close {
			display: grid;
			place-items: center;
			flex: none;
			width: 48px;
			height: 48px;
			border: 0;
			background: none;
			color: var(--ink);
			cursor: pointer;
		}
		.top > input {
			min-height: 48px;
		}
		.arch {
			min-height: 48px;
			font-size: 14px;
		}
		.arch input {
			width: 20px;
			height: 20px;
		}
		.retry {
			min-height: 48px;
			min-width: 72px;
		}
		[role='listbox'] {
			flex: 1;
		}
		[role='option'] {
			min-height: 56px;
			justify-content: center;
			padding: 6px 12px;
		}
		.l {
			font-size: 16px;
		}
		.s {
			font-size: 13px;
		}
	}
</style>
