<!-- Knowledge graph (FEATURES PG-GRAPH, ADR-007): sigma (WebGL) + own layout worker. Read-only: dragging a node only
     moves it on screen. Archived pages drawn grey + "archived", with a toggle. Keyboard: list view, or arrows on the graph. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import GraphView from '$lib/components/GraphView.svelte';
	import FeatureOffBanner from '$lib/components/FeatureOffBanner.svelte';
	import type { GraphDTO } from '$lib/types';

	let { data } = $props();
	const g0 = $derived(data.graph as GraphDTO);
	let showLinks = $state(true);
	let showParents = $state(true);
	let showArchived = $state(true);
	let around = $state(false);
	let list = $state(false);
	let selected = $state<string | null>(null);
	const archivedCount = $derived(g0.nodes.filter((n) => n.archived).length);
	const byId = $derived(new Map(g0.nodes.map((n) => [n.id, n])));
	const counts = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fresh inside $derived, never mutated after
		const out = new Map<string, number>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fresh inside $derived, never mutated after
		const inn = new Map<string, number>();
		for (const e of g0.edges) {
			if (e.relation !== 'link') continue;
			out.set(e.source, (out.get(e.source) ?? 0) + 1);
			inn.set(e.target, (inn.get(e.target) ?? 0) + 1);
		}
		return { out, inn };
	});
	const title = (id: string) => byId.get(id)?.title || 'Untitled';
	const near = $derived.by(() => {
		if (!around || !selected) return null;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fresh inside $derived, never mutated after
		const s = new Set([selected]);
		for (const e of g0.edges) {
			if (e.source === selected) s.add(e.target);
			if (e.target === selected) s.add(e.source);
		}
		return s;
	});
	const visible = (id: string) => {
		const n = byId.get(id);
		return !!n && (showArchived || !n.archived) && (!near || near.has(id));
	};
	const sel = $derived(selected ? byId.get(selected) : undefined);
	const rel = $derived.by(() => {
		if (!selected) return null;
		const of = (f: (e: GraphDTO['edges'][number]) => string | null) => [...new Set(g0.edges.map(f).filter((x): x is string => !!x))]; // prettier-ignore
		return {
			children: of((e) => (e.relation === 'parent' && e.source === selected ? e.target : null)),
			linksTo: of((e) => (e.relation === 'link' && e.source === selected ? e.target : null)),
			linkedFrom: of((e) => (e.relation === 'link' && e.target === selected ? e.source : null)),
		};
	});

	function select(id: string | null) {
		selected = id;
	}

	onMount(() => {
		list = matchMedia('(max-width: 699px)').matches; // phone: the list is the graph (DESIGN §10 fallback)
	});
</script>

<svelte:head><title>Graph · Pages · DudiAri</title></svelte:head>

