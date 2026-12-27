<!-- Phone Week (FEATURES §10): agenda, one section per day. Tap a day = that day's Today; tap an item = its page.
     #96: swipe a row right = done, left = delete; hold + drag it onto another day = move; ⋯ = the same by tap. -->
<script lang="ts">
	import { showMore } from '$lib/client/showMore';
	import { shown } from '$lib/client/itemtypes.svelte';
	import { entryColors, theirClasses } from '$lib/client/partner';
	import PartnerBadge from './PartnerBadge.svelte';
	import { page } from '$app/state';
	import { shortDay } from '$lib/item-sheet';
	import { addDays, clipBoundsMs, clipToDay, dayBoundsMs, hhmm, prettyTime } from '$lib/time';
	import type { BlockDTO, CalendarPayload, ItemDTO } from '$lib/types';
	import ActionSheet from './ActionSheet.svelte';
	import { openAdd } from '$lib/client/mobile.svelte';
	import MoveSheet from './MoveSheet.svelte';
	import { openItem } from '$lib/client/peek.svelte';
	import { invalidateAll } from '$lib/client/refresh';
	import { deleteRow, moveRow, toggleDone } from '$lib/client/rowOps';
	import { rowGestures } from '$lib/client/rowGestures';

	let {
		from,
		to,
		today,
		tz,
		cal,
	}: { from: string; to: string; today: string; tz: string; cal: CalendarPayload } = $props();

	const ROW_CAP = 20;
	let expandedDays = $state<Record<string, boolean>>({});
	// another week closes every opened day; a derived, so a refresh of the same week keeps them
	const week = $derived(from);
	$effect(() => {
		void week;
		expandedDays = {};
	});
	type Row = { key: string; time: string; label: string; href: string | null; x: ItemDTO | BlockDTO };
	const days = $derived.by(() => {
		const dates: string[] = [];
		const bounds: Array<{ ds: number; de: number }> = [];
		const buckets: Record<string, Row[]> = {};
		for (let d = from; d < to; d = addDays(d, 1)) {
			dates.push(d);
			bounds.push(dayBoundsMs(d, tz));
			buckets[d] = [];
		}
		const lastDay = dates[dates.length - 1] ?? from;
		for (const i of shown(cal.items)) {
			if (!i.date) continue;
			const start = i.date < from ? from : i.date;
			const end = (i.endDate ?? i.date) > lastDay ? lastDay : (i.endDate ?? i.date);
			const href = i.editable && !i.theirs ? `/item/${i.id}` : null;
			for (let d = start; d <= end; d = addDays(d, 1)) {
				buckets[d]?.push({ key: i.id, time: i.date === d ? (i.time ?? '') : '', label: i.title, href, x: i });
			}
		}
		for (const b of shown(cal.blocks)) {
			const s = Date.parse(b.startAt);
			const e = Date.parse(b.endAt);
			const href = b.itemId && !b.theirs ? `/item/${b.itemId}` : null;
			for (let idx = 0; idx < bounds.length; idx++) {
				const bd = bounds[idx];
				const dayKey = dates[idx];
				if (!bd || !dayKey) continue;
				// a block over midnight shows on both days
				const c = clipBoundsMs(s, e, bd.ds, bd.de) && clipToDay(b.startAt, b.endAt, dayKey, tz);
				if (c) buckets[dayKey]?.push({ key: b.id, time: hhmm(c.top), label: b.label, href, x: b });
			}
		}
		return dates.map((d) => {
			const rows = buckets[d] ?? [];
			rows.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
			return { date: d, rows };
		});
	});
	const open = (href: string, x: Row['x']) =>
		openItem(href.slice('/item/'.length), 'startAt' in x ? x.id : null);
	const mine = (r: Row) => r.x.editable && !r.x.theirs && !r.x.busy;
	const refresh = () => invalidateAll();
	const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
	let over = $state<string | null>(null); // the day a carried row would land on
	let acting = $state<{ r: Row; date: string } | null>(null);
	// under the finger, looking through the lifted row itself
	const dayAt = (x: number, y: number) =>
		(
			document
				.elementsFromPoint(x, y)
				.find((e) => !e.closest('.lt-lifted') && e.closest('section[data-date]'))
				?.closest('section[data-date]') as HTMLElement | undefined
		)?.dataset.date ?? null;
	function gestures(r: Row, date: string) {
		if (!mine(r)) return {};
		return {
			done: () => toggleDone(r.x, refresh),
			remove: () => deleteRow(r.x, refresh),
			drag: (_dy: number, x: number, y: number) => (over = dayAt(x, y)),
			drop: (_dy: number, x: number, y: number) => {
				const to = dayAt(x, y);
				over = null;
				if (to && to !== date) return moveRow(r.x, { days: daysBetween(date, to) }, refresh);
			},
		};
	}
	let moving = $state<Row['x'] | null>(null);
	// closures over a plain value: ActionSheet closes (acting = null) before run() fires (#324)
	const actionsFor = (a: { r: Row; date: string }) => [
		{ label: a.r.x.status === 'done' ? 'Not done' : 'Done', run: () => toggleDone(a.r.x, refresh) },
		{ label: 'Move…', run: () => (moving = a.r.x) },
		{ label: 'Delete', danger: true, run: () => deleteRow(a.r.x, refresh) },
	];
