<!-- Type bar (FEATURES §3b): one chip per type, click = show/hide (saved per user), "+" = new type, n / 10. -->
<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import HiddenTypes from './HiddenTypes.svelte';
	import NewTypeForm, { blankType } from './NewTypeForm.svelte';
	import { isPhone } from '$lib/client/phone';
	import { toggleType, typesState } from '$lib/client/itemtypes.svelte';
	import { colorsFor, typeClass } from '$lib/colors';
	import { placePopup } from '$lib/add-draft';
	import { MAX_TYPES } from '$lib/itemtypes';

	const full = $derived(typesState.list.length >= MAX_TYPES);
	const shared = $derived((page.data.shared ?? []) as { id: string; name: string; color: string }[]);

	// the phone screens say what is hidden themselves; this bar is not shown there
	let desktop = $state(false);
	onMount(() => void (desktop = !isPhone()));

	// ---------- new type popover ----------
	let open = $state(false);
	let draft = $state(blankType());

	/** top layer, so the card around the type bar cannot clip it */
	function place(node: HTMLElement) {
		node.showPopover();
		node.querySelector('input')?.focus();
		const stay = () => {
			const r = (node.parentElement as HTMLElement).getBoundingClientRect();
			const at = placePopup(
				{ left: r.left, right: r.right, top: r.top - 6, bottom: r.bottom + 6 },
				{ w: node.offsetWidth, h: node.offsetHeight },
				{ w: innerWidth, h: innerHeight },
			);
			node.style.left = `${at.left}px`;
			node.style.top = `${at.top}px`;
		};
		const seen = new ResizeObserver(stay);
		seen.observe(node);
		addEventListener('resize', stay);
		addEventListener('scroll', stay, true);
		return {
			destroy() {
				seen.disconnect();
				removeEventListener('resize', stay);
				removeEventListener('scroll', stay, true);
			},
		};
	}
</script>

<div class="bar" role="group" aria-label="Item types: show or hide">
	{#each typesState.list as t (t.key)}
		{@const off = typesState.hidden.includes(t.key)}
		{@const c = colorsFor(t.key)}
		<button
			type="button"
			class="chip {typeClass(t.key)}"
			class:off
			style:--bg={c.bg}
			style:--fg={c.ink}
			aria-pressed={!off}
			title="{off ? 'Show' : 'Hide'} {t.name}{t.countsDown ? ' · counts down' : ''}"
			onclick={() => toggleType(t.key)}
		>
			<span class="sw" aria-hidden="true"></span>{t.name}
		</button>
	{/each}
	<div class="new">
		<button
			type="button"
			class="plus"
			disabled={full}
			aria-expanded={open}
			aria-label="New type"
			title={full ? `You have ${MAX_TYPES} types. Delete one in Settings first.` : 'New type'}
			onclick={() => (open = !open)}>+</button
		>
		{#if open}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="pop card"
				popover="manual"
				use:place
				onkeydown={(e) => e.key === 'Escape' && (open = false)}
			>
				<NewTypeForm bind:draft manage ondone={() => (open = false)} />
			</div>
		{/if}
	</div>
	{#each shared as s (s.id)}
		<span class="key" title="Striped entries with this badge are {s.name}'s"
			><span class="who" style:background={s.color}>{s.name.slice(0, 1).toUpperCase()}</span>{s.name} (shared)</span
		>
	{/each}
	{#if desktop}<HiddenTypes />{/if}
	<span class="count">{typesState.list.length} / {MAX_TYPES} types</span>
</div>
<svelte:window onclick={(e) => open && !(e.target as HTMLElement).closest('.new') && (open = false)} />

<style>
	.bar {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.bar :global(.said) {
		gap: 6px;
		font-size: max(var(--fs-min), 11px);
	}
	.bar :global(.said .btn.btn) {
		height: 24px;
		min-height: 24px;
		padding-block: 0;
		font-size: inherit;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		padding: 0 8px;
		border-radius: 6px;
		border: 1px solid transparent;
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		font-size: max(var(--fs-min), 11px);
		font-weight: 600;
		cursor: pointer;
	}
	.chip.off {
		background: transparent;
		color: var(--muted);
		border-color: var(--rule);
		text-decoration: line-through;
	}
	.sw {
		width: 8px;
		height: 8px;
		border-radius: 2px;
		background: var(--fg);
		opacity: 0.6;
	}
	.chip.off .sw {
		background: var(--bg);
		opacity: 1;
	}
	.plus {
		width: 24px;
		height: 24px;
		border: 1.5px dashed var(--ink);
		border-radius: 6px;
		background: transparent;
		color: var(--ink);
		cursor: pointer;
		font-weight: 700;
	}
	.plus:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.pop {
		position: fixed;
		inset: auto;
		margin: 0;
		max-height: calc(100vh - 24px);
		overflow-y: auto;
		width: 280px;
		padding: 14px;
	}
	.key {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: max(var(--fs-min), 11px);
		color: var(--muted);
	}
	.who {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		color: #fff;
		font-size: max(var(--fs-min), 10px);
		display: grid;
		place-items: center;
	}
	.count {
		margin-left: auto;
		font-size: max(var(--fs-min), 11px);
		color: var(--muted);
	}
</style>
