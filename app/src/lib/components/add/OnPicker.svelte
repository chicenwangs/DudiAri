<script lang="ts">
	import type { QATarget } from '$lib/quickadd';

	let { value, onpick }: { value: QATarget; onpick: (on: QATarget) => void } = $props();
	const CHOICES: [QATarget, string, string][] = [
		['calendar', 'Calendar', 'a day, with or without a time'],
		['planner', 'Planner', 'a time block'],
		['both', 'Both', 'on the day and as a block'],
	];
</script>

<div class="opts col">
	{#each CHOICES as [on, name, hint] (on)}
		<button class="opt" type="button" aria-pressed={value === on} onclick={() => onpick(on)}
			>{name} <span class="hint">{hint}</span></button
		>
	{/each}
</div>
