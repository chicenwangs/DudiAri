<!-- Times of the new thing: two inputs, length chips, "All day", and on the phone the day's timeline. -->
<script lang="ts">
	import { endDay, withEndDay, withEndTime, type AddPicks } from '$lib/add-draft';
	import { hhmm, minutesOf, prettyDate } from '$lib/time';
	import type { ItemType } from '$lib/types';
	import DayTrack from './DayTrack.svelte';

	let {
		date,
		start,
		end,
		planned,
		title,
		type,
		blockMin,
		tz,
		h12 = false,
		errors = [],
		track = true,
		hint = '',
		onpick,
	}: {
		date: string;
		start?: number;
		end?: number;
		/** a block is made (Planner, Both): it has a length */
		planned: boolean;
		title: string;
		type: ItemType | null;
		blockMin: number;
		tz: string;
		h12?: boolean;
		errors?: string[];
		track?: boolean;
		hint?: string;
		onpick: (time: NonNullable<AddPicks['time']>) => void;
	} = $props();

	const LENGTHS: [number, string][] = [
		[30, '30 min'],
		[60, '1 h'],
		[90, '1 h 30'],
		[120, '2 h'],
	];
	const clamp = (min: number) => Math.max(0, Math.min(1440 - 15, min));
	/** chosen before there is a start */
	let chosen = $state<number | null>(null);
	const length = $derived(start !== undefined && end !== undefined ? end - start : (chosen ?? blockMin));
	const set = (s: number, len = length) => onpick(planned ? { start: s, end: s + len } : { start: s });
	const value = (min: number | undefined) => (min === undefined ? '' : hhmm(min % 1440));
</script>

<div class="top">
	<strong>{prettyDate(date)}</strong>
	<button class="opt" type="button" onclick={() => onpick('allDay')}>All day</button>
</div>
<div class="opts">
	<label class="lab"
		>Start<input
			class="fld"
			type="time"
			step="900"
			value={value(start)}
			onchange={(e) => e.currentTarget.value && set(minutesOf(e.currentTarget.value))}
		/></label
	>
	{#if planned}
		<label class="lab"
			>End<input
				class="fld"
				type="time"
				step="900"
				value={value(end)}
				onchange={(e) => {
					if (!e.currentTarget.value) return;
					const time = minutesOf(e.currentTarget.value);
					onpick({ start: start ?? clamp(time - length), end: withEndTime(end, time) });
				}}
			/></label
		>
		{#if start !== undefined && end !== undefined && end >= 1440}
			<label class="lab"
				>Ends on<input
					class="fld"
					type="date"
					min={date}
					value={endDay(date, end)}
					onchange={(e) =>
						e.currentTarget.value && onpick({ start, end: withEndDay(date, end, e.currentTarget.value) })}
				/></label
			>
		{/if}
	{/if}
</div>
{#each errors as err (err)}<p class="alert" role="alert">{err}</p>{/each}
{#if planned}
	<div class="opts">
		{#each LENGTHS as [len, name] (len)}
			<button
				class="opt"
				type="button"
				aria-pressed={length === len}
				onclick={() => {
					chosen = len;
					if (start !== undefined) set(start, len);
				}}>{name}</button
			>
		{/each}
	</div>
{/if}
{#if track}
	<DayTrack {date} {start} {end} {planned} {length} {title} {type} {tz} {h12} {onpick} />
{/if}
{#if hint}<p class="hint">{hint}</p>{/if}

<style>
	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}
</style>
