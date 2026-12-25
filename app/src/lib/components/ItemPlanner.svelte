<!-- Item view, desktop: the real day timeline, this item's blocks in its colour; drag empty time to add one. -->
<script lang="ts">
	import DayPlanner from './DayPlanner.svelte';
	import { openItem } from '$lib/client/peek.svelte';
	import { baseItemId } from '$lib/rrule';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();

	function dragItem(e: DragEvent) {
		if (!iv.it || !e.dataTransfer) return;
		e.dataTransfer.setData('application/x-lt-item', iv.it.id);
		e.dataTransfer.effectAllowed = 'copy';
	}
</script>

{#if iv.v && iv.it}
	{@const v = iv.v}
	{@const it = iv.it}
	<div class="card box tb">
		<div class="tbh">
			<h2>Time blocks</h2>
			<span
				class="dragme"
				draggable="true"
				ondragstart={dragItem}
				role="button"
				tabindex="-1"
				style:background={iv.c.bg}
				style:color={iv.c.ink}
				title="Drag onto the timeline for a 60-min block">⠿ Drag me</span
			>
		</div>
		{#if !v.blocks.length}
			<span class="hint">Drag on empty time below to block time for this. Same timeline as Home.</span>
		{/if}
		{#if iv.planDate}
			{#key iv.planDate}
				<DayPlanner
					date={iv.planDate}
					tz={v.tz}
					blocks={iv.dayBlocks}
					linkItemId={baseItemId(it.id)}
					focusItemId={baseItemId(it.id)}
					tip={false}
					height={460}
					onnav={async (d) => {
						iv.planDate = d;
						await iv.loadDay();
					}}
					onchanged={iv.changed}
					oncycle={iv.cycleBlock}
					onopenitem={(id, block) => (id === baseItemId(it.id) ? (iv.blockId = block) : openItem(id, block))}
				/>
			{/key}
		{/if}
	</div>
{/if}

<style>
	h2 {
		font-size: 14px;
		font-weight: 700;
	}
	.tb {
		padding: 14px 14px 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.tb :global(.planner) {
		border: 0;
		border-top: 1px solid var(--rule);
		border-radius: 0;
		margin: 0 -14px;
	}
	.tbh {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.dragme {
		font-size: 12px;
		font-weight: 600;
		padding: 4px 8px;
		border-radius: 6px;
		cursor: grab;
		user-select: none;
	}
	/* the day timeline + drag chip are desktop mouse tools; phone plans blocks in Today */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.tb {
			display: none;
		}
	}
</style>
