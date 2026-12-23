<!-- Item view: "Show on" (Calendar, Planner or Both). Nothing is stored: it says what the item is now. -->
<script lang="ts">
	import { typeOf } from '$lib/client/itemtypes.svelte';
	import { SHOW_NAME } from '$lib/client/item-times.svelte';
	import { showToast } from '$lib/client/toast.svelte';
	import { showState, type ShowOn } from '$lib/item-sheet';
	import ItemTimeForm from './ItemTimeForm.svelte';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	const CHOICES = Object.keys(SHOW_NAME) as ShowOn[];
	const now = $derived(iv.it && iv.v ? showState(iv.it.date, iv.v.blocks.length) : null);
	const series = $derived(!!iv.it && (!!iv.it.rrule || iv.it.id.includes('@')));
	const hidden = $derived(!!iv.it?.date && typeOf(iv.it.type)?.onCalendar === false);
	let group: HTMLDivElement | undefined = $state();

	async function pick(on: ShowOn) {
		// one change at a time: arrow keys run through the choices faster than the server answers
		if (!iv.times.busy) {
			iv.times.busy = true;
			iv.times.form = null;
			const done = await iv.times.show(on).finally(() => (iv.times.busy = false));
			// Calendar without any date: the Date field takes it
			if (!done && on === 'calendar' && !iv.it?.date && !iv.v?.blocks.length) {
				showToast('Pick a date first.');
				document.getElementById('iv-date')?.focus();
			}
		}
		for (const r of group?.querySelectorAll('input') ?? []) r.checked = r.value === now; // stays where it is
	}
</script>

{#if iv.it}
	<div class="show" data-part="show">
		<span class="cap" id="iv-show">Show on</span>
		<div class="seg" role="radiogroup" aria-labelledby="iv-show" bind:this={group}>
			{#each CHOICES as on (on)}
				<label>
					<input
						class="sr-only"
						type="radio"
						name="iv-show"
						value={on}
						checked={now === on}
						onchange={() => pick(on)}
					/>
					<span>{SHOW_NAME[on]}</span>
				</label>
			{/each}
		</div>
		{#if !now}<p class="hint">Not planned yet</p>{/if}
		{#if series}<p class="hint">Applies to the whole series</p>{/if}
		{#if hidden}<p class="hint">
				Hidden in Month by its type · <a href="/settings/types">Change the type</a>
			</p>{/if}
		{#if iv.times.form?.on}<ItemTimeForm {iv} />{/if}
	</div>
{/if}

<style>
	.show {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.cap {
		font-size: 13px;
		color: var(--quiet);
	}
	.seg {
		display: flex;
		flex-wrap: wrap; /* big text: a choice takes its own line before a word would split */
		gap: 1px;
		background: var(--border);
		border: 1px solid var(--border);
		border-radius: 10px;
		overflow: hidden;
	}
	label {
		flex: 1 0 0;
		min-width: max-content;
		display: flex;
		align-items: stretch;
		background: var(--card);
		cursor: pointer;
	}
	.seg span {
		flex: 1;
		min-height: 36px;
		display: flex;
		align-items: center;
		justify-content: center;
		text-align: center;
		padding: 0 4px;
		white-space: nowrap;
		font-size: 14px;
		font-weight: 600;
	}
	input:checked + span {
		background: var(--ink);
		color: var(--card);
	}
	input:focus-visible + span {
		outline: 2px solid var(--accent);
		outline-offset: -4px;
	}
	.hint {
		margin: 0;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.seg span {
			min-height: 48px;
		}
		.hint a {
			display: inline-flex;
			align-items: center;
			min-height: 48px;
		}
	}
</style>
