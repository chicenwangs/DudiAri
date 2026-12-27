<!-- One item, everything about it (docs/v4.2/ITEM-SHEET.md). The centre peek / bottom sheet and /item/[id].
     One column of rows in the contract's order; desktop has the day timeline on the right.
     This is the frame: state and saving are lib/client/item-view.svelte.ts, the parts are Item*.svelte. -->
<script lang="ts">
	import Reminders from './Reminders.svelte';
	import ItemShow from './ItemShow.svelte';
	import ItemTimes from './ItemTimes.svelte';
	import ItemPage from './ItemPage.svelte';
	import ItemPlanner from './ItemPlanner.svelte';
	import ItemTitle from './ItemTitle.svelte';
	import ItemWhen from './ItemWhen.svelte';
	import ItemRepeat from './ItemRepeat.svelte';
	import ItemNotes from './ItemNotes.svelte';
	import ItemMore from './ItemMore.svelte';
	import { baseItemId, splitOccId } from '$lib/rrule';
	import { blockFields, shortDay } from '$lib/item-sheet';
	import { backCloses, closeInside } from '$lib/client/layers';
	import { finePointer } from '$lib/client/phone';
	import { ItemViewState, type View } from '$lib/client/item-view.svelte';

	let {
		id,
		initial = null,
		peek = false,
		block = null,
		onclose,
		onchanged,
		ondeleted,
	}: {
		id: string;
		initial?: View | null;
		peek?: boolean;
		/** the planner block that was tapped to open this */
		block?: string | null;
		onclose?: () => void;
		/** any write: host refreshes its calendar */
		onchanged?: () => void;
		ondeleted?: (parentId: string | null) => void;
	} = $props();

	const iv = new ItemViewState({
		get id() {
			return id;
		},
		get initial() {
			return initial;
		},
		get peek() {
			return peek;
		},
		get block() {
			return block;
		},
		get onclose() {
			return onclose;
		},
		get onchanged() {
			return onchanged;
		},
		get ondeleted() {
			return ondeleted;
		},
	});
	const v = $derived(iv.v);
	const it = $derived(iv.it);
	// an item without a date is reminded through its planner time (Show on moves reminders there)
	const remind = $derived(
		it && !it.date && iv.block
			? { source: 'planner_block' as const, id: splitOccId(iv.block.id).id, repeating: !!iv.block.rrule }
			: { source: 'planner_item' as const, id: it ? baseItemId(it.id) : '', repeating: !!it?.rrule },
	);
	// reminders can hang on the item and on any of its times: all are listed, or some ring unseen
	const also = $derived.by(() => {
		if (!v || !it) return [];
		const tz = v.tz;
		const day = (id: string) => {
			const row = iv.times.rows.length > 1 && iv.times.rows.find((r) => splitOccId(r.id).id === id);
			return row ? shortDay(blockFields(row, tz).day) : undefined;
		};
		return [
			{ source: 'planner_item' as const, id: baseItemId(it.id) },
			...v.blocks.map((b) => ({ source: 'planner_block' as const, id: b.id, day: day(b.id) })),
		];
	});
	const timesView = $derived(iv.phone && iv.times.listOpen && !!iv.v?.blocks.length);
</script>

<svelte:window onbeforeunload={iv.onUnload} />

