<!-- Checklist rows for KeepNote: nesting (up to 4 levels), drag/tap reorder & indent, keyboard navigation. -->
<script lang="ts">
	import { tick } from 'svelte';
	import { uid } from '$lib/client/uid';
	import { showToast } from '$lib/client/toast.svelte';
	import {
		depthOfRow,
		hasChildRows,
		indentRows,
		isRowHidden,
		moveRows,
		subtreeRange,
		type ChecklistRow,
	} from './keepNoteHelpers';

	let {
		items = $bindable(),
		phone,
		onchange,
		onremoved,
		onmovemenu,
		toomany,
	}: {
		items: ChecklistRow[];
		phone: boolean;
		onchange: () => void;
		onremoved: (removed: ChecklistRow[], above: string | undefined, at: number) => void;
		onmovemenu: (id: string) => void;
		toomany: (count: number) => boolean;
	} = $props();

	let listEl: HTMLUListElement | undefined = $state();
	let addBtnEl: HTMLButtonElement | undefined = $state();
	// ---------- drag a row by its handle (mouse + touch, Keep-style) ----------
	// up/down = reorder among its siblings, sideways ≥ 40 px = indent / outdent. Keys: Alt+↑/↓, Tab/Shift+Tab.
	let drag = $state<{ id: string; x0: number; y0: number } | null>(null);
	let dragged = false; // a real drag must not also count as a tap on the grip

	const depthOf = (i: number) => depthOfRow(items, i);
	const hiddenBy = (i: number) => isRowHidden(items, i);
	const hasKids = (id: string) => hasChildRows(items, id);
	const subtree = (i: number) => subtreeRange(items, i);

	async function addItem(after = items.length - 1) {
		if (toomany(items.length + 1)) return;
		const parentId = after >= 0 ? (items[after]?.parentId ?? null) : null;
		const at = after >= 0 ? subtree(after)[1] : items.length;
		items.splice(at, 0, { id: uid(), text: '', checked: false, parentId }); // unique: a queued note reopens with its rows
		onchange();
		await tick();
		(document.getElementById(`ci-${at}`) as HTMLInputElement | null)?.focus();
	}
	function indent(i: number, dir: 1 | -1) {
		const res = indentRows(items, i, dir);
		if (res === 'max-depth')
			return (showToast('Checklists nest 4 levels deep at most.', { kind: 'error' }), true);
		if (res === 'noop') return false;
		onchange();
		return true; // false = nothing to indent: Tab moves focus on instead of trapping it (#281)
	}
	function moveItem(i: number, dir: -1 | 1) {
		if (moveRows(items, i, dir)) onchange();
	}
	async function moveFocus(i: number, dir: -1 | 1) {
		const id = items[i]?.id;
		moveItem(i, dir);
		await tick();
		const at = items.findIndex((x) => x.id === id);
		(document.getElementById(`ci-${at}`) as HTMLInputElement | null)?.focus();
	}
	function gripTap(id: string) {
		if (dragged) dragged = false;
		else if (phone) onmovemenu(id);
	}
	function grab(e: PointerEvent, i: number) {
		const id = items[i]?.id;
		if (!id) return;
		dragged = false;
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		drag = { id, x0: e.clientX, y0: e.clientY };
	}
	function dragMove(e: PointerEvent) {
		if (!drag) return;
		if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 8) dragged = true;
		const i = items.findIndex((x) => x.id === drag?.id);
		const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
		const over = el?.closest<HTMLElement>('li[data-i]');
		const j = over ? Number(over.dataset.i) : i;
		if (i < 0 || j === i) return;
		moveItem(i, j < i ? -1 : 1);
		drag.y0 = e.clientY; // a swap resets the vertical part, so a sideways flick after it still indents
	}
	function drop(e: PointerEvent) {
		if (!drag) return;
		const i = items.findIndex((x) => x.id === drag?.id);
		const dx = e.clientX - drag.x0;
		if (i >= 0 && Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(e.clientY - drag.y0))
			indent(i, dx > 0 ? 1 : -1);
		drag = null;
	}
	function removeItem(i: number) {
		const [a, b] = subtree(i);
		const above = items[a - 1]?.id;
		// the caret moves before the row goes: end of the row above, else start of the one below
		const fields = [...(listEl?.querySelectorAll<HTMLInputElement>('input.it') ?? [])];
		const row = (el: HTMLElement) => Number(el.closest('li')?.dataset.i);
		const prev = fields.findLast((el) => row(el) < a);
		const field = prev ?? fields.find((el) => row(el) >= b);
		// phone: only from the keyboard itself, a tap on × must not raise it
		if (field && (!phone || document.activeElement?.matches('.items input.it'))) {
			const caret = prev ? prev.value.length : 0;
			field.focus();
			field.setSelectionRange(caret, caret);
		}
		if (!field) addBtnEl?.focus();
		const removed = items.splice(a, b - a);
		onchange();
		onremoved(removed, above, a);
	}
</script>

