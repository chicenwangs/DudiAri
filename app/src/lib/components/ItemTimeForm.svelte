<!-- Item view: the "New time" row (another time, or the time that Show on needs). -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { blockFields } from '$lib/item-sheet';
	import { backCloses } from '$lib/client/layers';
	import { showToast } from '$lib/client/toast.svelte';
	import { addDays, localToUtc, minutesOf } from '$lib/time';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	// read once: the fields are the user's from here on
	// svelte-ignore state_referenced_locally
	const latest = iv.times.rows[iv.times.rows.length - 1];
	// svelte-ignore state_referenced_locally
	const last = iv.v && latest ? blockFields(latest, iv.v.tz) : null;
	// svelte-ignore state_referenced_locally
	const today = iv.v?.today ?? '';
	// svelte-ignore state_referenced_locally
	let day = $state(iv.it?.date ?? (last && last.day > today ? last.day : today));
	let start = $state(last?.start ?? '');
	let end = $state(last?.end ?? '');
	let box: HTMLDivElement | undefined = $state();
	onMount(() => box?.scrollIntoView({ block: 'nearest' }));

	function add() {
		const tz = iv.v?.tz;
		if (!tz || !day || !start) return void showToast('A time needs its day and start');
		const startAt = localToUtc(day, start, tz);
		const next = !!end && minutesOf(end) <= minutesOf(start); // over midnight
		void iv.times.add({
			startAt,
			...(end ? { endAt: localToUtc(next ? addDays(day, 1) : day, end, tz) } : {}),
		});
	}
</script>

<div
	class="form"
	role="group"
	aria-label="New time"
	bind:this={box}
	use:backCloses={() => (iv.times.form = null)}
>
	<label class="prop"><span>Day</span><input type="date" bind:value={day} /></label>
	<label class="prop"><span>Start</span><input type="time" step="900" bind:value={start} /></label>
	<label class="prop"><span>End</span><input type="time" step="900" bind:value={end} /></label>
	<div class="acts">
		<button class="btn sm" type="button" onclick={() => (iv.times.form = null)}>Cancel</button>
		<button class="btn sm primary" type="button" onclick={add}>Add time</button>
	</div>
</div>

<style>
	.form {
		display: flex;
		flex-direction: column;
		border: 1px solid var(--border);
		border-radius: 10px;
		padding: 0 8px 8px;
	}
	.acts {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding-top: 8px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.acts .btn {
			min-height: 48px;
		}
	}
</style>
