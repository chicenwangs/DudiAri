<script lang="ts">
	import { page } from '$app/state';
	import { describeRRule, presetsForDate } from '$lib/rrule';

	let { date, value, onpick }: { date: string; value: string; onpick: (rrule: string | null) => void } =
		$props();
	const presets = $derived(presetsForDate(date, page.data.user?.region === 'us'));
	/** a typed rule that is none of the presets */
	const all = $derived(
		presets.some((p) => p.value === value) ? presets : [...presets, { value, label: describeRRule(value) }],
	);
</script>

<div class="opts col">
	{#each all as p (p.value)}
		<button class="opt" type="button" aria-pressed={p.value === value} onclick={() => onpick(p.value || null)}
			>{p.label}</button
		>
	{/each}
</div>
