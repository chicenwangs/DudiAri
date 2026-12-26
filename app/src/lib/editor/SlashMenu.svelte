<!-- "/" menu popup. Driven by one $state object from the Slash extension; click or Enter picks. -->
<script lang="ts">
	import type { SlashItem } from './extensions.svelte';
	import { backCloses } from '$lib/client/layers';
	let {
		s,
		onpick,
		onclose = () => {},
	}: {
		s: { items: SlashItem[]; index: number; x: number; y: number; top: number };
		onpick: (i: SlashItem) => void;
		/** #578: Back closes just the menu */
		onclose?: () => void;
	} = $props();
	let ih = $state(innerHeight); // shrinks with the on-screen keyboard (#282)
	const below = $derived(ih - s.y - 64); // 64 = docked toolbar
	const up = $derived(below < 200 && s.top > below);
	let box: HTMLDivElement | undefined = $state();
	// arrow keys move the highlight; keep it inside the scrolled list (owner: choices below the fold were unreachable)
	$effect(() => {
		void s.index;
		box?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	});
</script>

<svelte:window bind:innerHeight={ih} />

<div
	bind:this={box}
	use:backCloses={onclose}
	class="slash"
	role="listbox"
	aria-label="Insert block"
	style:left="{s.x}px"
	style:top={up ? null : `${s.y + 4}px`}
	style:bottom={up ? `${ih - s.top + 4}px` : null}
	style:max-height="{Math.max(120, Math.min(340, up ? s.top - 8 : below))}px"
>
	{#each s.items as item, i (item.title)}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div
			role="option"
			tabindex="-1"
			aria-selected={i === s.index}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => onpick(item)}
		>
			<b>{item.title}</b>{#if item.hint}<span>{item.hint}</span>{/if}
		</div>
	{:else}
		<div class="none">
			No block matches<span class="desk">. Keep typing, or press Esc to type / as text.</span>
		</div>
	{/each}
	<div class="keys" aria-hidden="true">↑↓ move · Enter insert · Esc cancel</div>
</div>

<style>
	@media (max-width: 699px) {
		.desk {
			display: none;
		}
	}
	.slash {
		position: fixed;
		z-index: 95;
		width: 300px;
		max-width: calc(100vw - 24px);
		max-height: 340px;
		overflow: auto;
		background: var(--card);
		color: var(--ink);
		border: 1.5px solid var(--border);
		border-radius: 12px;
		padding: 6px;
		box-shadow: -4px 4px 0 var(--accent);
	}
	[role='option'] {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		padding: 7px 8px;
		border-radius: 8px;
		cursor: pointer;
		min-height: 24px;
	}
	[role='option'] b {
		font-size: 14px;
		font-weight: 600;
	}
	[role='option'] span {
		color: var(--quiet);
		font-size: 12px;
	}
	[aria-selected='true'] {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	[aria-selected='true'] span {
		color: var(--pill-ink);
	}
	.none,
	.keys {
		padding: 6px 8px 2px;
		font-size: max(var(--fs-min), 11px);
		color: var(--quiet);
	}
	/* keyboard hints belong to a fine pointer (D-V4-03) */
	.keys {
		display: none;
	}
	@media (pointer: fine) {
		.keys {
			display: block;
		}
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		[role='option'] {
			min-height: 48px; /* #228 */
			justify-content: space-between;
		}
	}
	.none {
		font-size: 13px;
	}
</style>
