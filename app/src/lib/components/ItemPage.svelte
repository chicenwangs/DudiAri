<!-- Item view: the linked page. Pick with the page search, open it, or remove the link. -->
<script lang="ts">
	import { get } from '$lib/client/api';
	import { backCloses } from '$lib/client/layers';
	import { showError } from '$lib/client/toast.svelte';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	type Hit = { id: string; title: string; icon: string | null };
	const linked = $derived(iv.it?.page);
	let picking = $state(false);
	let q = $state('');
	let hits = $state<Hit[]>([]);
	let seq = 0;

	async function search() {
		const n = ++seq;
		try {
			const r = await get<{ hits: Hit[] }>(`/api/pages/find?q=${encodeURIComponent(q.trim())}`);
			if (n === seq) hits = r.hits;
		} catch (e) {
			if (n === seq) showError(e);
		}
	}
	function start() {
		picking = true;
		q = '';
		hits = [];
		void search();
	}
	function link(pageId: string | null) {
		picking = false;
		void iv.save({ pageId });
	}
</script>

{#if iv.it}
	<div class="page" data-part="page">
		<div class="prop">
			<span>Page</span>
			{#if !linked}
				<button class="btn sm ghost" type="button" onclick={start}>Add page</button>
			{:else}
				<span class="val">
					{#if 'title' in linked}
						<a href="/pages/{linked.id}">{linked.icon ?? '⊟'} {linked.title || 'Untitled'}</a>
					{:else}
						<strong>{linked.gone === 'trash' ? 'Page in Trash' : 'Page not available'}</strong>
					{/if}
					<button class="x" type="button" aria-label="Remove page link" onclick={() => link(null)}>×</button>
				</span>
			{/if}
		</div>
		{#if picking}
			<div class="pick" use:backCloses={() => (picking = false)}>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					class="input"
					type="search"
					aria-label="Find a page"
					bind:value={q}
					oninput={search}
					autofocus
				/>
				{#each hits as h (h.id)}
					<button class="hit" type="button" onclick={() => link(h.id)}
						>{h.icon ?? '⊟'} {h.title || 'Untitled'}</button
					>
				{:else}<span class="hint">No page found</span>{/each}
				<button class="btn sm" type="button" onclick={() => (picking = false)}>Cancel</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.val {
		display: flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
		min-width: 0;
		font-weight: 600;
	}
	.val a {
		color: var(--ink);
		min-height: 32px;
		display: flex;
		align-items: center;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.x {
		width: 32px;
		height: 32px;
		flex: none;
		border: 0;
		background: none;
		color: var(--quiet);
		font-size: 20px;
		cursor: pointer;
	}
	.pick {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 0;
	}
	.hit {
		border: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		text-align: left;
		min-height: 32px;
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.hit:hover {
		background: var(--hover);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.val a,
		.hit,
		.pick .input,
		.pick .btn,
		.page .btn {
			min-height: 48px;
		}
		.x {
			width: 48px;
			height: 48px;
		}
	}
</style>
