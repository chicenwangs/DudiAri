<!-- The Add fields as rows: each opens its picker. Repeat, Notes and Page sit behind one row until used. -->
<script lang="ts">
	import { colorsFor } from '$lib/colors';
	import { PICKERS, type AddForm, type Field } from './form.svelte';

	let { form }: { form: AddForm } = $props();
	const d = $derived(form.draft);
	let opened = $state(false);
	const extra = $derived(opened || !!d.add.rrule || !!form.picks.notes || !!form.picks.page);
</script>

{#snippet row(field: Field, label: string)}
	<button class="f" type="button" aria-haspopup="dialog" onclick={() => (form.picker = field)}>
		<span>{label}</span>
		{#if field === 'type' && d.add.type}
			{@const c = colorsFor(d.add.type)}
			<span class="v tag" style:background={c.bg} style:color={c.ink}>{d.shows.type}</span>
		{:else}
			<span class="v">{d.shows[PICKERS[field].shows]}</span>
		{/if}
	</button>
{/snippet}

<div class="fields">
	{@render row('day', 'Day')}
	{@render row('time', 'Time')}
	{@render row('on', 'Show on')}
	{@render row('type', 'Type')}
	{@render row('remind', 'Remind')}
	{#if extra}
		{@render row('repeat', 'Repeat')}
		<label class="notes">
			Details
			<textarea
				rows="2"
				value={form.picks.notes ?? ''}
				oninput={(e) => form.pick({ notes: e.currentTarget.value })}></textarea>
		</label>
		{@render row('page', 'Page')}
	{:else}
		<button class="f more" type="button" aria-expanded="false" onclick={() => (opened = true)}>
			<span>Repeat, details, page</span><span aria-hidden="true">+</span>
		</button>
	{/if}
</div>

<style>
	.fields {
		display: flex;
		flex-direction: column;
		gap: 8px;
		flex: 0 0 auto;
	}
	.f {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 12px;
		min-height: 48px;
		padding: 6px 12px;
		border: 1.5px solid var(--border);
		border-radius: 10px;
		background: var(--card);
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.v {
		margin-left: auto;
		min-width: 0;
		overflow-wrap: anywhere;
		text-align: right;
		font-size: 14px;
	}
	.tag {
		border-radius: 6px;
		padding: 2px 8px;
		border: 1px solid var(--border);
	}
	.more {
		border-style: dashed;
		color: var(--quiet);
	}
	.notes {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 14px;
	}
	textarea {
		min-height: 64px;
		font: inherit;
		border-radius: 10px;
		border: 1.5px solid var(--input);
		padding: 10px;
		background: var(--field);
		color: var(--ink);
		resize: vertical;
	}
</style>
