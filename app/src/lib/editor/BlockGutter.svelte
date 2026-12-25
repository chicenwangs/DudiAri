<!-- Card 29 (D-V4-45): desktop gutter drag handles, drop line, and multi-block selection bar. -->
<script lang="ts">
	import { finePointer } from '$lib/client/phone';
	import { backCloses } from '$lib/client/layers';
	import type { BlockSel } from './extensions.svelte';
	import { dropLineTop, type MeasuredBlock } from './pageEditorHelpers';

	let {
		canEdit,
		phoneEnv,
		blocks,
		hover,
		drop,
		sel,
		onhover,
		onleavegutter,
		ondragstart,
		ondragend,
		onopenmenu,
		ondeletesel,
		onduplicatesel,
		onclearsel,
	}: {
		canEdit: boolean;
		phoneEnv: boolean;
		blocks: MeasuredBlock[];
		hover: number | null;
		drop: number | null;
		sel: BlockSel | null;
		onhover: (i: number) => void;
		onleavegutter: (e: MouseEvent) => void;
		ondragstart: (e: DragEvent, i: number) => void;
		ondragend: () => void;
		onopenmenu: (i: number, e: Event) => void;
		ondeletesel: () => void;
		onduplicatesel: () => void;
		onclearsel: () => void;
	} = $props();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
{#if canEdit && !phoneEnv && blocks.length}
	<div class="gutter" onmouseleave={onleavegutter}>
		{#each blocks as b (b.i)}
			<button
				type="button"
				class="bh"
				class:on={hover === b.i}
				data-i={b.i}
				style:top="{b.top}px"
				aria-label="Move or edit {b.label}"
				title="Drag to move · click for options"
				draggable={true}
				ondragstart={(e) => ondragstart(e, b.i)}
				{ondragend}
				onmouseenter={() => onhover(b.i)}
				onclick={(e) => onopenmenu(b.i, e)}>⋮⋮</button
			>
		{/each}
	</div>
{/if}
{#if drop !== null}
	<div class="bhdrop" style:top="{dropLineTop(blocks, drop)}px"></div>
{/if}
{#if sel && sel.indices.length && canEdit}
	{@const n = sel.indices.length}
	<div
		class="bhbar card"
		role="toolbar"
		aria-label="{n} {n === 1 ? 'block' : 'blocks'} selected"
		use:backCloses={onclearsel}
	>
		<b>{n} {n === 1 ? 'block' : 'blocks'}</b>
		<button type="button" class="btn sm" onclick={ondeletesel}>Delete</button>
		<button type="button" class="btn sm" onclick={onduplicatesel}>Duplicate</button>
		{#if !$finePointer}
			<button type="button" class="btn sm" onclick={onclearsel}>Done</button>
		{/if}
	</div>
{/if}

<style>
	/* card 29 (DESIGN §2.8): the left gutter, the 2 px drop line and the floating bar */
	.gutter {
		position: absolute;
		top: 0;
		left: -30px;
		width: 24px;
		z-index: 4;
	}
	.bh {
		position: absolute;
		left: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--faint);
		font: inherit;
		font-size: 13px;
		line-height: 1;
		letter-spacing: -1px;
		cursor: grab;
		opacity: 0;
		transition: opacity 80ms;
	}
	.bh.on,
	.bh:focus {
		opacity: 1;
	}
	.bh:hover,
	.bh:focus {
		color: var(--ink);
	}
	.bh:hover {
		background: var(--ground);
	}
	.bhdrop {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
		z-index: 6;
		background: var(--accent);
		border-radius: 1px;
		pointer-events: none;
	}
	.bhbar {
		/* card 29: sits at the editor's bottom (sticky in the page column), never floating over a short page */
		position: sticky;
		z-index: 85;
		bottom: 24px;
		width: max-content;
		max-width: 100%;
		margin: 8px auto 0;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 10px;
		border: 1.5px solid var(--ink);
		box-shadow: -4px 4px 0 var(--accent);
	}
	.bhbar b {
		font-size: 13px;
		color: var(--ink);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.gutter,
		.bhdrop {
			display: none !important; /* never on phone: no handle, no drag, no menu */
		}
		.bhbar {
			position: fixed;
			left: 8px;
			right: 8px;
			bottom: calc(64px + env(safe-area-inset-bottom));
			width: auto;
			max-width: none;
			margin: 0;
			translate: none;
			justify-content: space-between;
			padding: 6px 8px;
		}
		.bhbar .btn {
			min-height: 48px;
		}
	}
</style>
