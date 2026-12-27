<!-- Owner review (2026-12-01): print a chosen date range of the planner. The bar (From / To / Print) never prints;
     each 7-day chunk is one A4 landscape sheet; hours run only from the earliest start to the latest end in range. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { blockType, colorsFor } from '$lib/colors';
	import { addDays, clipToDay, diffDays, prettyDate, prettyTime, utcToLocal, weekdayOf } from '$lib/time';
	import type { BlockDTO } from '$lib/types';

	let { data } = $props();

	// svelte-ignore state_referenced_locally
	let from = $state(data.from);
	// svelte-ignore state_referenced_locally
	let last = $state(data.last);
	$effect(() => {
		from = data.from;
		last = data.last;
	});

	const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const hours = $derived(Array.from({ length: data.endH - data.startH }, (_, i) => data.startH + i));
	const span = $derived((data.endH - data.startH) * 60);
	const t12 = (t: string) => prettyTime(t, data.user?.region === 'us');
	const hourText = (h: number) => t12(`${String(h).padStart(2, '0')}:00`);
	/** 7-day sheets */
	const sheets = $derived.by(() => {
		const out: string[][] = [];
		const n = diffDays(data.from, data.to);
		for (let i = 0; i < n; i += 7)
			out.push(Array.from({ length: Math.min(7, n - i) }, (_, k) => addDays(data.from, i + k)));
		return out;
	});
	const itemsOn = (d: string) =>
		data.items
			.filter((i) => i.date && i.date <= d && (i.endDate ?? i.date) >= d)
			.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
	function piecesOn(d: string) {
		const out: { b: BlockDTO; top: number; h: number; time: string; lane: number; lanes: number }[] = [];
		for (const b of data.blocks) {
			const c = clipToDay(b.startAt, b.endAt, d, data.tz);
			if (!c) continue;
			const top = Math.max(c.top, data.startH * 60) - data.startH * 60;
			const bot = Math.min(c.bottom, data.endH * 60) - data.startH * 60;
			if (bot <= top) continue;
			const s = utcToLocal(b.startAt, data.tz).time;
			const e = utcToLocal(b.endAt, data.tz).time;
			out.push({
				b,
				top: (top / span) * 100,
				h: ((bot - top) / span) * 100,
				time: `${t12(s)}–${t12(e)}`,
				lane: 0,
				lanes: 1,
			});
		}
		// overlapping blocks sit side by side: greedy lanes, each piece as wide as the busiest moment allows
		out.sort((x, y) => x.top - y.top);
		const ends: number[] = [];
		for (const p of out) {
			const free = ends.findIndex((e) => e <= p.top + 0.01);
			p.lane = free < 0 ? ends.length : free;
			ends[p.lane] = p.top + p.h;
		}
		for (const p of out)
			p.lanes =
				Math.max(...out.filter((q) => q.top < p.top + p.h && p.top < q.top + q.h).map((q) => q.lane)) + 1;
		return out;
	}
	const fmt = (d: string) => `${WD[weekdayOf(d) - 1]} ${Number(d.slice(8))}`;
	function apply() {
		if (!from || !last) return;
		void goto(`/print?from=${from}&to=${last}`, { replaceState: true, keepFocus: true });
	}
</script>

<svelte:head><title>Print · Life Tracker</title></svelte:head>