<FeatureOffBanner feature="graph" />
<section class="card panel gv">
	<div class="top">
		<h1>Knowledge graph</h1>
		<p class="hint lead">
			Each dot is a page. Lines show links and nesting. Pick a page to see what it connects to.
		</p>
		<fieldset class="show">
			<legend class="label">Show</legend>
			<label><input type="checkbox" bind:checked={showLinks} /> <span class="sw link"></span>Page links</label
			>
			<label
				><input type="checkbox" bind:checked={showParents} /> <span class="sw par"></span>Parent / child</label
			>
			<label
				><input type="checkbox" bind:checked={showArchived} /> <span class="sw arch"></span>Archived pages ({archivedCount})</label
			>
		</fieldset>
		<div class="scope">
			<label for="graph-scope">Pages</label>
			<select id="graph-scope" title={selected ? undefined : 'Select a page first'} bind:value={around}>
				<option value={false}>All pages</option>
				<option value={true} disabled={!selected}
					>Only near {sel ? sel.title || 'Untitled' : 'the selected page'}</option
				>
			</select>
		</div>
		<button class="btn sm" type="button" aria-pressed={list} onclick={() => (list = !list)}
			>{list ? 'Show graph' : 'Show as list instead'}</button
		>
	</div>
	{#if g0.truncated}<p class="hint">
			Showing your {g0.nodes.length} most recently opened pages. Choose Only near a page to see one area.
		</p>{/if}
	{#if !g0.nodes.length}
		<p class="hint">No pages yet. Pages and the links between them show up here.</p>
	{:else}
		<div class="body">
			<div class="stage" class:hidden={list}>
				<GraphView
					data={g0}
					ariaLabel="Graph. Arrow keys move between linked pages, Enter opens."
					{visible}
					hideEdge={(relation) =>
						(relation === 'link' && !showLinks) || (relation === 'parent' && !showParents)}
					{selected}
					onselect={select}
					onopen={(id) => void goto(`/pages/${id}`)}
					deps={[showLinks, showParents, showArchived, around]}
					zoom
				/>
				<p class="hint legend">
					<span class="desk">Click a page to select, double-click to open.</span><span class="touch"
						>Tap a page to select it, then use Open page.</span
					>
					Dragging only moves it on screen.
				</p>
			</div>
			{#if list}
				<ul class="list" aria-label="Pages and their links">
					{#each g0.nodes.filter((n) => visible(n.id)) as n (n.id)}
						{@const out = counts.out.get(n.id) ?? 0}
						{@const inn = counts.inn.get(n.id) ?? 0}
						<li>
							<a href="/pages/{n.id}" class:arch={n.archived}
								>{(n.icon ? `${n.icon} ` : '') + (n.title || 'Untitled')}</a
							>
							<span class="hint"
								>{n.archived ? 'archived · ' : ''}{out} link{out === 1 ? '' : 's'} out · {inn} in{n.parentId
									? ` · in ${title(n.parentId)}`
									: ''}</span
							>
						</li>
					{/each}
				</ul>
			{/if}
			{#if sel && rel && !list}
				<aside class="sel card" aria-label="Selected page">
					<span class="label">Selected</span>
					<b>{sel.title || 'Untitled'}</b>{#if sel.archived}<span class="hint">Archived page</span>{/if}
					{#if sel.parentId}<span class="hint"
							>Parent: <a href="/pages/{sel.parentId}">{title(sel.parentId)}</a></span
						>{/if}
					{#each [['Children', rel.children], ['Links to', rel.linksTo], ['Linked from', rel.linkedFrom]] as const as [h, ids] (h)}
						{#if ids.length}
							<span class="label">{h}</span>
							{#each ids as i (i)}<button type="button" class="lnk" onclick={() => select(i)}
									>{title(i)}</button
								>{/each}
						{/if}
					{/each}
					<a class="btn sm primary" href="/pages/{sel.id}">Open page</a>
				</aside>
			{/if}
		</div>
	{/if}
</section>

<style>
	.top {
		display: flex;
		flex-wrap: wrap;
		gap: 12px 20px;
		align-items: center;
	}
	.lead {
		flex-basis: 100%;
		order: 1;
		margin: -6px 0 0;
	}
	.top h1 {
		margin: 0;
		font-size: 22px;
	}
	.scope {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		max-width: 100%;
	}
	.scope label {
		flex-shrink: 0;
		white-space: nowrap;
	}
	.scope select {
		min-width: 0;
		max-width: 100%;
	}
	.show {
		display: flex;
		gap: 12px;
		border: 0;
		padding: 0;
		margin: 0;
		font-size: 13px;
		flex-wrap: wrap;
	}
	.show legend {
		float: left;
		margin-right: 4px;
	}
	.sw {
		display: inline-block;
		width: 14px;
		height: 3px;
		vertical-align: middle;
		margin-right: 4px;
	}
	.sw.link {
		background: var(--exam-edge);
	}
	.sw.par {
		background: var(--quiet);
	}
	.sw.arch {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		border: 1.5px dashed var(--quiet);
	}
	.body {
		display: flex;
		gap: 12px;
		margin-top: 12px;
	}
	.stage {
		position: relative;
		flex: 1;
		min-width: 0;
	}
	.stage :global(.gv) {
		height: 66vh;
	}
	.stage.hidden {
		display: none;
	}
	.list {
		flex: 1;
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.list li {
		display: flex;
		flex-direction: column;
	}
	.list a {
		color: var(--ink);
	}
	.touch {
		display: none;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.desk {
			display: none;
		}
		.touch {
			display: inline;
		}
		.list .hint {
			overflow-wrap: anywhere; /* holds a parent page's title */
		}
		.list a {
			display: flex;
			align-items: center;
			min-height: 48px;
		}
	}
	.list a.arch {
		font-style: italic;
		opacity: 0.75;
	}
	.sel {
		width: 240px;
		flex: none;
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		align-self: flex-start;
	}
	.lnk {
		text-align: left;
		background: none;
		border: 0;
		padding: 2px 0;
		color: var(--ink);
		text-decoration: underline;
		cursor: pointer;
		font: inherit;
		font-size: 13px;
		min-height: 24px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.show label {
			display: inline-flex;
			align-items: center;
			gap: 6px;
			min-height: 48px;
			padding: 0 4px;
		}
		.show input[type='checkbox'] {
			width: 20px;
			height: 20px;
			margin: 0;
		}
		.body {
			flex-direction: column;
		}
		.sel {
			width: 100%;
			box-sizing: border-box;
		}
		.sel .btn,
		.sel .lnk {
			min-height: 48px;
			display: inline-flex;
			align-items: center;
		}
		.scope {
			max-width: 100%;
		}
	}
	/* the narrowest phones, big text: "Knowledge" must fit on one line */
	@media (max-width: 359px) {
		.gv .top h1 {
			font-size: 22px; /* wins over the pages layout */
		}
	}
</style>
