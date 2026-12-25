<!-- Pages index. Desktop: pick a page on the left. Phone: the tree above is "All pages". -->
<script lang="ts">
	import { createPage } from '$lib/client/newPage';
	let { data } = $props();
	const create = () => createPage(null);
</script>

<svelte:head><title>Pages · Dudi Ari</title></svelte:head>

<div class="card panel empty" class:has={data.tree.length}>
	<h1>Pages</h1>
	<p class="muted">Pages are notes you can nest and link. Start with a blank page or a template.</p>
	<button class="btn primary newpage" type="button" onclick={create}>New page</button>
	{#if data.recent?.length}
		<h2 class="rh">Recent</h2>
		<ul class="rl">
			{#each data.recent.slice(0, 5) as r (r.id)}
				<li><a href="/pages/{r.id}">{r.title || 'Untitled'}</a></li>
			{/each}
		</ul>
	{/if}
	<p class="tips">In a page, type / for blocks and [[ to link another page.</p>
	<p class="hint">Tip: Ctrl+K searches pages, notes and planner items.</p>
</div>

<style>
	.empty {
		display: flex;
		flex-direction: column;
		gap: 10px;
		align-items: flex-start;
	}
	.rh {
		margin: 8px 0 0;
		font-size: 14px;
	}
	.rl {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.rl a {
		display: inline-flex;
		align-items: center;
		min-height: 28px;
	}
	.tips {
		margin: 0;
		font-size: 13px;
		color: var(--quiet);
	}
	/* the Ctrl+K tip is a key hint: fine pointers only (D-V4-03) */
	.hint {
		display: none;
	}
	@media (pointer: fine) {
		.hint {
			display: block;
		}
	}
	/* phone: the tree above is the screen and has its own New page */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.has,
		.newpage /* the bar's + (#93) */ {
			display: none;
		}
	}
</style>
