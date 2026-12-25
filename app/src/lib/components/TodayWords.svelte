<!-- The words of a phone Today row: the title (opens the item), an own block's notes and its page chip. -->
<script lang="ts">
	import PageChip from './PageChip.svelte';
	import { noteLines } from '$lib/block-notes';
	import type { BlockDTO } from '$lib/types';

	let {
		label,
		block,
		minutes,
		disabled,
		onopen,
	}: {
		label: string;
		/** own blocks only */
		block?: BlockDTO;
		minutes: number;
		disabled: boolean;
		onopen: () => void;
	} = $props();

	const lines = $derived(noteLines(block?.notes));
	const short = $derived(minutes < 45);
	/** a row grows with the block, up to six lines */
	const room = $derived(Math.min(6, Math.floor(minutes / 30)));
	const part = $derived(block?.part ? `${block.part.n} of ${block.part.of}` : '');
</script>

<div class="words">
	<!-- no aria-label: the name has to hold every word the button shows -->
	<button class="t" class:one={short && lines.length > 0} type="button" {disabled} onclick={onopen}>
		<span class="name"
			>{label}{#if short && lines[0]}<span class="bnline">{` · ${lines[0]}`}</span>{/if}</span
		>
		{#if !short && lines.length}<span class="bn" style:-webkit-line-clamp={room}>{lines.join('\n')}</span
			>{/if}
	</button>
	<!-- outside the button, so that its name stays the title -->
	{#if part}<span class="part">{part}</span>{/if}
	{#if block?.page && !short}<PageChip page={block.page} big />{/if}
</div>
{#if block?.page && short}<PageChip page={block.page} big={false} />{/if}

<style>
	.words {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
	}
	.t {
		align-self: stretch;
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-width: 0;
		min-height: 48px;
		overflow-wrap: anywhere;
		text-align: left;
		background: none;
		border: 0;
		color: inherit;
		font: inherit;
		font-size: 14px;
		cursor: pointer;
		padding: 0;
	}
	.t:disabled {
		cursor: default;
	}
	.one .name {
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.part {
		font-size: 12px;
	}
	.bn {
		font-size: 12px;
	}
	/* a finger's size, on a row of this list */
	.words :global(.pagechip),
	.words + :global(.pagechip) {
		min-width: 48px;
		max-width: 100%;
		height: 48px;
	}
</style>
