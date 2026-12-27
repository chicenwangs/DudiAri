<!-- The words on an own planner block: title, time, "2 of 3", the notes that fit and the page chip. -->
<script lang="ts">
	import PageChip from './PageChip.svelte';
	import { fitLines } from '$lib/client/fit-lines';
	import { noteLines } from '$lib/block-notes';
	import type { BlockDTO } from '$lib/types';

	let {
		b,
		time,
		minutes,
		height,
		beside,
	}: {
		b: BlockDTO;
		time: string;
		/** what is drawn of the block, in minutes and px */
		minutes: number;
		height: number;
		/** shares its hour with other blocks */
		beside: boolean;
	} = $props();

	const lines = $derived(noteLines(b.notes));
	const short = $derived(minutes < 45);
	const chip = $derived(height >= 24 ? b.page : undefined);
	const more = $derived(!short && (lines.length > 0 || !!chip));
	const part = $derived(b.part ? `${b.part.n} of ${b.part.of}` : '');
</script>

{#snippet title()}
	<span class="lbl"
		>{#if b.rrule}<span class="rep" title="Repeats" aria-label="Repeats">↻&nbsp;</span
			>{/if}{b.label}{#if short && lines[0]}<span class="bnline">{` · ${lines[0]}`}</span>{/if}</span
	>
{/snippet}
{#snippet when()}
	<span class="tm">{time}</span>
	{#if part}<span class="tm">{part}</span>{/if}
{/snippet}

<div class="bnbody">
	{#if more}
		<div class="bnhead">{@render title()}{@render when()}</div>
		<div class="bnrow">
			<div class="bnbox" use:fitLines>
				{#if lines.length}<div class="bn">{lines.join('\n')}</div>{/if}
			</div>
			{#if chip}<PageChip page={chip} big={!beside} />{/if}
		</div>
	{:else if height >= 34}
		{@render title()}
		<div class="bnhead">{@render when()}</div>
	{:else}
		<!-- no room for two lines: the time sits beside the title, or not at all -->
		<div class="bnhead">{@render title()}{@render when()}</div>
	{/if}
</div>
{#if short && chip}<PageChip page={chip} big={false} />{/if}

<style>
	.lbl {
		font-size: 13px;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tm {
		font-size: max(var(--fs-min), 11px);
		white-space: nowrap;
	}
	/* the chip is taller than a short block's padding leaves */
	:global(.blk) > :global(.pagechip),
	.bnrow :global(.pagechip) {
		margin: -4px 0;
	}
</style>
