<!-- FR-H12. Due chips (not done). HTML5-draggable onto planner -> 60-min linked block. -->
<script lang="ts">
	import { showMore } from '$lib/client/showMore';
	import { colorsFor } from '$lib/colors';
	import type { ItemDTO } from '$lib/types';
	import { openItem } from '$lib/client/peek.svelte';
	import ScheduleButton from './ScheduleButton.svelte';
	const CAP = 20;
	let { items, label = 'Due today' }: { items: ItemDTO[]; label?: string } = $props();
	let expanded = $state(false);
	$effect(() => {
		void label;
		expanded = false;
	});
	const visible = $derived(expanded ? items : items.slice(0, CAP));
	const more = $derived(items.length - visible.length);
</script>

<div class="due">
	<span class="cap">{label}. Drag to the grid.</span>
	{#each visible as i (i.id)}
		{@const c = colorsFor(i.type)}
		<span class="chip" style:background={c.bg} style:color={c.ink}>
			<a
				href="/item/{i.id}"
				draggable="true"
				title="Drag onto the planner to block time"
				onclick={(e) => {
					e.preventDefault();
					openItem(i.id);
				}}
				ondragstart={(e) => {
					e.dataTransfer?.setData('application/x-lt-item', i.id);
					e.dataTransfer?.setData('text/plain', i.title);
					if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
				}}>{i.title}</a
			><ScheduleButton itemId={i.id} title={i.title} date={i.date} icon />
		</span>
	{:else}
		<span class="muted none">Nothing due.</span>
	{/each}
	{#if more > 0}
		<button
			class="morebtn"
			type="button"
			onclick={(e) => showMore(e.currentTarget, '.chip', () => (expanded = true))}>{more} more</button
		>
	{/if}
</div>

<style>
	.due {
		position: relative;
		padding: 10px 16px;
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		align-items: center;
		border-bottom: 1px solid var(--rule);
	}
	.cap {
		font-size: max(var(--fs-min), 11px);
		font-weight: 600;
		letter-spacing: 0.06em;
		color: var(--quiet);
		margin-right: 4px;
	}
	.chip {
		height: 28px;
		padding: 0 2px 0 10px;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 600;
		display: flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
	}
	.chip a {
		color: inherit;
		line-height: 26px;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: grab;
	}
	/* not a filter: that makes a stacking context, and the planner then covers the popover */
	.chip:hover {
		box-shadow: inset 0 0 0 100px rgb(0 0 0 / 0.03);
	}
	/* the popover hangs under the whole strip, so it never leaves the screen */
	.chip :global(.sched) {
		position: static;
	}
	.chip :global(.pop) {
		top: 100%;
		font-weight: 400;
	}
	.chip a:hover {
		text-decoration: none;
	}
	.morebtn {
		height: 26px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}
	.morebtn:hover {
		background: var(--hover);
	}
	.none {
		font-size: 12px;
	}
</style>
