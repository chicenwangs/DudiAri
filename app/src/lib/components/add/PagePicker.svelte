<script lang="ts">
	import { get } from '$lib/client/api';

	type Hit = { id: string; title: string; icon: string | null };
	let { value, onpick }: { value: { id: string } | null; onpick: (page: Hit | null) => void } = $props();
	let q = $state('');
	let hits = $state<Hit[]>([]);
	let err = $state('');
	$effect(() => {
		const query = q;
		const t = setTimeout(async () => {
			try {
				const r = await get<{ hits: Hit[] }>(`/api/pages/find?q=${encodeURIComponent(query)}`);
				if (query === q) [hits, err] = [r.hits, ''];
			} catch (e) {
				err = e instanceof Error ? e.message : 'Could not search.';
			}
		}, 150);
		return () => clearTimeout(t);
	});
</script>

<label class="lab">Find a page<input class="fld" type="search" bind:value={q} autocomplete="off" /></label>
{#if err}<p class="alert" role="alert">{err}</p>{/if}
<div class="opts col">
	<button class="opt" type="button" aria-pressed={!value} onclick={() => onpick(null)}>No page</button>
	{#each hits as h (h.id)}
		<button
			class="opt"
			type="button"
			aria-pressed={value?.id === h.id}
			onclick={() => onpick({ id: h.id, title: h.title || 'Untitled', icon: h.icon })}
			>{h.icon ?? ''} {h.title || 'Untitled'}</button
		>
	{/each}
</div>
