<!-- Pages: shared left tree on every Pages screen (UX-AUDIT #8), collapsible. Phone: tree on its own page. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { invalidateAll } from '$lib/client/refresh';
	import { page } from '$app/state';
	import { prettyDay } from '$lib/time';
	import { post, apiFetch, NO_UNDO } from '$lib/client/api';
	import { createPage } from '$lib/client/newPage';
	import { treeReveal } from '$lib/client/tree.svelte';
	import NewPageMenu from '$lib/components/NewPageMenu.svelte';
	import FeatureOffBanner from '$lib/components/FeatureOffBanner.svelte';
	import { resolveFeatures } from '$lib/features';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import type { PageNode } from '$lib/types';

	let { data, children } = $props();
	const nodes = $derived(data.tree as PageNode[]);
	const templates = $derived(
		(page.data as { templates?: { id: string; title: string; icon: string | null }[] }).templates ?? [],
	);
	const kids = (id: string | null) => nodes.filter((n) => n.parentId === id);
	let open = $state<Record<string, boolean>>({});
	let hidden = $state(false);
	const cur = $derived(page.params.id ?? '');
	// keep the open page's ancestors expanded
	$effect(() => {
		let p = nodes.find((n) => n.id === cur)?.parentId;
		while (p) {
			open[p] = true;
			p = nodes.find((n) => n.id === p)?.parentId ?? null;
		}
	});
	// card 27: the Markdown import reveals the tree it just created (never closes a node)
	$effect(() => {
		for (const id of treeReveal.ids) open[id] = true;
	});
	async function create(parentId: string | null, undo = false) {
		if (parentId) open[parentId] = true;
		const id = await createPage(parentId);
		if (!id || !undo) return;
		showToast('Created page', {
			undo: async () => {
				try {
					await apiFetch('DELETE', `/api/pages/${id}`, undefined, NO_UNDO);
					// the new page is in Trash now: leave its route before the refresh can 404
					if (page.url.pathname === `/pages/${id}`) await goto('/pages');
					await invalidateAll();
				} catch (e) {
					showError(e);
				}
			},
		});
	}
	async function createDb() {
		try {
			const r = await post<{ database: { pageId: string } }>('/api/databases', { title: 'Database' });
			await invalidateAll();
			await goto(`/pages/${r.database.pageId}`);
		} catch (e) {
			showError(e);
		}
	}
	const onIndex = $derived(page.url.pathname === '/pages');
	const onPrint = $derived(page.url.pathname.endsWith('/print'));
	// phone All pages (wireframe MPages): search titles + 5 recent
	let q = $state('');
	const hits = $derived(
		q.trim()
			? nodes.filter((n) => (n.title || 'Untitled').toLowerCase().includes(q.trim().toLowerCase()))
			: [],
	);
	const recent = $derived((data.recent ?? []) as { id: string; title: string; lastOpenedAt: string }[]);
	/** "2 Dec" */
	const shortDay = (iso: string) =>
		prettyDay(iso, page.data.user?.timezone ?? 'Asia/Kuala_Lumpur')
			.split(' ')
			.slice(1, 3)
			.join(' ');
	const pinned = $derived(new Set(((page.data.pins ?? []) as { id: string }[]).map((p) => p.id)));
	const features = $derived(resolveFeatures(page.data.user?.features));
	const tools = $derived(
		[
			{
				href: '/pages/graph',
				label: 'Knowledge graph',
				tip: 'Every page and its links',
				show: features.graph,
			},
			{ href: '/pages/shared', label: 'Shared with me', tip: 'Pages from other people', show: true },
			{ href: '/pages/archive', label: 'Archive', tip: 'Hidden but kept', show: true },
			{ href: '/pages/trash', label: 'Trash', tip: 'Deleted, restorable for 30 days', show: true },
		].filter((t) => t.show),
	);
</script>

{#if onPrint}
	{@render children()}
{:else}
	{#if page.url.pathname !== '/pages/graph'}<FeatureOffBanner feature="pages" />{/if}
	<div class="wrap" class:index={onIndex}>
		{#if onIndex}
			<section class="phonehead" aria-labelledby="all-h">
				<h1 id="all-h">All pages</h1>
				<label class="find"
					><span class="sr-only">Search pages</span><input
						type="search"
						placeholder="Search pages"
						bind:value={q}
					/></label
				>
				<p class="hint">
					In a page, type / for blocks and [[ to link a page. Tap Search in the top bar to search the text
					inside pages.
				</p>
				{#if q.trim()}
					<ul class="hits" aria-label="Matching pages">
						{#each hits as n (n.id)}<li><a href="/pages/{n.id}">{n.title || 'Untitled'}</a></li>{:else}<li
								class="hint"
							>
								No page title matches. Search (top bar) looks in the text too.
							</li>{/each}
					</ul>
				{:else if recent.length}
					<h2 class="lbl">Recent</h2>
					<ul class="recent" aria-label="Recent pages">
						{#each recent as r (r.id)}
							<li>
								<a href="/pages/{r.id}"
									><b>{r.title || 'Untitled'}</b><span class="hint">{shortDay(r.lastOpenedAt)}</span></a
								>
							</li>
						{/each}
					</ul>
					<h2 class="lbl">All</h2>
				{/if}
			</section>
		{/if}
		{#if !hidden}
			<nav class="tree card" aria-label="Pages">
				<div class="head">
					<NewPageMenu {templates} pages={nodes} />
					<button
						class="mini db"
						type="button"
						aria-label="New database"
						title="A table you can filter, or view as a board or calendar"
						onclick={createDb}>+ Database</button
					>
					<button
						class="mini"
						type="button"
						aria-label="Hide page list"
						title="Hide page list"
						onclick={() => (hidden = true)}>«</button
					>
				</div>
				{#snippet branch(parent: string | null, depth: number)}
					<ul role={depth ? 'group' : 'tree'} aria-label={depth ? undefined : 'Page tree'}>
						{#each kids(parent) as n (n.id)}
							{@const has = kids(n.id).length > 0}
							<li role="treeitem" aria-expanded={has ? !!open[n.id] : undefined} aria-selected={n.id === cur}>
								<div class="row" class:on={n.id === cur} style:padding-left="{depth * 14 + 4}px">
									{#if has}
										<button
											class="mini tw"
											type="button"
											aria-label="{open[n.id] ? 'Collapse' : 'Expand'} {n.title || 'Untitled'}"
											onclick={() => (open[n.id] = !open[n.id])}>{open[n.id] ? '▾' : '▸'}</button
										>
									{:else}<span class="tw"></span>{/if}
									<a
										href="/pages/{n.id}"
										class:untitled={!n.title}
										aria-current={n.id === cur ? 'page' : undefined}
										><span class="t">{n.icon ? `${n.icon} ` : ''}{n.title || 'Untitled'}</span
										>{#if pinned.has(n.id)}<svg
												width="12"
												height="12"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												role="img"
												aria-label="Pinned to header"><path d="M12 17v5M9 10.8V4h6v6.8l3 3.2H6z" /></svg
											>{/if}</a
									>
									<button
										class="mini add"
										type="button"
										aria-label="New page inside {n.title || 'Untitled'}"
										title="New subpage"
										onclick={() => create(n.id, true)}>+</button
									>
								</div>
								{#if has && open[n.id]}{@render branch(n.id, depth + 1)}{/if}
							</li>
						{/each}
					</ul>
				{/snippet}
				<div class="tree-body">
					{#if nodes.length}{@render branch(null, 0)}{:else}<div class="hint">
							<p>
								No pages yet. Pages are notes that can link to each other and nest. Tap New page to start.
							</p>
							<button class="btn primary sm" type="button" onclick={() => create(null)}>New page</button>
						</div>{/if}
				</div>
				<div class="foot">
					{#each tools as t (t.href)}
						<a href={t.href} title={t.tip} aria-current={page.url.pathname === t.href ? 'page' : undefined}
							>{t.label}<span class="tip" aria-hidden="true">{t.tip}</span></a
						>
					{/each}
				</div>
			</nav>
		{:else}
			<button
				class="mini show"
				type="button"
				aria-label="Show page list"
				title="Show pages"
				onclick={() => (hidden = false)}>»</button
			>
		{/if}
		<section class="main">{@render children()}</section>
	</div>
{/if}

<style>
	.wrap {
		display: flex;
		gap: 24px;
		padding: 8px 24px 40px;
		max-width: none;
		margin: 0 auto;
		align-items: flex-start;
	}
	.tree {
		width: 240px;
		flex: none;
		padding: 12px;
		position: sticky;
		top: 80px;
		max-height: calc(100vh - 100px);
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.tree-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}
	.head {
		flex: none;
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 8px;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.row {
		display: flex;
		align-items: center;
		border-radius: 7px;
		min-height: 32px;
	}
	.row:hover {
		background: var(--hover);
	}
	.row.on {
		background: var(--pill-card);
	}
	.row.on a,
	.row.on .mini {
		color: var(--pill-ink);
	}
	.row a {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 5px 6px 5px 0;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--ink);
		text-decoration: none;
	}
	.row.on a {
		font-weight: 700;
	}
	.row a .t {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row a svg {
		flex: none;
		color: var(--quiet);
	}
	.untitled {
		color: var(--quiet) !important;
	}
	.tw {
		width: 24px;
		flex: none;
	}
	.mini {
		min-width: 32px;
		min-height: 32px;
		border: 1.5px solid var(--border);
		border-radius: var(--r-btn);
		background: var(--card);
		color: var(--ink);
		cursor: pointer;
		font: inherit;
		font-size: 13px;
		font-weight: 600;
	}
	.mini.db {
		padding: 0 8px;
		white-space: nowrap;
	}
	.foot .tip {
		display: none;
	}
	.mini.tw,
	.mini.add {
		min-width: 24px;
		min-height: 28px;
		border: 0;
		background: transparent;
		color: var(--quiet);
		font-size: 12px;
	}
	.mini.add {
		font-size: 14px;
		opacity: 0;
	}
	.row:hover .add,
	.row:focus-within .add {
		opacity: 1;
	}
	@media (hover: none) {
		.mini.add {
			opacity: 1;
			min-width: 48px;
			min-height: 48px;
		}
	}
	.foot {
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: 8px;
		padding-top: 8px;
		border-top: 1.5px solid var(--rule);
	}
	.foot a {
		display: flex;
		align-items: center;
		min-height: 32px;
		padding: 0 8px;
		border-radius: 7px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--ink);
		text-decoration: none;
	}
	.foot a:hover {
		background: var(--hover);
	}
	.foot a[aria-current='page'] {
		background: var(--pill-card);
		color: var(--pill-ink);
		font-weight: 700;
	}
	.hint {
		margin: 4px 8px;
	}
	.main {
		flex: 1;
		min-width: 0;
	}
	/* index, archive, trash, graph cards (the page editor has its own bar + column) */
	.main :global(.panel) {
		padding: 20px 24px;
	}
	.main :global(.panel h1) {
		margin: 0 0 6px;
		font-size: 26px;
	}
	.main :global(.panel h2) {
		font-size: 17px;
	}
	.phonehead {
		display: none;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		/* 48 dp rows (#101) */
		.row a,
		.foot a {
			min-height: 48px;
			flex-direction: column;
			align-items: stretch; /* the title gets the row's width, so it can end in "…" */
			justify-content: center;
		}
		.foot .tip {
			display: block;
			font-size: max(var(--fs-min), 11px);
			font-weight: 400;
			color: var(--quiet);
		}
		.phonehead {
			display: flex;
			flex-direction: column;
			gap: 8px;
			width: 100%;
			min-width: 0;
		}
		.phonehead h1 {
			margin: 4px 0 0;
			font-size: 20px;
		}
		.find {
			display: block;
		}
		.find input {
			width: 100%;
			box-sizing: border-box;
			min-height: 48px;
			padding: 0 12px;
			font: inherit;
			font-size: 15px;
			border: 1.5px solid var(--border);
			border-radius: 12px;
			background: var(--card);
			color: var(--ink);
		}
		.lbl {
			margin: 6px 0 0;
			font-size: max(var(--fs-min), 11px);
			font-weight: 700;
			letter-spacing: 0.06em;
			text-transform: uppercase;
			color: var(--quiet);
		}
		.recent {
			display: flex;
			gap: 10px;
			overflow-x: auto;
			scroll-snap-type: x mandatory;
			scroll-padding: 0 12px;
			margin: 0 -12px;
			padding: 2px 12px 8px;
		}
		.recent li {
			flex: none;
			scroll-snap-align: start;
		}
		.recent a {
			width: clamp(148px, 9.5em, 86vw); /* grows with big text, so words stay whole */
			min-height: 88px;
			box-sizing: border-box;
			display: flex;
			flex-direction: column;
			gap: 6px;
			padding: 10px;
			border: 1.5px solid var(--card-edge);
			border-radius: 14px;
			background: var(--card);
			box-shadow: var(--shadow-btn);
			color: var(--ink);
			text-decoration: none;
		}
		/* a 300-character title stays inside its card (#226) */
		.recent b {
			overflow: hidden;
			overflow-wrap: anywhere;
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 3;
			line-clamp: 3;
		}
		.recent .hint {
			margin-top: auto;
		}
		.hits {
			display: flex;
			flex-direction: column;
			gap: 2px;
		}
		.hits a {
			display: flex;
			align-items: center;
			min-height: 48px; /* #231 */
			padding: 0 12px;
			border-radius: 10px;
			background: var(--card);
			color: var(--ink);
			font-weight: 600;
			text-decoration: none;
		}
		.wrap {
			flex-direction: column;
			padding: 8px 12px 24px;
		}
		/* card 16: a column + align-items:flex-start would size .main to its content, and the 44 px
		   page icon would widen the whole page instead of the title taking the remaining width */
		.main {
			align-self: stretch;
		}
		.tree {
			position: static;
			width: 100%;
			max-height: none;
			overflow: visible;
		}
		.tree-body {
			overflow: visible;
		}
		.head .mini:last-child {
			display: none; /* nothing to hide it for on a phone */
		}
		/* phone: the tree IS the All pages screen; on a page it gets out of the way */
		.wrap:not(.index) .tree {
			display: none;
		}
	}
</style>
