<!-- Item view: day, time, last day, and the time blocks card (the real day timeline). -->
<script lang="ts">
	import { page } from '$app/state';
	import DayPlanner from './DayPlanner.svelte';
	import { prettyDate, prettyTime, utcToLocal } from '$lib/time';
	import type { BlockDTO } from '$lib/types';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv, part }: { iv: ItemViewState; part: 'day' | 'time' | 'blocks' } = $props();

	const h12 = $derived(page.data.user?.region === 'us');
	const fmtBlock = (b: BlockDTO) => {
		if (!iv.v) return { date: '', text: '' };
		const s = utcToLocal(b.startAt, iv.v.tz);
		const e = utcToLocal(b.endAt, iv.v.tz);
		return {
			date: s.date,
			text: `${prettyDate(s.date)} · ${prettyTime(s.time, h12)}–${prettyTime(e.time, h12)}`,
		};
	};

	function dragItem(e: DragEvent) {
		if (!iv.it || !e.dataTransfer) return;
		e.dataTransfer.setData('application/x-lt-item', iv.it.id);
		e.dataTransfer.effectAllowed = 'copy';
	}
</script>

{#if iv.v && iv.it}
	{@const v = iv.v}
	{@const it = iv.it}
	{#if part === 'day'}
		<label class="prop">
			<span>Date</span>
			<input
				type="date"
				value={it.date ?? ''}
				onchange={(e) => iv.save({ date: e.currentTarget.value || null })}
			/>
		</label>
	{:else if part === 'time'}
		<label class="prop">
			<span>Time</span>
			<input
				type="time"
				step="900"
				value={it.time ?? ''}
				disabled={!it.date}
				onchange={(e) => iv.save({ time: e.currentTarget.value || null })}
			/>
		</label>
		<!-- a multi-day item's last day; "Until" read like the repeat's end (owner review) -->
		<label class="prop">
			<span>Last day</span>
			<input
				type="date"
				value={it.endDate ?? ''}
				min={it.date ?? undefined}
				disabled={!it.date}
				onchange={(e) => iv.save({ endDate: e.currentTarget.value || null })}
			/>
		</label>
	{:else}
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
			{#if v.blocks.length}
				<div class="blist">
					{#each v.blocks as b (b.id)}
						{@const f = fmtBlock(b)}
						<button
							type="button"
							class="bchip"
							class:on={f.date === iv.planDate}
							style:background={iv.c.bg}
							style:color={iv.c.ink}
							onclick={async () => {
								iv.planDate = f.date;
								await iv.loadDay();
							}}>{f.text}</button
						>
					{/each}
				</div>
			{:else}
				<span class="hint">Drag on empty time below to block time for this. Same timeline as Home.</span>
			{/if}
			{#if iv.planDate}
				{#key iv.planDate}
					<DayPlanner
						date={iv.planDate}
						tz={v.tz}
						blocks={iv.dayBlocks}
						linkItemId={it.id}
						focusItemId={it.id}
						tip={false}
						height={460}
						onnav={async (d) => {
							iv.planDate = d;
							await iv.loadDay();
						}}
						onchanged={iv.changed}
						oncycle={iv.cycleBlock}
						onopenitem={() => {}}
					/>
				{/key}
			{/if}
		</div>
	{/if}
{/if}

<style>
	h2 {
		font-size: 14px;
		font-weight: 700;
	}
	.box {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.tb {
		padding-bottom: 0;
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
	.blist {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.bchip {
		border: 0;
		border-radius: 6px;
		padding: 4px 8px;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}
	.bchip.on {
		box-shadow: inset 0 0 0 1.5px currentColor;
	}
	/* the day timeline + drag chip are desktop mouse tools; phone plans blocks in Today */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.tb {
			display: none;
		}
	}
</style>
