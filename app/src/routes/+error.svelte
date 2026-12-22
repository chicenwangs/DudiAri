<!-- Any route error: says what happened and offers a way on (UX guide §5: what happened + Retry). -->
<script lang="ts">
	import { page } from '$app/state';
	import { lookState } from '$lib/client/prefs.svelte';
	import Duck from '$lib/components/Duck.svelte';
	const notFound = $derived(page.status === 404);
	$effect(() => {
		if (!notFound || typeof caches === 'undefined') return;
		const base = page.url.pathname.replace(/\/__data\.json$/, '') || '/';
		const dataUrl = `${base === '/' ? '' : base}/__data.json`;
		// a stored copy of something now gone: drop the whole copy, as sw.js does
		void caches
			.open('lt-data-v1')
			.then(async (c) => {
				const had = await Promise.all(
					[base, dataUrl].map((k) => c.match(k, { ignoreSearch: true, ignoreVary: true })),
				);
				if (had.some(Boolean)) await caches.delete('lt-data-v1');
			})
			.catch(() => {});
	});
</script>

<svelte:head><title>{page.status} · Life Tracker</title></svelte:head>

<main class="err">
	<section class="card">
		{#if lookState.value === 'duck'}<Duck size={96} mood="confused" />{/if}
		<h1>{notFound ? 'Not found' : 'Something went wrong'}</h1>
		<p class="hint">
			{notFound
				? lookState.value === 'duck'
					? 'This page swam away. It may have been deleted or moved, or you may not have access.'
					: "We can't find that page. It may have been deleted or moved, or you may not have access."
				: 'Something went wrong on our side. Your saved data is safe. Try again in a moment.'}
		</p>
		<div class="acts">
			{#if notFound}
				<a class="btn primary" href="/">Go home</a>
				<a class="btn" href="/pages">Pages</a>
			{:else}
				<button class="btn primary" type="button" onclick={() => location.reload()}>Try again</button>
				<a class="btn" href="/">Go home</a>
			{/if}
		</div>
		{#if !notFound && page.error?.message}
			<details>
				<summary class="hint">Details</summary>
				<p class="hint">{page.status} · {page.error.message}</p>
			</details>
		{/if}
	</section>
</main>

<style>
	.err {
		max-width: 520px;
		margin: 0 auto;
		padding: 24px 16px;
	}
	.card {
		padding: 20px 24px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		align-items: flex-start;
		animation: lt-rise 240ms var(--ease) both;
	}
	h1 {
		margin: 0;
		font-size: 24px;
	}
	.acts {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
</style>
