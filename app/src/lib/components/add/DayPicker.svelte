<script lang="ts">
	import { dayChoices } from '$lib/add-draft';

	let { today, value, onpick }: { today: string; value: string; onpick: (date: string) => void } = $props();
</script>

<div class="opts">
	{#each dayChoices(today) as d (d.date)}
		<button class="opt" type="button" aria-pressed={d.date === value} onclick={() => onpick(d.date)}
			>{d.label}</button
		>
	{/each}
</div>
<label class="lab">
	Date
	<input
		class="fld"
		type="date"
		{value}
		onchange={(e) => e.currentTarget.value && onpick(e.currentTarget.value)}
	/>
</label>