<ul class="items" bind:this={listEl} class:nested={items.some((x) => hasKids(x.id))} aria-label="Checklist">
	{#each items as it, i (it.id)}
		{#if !hiddenBy(i)}
			<li
				data-i={i}
				style:padding-left="{(depthOf(i) - 1) * 22}px"
				class:done={it.checked}
				class:dragging={drag?.id === it.id}
			>
				<button
					class="grip"
					type="button"
					aria-label="Move or indent {it.text || 'item'}"
					tabindex={phone ? 0 : -1}
					aria-hidden={phone ? undefined : 'true'}
					title="Drag to move · sideways to indent"
					onclick={() => gripTap(it.id)}
					onpointerdown={(e) => grab(e, i)}
					onpointermove={dragMove}
					onpointerup={drop}
					onpointercancel={() => (drag = null)}>⋮⋮</button
				>
				{#if hasKids(it.id)}
					<button
						class="mini"
						type="button"
						aria-label="{it.open === false ? 'Expand' : 'Collapse'} {it.text}"
						aria-expanded={it.open !== false}
						onclick={() => (it.open = it.open === false)}>{it.open === false ? '▸' : '▾'}</button
					>
				{:else}<span class="sp"></span>{/if}
				<label class="tick"
					><input
						type="checkbox"
						data-undo
						bind:checked={it.checked}
						{onchange}
						aria-label="Done: {it.text || 'item'}"
					/></label
				>
				<input
					id="ci-{i}"
					class="it"
					autocomplete="off"
					bind:value={it.text}
					oninput={onchange}
					maxlength="1000"
					placeholder="List item"
					onkeydown={(e) => {
						if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
							e.preventDefault();
							void moveFocus(i, e.key === 'ArrowUp' ? -1 : 1);
						} else if (e.key === 'Enter') {
							e.preventDefault();
							addItem(i);
						} else if (e.key === 'Tab') {
							if (indent(i, e.shiftKey ? -1 : 1)) e.preventDefault();
						} else if (e.key === 'Backspace' && !it.text && items.length > 1) {
							e.preventDefault();
							removeItem(i);
						}
					}}
				/>
				<span class="ops">
					<button
						class="mini mv"
						type="button"
						aria-label="Move {it.text} up (Alt+↑)"
						onclick={() => moveItem(i, -1)}>↑</button
					>
					<button
						class="mini mv"
						type="button"
						aria-label="Move {it.text} down (Alt+↓)"
						onclick={() => moveItem(i, 1)}>↓</button
					>
					<button class="mini mv ind" type="button" aria-label="Indent {it.text}" onclick={() => indent(i, 1)}
						>→</button
					>
					<button
						class="mini mv ind"
						type="button"
						aria-label="Outdent {it.text}"
						onclick={() => indent(i, -1)}>←</button
					>
					<button class="mini" type="button" aria-label="Delete {it.text}" onclick={() => removeItem(i)}
						>×</button
					>
				</span>
			</li>
		{/if}
	{/each}
</ul>
<button class="btn sm ghost" bind:this={addBtnEl} type="button" onclick={() => addItem()}>+ List item</button>

<style>
	.it {
		font: inherit;
		border: 0;
		background: transparent;
		color: inherit;
		outline-offset: 2px;
	}
	.items {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.items li {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.items li.done .it {
		text-decoration: line-through;
		opacity: 0.7;
	}
	.it {
		flex: 1;
		min-width: 0;
		font-size: 14px;
	}
	.sp {
		flex: none;
		width: 24px;
	}
	.ops {
		display: flex;
		gap: 2px;
		opacity: 0;
		pointer-events: none;
	}
	li:hover .ops,
	li:focus-within .ops {
		opacity: 1;
		pointer-events: auto;
	}
	.grip {
		border: 0;
		background: none;
		color: inherit;
		padding: 0;
		font-family: inherit;
		flex: none;
		width: 24px;
		min-height: 28px;
		display: grid;
		place-items: center;
		font-size: 12px;
		letter-spacing: -3px;
		opacity: 0.35;
		cursor: grab;
		touch-action: none; /* the finger drags the row, not the page */
		user-select: none;
	}
	li:hover .grip,
	li.dragging .grip {
		opacity: 0.8;
	}
	li.dragging {
		background: color-mix(in srgb, currentColor 8%, transparent);
		border-radius: 6px;
	}
	/* touch: rows are just text (Keep-style); drag the handle to move/indent, × on the row being edited (#616 #617) */
	@media (hover: none) {
		.sp {
			display: none;
		}
		.items.nested .sp {
			display: inline-block;
			width: 48px;
		}
		.ops {
			display: none;
		}
		.ops .mv {
			display: none;
		}
		li:focus-within .ops {
			display: flex;
			opacity: 1;
			pointer-events: auto;
		}
		.grip {
			opacity: 0.6;
			width: 48px;
			min-height: 48px;
		}
		.tick {
			display: grid;
			place-items: center;
			min-width: 48px;
		}
		.it {
			font-size: 16px;
		}
	}
	/* desktop: a big writing area (owner 2026-11-16: was small in the middle) */
	@media (min-width: 700px) and (not (pointer: coarse)), (min-width: 700px) and (min-height: 501px) {
		.it {
			font-size: 16px;
		}
	}
	.mini {
		min-width: 24px;
		min-height: 24px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		font: inherit;
		font-size: 12px;
	}
</style>