</script>

<div class="pweek">
	{#each days as d (d.date)}
		{@const visRows = expandedDays[d.date] ? d.rows : d.rows.slice(0, ROW_CAP)}
		{@const moreRows = d.rows.length - visRows.length}
		<section
			class="day card"
			class:today={d.date === today}
			class:over={over === d.date}
			data-date={d.date}
			aria-current={d.date === today ? 'date' : undefined}
		>
			<a class="hd" href="/today?d={d.date}"
				>{shortDay(d.date)}{#if d.date === today}<span class="now">Today</span>{/if}</a
			>
			{#each visRows as r (r.key)}
				{@const c = entryColors(r.x)}
				<div class="rw" use:rowGestures={gestures(r, d.date)}>
					<!-- #222: a div, not <a href>: Android WebView's link preview on a long press would take the hold -->
					{#snippet inner()}
						<span class="tm">{r.time ? prettyTime(r.time, page.data.user?.region === 'us') : 'all day'}</span>
						<span class="lb">{r.x.busy ? 'Busy' : r.label}</span>
						{#if r.x.theirs && r.x.owner}<PartnerBadge owner={r.x.owner} />{/if}
					{/snippet}
					{#if r.href}
						{@const href = r.href}
						<div
							role="link"
							tabindex="0"
							onclick={() => open(href, r.x)}
							onkeydown={(e) => e.key === 'Enter' && open(href, r.x)}
							class={['row', 'lt-row', ...theirClasses(r.x)]}
							style:--bg={c.bg}
							style:--fg={c.ink}
						>
							{@render inner()}
						</div>
					{:else}
						<div class={['row', 'lt-row', ...theirClasses(r.x)]} style:--bg={c.bg} style:--fg={c.ink}>
							{@render inner()}
						</div>
					{/if}
					{#if mine(r)}<button
							class="more"
							type="button"
							aria-label="Actions for {r.label}"
							onclick={() => (acting = { r, date: d.date })}>⋯</button
						>{/if}
				</div>
			{:else}
				<div class="none">
					<span class="hint">Nothing planned</span>
					<button
						class="more"
						type="button"
						aria-label="Add on {shortDay(d.date)}"
						onclick={() => openAdd('', 'plan', { day: d.date })}>+</button
					>
				</div>
			{/each}
			{#if moreRows > 0}
				<button
					class="morebtn"
					type="button"
					onclick={(e) => showMore(e.currentTarget, '.rw', () => (expandedDays[d.date] = true))}
					>{moreRows} more</button
				>
			{/if}
		</section>
	{/each}
</div>
{#if acting}
	<ActionSheet title={acting.r.label} actions={actionsFor(acting)} onclose={() => (acting = null)} />
{/if}
{#if moving}
	<MoveSheet row={moving} {tz} {refresh} onclose={() => (moving = null)} />
{/if}

<style>
	.rw {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.rw > :global(.row) {
		flex: 1;
		min-width: 0;
	}
	.more {
		flex: none;
		width: 48px;
		height: 48px;
		border: 0;
		background: none;
		color: var(--ink);
		font-size: 20px;
		cursor: pointer;
	}
	.none {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.now {
		margin-left: 8px;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--pill-card);
		color: var(--pill-ink);
		font-size: 12px;
	}
	.day.over {
		outline: 2px dashed var(--ink);
	}
	.pweek {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.day {
		padding: 10px 12px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.day.today {
		outline: 2px solid var(--accent);
	}
	.hd {
		font-weight: 700;
		color: var(--ink);
		text-decoration: none;
		min-height: 48px;
		display: flex;
		align-items: center;
	}
	.row {
		user-select: none; /* hold lifts the row (#96, #222) */
		-webkit-touch-callout: none;
		cursor: pointer;
		display: flex;
		gap: 10px;
		align-items: center;
		min-height: 48px;
		padding: 0 10px;
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		text-decoration: none;
		font-size: 14px;
	}
	.tm {
		min-width: 52px; /* big text: the column grows, the time never paints over the title */
		flex: none;
		font-size: 12px;
	}
	.lb {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		white-space: normal; /* FullCalendar sets nowrap on events */
		line-clamp: 2;
		overflow-wrap: anywhere;
		line-height: 1.3;
		padding: 4px 0;
	}
	.morebtn {
		min-height: 48px;
		padding: 0 12px;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		align-self: flex-start;
	}
</style>
