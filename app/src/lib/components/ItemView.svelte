<!-- Item = one big markdown page (FR-I1..I5). Used as the centre peek and as the /item/[id] page.
     Title edits in place. Properties edit inline. Right column: Delete · History · Time blocks
     (the real day timeline: this item's blocks in its colour, others muted; drag empty time = linked block).
     This is the frame: state and saving are lib/client/item-view.svelte.ts, the parts are Item*.svelte. -->
<script lang="ts">
	import Reminders from './Reminders.svelte';
	import ItemTitle from './ItemTitle.svelte';
	import ItemWhen from './ItemWhen.svelte';
	import ItemRepeat from './ItemRepeat.svelte';
	import ItemNotes from './ItemNotes.svelte';
	import ItemMore from './ItemMore.svelte';
	import { baseItemId } from '$lib/rrule';
	import { closeInside } from '$lib/client/layers';
	import { finePointer } from '$lib/client/phone';
	import { ItemViewState, type View } from '$lib/client/item-view.svelte';

	let {
		id,
		initial = null,
		peek = false,
		onclose,
		onchanged,
		ondeleted,
	}: {
		id: string;
		initial?: View | null;
		peek?: boolean;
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
				<ItemTitle {iv} part="head" />

				<div class="props">
					<ItemTitle {iv} part="type" />
					<ItemWhen {iv} part="day" />
					<ItemMore {iv} part="postpone" />
					<ItemWhen {iv} part="time" />
					{#if !it.parentId}
						<ItemRepeat {iv} part="rows" />
					{/if}
					<ItemMore {iv} part="secret" />
				</div>
				<ItemRepeat {iv} part="summary" />
				<ItemMore {iv} part="postpone-list" />
				<ItemRepeat {iv} part="custom" />

				<ItemNotes {iv} />

				<ItemMore {iv} part="steps" />
			</section>

			<aside class="side" aria-label="Item details">
				<ItemMore {iv} part="actions" />

				<div class="card box">
					<Reminders source="planner_item" sourceId={baseItemId(it.id)} tz={v.tz} repeating={!!it.rrule} />
				</div>

				<ItemMore {iv} part="history" />

				<ItemWhen {iv} part="blocks" />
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
	/* both columns start on the same line (fixes the uneven right side) */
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
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}
	/* ---- properties: the rows come from several parts, their one look is here ---- */
	.props {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		padding-bottom: 14px;
		border-bottom: 1px solid var(--rule);
	}
	.props :global(.prop) {
		display: flex;
		align-items: center;
		gap: 6px;
		height: 32px;
		padding: 0 4px 0 10px;
		border: 1px solid var(--rule);
		border-radius: 8px;
		font-size: 13px;
		background: var(--card);
	}
	.props :global(.prop:hover) {
		border-color: var(--border);
	}
	.props :global(.prop > span) {
		color: var(--quiet);
		font-size: 12px;
	}
	.props :global(.prop select),
	.props :global(.prop input:not([type='checkbox'])) {
		border: 0;
		background: transparent;
		color: var(--ink);
		height: 28px;
		font-size: 13px;
		font-weight: 600;
		padding: 0 4px;
		cursor: pointer;
	}
	.props :global(.prop select option) {
		background: var(--card);
	}
	.props :global(.prop input:disabled) {
		opacity: 0.5;
		cursor: default;
	}
	.props :global(.prop.check) {
		padding-right: 10px;
		cursor: pointer;
	}
	.props :global(.prop.check input) {
		width: 15px;
		height: 15px;
		accent-color: var(--ink);
	}
	.props :global(.prop.check span) {
		color: var(--ink);
		font-weight: 600;
	}
	/* card 09 C1/C3: the from-completion row */
	.props :global(.prop.rfc) {
		flex-basis: 100%;
		justify-content: flex-start;
		gap: 4px;
	}
	.props :global(.prop.rfc .opt input) {
		width: 15px;
		height: 15px;
		accent-color: var(--ink);
	}
	.props :global(.prop.pmenu) {
		padding: 0;
	}
	.box {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	/* phone peek: the shared bottom sheet owns the visible Close (#92); desktop keeps this one */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.top .close {
			display: none;
		}
		/* #108: no desktop breadcrumb (the top bar / sheet says where you are); fields = one 48 dp row each */
		.crumb {
			visibility: hidden;
		}
		.acts {
			flex-wrap: wrap;
		}
		.acts .btn {
			white-space: nowrap; /* a long crumb would break "Open full" in two */
		}
		.props {
			flex-direction: column;
			flex-wrap: nowrap; /* a wrapping column is as wide as its widest child */
			gap: 0;
		}
		.props :global(.prop) {
			height: auto;
			min-height: 48px;
			flex-wrap: wrap; /* big text: the control drops under its label */
			justify-content: space-between;
			border: 0;
			border-bottom: 1px solid var(--rule);
			border-radius: 0;
			padding: 0 4px;
			background: none;
		}
		.props :global(.prop > span) {
			font-size: 14px;
		}
		.props :global(.prop select),
		.props :global(.prop input:not([type='checkbox'])) {
			height: 44px;
			font-size: 15px;
			text-align: right;
		}
		.props :global(.prop.check) {
			justify-content: flex-start;
			gap: 12px;
		}
		.props :global(.prop.check input) {
			width: 22px;
			height: 22px;
		}
		/* card 09 C11: the two radios are rows with a 48 dp label hit area */
		.props :global(.prop.rfc) {
			flex-direction: column;
			align-items: stretch;
			justify-content: flex-start;
			gap: 0;
			padding: 8px 4px;
		}
		.props :global(.prop.rfc > span) {
			min-height: 48px;
			display: flex;
			align-items: center;
		}
		.props :global(.prop.rfc .opt input) {
			width: 22px;
			height: 22px;
		}
	}
</style>
