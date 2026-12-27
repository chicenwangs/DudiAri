<!--
  The small Add popup of a range dragged on a timeline (planner or week) or of a month day (`day`).
  A popover in the top layer, so no card or scroller can cut it off, and always wholly on screen (#663).
  It opens below the dashed block (no `at`) or beside the pointer.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { placePopup, type AddFields, type AddStart } from '$lib/add-draft';
	import { onSignedOut } from '$lib/client/api';
	import { backCloses } from '$lib/client/layers';
	import { prettyDate } from '$lib/time';
	import AddDesk from './add/AddDesk.svelte';
	import { AddForm, deskBox } from './add/form.svelte';

	let {
		date,
		start = 0,
		end = 0,
		day = false,
		at,
		onfields,
		ondone,
		oncancel,
	}: {
		date: string;
		start?: number;
		end?: number;
		day?: boolean;
		/** where the pointer let go; none = the popup hangs under its parent (the dashed block) */
		at?: { x: number; y: number };
		/** the fields as they are now, for the page's own dashed block */
		onfields?: (add: AddFields) => void;
		ondone: () => void;
		oncancel: () => void;
	} = $props();

	/** closed before its add was answered: it must not close the box opened since */
	let gone = false;
	let desk: AddDesk | undefined = $state();
	const form = new AddForm(
		deskBox(
			(): AddStart => (day ? { kind: 'month', date } : { kind: 'range', date, start, end }),
			(_, more) => gone || more || ondone(),
		),
	);
	form.restore();
	$effect(() => {
		onfields?.(form.draft.add);
	});

	const d = $derived(form.draft);
	const when = $derived(
		d.add.start === undefined
			? d.shows.time.toLowerCase()
			: d.add.on === 'calendar'
				? `${d.shows.time} · calendar item`
				: d.shows.time,
	);

	// a session that ends must not take what is typed here off the screen
	onMount(() => {
		const keep = () => form.busy || !form.text.trim();
		onSignedOut.add(keep);
		return () => void onSignedOut.delete(keep);
	});

	// a blur with an empty box closes it (#624); not one into its own chips and pickers
	let timer: ReturnType<typeof setTimeout>;
	function out(e: FocusEvent) {
		const box = e.currentTarget as HTMLElement;
		const left = e.target as Node;
		if (box.contains(e.relatedTarget as Node)) return;
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (box.contains(document.activeElement)) return;
			// the focused control was taken away (Clear, Done): that is not leaving
			if (!left.isConnected) return box.focus();
			if (!form.text.trim() && !form.busy) oncancel();
		}, 250);
	}
	onDestroy(() => {
		gone = true;
		clearTimeout(timer);
		dispatchEvent(new Event('lt:queue')); // a refused add may have waited for this box
	});

	/** the spot is taken once, so the popup keeps its place; it moves only to stay on screen */
	function place(node: HTMLElement) {
		node.showPopover();
		node.querySelector('input')?.focus();
		const r = (node.parentElement ?? node).getBoundingClientRect();
		const spot = at
			? { left: at.x + 12, right: at.x - 12, top: at.y - 12, bottom: at.y + 12 }
			: { left: r.left, right: r.right, top: r.top - 4, bottom: r.bottom + 4 };
		const size = () => ({ w: node.offsetWidth, h: node.offsetHeight });
		const view = () => ({ w: innerWidth, h: innerHeight });
		const home = placePopup(spot, size(), view());
		const stay = () => {
			const { w, h } = size();
			node.style.left = `${Math.max(12, Math.min(home.left, innerWidth - 12 - w))}px`;
			node.style.top = `${Math.max(12, Math.min(home.top, innerHeight - 12 - h))}px`;
		};
		stay();
		const seen = new ResizeObserver(stay);
		seen.observe(node);
		addEventListener('resize', stay);
		return {
			destroy() {
				seen.disconnect();
				removeEventListener('resize', stay);
			},
		};
	}
</script>

<div
	class="slotpop card"
	popover="manual"
	role="dialog"
	tabindex="-1"
	aria-label="New entry"
	use:place
	use:backCloses={oncancel}
	onfocusout={out}
	onkeydown={(e) => e.key === 'Escape' && desk?.escape()}
	onpointerdown={(e) => e.stopPropagation()}
>
	<div class="head">{prettyDate(d.add.date).split(' ').slice(0, 3).join(' ')} · {when}</div>
	<div class="lt-slotcmd">
		<AddDesk bind:this={desk} {form} {oncancel} slotted={day ? 'day' : true} />
	</div>
</div>

<style>
	.slotpop {
		position: fixed;
		inset: auto;
		margin: 0;
		box-sizing: border-box;
		width: min(460px, calc(100vw - 24px));
		max-height: calc(100vh - 24px);
		overflow-y: auto;
		padding: 10px;
		background: var(--raised);
		color: var(--ink);
		border: 1.5px solid var(--card-edge);
		border-radius: 12px;
		box-shadow: -6px 6px 0 var(--accent);
		font-size: 14px;
		text-align: left;
		/* it sits inside the planner's grid */
		cursor: auto;
		user-select: text;
		touch-action: auto;
	}
	.head {
		font-size: 12px;
		font-weight: 600;
		color: var(--quiet);
		margin-bottom: 8px;
	}
</style>
