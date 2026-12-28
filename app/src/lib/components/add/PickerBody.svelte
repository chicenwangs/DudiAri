<!-- What is inside one picker: the phone puts it in its own sheet, the computer right under the chips. -->
<script lang="ts">
	import DayPicker from './DayPicker.svelte';
	import OnPicker from './OnPicker.svelte';
	import PagePicker from './PagePicker.svelte';
	import RemindPicker from './RemindPicker.svelte';
	import RepeatPicker from './RepeatPicker.svelte';
	import TimePicker from './TimePicker.svelte';
	import TypePicker from './TypePicker.svelte';
	import { PICKERS, type AddForm, type Field } from './form.svelte';

	let {
		form,
		field,
		onclose,
		onpicked,
		track = true,
		hint = '',
	}: {
		form: AddForm;
		field: Field;
		onclose: () => void;
		/** one choice is the whole answer (Day, Show on, Type, Repeat, Page) */
		onpicked?: () => void;
		/** the day's timeline inside the Time picker */
		track?: boolean;
		hint?: string;
	} = $props();

	let remind: RemindPicker | undefined = $state();
	/** false = the picker must stay: a reminder time in it is not valid */
	export const commit = () => !remind || remind.commit();
	const add = $derived(form.draft.add);
	const key = $derived(PICKERS[field].key);
	function pick(patch: Parameters<AddForm['pick']>[0]) {
		form.pick(patch);
		onpicked?.();
	}
</script>

{#if field === 'day'}
	<DayPicker today={form.prefs.today} value={add.date} onpick={(date) => pick({ date })} />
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
		{track}
		{hint}
		onpick={(time) => {
			form.pick({ time });
			if (time === 'allDay') onclose();
		}}
	/>
{:else if field === 'on'}
	<OnPicker value={add.on} onpick={(on) => pick({ on })} />
{:else if field === 'type'}
	<TypePicker types={form.types} value={add.type} onpick={(type) => pick({ type })} />
{:else if field === 'remind'}
	<RemindPicker bind:this={remind} value={add.reminders} onpick={(reminders) => form.pick({ reminders })} />
{:else if field === 'repeat'}
	<RepeatPicker date={add.date} value={add.rrule ?? ''} onpick={(rrule) => pick({ rrule })} />
{:else if field === 'notes'}
	<label class="lab"
		>Details<textarea
			class="fld"
			rows="3"
			value={form.picks.notes ?? ''}
			oninput={(e) => form.pick({ notes: e.currentTarget.value })}></textarea></label
	>
{:else}
	<PagePicker value={form.picks.page ?? null} onpick={(page) => pick({ page })} />
{/if}
<div class="foot">
	{#if form.picks[key] !== undefined}
		<button class="btn ghost" type="button" onclick={() => form.unpick(key)}>Clear choice</button>
	{/if}
	<button class="btn primary" type="button" onclick={onclose}>Done</button>
</div>

<style>
	.foot {
		position: sticky;
		bottom: 0;
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		flex-wrap: wrap;
		padding: 8px 0;
		background: var(--picker-bg, var(--card));
		z-index: 2;
	}
	/* the pickers' shared looks; 48 px on the phone, the computer sets --opt-h */
	:global(.add-picker .opts) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	:global(.add-picker .opts.col) {
		flex-direction: column;
		align-items: stretch;
	}
	:global(.add-picker .opt) {
		min-height: var(--opt-h, 48px);
		min-width: var(--opt-h, 48px);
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
	:global(.add-picker .opt[aria-pressed='true']) {
		background: var(--pill-card);
		color: var(--pill-ink);
		font-weight: 600;
	}
	:global(.add-picker .opt[aria-pressed='true'] .hint) {
		color: inherit;
	}
	:global(.add-picker .opt:disabled) {
		opacity: 0.6;
	}
	:global(.add-picker .lab) {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 14px;
		min-width: 0;
	}
	:global(.add-picker .fld) {
		min-height: var(--opt-h, 48px);
		min-width: 0;
		max-width: 100%;
		padding: 0 10px;
		border: 1.5px solid var(--input);
		border-radius: 10px;
		background: var(--field);
		color: var(--ink);
		font: inherit;
	}
	:global(.add-picker textarea.fld) {
		padding: 8px 10px;
		resize: vertical;
	}
	:global(.add-picker .num) {
		width: 5.5em;
	}
</style>
