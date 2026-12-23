<!-- Item view: Day and time. No planner time = the date and time; one = its day, start and end; several = the
     one shown, which opens the Times list. A calendar date that says something else stays beside it. -->
<script lang="ts">
	import { page } from '$app/state';
	import { commit } from '$lib/client/commit';
	import ItemBlockFields from './ItemBlockFields.svelte';
	import { blockFields, shortDay, shortHours } from '$lib/item-sheet';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	const h12 = $derived(page.data.user?.region === 'us');
	const b = $derived(iv.block);
	const f = $derived(b && iv.v ? blockFields(b, iv.v.tz) : null);
	const many = $derived(iv.times.rows.length > 1);
	const showDate = $derived(
		!f || (!!iv.it?.date && (many || iv.it.date !== f.day || !!iv.it.endDate || (!!iv.it.time && iv.it.time !== f.start)))); // prettier-ignore
	const sum = $derived(f ? `${shortDay(f.day)}, ${shortHours(f.start, f.end, h12)}` : '');
</script>

{#if iv.it}
	{@const it = iv.it}
	<div class="props" data-part="when">
		{#if b && f}
			{#if many}
				{#if iv.phone}
					<button type="button" class="prop sum" onclick={() => iv.times.openList(true)}>
						<span>Day and time</span><strong>{sum}</strong>
					</button>
				{:else}
					<div class="prop sum"><span>Day and time</span><strong>{sum}</strong></div>
				{/if}
			{:else}
				<ItemBlockFields {iv} {b} />
			{/if}
		{/if}
		{#if showDate}
			<label class="prop">
				<span>Date</span>
				<input
					id="iv-date"
					type="date"
					use:commit={{
						value: it.date ?? '',
						save: (v) => iv.save({ date: v || null }),
						last: (v) => iv.last({ date: v || null }),
					}}
				/>
			</label>
			<label class="prop">
				<span>Time</span>
				<input
					type="time"
					step="900"
					disabled={!it.date}
					use:commit={{
						value: it.time ?? '',
						save: (v) => iv.save({ time: v || null }),
						last: (v) => iv.last({ time: v || null }),
					}}
				/>
			</label>
		{/if}
	</div>
{/if}
