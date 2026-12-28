<!-- Card 22 (D-V4-34, DESIGN §2.6, board D-P5): sidebar New page ▾ — Blank page, From template ▸, Put under. -->
<script lang="ts">
	import { menu } from '$lib/client/modal';
	import { createFromTemplate, createPage, createStarter } from '$lib/client/newPage';
	import { STARTERS, type StarterKind } from '$lib/starters';
	import type { PageNode } from '$lib/types';
	import MarkdownImport from './MarkdownImport.svelte';

	let {
		templates,
		pages,
	}: {
		templates: { id: string; title: string; icon: string | null }[];
		pages: PageNode[];
	} = $props();

	let open = $state(false);
	let tplOpen = $state(false);
	let startersOpen = $state(false);
	let importing = $state(false);
	let busy = $state(false);
	let busyKind = $state<StarterKind | ''>('');
	let chosen = $state<{ id: string; title: string; icon: string | null } | null>(null);
	let parentId = $state('');
	let at = $state({ top: 0, left: 0 });
	let btn: HTMLButtonElement | undefined = $state();
	let pop: HTMLDivElement | undefined = $state();
	let putSelect: HTMLSelectElement | undefined = $state();

	// keyboard: the menu takes focus, Esc closes, choosing a template moves focus to Put under
	$effect(() => {
		if (open) pop?.querySelector<HTMLElement>('[role="menuitem"], select, button')?.focus();
	});
	$effect(() => {
		if (open && chosen) putSelect?.focus();
	});

	function close() {
		open = false;
		tplOpen = false;
		startersOpen = false;
		chosen = null;
		parentId = '';
	}
	function toggle() {
		if (open) return close();
		const r = btn?.getBoundingClientRect();
		at = { top: (r?.bottom ?? 0) + 6, left: r?.left ?? 0 };
		open = true;
	}
	async function blank() {
		close();
		await createPage(null);
	}
	async function create() {
		if (!chosen) return;
		const t = chosen.id;
		const parent = parentId || null;
		close();
		await createFromTemplate(t, parent);
	}
	/** card 26 (D-V4-48): the row is disabled while the one call runs, so a double tap makes one page */
	async function starter(kind: StarterKind) {
		if (busy) return;
		busy = true;
		busyKind = kind;
		try {
			await createStarter(kind);
		} finally {
			busy = false;
			busyKind = '';
			close();
		}
	}
	/** every page the tree can reach, indented by depth (a template's subpages are not offered: not in the tree) */
	const flat = $derived.by(() => {
		const out: { n: PageNode; d: number }[] = [];
		const walk = (parent: string | null, d: number) => {
			for (const n of pages.filter((x) => x.parentId === parent)) {
				out.push({ n, d });
				walk(n.id, d + 1);
			}
		};
		walk(null, 0);
		return out;
	});
</script>

<div class="npm">
	<button
		class="btn primary sm grow"
		type="button"
		bind:this={btn}
		aria-haspopup="menu"
		aria-expanded={open}
		onclick={toggle}>New page ▾</button
	>
	{#if open}
		<div
			class="pop card"
			role="menu"
			aria-label="New page"
			tabindex="-1"
			style:top="{at.top}px"
			style:left="{at.left}px"
			bind:this={pop}
			use:menu={close}
		>
			{#if !chosen}
				<button role="menuitem" type="button" onclick={blank}>Blank page</button>
				<div class="item" role="none">
					<button
						role="menuitem"
						type="button"
						aria-haspopup="menu"
						aria-expanded={tplOpen}
						onclick={() => (tplOpen = !tplOpen)}>My templates ▸</button
					>
					{#if tplOpen}
						<div class="sub" role="menu" aria-label="Templates">
							{#each templates as t (t.id)}
								<button role="menuitem" type="button" onclick={() => (chosen = t)}
									>{t.icon ? `${t.icon} ` : ''}{t.title || 'Untitled'}</button
								>
							{:else}
								<div role="group" aria-label="No templates">
									<p class="empty">No templates yet. Open a page, then choose ⋯ › Save as template.</p>
								</div>
							{/each}
						</div>
					{/if}
				</div>
				<!-- owner review: importing is a way to make pages, so it lives here as well as page ⋯ -->
				<button role="menuitem" type="button" onclick={() => (close(), (importing = true))}
					>Import Markdown…</button
				>
				<!-- card 26 (D-V4-48): code-defined starters, always listed; each tap makes one normal page -->
				<div class="item" role="none">
					<button
						role="menuitem"
						type="button"
						aria-haspopup="menu"
						aria-expanded={startersOpen}
						onclick={() => (startersOpen = !startersOpen)}>Ready-made templates ▸</button
					>
					{#if startersOpen}
						<div class="sub" role="menu" aria-label="Starter templates">
							{#each STARTERS as s (s.kind)}
								<button
									role="menuitem"
									type="button"
									disabled={busy}
									aria-busy={busyKind === s.kind}
									onclick={() => starter(s.kind)}
									>{s.name}<small>{busyKind === s.kind ? 'Creating…' : s.desc}</small></button
								>
							{/each}
						</div>
					{/if}
				</div>
			{:else}
				<div class="putbox" role="group" aria-label="Page placement">
					<p class="lbl">From “{chosen.title || 'Untitled'}”</p>
					<label class="put">
						Put under
						<select bind:this={putSelect} bind:value={parentId}>
							<option value="">Top level</option>
							{#each flat as f (f.n.id)}
								<option value={f.n.id}>{'\u00a0'.repeat(f.d * 2)}{f.n.title || 'Untitled'}</option>
							{/each}
						</select>
					</label>
					<div class="row">
						<button class="btn sm" type="button" onclick={() => (chosen = null)}>Cancel</button>
						<button class="btn primary sm" type="button" onclick={create}>Create</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</div>

{#if importing}
	<MarkdownImport tree={pages} currentId="" onclose={() => (importing = false)} />
{/if}

<svelte:window onscroll={() => open && close()} onresize={() => open && close()} />

<style>
	.npm {
		flex: 1;
		min-width: 0;
	}
	.grow {
		width: 100%;
	}
	.pop {
		position: fixed;
		z-index: 40;
		width: 260px;
		padding: 4px;
		display: flex;
		flex-direction: column;
	}
	.pop button {
		text-align: left;
		min-height: 32px;
		padding: 0 10px;
		background: none;
		border: 0;
		border-radius: 6px;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	.pop button:hover {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.pop button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.sub button {
		padding: 4px 10px;
	}
	.sub small {
		display: block;
		margin: 2px 0 0;
		color: var(--quiet);
		font-size: 12px;
	}
	.sub {
		display: flex;
		flex-direction: column;
		margin: 2px 0 2px 10px;
		padding-left: 4px;
		border-left: 1.5px solid var(--rule);
	}
	/* the menuitem + its submenu wrapper stays out of the a11y tree (role=none), not out of the layout */
	.item {
		display: contents;
	}
	.putbox {
		display: flex;
		flex-direction: column;
	}
	.empty {
		margin: 4px 10px 6px;
		font-size: 12px;
		color: var(--faint);
	}
	.lbl {
		margin: 6px 10px 2px;
		font-size: 12px;
		color: var(--quiet);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.put {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 4px 10px;
		font-size: 13px;
	}
	.put select {
		min-height: 32px;
		max-width: 100%;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
		font: inherit;
	}
	.row {
		display: flex;
		gap: 6px;
		justify-content: flex-end;
		margin: 4px 10px 6px;
	}
	/* the sidebar's New page entry is desktop only: the phone bar's + opens the Add sheet */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.npm {
			display: none;
		}
	}
</style>
