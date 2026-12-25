<!-- Label and binder chips (with inline "+ label" creator) for KeepNote. -->
<script lang="ts">
	import { post } from '$lib/client/api';
	import { showError } from '$lib/client/toast.svelte';
	import type { BinderDTO, LabelDTO } from '$lib/types';
	import { toggleListValue } from './keepNoteHelpers';

	let {
		labels,
		binders,
		noteLabels = $bindable(),
		noteBinders = $bindable(),
		onchange,
		onlabelcreated,
	}: {
		labels: LabelDTO[];
		binders: BinderDTO[];
		noteLabels: string[];
		noteBinders: string[];
		onchange: () => void;
		onlabelcreated: (label: LabelDTO) => void;
	} = $props();

	let newLabel = $state('');
	async function addLabel() {
		const name = newLabel.trim();
		if (!name) return;
		try {
			const r = await post<{ label: LabelDTO }>('/api/keep/labels', { name });
			onlabelcreated(r.label);
			newLabel = '';
		} catch (e) {
			showError(e);
		}
	}
</script>

<div class="chips" aria-label="Labels">
	{#each labels as l (l.id)}
		<button
			type="button"
			class="chip"
			aria-pressed={noteLabels.includes(l.id)}
			onclick={() => ((noteLabels = toggleListValue(noteLabels, l.id)), onchange())}>#{l.name}</button
		>
	{/each}
	<input
		class="newl"
		autocomplete="off"
		placeholder="+ label"
		bind:value={newLabel}
		maxlength="60"
		onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addLabel())}
		aria-label="New label"
	/>
</div>
{#if binders.length}
	<div class="chips" aria-label="Binders">
		{#each binders as b (b.id)}
			<button
				type="button"
				class="chip bd"
				aria-pressed={noteBinders.includes(b.id)}
				onclick={() => ((noteBinders = toggleListValue(noteBinders, b.id)), onchange())}>▣ {b.name}</button
			>
		{/each}
	</div>
{/if}

<style>
	.newl {
		font: inherit;
		border: 0;
		background: transparent;
		color: inherit;
		outline-offset: 2px;
		font-size: 12px;
		width: 90px;
		min-height: 24px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.chip {
		min-height: 24px;
		padding: 0 10px;
		border-radius: 999px;
		border: 1px solid #6b6b8f;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
		border-color: var(--ink);
	}
	/* labels and binders: 48 dp (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.chip,
		.newl {
			min-height: 48px;
		}
	}
</style>
