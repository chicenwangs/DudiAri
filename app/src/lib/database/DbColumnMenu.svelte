<!-- Column settings menu: floating popup on desktop, BottomSheet on phone. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { backCloses } from '$lib/client/layers';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import { PROP_TYPES, reconcileOptions, uniqueOptions, type PropType } from '$lib/dbvalues';
	import type { DbProp } from '$lib/types';
	import { computeMenuPos, TYPE_LABEL } from './dbHelpers';

	let {
		prop,
		ordered,
		hidden,
		narrow,
		anchor,
		fallbackAnchor,
		onclose,
		onrename,
		onretype,
		onsetoptions,
		onshift,
		onsethidden,
		ondelete,
	}: {
		prop: DbProp;
		ordered: DbProp[];
		hidden: boolean;
		narrow: boolean;
		anchor: HTMLElement | null;
		fallbackAnchor: () => HTMLElement | null;
		onclose: (restoreFocus?: boolean) => void;
		onrename: (p: DbProp, name: string) => void;
		onretype: (p: DbProp, box: HTMLSelectElement) => void;
		onsetoptions: (p: DbProp, text: string, input?: HTMLInputElement) => void;
		onshift: (id: string, dir: -1 | 1) => void;
		onsethidden: (id: string, hide: boolean) => void;
		ondelete: (id: string) => void;
	} = $props();

	let menuEl = $state<HTMLDivElement | undefined>(undefined);
	let menuPos = $state<{ left: number; top: number; maxHeight: number }>({ left: 8, top: 8, maxHeight: 400 });
	let optDraft = $state<Record<string, string | undefined>>({}); // live preview of the choices being typed

	/** chips under the choices box: what the typed text will become (existing colours kept, duplicates dropped) */
	const previewOpts = (p: DbProp) => {
		let n = 0;
		return reconcileOptions(p.config.options ?? [], optDraft[p.id] ?? '', () => `preview${n++}`);
	};

	export function place() {
		if (!anchor || narrow) return;
		const live = document.contains(anchor) ? anchor : fallbackAnchor();
		if (!live) return;
		menuPos = computeMenuPos(
			live.getBoundingClientRect(),
			{ width: menuEl?.offsetWidth || 240, height: menuEl?.scrollHeight || 300 },
			{ width: window.innerWidth, height: window.innerHeight },
		);
	}

	// content that grows (Text -> Select adds Choices) places the menu again; placing changes no size, so no loop
	function replaceOnResize(node: HTMLElement) {
		const ro = new ResizeObserver(() => place());
		ro.observe(node);
		return { destroy: () => ro.disconnect() };
	}

	$effect(() => {
		void prop.id;
		if (narrow) return;
		place();
		void tick().then(() => {
			place();
			menuEl?.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
		});
	});

	onMount(() => {
		const onScroll = () => {
			if (!narrow) place();
		};
		document.addEventListener('scroll', onScroll, true);
		return () => {
			document.removeEventListener('scroll', onScroll, true);
		};
	});
</script>

<svelte:window onresize={() => !narrow && place()} />

{#snippet propSettings(p: DbProp)}
	<label
		>Name
		<input value={p.name} maxlength="100" onchange={(e) => onrename(p, e.currentTarget.value)} /></label
	>
	{#if p.type !== 'title'}
		<label
			>Type
			<select value={p.type} onchange={(e) => onretype(p, e.currentTarget)}>
				{#each PROP_TYPES.filter((t) => t !== 'title') as t (t)}
					<option value={t}>{TYPE_LABEL[t as PropType]}</option>
				{/each}
			</select></label
		>
	{/if}
	{#if p.type === 'select' || p.type === 'multi_select'}
		<label
			>Choices, separated by commas
			<input
				value={uniqueOptions(p.config.options)
					.map((o) => o.label)
					.join(', ')}
				placeholder="Light, Moderate, Heavy"
				oninput={(e) => (optDraft[p.id] = e.currentTarget.value)}
				onchange={(e) => {
					const text = e.currentTarget.value;
					const input = e.currentTarget;
					optDraft[p.id] = undefined;
					onsetoptions(p, text, input);
				}}
			/></label
		>
		{#if optDraft[p.id] !== undefined}
			<div class="prev" aria-hidden="true">
				{#each previewOpts(p) as o (o.label)}
					<span class="pchip" style="background: var(--{o.color}-bg); color: var(--{o.color}-ink)"
						>{o.label}</span
					>
				{/each}
			</div>
		{/if}
	{/if}
	{@const pIdx = ordered.findIndex((x) => x.id === p.id)}
	<div class="colrow">
		<button type="button" class="btn sm" disabled={pIdx <= 0} onclick={() => onshift(p.id, -1)}>← Move</button
		>
		<button
			type="button"
			class="btn sm"
			disabled={pIdx === -1 || pIdx >= ordered.length - 1}
			onclick={() => onshift(p.id, 1)}>Move →</button
		>
	</div>
	{#if p.type !== 'title'}
		<div class="colrow">
			<button
				type="button"
				class="btn sm"
				onclick={() => {
					const id = p.id;
					const hide = !hidden;
					onclose();
					onsethidden(id, hide);
				}}>{hidden ? 'Show' : 'Hide'}</button
			>
			<button type="button" class="btn sm danger" onclick={() => ondelete(p.id)}>Delete…</button>
		</div>
	{/if}
{/snippet}

{#if narrow}
	<BottomSheet label="{prop.name} column settings" onclose={() => onclose()}>
		<div class="pmenu sheet-inner">
			{#key prop.id}{@render propSettings(prop)}{/key}
		</div>
	</BottomSheet>
{:else}
	<div
		class="pmenu"
		role="group"
		aria-label="{prop.name} column settings"
		bind:this={menuEl}
		use:backCloses={() => onclose(true)}
		use:replaceOnResize
		style:left="{menuPos.left}px"
		style:top="{menuPos.top}px"
		style:max-height="{menuPos.maxHeight}px"
	>
		<!-- own inputs per column: a late answer for one never writes into another's box -->
		{#key prop.id}{@render propSettings(prop)}{/key}
	</div>
{/if}

<style>
	.colrow {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.prev {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.pchip {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
	}
	.pmenu input,
	.pmenu select {
		font: inherit;
		min-height: 30px;
		padding: 0 8px;
		border: 1.5px solid var(--border);
		border-radius: 8px;
		background: var(--card);
		color: var(--ink);
	}
	.pmenu {
		position: fixed;
		z-index: 40;
		width: 240px;
		overflow-y: auto;
		background: var(--card);
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		padding: 10px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		white-space: normal;
		font-weight: 400;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.16);
	}
	.pmenu.sheet-inner {
		position: static;
		z-index: auto;
		width: auto;
		max-height: none;
		overflow: visible;
		background: transparent;
		border: 0;
		border-radius: 0;
		padding: 0 0 8px;
		box-shadow: none;
	}
	.pmenu input,
	.pmenu select {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
	}
	.pmenu label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 12px;
		color: var(--muted);
	}
	/* phone: 48 dp hit areas (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.pmenu input,
		.pmenu select,
		.pmenu .btn {
			min-height: 48px;
		}
	}
</style>