<div class="iv" class:peek>
	<header class="top">
		<nav aria-label="Breadcrumb" class="crumb">
			{#if peek}<span>Calendar</span>{:else}<a href="/?d={it?.date ?? ''}">Home</a>{/if}
			{#if v?.parent}<span>/</span><a href="/item/{v.parent.id}">{v.parent.title}</a>{/if}
			{#if it}<span>/</span><span class="cur">{it.title}</span>{/if}
		</nav>
		<div class="acts">
			{#if peek && it}<a class="btn sm ghost" href="/item/{it.id}" data-sveltekit-reload
					>{iv.phone ? 'Open full' : 'Open as page'}</a
				>{/if}
			{#if peek}
				<button
					class="close"
					type="button"
					aria-label="Close"
					title={$finePointer ? 'Close (Esc)' : undefined}
					onclick={(e) =>
						closeInside(e.currentTarget.closest('[role="dialog"]') as HTMLElement, () => onclose?.())}
				>
					<svg
						width="18"
						height="18"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg
					>
				</button>
			{/if}
		</div>
	</header>

	{#if !v || !it}
		<div class="loading">
			{#if iv.missing}
				This item was deleted.
				{#if peek}
					<button class="btn sm" type="button" onclick={() => onclose?.()}>Close</button>
				{:else}
					<a class="btn sm" href="/">Home</a>
				{/if}
			{:else if iv.failed}
				Could not load this item.
				<button
					class="btn sm"
					type="button"
					onclick={() => {
						iv.failed = false;
						void iv.load();
					}}>Try again</button
				>
			{:else}
				Loading…
			{/if}
		</div>
	{:else}
		<div class="cols">
			<section class="main" aria-label="Item">
				{#if timesView}
					<div class="tview" use:backCloses={() => (iv.times.listOpen = false)}>
						<h2>{it.title}</h2>
						<p class="hint">
							One title, one set of notes, {iv.times.rows.length}
							{iv.times.rows.length === 1 ? 'time' : 'times'}.
						</p>
						<ItemTimes {iv} />
						<button class="btn primary" type="button" onclick={() => (iv.times.listOpen = false)}
							>Close</button
						>
					</div>
				{:else}
					<ItemTitle {iv} />
					<ItemWhen {iv} />
					<ItemShow {iv} />
					<ItemNotes {iv} />
					<ItemPage {iv} />
					<div data-part="remind">
						{#key `${remind.source}:${remind.id}`}
							<Reminders
								source={remind.source}
								sourceId={remind.id}
								tz={v.tz}
								repeating={remind.repeating}
								version={iv.loads}
								{also}
							/>
						{/key}
					</div>
					<ItemTimes {iv} />
					<ItemRepeat {iv} />
					<ItemMore {iv} />
				{/if}
			</section>

			<aside class="side" aria-label="Item details">
				<ItemPlanner {iv} />
			</aside>
		</div>
	{/if}
</div>

<style>
	.iv {
		display: flex;
		flex-direction: column;
		gap: 16px;
		min-width: 0;
	}
	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 36px;
	}
	.crumb {
		display: flex;
		gap: 8px;
		font-size: 13px;
		color: var(--quiet);
		flex-wrap: wrap;
		min-width: 0;
	}
	.crumb .cur {
		max-width: 40ch;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.acts {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.close {
		width: 34px;
		height: 34px;
		border-radius: 17px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--ink);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		padding: 0;
	}
	.close:hover {
		background: var(--hover);
	}
	.loading {
		padding: 60px 0;
		text-align: center;
		color: var(--quiet);
	}
	/* both columns start on the same line */
	.cols {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 340px;
		gap: 24px;
		align-items: start;
	}
	@media (max-width: 900px) {
		.cols {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.main {
		display: flex;
		flex-direction: column;
		gap: 14px;
		min-width: 0;
	}
	.side {
		min-width: 0;
	}
	.tview {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.tview h2 {
		font-size: 20px;
		overflow-wrap: anywhere;
	}
	.tview .hint {
		margin: 0;
	}
	.tview > .btn {
		min-height: 48px;
		justify-content: center;
	}
	/* ---- rows: label left, value right. The rows come from several parts, their one look is here ---- */
	.main :global(.prop) {
		display: flex;
		flex-wrap: wrap; /* big text: the control drops under its label */
		align-items: center;
		justify-content: space-between;
		gap: 0 12px;
		width: 100%;
		min-height: 40px;
		border: 0;
		border-bottom: 1px solid var(--rule);
		background: none;
		padding: 0;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		text-align: left;
	}
	.main :global(button.prop) {
		cursor: pointer;
	}
	.main :global(.prop > span:first-child) {
		color: var(--quiet);
	}
	.main :global(.prop strong) {
		margin-left: auto;
	}
	.main :global(.prop select),
	.main :global(.prop input:not([type='checkbox'], [type='radio'])) {
		margin-left: auto;
		max-width: 100%;
		border: 0;
		background: transparent;
		color: var(--ink);
		height: 32px;
		font: inherit;
		font-weight: 600;
		text-align: right;
		cursor: pointer;
	}
	.main :global(.prop select option) {
		background: var(--card);
	}
	.main :global(.prop input:disabled) {
		opacity: 0.5;
		cursor: default;
	}
	.main :global(.prop.check) {
		justify-content: flex-start;
		cursor: pointer;
	}
	.main :global(.prop.check input) {
		width: 15px;
		height: 15px;
		accent-color: var(--ink);
	}
	.main :global(.prop.check > span) {
		color: var(--ink);
		font-weight: 600;
	}
	.main :global(.prop.check > .hint) {
		color: var(--quiet);
		font-weight: 400;
	}
	/* card 09 C1/C3: the from-completion row */
	.main :global(.prop.rfc) {
		justify-content: flex-start;
		gap: 4px;
	}
	.main :global(.prop.rfc .opt input) {
		width: 15px;
		height: 15px;
		accent-color: var(--ink);
	}
	/* phone peek: the shared bottom sheet owns the visible Close (#92); desktop keeps this one */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.top .close {
			display: none;
		}
		/* #108: no desktop breadcrumb (the top bar / sheet says where you are) */
		.crumb {
			visibility: hidden;
		}
		.acts {
			flex-wrap: wrap;
		}
		.acts .btn {
			white-space: nowrap; /* a long crumb would break "Open full" in two */
		}
		.main :global(.prop) {
			min-height: 48px;
		}
		.main :global(.prop select),
		.main :global(.prop input:not([type='checkbox'], [type='radio'])) {
			height: 48px;
			font-size: 15px;
		}
		.main :global(.prop.check) {
			gap: 0 12px;
		}
		/* "Keep secret" stays whole; its hint takes the rest, or the next line */
		.main :global(.prop.check > span:not(.hint)) {
			white-space: nowrap;
		}
		.main :global(.prop.check > .hint) {
			flex: 1 1 10em;
		}
		.main :global(.prop.check input),
		.main :global(.prop.rfc .opt input) {
			width: 22px;
			height: 22px;
		}
		/* card 09 C11: the two radios are rows with a 48 dp label hit area */
		.main :global(.prop.rfc) {
			flex-direction: column;
			align-items: stretch;
			gap: 0;
			padding: 8px 0;
		}
		.main :global(.prop.rfc > span) {
			min-height: 48px;
			display: flex;
			align-items: center;
		}
	}
</style>
