<script lang="ts">
	import { post } from '$lib/client/api';
	import { invalidateAll } from '$lib/client/refresh';
	import { colorsFor } from '$lib/colors';
	import { MAX_TYPES, TYPE_SWATCHES } from '$lib/itemtypes';
	import type { ItemType, ItemTypeDTO } from '$lib/types';

	let {
		types,
		value,
		onpick,
	}: { types: ItemTypeDTO[]; value: ItemType | null; onpick: (type: ItemType | null) => void } = $props();
	let making = $state(false);
	let name = $state('');
	let bg = $state(TYPE_SWATCHES[6] ?? '');
	let busy = $state(false);
	let err = $state('');

	async function create(e: SubmitEvent) {
		e.preventDefault();
		if (busy || !name.trim()) return;
		busy = true;
		err = '';
		try {
			const r = await post<{ type: { key: string } }>('/api/item-types', { name, bg });
			await invalidateAll();
			onpick(r.type.key as ItemType);
		} catch (x) {
			err = x instanceof Error ? x.message : 'Could not add the type.';
		} finally {
			busy = false;
		}
	}
</script>

<div class="grid">
	{#each types as t (t.key)}
		{@const c = colorsFor(t.key)}
		<button
			class="opt tile"
			type="button"
			aria-pressed={value === t.key}
			style:background={c.bg}
			style:color={c.ink}
			onclick={() => onpick(t.key)}>{t.name}</button
		>
	{/each}
	<button class="opt tile" type="button" aria-pressed={value === null} onclick={() => onpick(null)}
		>No type</button
	>
	{#if types.length < MAX_TYPES}
		<button class="opt tile new" type="button" aria-expanded={making} onclick={() => (making = !making)}
			>+ New type</button
		>
	{/if}
</div>
{#if making}
	<form onsubmit={create}>
		<label class="lab">Name<input class="fld" bind:value={name} maxlength="30" required /></label>
		<div class="opts" role="radiogroup" aria-label="Colour">
			{#each TYPE_SWATCHES as s (s)}
				<button
					type="button"
					role="radio"
					class="sw"
					aria-checked={bg === s}
					aria-label={s}
					style:background={s}
					onclick={() => (bg = s)}
				></button>
			{/each}
		</div>
		<button class="opt" type="submit" disabled={busy || !name.trim()}>Create type</button>
		{#if err}<p class="alert" role="alert">{err}</p>{/if}
	</form>
{/if}

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(9em, 100%), 1fr));
		gap: 8px;
	}
	.tile {
		border-radius: 10px;
		overflow-wrap: anywhere;
	}
	.tile[aria-pressed='true'] {
		border-width: 3px;
		font-weight: 700;
	}
	.new {
		border-style: dashed;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.sw {
		width: var(--opt-h, 48px);
		height: var(--opt-h, 48px);
		border-radius: 10px;
		border: 1.5px solid var(--border);
		cursor: pointer;
	}
	.sw[aria-checked='true'] {
		border: 4px solid var(--ink);
	}
</style>
