<!-- Card 29 (D-V4-45): desktop ⋮⋮ block context menu with Turn into and Colour submenus. -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { CALLOUT_TONES } from './extensions.svelte';
	import { TURN_KINDS, type TurnKind } from './block-select';
	import type { BlockMenuState, TodoRef } from './pageEditorHelpers';

	let {
		menu,
		menuEl = $bindable(),
		childCount,
		menuTodo,
		menuDatabase,
		menuCallout,
		onclose,
		onmove,
		onduplicate,
		onopentodo,
		onsetsub,
		onturn,
		oncolour,
		ondelete,
	}: {
		menu: BlockMenuState;
		menuEl?: HTMLDivElement;
		childCount: number;
		menuTodo: TodoRef | null;
		menuDatabase: boolean;
		menuCallout: boolean;
		onclose: (focusHandle?: boolean) => void;
		onmove: (i: number, dir: -1 | 1) => void;
		onduplicate: (i: number) => void;
		onopentodo: (i: number) => void;
		onsetsub: (sub: 'turn' | 'colour' | null) => void;
		onturn: (i: number, kind: TurnKind) => void;
		oncolour: (i: number, tone: string) => void;
		ondelete: (i: number) => void;
	} = $props();

	$effect(() => {
		if (menu && menuEl)
			menuEl.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus({ preventScroll: true });
	});

	function menuKeys(e: KeyboardEvent) {
		if (!menuEl) return;
		const items = [...menuEl.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			onclose();
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		e.stopPropagation();
		const at = items.indexOf(document.activeElement as HTMLButtonElement);
		const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
		items[next]?.focus();
	}
</script>

<div
	class="bhmenu card"
	role="menu"
	aria-label="Block actions"
	tabindex="-1"
	bind:this={menuEl}
	style:left="{menu.x}px"
	style:top="{menu.y}px"
	onkeydown={menuKeys}
	use:backCloses={() => onclose()}
>
	{#if menu.i > 0}
		<button role="menuitem" type="button" onclick={() => onmove(menu.i, -1)}
			>Move up <span class="hint">Alt+↑</span></button
		>
	{/if}
	{#if menu.i < childCount - 1}
		<button role="menuitem" type="button" onclick={() => onmove(menu.i, 1)}
			>Move down <span class="hint">Alt+↓</span></button
		>
	{/if}
	<button role="menuitem" type="button" onclick={() => onduplicate(menu.i)}>Duplicate</button>
	{#if menuTodo}
		<button role="menuitem" type="button" onclick={() => onopentodo(menu.i)}>Remind me…</button>
	{/if}
	{#if !menuDatabase}
		<button
			role="menuitem"
			type="button"
			aria-haspopup="menu"
			aria-expanded={menu.sub === 'turn'}
			onclick={() => onsetsub(menu.sub === 'turn' ? null : 'turn')}>Turn into ▸</button
		>
		{#if menu.sub === 'turn'}
			<div class="bhsub" role="menu" aria-label="Turn into">
				{#each TURN_KINDS as k (k.kind)}
					<button role="menuitem" type="button" onclick={() => onturn(menu.i, k.kind)}>{k.label}</button>
				{/each}
			</div>
		{/if}
	{/if}
	{#if menuCallout}
		<button
			role="menuitem"
			type="button"
			aria-haspopup="menu"
			aria-expanded={menu.sub === 'colour'}
			onclick={() => onsetsub(menu.sub === 'colour' ? null : 'colour')}>Colour ▸</button
		>
		{#if menu.sub === 'colour'}
			<div class="bhsub" role="menu" aria-label="Colour">
				{#each CALLOUT_TONES as t (t.value)}
					<button role="menuitem" type="button" onclick={() => oncolour(menu.i, t.value)}>{t.label}</button>
				{/each}
			</div>
		{/if}
	{/if}
	<button role="menuitem" type="button" onclick={() => ondelete(menu.i)}>Delete</button>
</div>

<style>
	.bhmenu {
		position: fixed;
		z-index: 90;
		width: 210px;
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.bhmenu button {
		font: inherit;
		font-size: 13px;
		text-align: left;
		min-height: 24px;
		padding: 2px 8px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		cursor: pointer;
	}
	.bhmenu button:hover,
	.bhmenu button:focus-visible {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.bhmenu .hint {
		float: right;
	}
	.bhsub {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-left: 10px;
		padding-left: 6px;
		border-left: 1.5px solid var(--rule);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.bhmenu {
			display: none !important; /* never on phone: no handle, no drag, no menu */
		}
	}
</style>
