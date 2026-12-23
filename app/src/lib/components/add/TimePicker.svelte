<!-- The real day: its other blocks, the new one dashed. Tap = start, chips = length, drag to fine-tune.
     The two time inputs have the same power (keyboard, screen reader). -->
<script lang="ts">
	import { endDay, withEndDay, withEndTime, type AddPicks } from '$lib/add-draft';
	import { get } from '$lib/client/api';
	import { colorsFor } from '$lib/colors';
	import { addDays, clipToDay, clock, hhmm, minutesOf, prettyDate, snap15 } from '$lib/time';
	import type { BlockDTO, ItemType } from '$lib/types';

	let {
		date,
		start,
		end,
		planned,
		title,
		type,
		blockMin,
		tz,
		h12 = false,
		errors = [],
		onpick,
	}: {
		date: string;
		start?: number;
		end?: number;
		/** a block is made (Planner, Both): it has a length */
		planned: boolean;
		title: string;
		type: ItemType | null;
		blockMin: number;
		tz: string;
		h12?: boolean;
		errors?: string[];
		onpick: (time: NonNullable<AddPicks['time']>) => void;
	} = $props();

	const HOUR = 56;
	const px = (min: number) => (min * HOUR) / 60;
	const LENGTHS: [number, string][] = [
		[30, '30 min'],
		[60, '1 h'],
		[90, '1 h 30'],
		[120, '2 h'],
	];
	const clamp = (min: number) => Math.max(0, Math.min(1440 - 15, min));
	/** chosen before there is a start */
	let chosen = $state<number | null>(null);
	const length = $derived(start !== undefined && end !== undefined ? end - start : (chosen ?? blockMin));
	const set = (s: number, len = length) => onpick(planned ? { start: s, end: s + len } : { start: s });

	let blocks = $state<BlockDTO[]>([]);
	let failed = $state(false);
	$effect(() => {
		const d = date;
		void get<{ blocks: BlockDTO[] }>(`/api/calendar?from=${d}&to=${addDays(d, 1)}`).then(
			(r) => ([blocks, failed] = [r.blocks, false]),
			() => ([blocks, failed] = [[], true]),
		);
	});
	const others = $derived(
		blocks.flatMap((b) => {
			const at = !b.theirs && clipToDay(b.startAt, b.endAt, date, tz);
			return at ? [{ b, ...at }] : [];
		}),
	);

	function open(node: HTMLElement) {
		node.scrollTop = px(Math.max(0, (start ?? 9 * 60) - 60));
	}
	function tap(e: MouseEvent) {
		const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
		set(clamp(snap15((y * 60) / HOUR)));
	}

	let drag: { y: number; start: number; end?: number; size: boolean } | null = null;
	function down(e: PointerEvent, size: boolean) {
		if (start === undefined) return;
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
	const value = (min: number | undefined) => (min === undefined ? '' : hhmm(min % 1440));
</script>

<div class="top">
	<strong>{prettyDate(date)}</strong>
	<button class="opt" type="button" onclick={() => onpick('allDay')}>All day</button>
</div>
<div class="opts">
	<label class="lab"
		>Start<input
			class="fld"
			type="time"
			step="900"
			value={value(start)}
			onchange={(e) => e.currentTarget.value && set(minutesOf(e.currentTarget.value))}
		/></label
	>
	{#if planned}
		<label class="lab"
			>End<input
				class="fld"
				type="time"
				step="900"
				value={value(end)}
				onchange={(e) => {
					if (!e.currentTarget.value) return;
					const time = minutesOf(e.currentTarget.value);
					onpick({ start: start ?? clamp(time - length), end: withEndTime(end, time) });
				}}
			/></label
		>
		{#if start !== undefined && end !== undefined && end >= 1440}
			<label class="lab"
				>Ends on<input
					class="fld"
					type="date"
					min={date}
					value={endDay(date, end)}
					onchange={(e) =>
						e.currentTarget.value && onpick({ start, end: withEndDay(date, end, e.currentTarget.value) })}
				/></label
			>
		{/if}
	{/if}
</div>
{#each errors as err (err)}<p class="alert" role="alert">{err}</p>{/each}
{#if planned}
	<div class="opts">
		{#each LENGTHS as [len, name] (len)}
			<button
				class="opt"
				type="button"
				aria-pressed={length === len}
				onclick={() => {
					chosen = len;
					if (start !== undefined) set(start, len);
				}}>{name}</button
			>
		{/each}
	</div>
{/if}
{#if failed}<p class="hint">The day's other blocks can't be loaded now.</p>{/if}
<div class="scroll" use:open>
	<!-- the time inputs above are the keyboard path -->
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
	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}
	.scroll {
		flex: 0 0 auto;
		height: max(220px, 36dvh);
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
		left: 28%;
		right: 6px;
		border-radius: 8px;
		font-size: 12px;
	}
	.block {
		overflow: hidden;
		padding: 2px 8px;
		border: 1px solid var(--border);
		pointer-events: none;
	}
	.draft {
		border: 2px dashed var(--ink);
		z-index: 1;
	}
	.move {
		position: absolute;
		inset: 0 0 auto;
		height: max(100%, 48px);
		overflow: hidden;
		padding: 2px 8px;
		touch-action: none;
		cursor: grab;
		overflow-wrap: anywhere;
	}
	.handle {
		position: absolute;
		left: 50%;
		top: max(100%, 48px);
		width: 72px;
		height: 48px;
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
