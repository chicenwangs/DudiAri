<!-- "Move…" on a phone row: Today, Tomorrow or any date, and the time, all with pickers. One change, with Undo. -->
<script lang="ts">
	import { page } from '$app/state';
	import { change } from '$lib/client/rowOps';
	import { blockScope } from '$lib/client/remove';
	import { shortDay } from '$lib/item-sheet';
	import {
		addDays,
		diffDays,
		hhmm,
		isoPlus,
		localToUtc,
		prettyTime,
		todayLocal,
		utcToLocal,
	} from '$lib/time';
	import type { BlockDTO, ItemDTO } from '$lib/types';
	import BottomSheet from './BottomSheet.svelte';

	let {
		row,
		tz,
		refresh,
		onclose,
	}: {
		row: ItemDTO | BlockDTO;
		tz: string;
		refresh: () => void | Promise<void>;
		onclose: () => void;
	} = $props();

	// read once: the fields are the user's from here on
	// svelte-ignore state_referenced_locally
	const x = row;
	// svelte-ignore state_referenced_locally
	const at = 'startAt' in x ? utcToLocal(x.startAt, tz) : null;
	// svelte-ignore state_referenced_locally
	const today = todayLocal(tz);
	const name = 'startAt' in x ? x.label : x.title;
	const was = { day: at ? at.date : ((x as ItemDTO).date ?? today), time: at ? hhmm(at.minutes) : ((x as ItemDTO).time ?? '') }; // prettier-ignore
	let day = $state(was.day);
	let time = $state(was.time);

	async function move() {
		const to = { day, time };
		onclose();
		if (!to.day || (at && !to.time) || (to.day === was.day && to.time === was.time)) return;
		let said = `Moved "${name}" to ${shortDay(to.day)}${to.time ? `, ${prettyTime(to.time, page.data.user?.region === 'us')}` : ''}`;
		if ('startAt' in x) {
			const scope = await blockScope(x.id, `Move repeating block "${x.label}"?`, 'Move');
			if (scope === null) return;
			const startAt = localToUtc(to.day, to.time, tz);
			const endAt = isoPlus(startAt, Date.parse(x.endAt) - Date.parse(x.startAt));
			return change(x, { startAt, endAt, ...(scope ? { scope } : {}) }, said, refresh);
		}
		const body: Record<string, unknown> = {};
		if (to.day !== was.day) {
			body.date = to.day;
			// a multi-day span moves with it
			if (x.date && x.endDate && x.endDate !== x.date)
				body.endDate = addDays(to.day, diffDays(x.date, x.endDate));
		}
		if (to.time !== was.time) body.time = to.time || null;
		if (!to.time && to.day === was.day) said = `Time removed from "${name}"`;
		return change(x, body, said, refresh);
	}
</script>

<BottomSheet label="Move {name}" {onclose}>
	<h2>Move {name}</h2>
	<div class="quick">
		<button class="btn" type="button" aria-pressed={day === today} onclick={() => (day = today)}>Today</button
		>
		<button
			class="btn"
			type="button"
			aria-pressed={day === addDays(today, 1)}
			onclick={() => (day = addDays(today, 1))}>Tomorrow</button
		>
	</div>
	<label>Pick a date<input type="date" bind:value={day} /></label>
	<label>Time<input type="time" step="900" bind:value={time} /></label>
	<button class="btn primary" type="button" disabled={!day || (!!at && !time)} onclick={move}>Move</button>
</BottomSheet>

<style>
	h2 {
		margin: 0 4px 4px;
		font-size: 16px;
		overflow-wrap: anywhere;
	}
	.quick {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.quick .btn {
		flex: 1;
		justify-content: center;
	}
	.btn {
		flex-shrink: 0;
		min-height: 48px;
		justify-content: center;
	}
	.btn[aria-pressed='true'] {
		background: var(--pill-card);
		color: var(--pill-ink);
		border-color: var(--ink);
	}
	label {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0 12px;
		min-height: 48px;
		flex-shrink: 0;
	}
	input {
		min-height: 48px;
		max-width: 100%;
		padding: 0 10px;
		border: 1.5px solid var(--input);
		border-radius: 10px;
		background: var(--field);
		color: var(--ink);
		font: inherit;
	}
</style>
