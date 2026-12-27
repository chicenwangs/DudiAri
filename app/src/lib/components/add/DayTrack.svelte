<!-- The real day: its other blocks, the new one dashed. Tap = start, drag = move, handle = length.
     One timeline for the phone's Time picker and the computer's palette; time inputs are the keyboard path. -->
<script lang="ts">
	import { get } from '$lib/client/api';
	import { calendarBus } from '$lib/client/bus.svelte';
	import { colorsFor } from '$lib/colors';
	import { layoutDay } from '$lib/planner-layout';
	import { addDays, clock, prettyDate, snap15 } from '$lib/time';
	import type { BlockDTO, ItemType } from '$lib/types';
	import type { AddPicks } from '$lib/add-draft';

	let {
		date,
		start,
		end,
		planned,
		length,
		title,
		type,
		tz,
		h12 = false,
		follow = false,
		onpick,
	}: {
		date: string;
		start?: number;
		end?: number;
		/** a block is made (Planner, Both): it has a length */
		planned: boolean;
		/** of a block made by a tap */
		length: number;
		title: string;
		type: ItemType | null;
		tz: string;
		h12?: boolean;
		/** a header with the day and its overlaps, and the view moves with a typed time */
		follow?: boolean;
		onpick: (time: NonNullable<AddPicks['time']>) => void;
	} = $props();

	const HOUR = 56;
	const px = (min: number) => (min * HOUR) / 60;
	const clamp = (min: number) => Math.max(0, Math.min(1440 - 15, min));
	const set = (s: number, len = length) => onpick(planned ? { start: s, end: s + len } : { start: s });

	let blocks = $state<BlockDTO[]>([]);
	let failed = $state(false);
	$effect(() => {
		const d = date;
		void calendarBus.version;
		void get<{ blocks: BlockDTO[] }>(`/api/calendar?from=${d}&to=${addDays(d, 1)}`).then(
			(r) => d === date && ([blocks, failed] = [r.blocks, false]),
			() => d === date && ([blocks, failed] = [[], true]),
		);
	});
	const others = $derived(
		layoutDay(
			blocks.filter((b) => !b.theirs),
			date,
			tz,
		),
	);
	const clash = $derived(
		start !== undefined && planned
			? others.filter((o) => o.top < (end ?? start + length) && o.bottom > start).length
			: 0,
	);

	let scroller: HTMLDivElement;
	let drag: { y: number; start: number; end?: number; size: boolean } | null = null;
	const first = () => px(Math.max(0, (start ?? 9 * 60) - 60));
	function open(node: HTMLDivElement) {
		scroller = node;
		node.scrollTop = first();
	}
	$effect(() => {
		if (!follow || start === undefined || drag) return;
		const at = px(start);
		void date;
		if (at < scroller.scrollTop || at > scroller.scrollTop + scroller.clientHeight - px(30))
			scroller.scrollTop = first();
	});
	function tap(e: MouseEvent) {
		const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
		set(clamp(snap15((y * 60) / HOUR)));
	}
	function down(e: PointerEvent, size: boolean) {
		if (start === undefined) return;
		e.preventDefault();
		drag = { y: e.clientY, start, end, size };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function move(e: PointerEvent) {
		if (!drag) return;
		const by = snap15(((e.clientY - drag.y) * 60) / HOUR);
		const last = drag.end ?? drag.start;
		if (drag.size) return onpick({ start: drag.start, end: Math.max(drag.start + 15, last + by) });
		const s = clamp(drag.start + by);
		set(s, drag.end === undefined ? length : drag.end - drag.start);
	}
	const up = () => (drag = null);
</script>

{#if follow}
	<div class="head">
		<strong>{prettyDate(date)}</strong>
		<span class:warn={clash > 0}>{clash ? `overlaps ${clash} block${clash > 1 ? 's' : ''}` : 'free'}</span>
	</div>
{/if}
{#if failed}<p class="hint">The day's other blocks can't be loaded now.</p>{/if}
<div class="scroll" use:open>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<div class="track" role="group" aria-label="Day timeline" style:height="{px(1440)}px" onclick={tap}>
		{#each { length: 24 }, h (h)}
			<div class="hour" style:top="{px(h * 60)}px"><span>{clock(h * 60, h12)}</span></div>
		{/each}
		{#each others as o (o.b.id)}
			{@const c = colorsFor(o.b.itemType ?? o.b.type)}
			<div
				class="block"
				style:top="{px(o.top)}px"
				style:height="{px(o.bottom - o.top)}px"
				style:left="calc(28% + (72% - 6px) * {o.col / o.cols})"
				style:width="calc((72% - 6px) / {o.cols})"
				style:background={c.bg}
				style:color={c.ink}
			>
				{o.b.label}
			</div>
		{/each}
		{#if start !== undefined}
			{@const c = colorsFor(type)}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
			<div
				class="draft"
				style:top="{px(start)}px"
				style:height="{px(Math.min(end ?? start + 30, 1440) - start)}px"
				style:background={c.bg}
				style:color={c.ink}
				onclick={(e) => e.stopPropagation()}
			>
				<div
					class="move"
					onpointerdown={(e) => down(e, false)}
					onpointermove={move}
					onpointerup={up}
					onpointercancel={up}
				>
					<b>{title || 'New'}</b>
					{clock(start, h12)}{end === undefined ? '' : ` – ${clock(end % 1440, h12)}`}
				</div>
				{#if planned}
					<div
						class="handle"
						aria-hidden="true"
						onpointerdown={(e) => down(e, true)}
						onpointermove={move}
						onpointerup={up}
						onpointercancel={up}
					></div>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.head {
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 8px;
		padding: 8px 12px;
		background: var(--strip-b);
		font-size: 13px;
	}
	.warn {
		color: var(--exam-ink);
		background: var(--exam-bg);
		border-radius: 8px;
		padding: 0 8px;
	}
	.hint {
		margin: 0;
	}
	.scroll {
		flex: 0 0 auto;
		height: var(--track-h, max(220px, 36dvh));
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: none;
		border: 1.5px solid var(--border);
		border-radius: 10px;
	}
	.scroll::-webkit-scrollbar {
		display: none;
	}
	.track {
		position: relative;
		cursor: pointer;
		user-select: none;
	}
	.hour {
		position: absolute;
		left: 0;
		right: 0;
		border-top: 1px solid var(--rule);
		pointer-events: none;
	}
	.hour span {
		display: block;
		width: max-content;
		padding: 0 6px;
		font-size: 12px;
		color: var(--quiet);
	}
	.block,
	.draft {
		position: absolute;
		border-radius: 8px;
		font-size: 12px;
	}
	.block {
		overflow: hidden;
		padding: 2px 8px;
		border: 1px solid var(--border);
		box-sizing: border-box;
		pointer-events: none;
	}
	.draft {
		left: 28%;
		right: 6px;
		border: 2px dashed var(--ink);
		z-index: 1;
	}
	.move {
		position: absolute;
		inset: 0 0 auto;
		height: max(100%, var(--hit, 48px));
		overflow: hidden;
		padding: 2px 8px;
		touch-action: none;
		cursor: grab;
		overflow-wrap: anywhere;
	}
	.handle {
		position: absolute;
		left: 50%;
		top: max(100%, var(--hit, 48px));
		width: 72px;
		height: var(--hit, 48px);
		translate: -50% -4px;
		touch-action: none;
		cursor: ns-resize;
	}
	.handle::before {
		content: '';
		position: absolute;
		left: 12px;
		right: 12px;
		top: 4px;
		height: 16px;
		border-radius: 8px;
		border: 2px solid var(--ink);
		background: var(--card);
	}
</style>
