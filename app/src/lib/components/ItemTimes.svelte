<!-- Item view: Times, one row per planner block. Phone: a row that opens the list as a view of its own, with
     swipe right = done, left = delete (buttons do the same). Desktop: the list in place. -->
<script lang="ts">
	import { page } from '$app/state';
	import StatusSquare from './StatusSquare.svelte';
	import ItemTimeForm from './ItemTimeForm.svelte';
	import ItemBlockFields from './ItemBlockFields.svelte';
	import { backCloses } from '$lib/client/layers';
	import { blockFields, shortDay, shortHours } from '$lib/item-sheet';
	import { rowGestures } from '$lib/client/rowGestures';
	import { nextStatus } from '$lib/types';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	const h12 = $derived(page.data.user?.region === 'us');
	const rows = $derived(iv.times.rows);
	const done = $derived(rows.filter((b) => b.status === 'done').length);
	const open = $derived(!iv.phone || iv.times.listOpen);

	// one time on desktop has its fields above already
	const expandable = $derived(iv.phone || rows.length > 1);
	const openId = $derived(expandable && iv.times.rowOpen ? iv.block?.id : null);

	async function tap(id: string, day: string) {
		iv.times.rowOpen = id !== openId;
		if (!iv.times.rowOpen) return;
		iv.blockId = id;
		if (iv.phone) return;
		iv.planDate = day; // the desktop planner follows the row
		await iv.loadDay();
	}
	const backOnPhone = (node: HTMLElement) =>
		iv.phone ? backCloses(node, () => (iv.times.rowOpen = false)) : {};
</script>

{#if iv.v && iv.it && rows.length}
	{@const tz = iv.v.tz}
	<div class="times" data-part="times">
		{#if !open}
			<button type="button" class="prop sum" onclick={() => iv.times.openList(false)}>
				<span>Times</span><strong>{done} of {rows.length} done ›</strong>
			</button>
		{:else}
			{#if !iv.phone}<span class="cap">Times</span>{/if}
			<ul aria-label="Times">
				{#each rows as b (iv.times.keyOf(b.id))}
					{@const f = blockFields(b, tz)}
					<li>
						<div
							class="trow"
							class:done={b.status === 'done'}
							use:rowGestures={iv.phone
								? {
										done: () => iv.times.setStatus(b, b.status === 'done' ? 'todo' : 'done'),
										remove: () => iv.times.remove(b),
									}
								: {}}
						>
							<StatusSquare
								status={b.status}
								size={20}
								oncycle={() => iv.times.setStatus(b, nextStatus(b.status))}
							/>
							<button
								class="when"
								type="button"
								aria-expanded={expandable ? openId === b.id : undefined}
								onclick={() => tap(b.id, f.day)}
							>
								<span class="d"
									>{b.rrule ? '↻ ' : ''}{shortDay(f.day)}{b.label !== iv.it.title
										? ` · ${b.label}`
										: ''}</span
								>
								<span class="h">{shortHours(f.start, f.end, h12)}</span>
							</button>
							<button
								class="del"
								type="button"
								aria-label="Delete time {shortDay(f.day)}"
								onclick={() => iv.times.remove(b)}>×</button
							>
						</div>
						{#if openId === b.id}
							<div class="props" use:backOnPhone>
								<ItemBlockFields {iv} {b} />
							</div>
						{/if}
					</li>
				{/each}
			</ul>
			{#if iv.times.form && !iv.times.form.on}
				<ItemTimeForm {iv} />
			{:else}
				<button class="btn more" type="button" onclick={() => (iv.times.form = { on: null })}
					>+ Another time</button
				>
			{/if}
		{/if}
	</div>
{/if}

<style>
	.times {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}
	.cap {
		font-size: 13px;
		color: var(--quiet);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		border-bottom: 1px solid var(--rule);
	}
	.trow {
		display: flex;
		align-items: center;
		gap: 10px;
		background: var(--card);
		min-height: 40px;
	}
	.when {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0 12px;
		align-items: center;
		min-height: 36px;
		border: 0;
		background: none;
		padding: 0;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.d {
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.done .when {
		text-decoration: line-through;
		color: var(--quiet);
	}
	.del {
		width: 32px;
		height: 32px;
		flex: none;
		border: 0;
		background: none;
		color: var(--quiet);
		font-size: 20px;
		cursor: pointer;
	}
	.more {
		width: 100%;
		justify-content: center;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.trow {
			min-height: 56px;
			padding-left: 16px; /* room for the square's 48 dp (#731) */
			user-select: none;
		}
		.when {
			min-height: 48px;
		}
		.del {
			width: 48px;
			height: 48px;
		}
		.more {
			min-height: 48px;
		}
	}
</style>