<div class="pbar card" role="group" aria-label="Print range">
	<h1>Print the planner</h1>
	<label>From <input type="date" bind:value={from} onchange={apply} /></label>
	<label>To <input type="date" bind:value={last} min={from} onchange={apply} /></label>
	<span class="note"
		>{prettyDate(data.from)} – {prettyDate(data.last)}. Shows hours {hourText(data.startH)}–{hourText(
			data.endH,
		)}
		(first to last entry). Up to {data.maxDays} days.</span
	>
	{#if data.note}<span class="warn" role="status">{data.note}</span>{/if}
	<span class="grow"></span>
	<a class="btn sm" href="/week">Back</a>
	<button class="btn sm primary" type="button" onclick={() => window.print()}>Print</button>
</div>

{#each sheets as days, si (si)}
	<section class="sheet" aria-label="Sheet {si + 1}">
		<header>
			<b>{prettyDate(days[0] ?? '')} – {prettyDate(days[days.length - 1] ?? '')}</b>
		</header>
		{#if days.every((d) => !itemsOn(d).length && !piecesOn(d).length)}
			<p class="nothing">Nothing planned in these days.</p>
		{:else}
			<div class="grid" style:--n={days.length}>
				<div class="corner"></div>
				{#each days as d (d)}<div class="dh">{fmt(d)}</div>{/each}

				<div class="lab">All day</div>
				{#each days as d (d)}
					<div class="ad">
						{#each itemsOn(d) as i (i.id)}
							{@const c = colorsFor(i.type)}
							<span class="chip" style:--c={c.bg} class:done={i.status === 'done'}
								>{i.time ? `${t12(i.time)} ` : ''}{i.title}</span
							>
						{/each}
					</div>
				{/each}

				<div class="hrs">
					{#each hours as h (h)}<span style:top="{((h - data.startH) / (data.endH - data.startH)) * 100}%"
							>{hourText(h)}</span
						>{/each}
				</div>
				{#each days as d (d)}
					<div class="col">
						{#each hours as h (h)}<i style:top="{((h - data.startH) / (data.endH - data.startH)) * 100}%"
							></i>{/each}
						{#each piecesOn(d) as p (p.b.id)}
							{@const c = colorsFor(blockType(p.b))}
							<div
								class="blk"
								class:done={p.b.status === 'done'}
								style:top="{p.top}%"
								style:height="{p.h}%"
								style:left="calc({(p.lane / p.lanes) * 100}% + 2px)"
								style:width="calc({100 / p.lanes}% - 4px)"
								style:--c={c.bg}
							>
								<b>{p.b.label}</b><small>{p.time}</small>
							</div>
						{/each}
					</div>
				{/each}
			</div>
		{/if}
	</section>
{:else}
	<p class="note">Nothing in this range.</p>
{/each}

<style>
	.pbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		padding: 12px 16px;
		margin: 0 0 16px;
	}
	.pbar h1 {
		margin: 0 8px 0 0;
		font-size: 17px;
	}
	.pbar label {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 13px;
	}
	.pbar input {
		font: inherit;
		min-height: 30px;
		padding: 0 8px;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
	}
	.note {
		font-size: 12.5px;
		color: var(--quiet);
	}
	.grow {
		flex: 1;
	}
	.sheet {
		background: #fff;
		color: #111;
		border-radius: 12px;
		padding: 14px 16px;
		margin: 0 0 16px;
		box-shadow: var(--shadow-card);
		/* type colours print as they show */
		print-color-adjust: exact;
		-webkit-print-color-adjust: exact;
	}
	header {
		font-size: 14px;
		margin: 0 0 8px;
	}
	.grid {
		display: grid;
		grid-template-columns: 44px repeat(var(--n), 1fr);
		grid-template-rows: auto auto 150mm;
		border: 1px solid #c9c9d1;
		border-radius: 8px;
		overflow: hidden;
	}
	.corner,
	.dh {
		padding: 6px;
		font-size: 12px;
		font-weight: 700;
		background: #f2f2f6;
		border-bottom: 1px solid #c9c9d1;
	}
	.dh {
		border-left: 1px solid #c9c9d1;
	}
	.lab {
		font-size: 10px;
		color: #666;
		padding: 4px;
		border-bottom: 1px solid #c9c9d1;
	}
	.ad {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 3px;
		border-left: 1px solid #c9c9d1;
		border-bottom: 1px solid #c9c9d1;
		min-height: 20px;
	}
	.chip {
		font-size: 10.5px;
		line-height: 1.3;
		padding: 1px 5px;
		border-radius: 4px;
		background: color-mix(in srgb, var(--c) 25%, #fff);
		border-left: 3px solid var(--c);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.hrs,
	.col {
		position: relative;
	}
	.hrs span {
		position: absolute;
		right: 4px;
		font-size: 9.5px;
		color: #666;
		transform: translateY(1px);
	}
	.col {
		border-left: 1px solid #c9c9d1;
	}
	.col i {
		position: absolute;
		left: 0;
		right: 0;
		border-top: 1px solid #ececf1;
	}
	.blk {
		position: absolute;
		overflow: hidden;
		border-radius: 5px;
		padding: 2px 5px;
		font-size: 10.5px;
		line-height: 1.25;
		display: flex;
		flex-direction: column;
		background: color-mix(in srgb, var(--c) 25%, #fff);
		border: 1px solid var(--c);
		border-left-width: 4px;
	}
	.nothing {
		margin: 0;
		font-size: 12px;
		color: #555;
	}
	.warn {
		font-size: 13px;
		font-weight: 600;
	}
	.blk small {
		font-size: 9.5px;
		opacity: 0.8;
	}
	.done {
		text-decoration: line-through;
		opacity: 0.7;
	}
	@media print {
		@page {
			size: A4 landscape;
			margin: 8mm;
		}
		.pbar {
			display: none !important;
		}
		.sheet {
			box-shadow: none;
			padding: 0;
			margin: 0;
			break-after: page;
			/* a sheet after an empty one starts on that page: it moves on whole instead of being cut */
			break-inside: avoid;
			/* #598 review: the sheet may grow (min-height, not height): long all-day lists stay readable,
			   and a normal week is still one A4 landscape page */
			min-height: 194mm;
			display: flex;
			flex-direction: column;
		}
		.sheet:has(.nothing) {
			min-height: 0;
			break-after: auto;
		}
		.sheet:last-of-type {
			break-after: auto;
		}
		.grid {
			flex: 1;
			grid-template-rows: auto auto minmax(80mm, 1fr);
		}
	}
</style>
