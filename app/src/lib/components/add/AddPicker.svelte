<!-- One picker in its own sheet over the Add sheet: Back closes it first. -->
<script lang="ts">
	import { STAY } from '$lib/client/layers';
	import BottomSheet from '../BottomSheet.svelte';
	import DayPicker from './DayPicker.svelte';
	import OnPicker from './OnPicker.svelte';
	import PagePicker from './PagePicker.svelte';
	import RemindPicker from './RemindPicker.svelte';
	import RepeatPicker from './RepeatPicker.svelte';
	import TimePicker from './TimePicker.svelte';
	import TypePicker from './TypePicker.svelte';
	import { PICKERS, type AddForm, type Field } from './form.svelte';

	let { form, field }: { form: AddForm; field: Field } = $props();
	let remind: RemindPicker | undefined = $state();
	/** Done, Back, X and Escape all come here; STAY = the picker stays open */
	function close() {
		if (remind && !remind.commit()) return STAY;
		form.picker = null;
	}
	const add = $derived(form.draft.add);
	const key = $derived(PICKERS[field].key);
</script>

<BottomSheet label={PICKERS[field].label} onclose={close} initialFull={field === 'time'}>
	<div class="add-picker">
		{#if field !== 'time'}<h2>{PICKERS[field].label}</h2>{/if}
		{#if field === 'day'}
			<DayPicker today={form.prefs.today} value={add.date} onpick={(date) => form.pick({ date })} />
		{:else if field === 'time'}
			<TimePicker
				date={add.date}
				start={add.start}
				end={add.end}
				planned={add.on !== 'calendar'}
				title={add.title}
				type={add.type}
				blockMin={form.prefs.blockMin ?? 60}
				tz={form.prefs.tz}
				h12={form.prefs.region === 'us'}
				errors={form.draft.live}
				onpick={(time) => {
					form.pick({ time });
					if (time === 'allDay') close();
				}}
			/>
		{:else if field === 'on'}
			<OnPicker value={add.on} onpick={(on) => form.pick({ on })} />
		{:else if field === 'type'}
			<TypePicker types={form.types} value={add.type} onpick={(type) => form.pick({ type })} />
		{:else if field === 'remind'}
			<RemindPicker
				bind:this={remind}
				value={add.reminders}
				onpick={(reminders) => form.pick({ reminders })}
			/>
		{:else if field === 'repeat'}
			<RepeatPicker date={add.date} value={add.rrule ?? ''} onpick={(rrule) => form.pick({ rrule })} />
		{:else}
			<PagePicker value={form.picks.page ?? null} onpick={(page) => form.pick({ page })} />
		{/if}
		<div class="foot">
			{#if form.picks[key] !== undefined}
				<button class="btn ghost" type="button" onclick={() => form.unpick(key)}>Clear choice</button>
			{/if}
			<button class="btn primary" type="button" onclick={close}>Done</button>
		</div>
	</div>
</BottomSheet>

<style>
	.add-picker {
		display: flex;
		flex-direction: column;
		gap: 12px;
		flex: 0 0 auto;
		min-width: 0;
	}
	h2 {
		font-size: 17px;
		font-weight: 700;
		margin: 0;
	}
	.foot {
		position: sticky;
		bottom: 0;
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		flex-wrap: wrap;
		padding: 8px 0;
		background: var(--card);
		z-index: 2;
	}
	/* the pickers' shared looks */
	.add-picker :global(.opts) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.add-picker :global(.opts.col) {
		flex-direction: column;
		align-items: stretch;
	}
	.add-picker :global(.opt) {
		min-height: 48px;
		min-width: 48px;
		max-width: 100%;
		padding: 6px 14px;
		border: 1.5px solid var(--border);
		border-radius: 999px;
		background: var(--card);
		color: var(--ink);
		font: inherit;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.add-picker :global(.opt[aria-pressed='true']) {
		background: var(--pill-card);
		color: var(--pill-ink);
		font-weight: 600;
	}
	.add-picker :global(.opt[aria-pressed='true'] .hint) {
		color: inherit;
	}
	.add-picker :global(.opt:disabled) {
		opacity: 0.6;
	}
	.add-picker :global(.lab) {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 14px;
		min-width: 0;
	}
	.add-picker :global(.fld) {
		min-height: 48px;
		min-width: 0;
		max-width: 100%;
		padding: 0 10px;
		border: 1.5px solid var(--input);
		border-radius: 10px;
		background: var(--field);
		color: var(--ink);
		font: inherit;
	}
	.add-picker :global(.num) {
		width: 5.5em;
	}
</style>
