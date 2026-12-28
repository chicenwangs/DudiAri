<!--
  The quick-add command line, shared by the N palette, the planner drag box and the week drag box.
  Grey ghost text = format guide / completion. `/` opens the option menu at the cursor.
  Enter (no menu) -> onenter. Esc (no menu) -> onescape. onkey runs first for extra keys (return true = handled).
-->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import TitleMarks from './add/TitleMarks.svelte';
	import {
		activeOptionToken,
		ghostHint,
		optionsFor,
		parseQuickAdd,
		type QAContext,
		type QAOption,
	} from '$lib/quickadd';
	import { colorsFor } from '$lib/colors';

	let {
		value = $bindable(''),
		ctx,
		slotted = false,
		size = 'lg',
		label = 'Quick add',
		placeholder = '',
		autofocus = false,
		describedby,
		onenter,
		onescape,
		onkey,
		oninput,
		onblur,
		tabs = false,
		quiet = false,
		marks = [],
	}: {
		value?: string;
		ctx: QAContext;
		slotted?: boolean | 'day';
		size?: 'lg' | 'sm';
		label?: string;
		placeholder?: string;
		autofocus?: boolean;
		describedby?: string;
		onenter: () => void;
		onescape: () => void;
		onkey?: (e: KeyboardEvent) => boolean;
		oninput?: () => void;
		onblur?: () => void;
		/** Tab moves on to the next control (a form), not swallowed */
		tabs?: boolean;
		/** no grey format hint: the fields below say it */
		quiet?: boolean;
		/** words to mark behind the text; kept = stays text */
		marks?: { from: number; to: number; kept: boolean }[];
	} = $props();

	let input: HTMLInputElement | undefined = $state();
	let menuIdx = $state(0);
	let menuHidden = $state(false);
	let menuLeft = $state(0);
	let menuUp = $state(false);
	let menuY = $state(0);
	let menuMax = $state(400);
	let ghostEl: HTMLDivElement | undefined = $state();
	const uid = `qm-${Math.random().toString(36).slice(2, 8)}`;

	const parsed = $derived(parseQuickAdd(value, ctx));
	const optTok = $derived(activeOptionToken(value));
	const options = $derived(optTok ? optionsFor(optTok, ctx) : []);
	const ghost = $derived(quiet || (placeholder && !value) ? '' : ghostHint(value, parsed, slotted, ctx));
	const menuOpen = $derived(!menuHidden && options.length > 0);
	const before = $derived(optTok ? parseQuickAdd(value.slice(0, value.length - optTok.length), ctx) : parsed);

	export function focus() {
		input?.focus();
	}

	$effect(() => {
		if (autofocus) input?.focus();
	});

	function picked(o: QAOption): boolean {
		if (o.group === 'Type') return before.typeSet && before.type === o.type;
		return before.targetSet && before.target === o.target;
	}

	function placeMenu() {
		if (!input || !optTok) return;
		const cs = getComputedStyle(input);
		const c = document.createElement('canvas').getContext('2d');
		if (!c) return;
		c.font = cs.font;
		const w = c.measureText(value.slice(0, value.length - optTok.length)).width;
		const left = parseFloat(cs.paddingLeft) + w - input.scrollLeft;
		// phone keyboard: open upward when the room below (visual viewport) is short and there is more above
		const r = input.getBoundingClientRect();
		const below = (window.visualViewport?.height ?? innerHeight) - r.bottom;
		menuUp = below < 320 && r.top > below;
		// fixed coords in the top layer: no sheet, scroller or overflow can clip it (#92)
		menuLeft = r.left + Math.max(0, Math.min(left, input.clientWidth - 250));
		menuY = menuUp ? innerHeight - r.top + 2 : r.bottom + 2;
		menuMax = Math.max(120, (menuUp ? r.top : below) - 8);
	}
	/** show the menu in the browser top layer; old browsers without popover keep it fixed in place */
	function topLayer(node: HTMLElement) {
		node.showPopover?.();
	}
	$effect(() => {
		if (!menuOpen) return;
		const again = () => placeMenu();
		addEventListener('scroll', again, true);
		addEventListener('resize', again);
		visualViewport?.addEventListener('resize', again);
		return () => {
			removeEventListener('scroll', again, true);
			removeEventListener('resize', again);
			visualViewport?.removeEventListener('resize', again);
		};
	});
	/** ghost layer follows the input when long text scrolls it sideways (else the hint drifts over the text) */
	const syncGhost = () => ghostEl && input && (ghostEl.scrollLeft = input.scrollLeft);
	$effect(() => {
		void optTok;
		void value;
		placeMenu();
	});
	$effect(() => {
		if (menuIdx >= options.length) menuIdx = 0;
	});

	function pick(i: number) {
		const o = options[i];
		if (!o || !optTok) return;
		value = value.slice(0, value.length - optTok.length) + o.token + ' ';
		menuIdx = 0;
		oninput?.();
		input?.focus();
	}

	function onKey(e: KeyboardEvent) {
		if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) return;
		e.stopPropagation(); // planner/week keys never see typing
		if (menuOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
			e.preventDefault();
			menuIdx = (menuIdx + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
			return;
		}
		if (menuOpen && (e.key === 'Enter' || e.key === 'Tab')) {
			e.preventDefault();
			pick(menuIdx);
			return;
		}
		if (e.key === 'Escape' && menuOpen) {
			e.preventDefault();
			menuHidden = true;
			return;
		}
		if (onkey?.(e)) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			onescape();
		} else if (e.key === 'Enter') {
			e.preventDefault();
			onenter();
		} else if (e.key === 'Tab' && !tabs) {
			e.preventDefault();
		}
	}
