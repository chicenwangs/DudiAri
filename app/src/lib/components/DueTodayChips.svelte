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
	<span class="cap">{label.toUpperCase()} · DRAG ONTO GRID OR SCHEDULE…</span>
	{#each visible as i (i.id)}
		{@const c = colorsFor(i.type)}
		<a
			class="chip"
			href="/item/{i.id}"
			draggable="true"
			style:background={c.bg}
			style:color={c.ink}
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
		><ScheduleButton itemId={i.id} title={i.title} date={i.date} />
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
		height: 26px;
		padding: 0 10px;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 600;
		display: flex;
		align-items: center;
		cursor: grab;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chip:hover {
		text-decoration: none;
		filter: brightness(0.97);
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
