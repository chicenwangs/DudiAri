<!-- What the type filter hides, said on the screen it empties; `filter` adds the phone's way to change it (the
     desktop's is the type bar). One saved setting for all. -->
<script lang="ts">
	import { setHidden, toggleType, typesState } from '$lib/client/itemtypes.svelte';
	import BottomSheet from './BottomSheet.svelte';

	let { filter = false }: { filter?: boolean } = $props();
	const names = $derived(typesState.list.filter((t) => typesState.hidden.includes(t.key)).map((t) => t.name));
	let open = $state(false);
</script>

{#if filter}
	<button class="btn types" type="button" aria-haspopup="dialog" onclick={() => (open = true)}>Types</button>
{/if}
{#if names.length}
	<div class="said" role="status">
		<span>{names.join(', ')} hidden</span>
		<button class="btn" type="button" onclick={() => setHidden([])}>Show all</button>
	</div>
{/if}
{#if open}
	<BottomSheet label="Item types" onclose={() => (open = false)}>
		<h2>Show types</h2>
		{#each typesState.list as t (t.key)}
			<label>
				<input
					type="checkbox"
					checked={!typesState.hidden.includes(t.key)}
					onchange={() => toggleType(t.key)}
				/>
				<span class="dot" style:background={t.bg} aria-hidden="true"></span>{t.name}
			</label>
		{/each}
	</BottomSheet>
{/if}

<style>
	.types {
		align-self: flex-start;
		min-height: 48px;
		margin-bottom: 8px; /* the Week page's parent has no gap here */
	}
	.said {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 4px 12px;
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	.said .btn {
		min-height: 48px;
		margin-left: auto;
	}
	label {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 48px;
		border-bottom: 1px solid var(--rule);
		cursor: pointer;
	}
	input {
		width: 22px;
		height: 22px;
		flex: none;
		accent-color: var(--ink);
	}
	.dot {
		width: 12px;
		height: 12px;
		border-radius: 3px;
		flex: none;
	}
</style>