</script>

<div class="iw {size}">
	<div class="ghost" aria-hidden="true" bind:this={ghostEl}>
		{#if placeholder && !value}{placeholder}{:else}<span class="typed"><TitleMarks {value} {marks} /></span
			>{ghost}{/if}
	</div>
	<input
		bind:this={input}
		bind:value
		class="in"
		autocomplete="off"
		spellcheck="false"
		role="combobox"
		aria-label={label}
		aria-autocomplete="list"
		aria-controls={uid}
		aria-expanded={menuOpen}
		aria-describedby={describedby}
		oninput={() => {
			menuHidden = false;
			oninput?.();
			requestAnimationFrame(syncGhost);
		}}
		onselect={syncGhost}
		onkeyup={syncGhost}
		onkeydown={onKey}
		onscroll={() => (placeMenu(), syncGhost())}
		onblur={() => {
			if (tabs) menuHidden = true; // in a form the menu must not stay over the next control
			onblur?.();
		}}
		onpointerdown={(e) => e.stopPropagation()}
	/>
	{#if menuOpen}
		<div
			class="menu"
			class:up={menuUp}
			id={uid}
			role="listbox"
			popover="manual"
			use:topLayer
			use:backCloses={() => (menuHidden = true)}
			style:left="{menuLeft}px"
			style:top={menuUp ? null : `${menuY}px`}
			style:bottom={menuUp ? `${menuY}px` : null}
			style:max-height="{menuMax}px"
		>
			{#each options as o, i (o.token)}
				{#if i === 0 || options[i - 1]?.group !== o.group}<div class="mg">{o.group}</div>{/if}
				<div
					class="mi"
					class:on={i === menuIdx}
					role="option"
					tabindex="-1"
					aria-selected={i === menuIdx}
					onmousedown={(e) => {
						e.preventDefault();
						pick(i);
					}}
					onpointerdown={(e) => e.stopPropagation()}
					onmouseenter={() => (menuIdx = i)}
				>
					{#if o.type}
						{@const c = colorsFor(o.type)}
						<span class="sw" style:background={c.bg} style:border-color={c.ink}></span>
					{:else}
						<span class="sw ic" aria-hidden="true"
							>{o.target === 'planner' ? '◷' : o.target === 'both' ? '⧉' : '▦'}</span
						>
					{/if}
					<span class="tok">{o.token}</span>
					{#if picked(o)}<span class="tick" aria-label="selected">✓</span>{/if}
					<span class="hint">{o.hint}</span>
				</div>
			{/each}
			<div class="mfoot">
				{#if slotted === 'day'}
					Add a time and <code>/both</code> to block it too: <code>3pm to 5pm</code> <code>/both</code>
				{:else if slotted}
					Type a day or time to change the dragged one: <code>fri</code> <code>3pm to 5pm</code>
				{:else}
					Days and times need no slash: <code>fri</code> <code>next mon</code> <code>10 nov</code>
					<code>6pm to 10pm</code>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.iw {
		position: relative;
	}
	.ghost,
	.in {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		letter-spacing: 0;
		white-space: pre;
	}
	.lg .ghost,
	.lg .in {
		font-size: 15px;
		padding: max(6px, calc(26px - 0.7em)) 16px;
		min-height: 52px;
		line-height: 1.4;
	}
	.sm .ghost,
	.sm .in {
		font-size: 13px;
		padding: 0 8px;
		height: 30px;
		line-height: 30px;
	}
	.ghost {
		position: absolute;
		inset: 0;
		color: var(--quiet);
		opacity: 0.75;
		pointer-events: none;
		overflow: hidden;
	}
	.typed {
		color: transparent;
	}
	.in {
		position: relative;
		width: 100%;
		box-sizing: border-box;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--ink);
	}
	.sm {
		background: var(--field);
		border: 1px solid var(--input);
		border-radius: 7px;
	}
	.sm:focus-within {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.lg:focus-within {
		box-shadow: inset 0 -2px 0 var(--ink);
	}
	.menu {
		position: fixed;
		inset: auto;
		margin: 0;
		overflow-y: auto;
		scrollbar-width: none;
		width: 250px;
		background: var(--raised);
		border-radius: 10px;
		padding: 4px;
		z-index: 20;
		font-size: 13px;
		color: var(--ink);
		cursor: default;
		border: 1.5px solid var(--card-edge);
		box-shadow: var(--shadow-card);
	}
	.mg {
		font-size: max(var(--fs-min), 11px);
		color: var(--quiet);
		padding: 4px 8px 2px;
	}
	.mi {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 8px;
		border-radius: 6px;
		cursor: pointer;
	}
	.mi.on {
		background: var(--rule);
		outline: 1px solid var(--border);
	}
	.sw {
		width: 12px;
		height: 12px;
		border-radius: 3px;
		border: 1px solid;
		flex: none;
	}
	.sw.ic {
		border: 0;
		font-size: 12px;
		line-height: 12px;
		text-align: center;
		color: var(--quiet);
	}
	.tok,
	code {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	}
	.tick {
		font-size: 12px;
	}
	.hint {
		margin-left: auto;
		font-size: max(var(--fs-min), 11px);
		color: var(--quiet);
	}
	.mfoot {
		font-size: max(var(--fs-min), 11px);
		color: var(--quiet);
		padding: 6px 8px 4px;
		margin-top: 4px;
		border-top: 1px solid var(--rule);
		line-height: 1.7;
	}
	code {
		font-size: max(var(--fs-min), 11px);
		background: var(--rule);
		border-radius: 4px;
		padding: 0 4px;
	}

	.menu {
		animation: lt-pop 160ms var(--ease) both;
		transform-origin: top left;
	}
	.menu.up {
		transform-origin: bottom left;
	}
	.menu::-webkit-scrollbar {
		display: none;
	}
	/* 48 dp to tap on phone (#229) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.mi {
			min-height: 48px;
		}
	}
</style>
