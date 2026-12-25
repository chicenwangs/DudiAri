<!-- Item view: Day, Start, End (and "Ends on" when it is another day) of one planner time. -->
<script lang="ts">
	import { commit } from '$lib/client/commit';
	import { blockFields } from '$lib/item-sheet';
	import type { ItemViewState } from '$lib/client/item-view.svelte';
	import type { BlockDTO } from '$lib/types';

	let { iv, b }: { iv: ItemViewState; b: BlockDTO } = $props();
	const f = $derived(iv.v ? blockFields(b, iv.v.tz) : null);
</script>

{#if f}
	<label class="prop">
		<span>Day</span>
		<input
			type="date"
			use:commit={{
				value: f.day,
				save: (day) => iv.times.edit(b, { day }),
				last: (day) => iv.times.last(b, { day }),
			}}
		/>
	</label>
	<label class="prop">
		<span>Start</span>
		<input
			type="time"
			step="900"
			use:commit={{
				value: f.start,
				save: (start) => iv.times.edit(b, { start }),
				last: (start) => iv.times.last(b, { start }),
			}}
		/>
	</label>
	<label class="prop">
		<span>End</span>
		<input
			type="time"
			step="900"
			use:commit={{
				value: f.end,
				save: (end) => iv.times.edit(b, { end }),
				last: (end) => iv.times.last(b, { end }),
			}}
		/>
	</label>
	{#if f.endDay !== f.day}
		<label class="prop">
			<span>Ends on</span>
			<input
				type="date"
				min={f.day}
				use:commit={{
					value: f.endDay,
					save: (endDay) => iv.times.edit(b, { endDay }),
					last: (endDay) => iv.times.last(b, { endDay }),
				}}
			/>
		</label>
	{/if}
{/if}
