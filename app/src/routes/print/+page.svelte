<!-- Export a timeframe (4.3): keep the /print engine (1–42 days, 7-day sheets, browser "Save as PDF")
     and add presets, Show toggles, Paper/Layout selector, live preview aspect ratio, and URL sync. -->
<script lang="ts">
	import { browser } from '$app/environment';
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { noteLines } from '$lib/block-notes';
	import { fitLines } from '$lib/client/fit-lines';
	import { blockType, colorsFor } from '$lib/colors';
	import { addDays, clipToDay, diffDays, prettyDate, prettyTime, utcToLocal, weekdayOf } from '$lib/time';
	import type { BlockDTO } from '$lib/types';
	import {
		activePreset,
		cropHours,
		pageRuleCss,
		pageSpec,
		plainPageName,
		presetRange,
		printUrl,
		type PrintLayout,
		type PrintPaper,
		type PrintPreset,
	} from './options';

	let { data } = $props();

	// svelte-ignore state_referenced_locally
	let from = $state(data.options.from);
	// svelte-ignore state_referenced_locally
	let last = $state(data.options.last);
	// svelte-ignore state_referenced_locally
	let desc = $state(data.options.desc);
	// svelte-ignore state_referenced_locally
	let pages = $state(data.options.pages);
	// svelte-ignore state_referenced_locally
	let done = $state(data.options.done);
	// svelte-ignore state_referenced_locally
	let allDay = $state(data.options.allDay);
	// svelte-ignore state_referenced_locally
	let paper = $state<PrintPaper>(data.options.paper);
	// svelte-ignore state_referenced_locally
	let layout = $state<PrintLayout>(data.options.layout);

	$effect(() => {
		from = data.options.from;
		last = data.options.last;
		desc = data.options.desc;
		pages = data.options.pages;
		done = data.options.done;
		allDay = data.options.allDay;
		paper = data.options.paper;
		layout = data.options.layout;
	});

	$effect(() => {
		const css = pageRuleCss(paper, layout);
		let el = document.getElementById('lt-print-page') as HTMLStyleElement | null;
		if (!el) {
			el = document.createElement('style');
			el.id = 'lt-print-page';
			document.head.appendChild(el);
		}
		el.textContent = css;
	});

	onDestroy(() => {
		if (browser) document.getElementById('lt-print-page')?.remove();
	});

	const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const spec = $derived(pageSpec(paper, layout));
	const preset = $derived(activePreset(from, last, data.today, data.ws));
	const visibleBlocks = $derived(done ? data.blocks : data.blocks.filter((b) => b.status !== 'done'));
	const visibleItems = $derived(done ? data.items : data.items.filter((i) => i.status !== 'done'));
	const crop = $derived(
		cropHours(
			visibleBlocks,
			allDay ? visibleItems : visibleItems.filter((i) => !!i.time),
			data.from,
			data.to,
			data.tz,
		),
	);
	const hours = $derived(Array.from({ length: crop.endH - crop.startH }, (_, i) => crop.startH + i));
	const span = $derived((crop.endH - crop.startH) * 60);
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

	/** an item with a time prints in the same row, so it stays when only the all-day items are left out */
	const itemsOn = (d: string) =>
		visibleItems
			.filter((i) => (allDay || i.time) && i.date && i.date <= d && (i.endDate ?? i.date) >= d)
			.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));

	interface Piece {
		b: BlockDTO;
		top: number;
		h: number;
		minutes: number;
		time: string;
		lane: number;
		lanes: number;
		lines: string[];
		pageName: string | null;
	}

	function piecesOn(d: string): Piece[] {
		const out: Piece[] = [];
		for (const b of visibleBlocks) {
			const c = clipToDay(b.startAt, b.endAt, d, data.tz);
			if (!c) continue;
			const topMin = Math.max(c.top, crop.startH * 60);
			const botMin = Math.min(c.bottom, crop.endH * 60);
			if (botMin <= topMin) continue;
			const s = utcToLocal(b.startAt, data.tz).time;
			const e = utcToLocal(b.endAt, data.tz).time;
			out.push({
				b,
				top: ((topMin - crop.startH * 60) / span) * 100,
				h: ((botMin - topMin) / span) * 100,
				minutes: botMin - topMin,
				time: `${t12(s)}–${t12(e)}`,
				lane: 0,
				lanes: 1,
				lines: noteLines(b.notes),
				pageName: plainPageName(b.page),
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

	function syncUrl(nextFrom = from, nextLast = last) {
		if (!nextFrom || !nextLast) return;
		void goto(
			printUrl({
				from: nextFrom,
				last: nextLast,
				desc,
				pages,
				done,
				allDay,
				paper,
				layout,
			}),
			{ replaceState: true, keepFocus: true, noScroll: true },
		);
	}

	function applyPreset(p: PrintPreset) {
		const r = presetRange(p, data.today, data.ws);
		from = r.from;
		last = r.last;
		syncUrl(r.from, r.last);
	}

	function setPaper(next: PrintPaper) {
		paper = next;
		syncUrl();
	}

	function setLayout(next: PrintLayout) {
		layout = next;
		syncUrl();
	}
</script>

<svelte:head><title>Export timeframe · Life Tracker</title></svelte:head>

<div class="export-layout">
	<aside class="export-panel">
		<div class="panel-head">
			<div>
				<h1>Export a timeframe</h1>
				<p class="subtitle">1–{data.maxDays} days · browser “Save as PDF”</p>
			</div>
			<a class="btn sm" href="/week">Back</a>
		</div>

		<section class="pbar card" role="group" aria-label="Print range">
			<div class="date-row">
				<label class="field-lbl">
					<span>From</span>
					<input type="date" bind:value={from} onchange={() => syncUrl()} />
				</label>
				<label class="field-lbl">
					<span>To</span>
					<input type="date" bind:value={last} min={from} onchange={() => syncUrl()} />
				</label>
			</div>

			{#if data.note}<span class="warn" role="status">{data.note}</span>{/if}

			<div class="preset-row">
				<button
					class="btn sm preset-btn"
					type="button"
					aria-pressed={preset === 'this-week'}
					onclick={() => applyPreset('this-week')}>This week</button
				>
				<button
					class="btn sm preset-btn"
					type="button"
					aria-pressed={preset === 'next-week'}
					onclick={() => applyPreset('next-week')}>Next week</button
				>
				<button
					class="btn sm preset-btn"
					type="button"
					aria-pressed={preset === 'this-month'}
					onclick={() => applyPreset('this-month')}>This month</button
				>
			</div>

			<div class="show-group">
				<span class="grp-lbl">Show</span>
				<label class="ck">
					<input type="checkbox" bind:checked={desc} onchange={() => syncUrl()} />
					<span>Descriptions</span>
				</label>
				<label class="ck">
					<input type="checkbox" bind:checked={pages} onchange={() => syncUrl()} />
					<span>Page shortcuts</span>
				</label>
				<label class="ck">
					<input type="checkbox" bind:checked={done} onchange={() => syncUrl()} />
					<span>Done items</span>
				</label>
				<label class="ck">
					<input type="checkbox" bind:checked={allDay} onchange={() => syncUrl()} />
					<span>All-day items row</span>
				</label>
			</div>

			<div class="seg-row">
				<div>
					<span class="grp-lbl">Paper</span>
					<div class="seg" role="group" aria-label="Paper">
						<button type="button" aria-pressed={paper === 'a4'} onclick={() => setPaper('a4')}>A4</button>
						<button type="button" aria-pressed={paper === 'letter'} onclick={() => setPaper('letter')}
							>Letter</button
						>
					</div>
				</div>
				<div>
					<span class="grp-lbl">Layout</span>
					<div class="seg" role="group" aria-label="Layout">
						<button type="button" aria-pressed={layout === 'landscape'} onclick={() => setLayout('landscape')}
							>Landscape</button
						>
						<button type="button" aria-pressed={layout === 'portrait'} onclick={() => setLayout('portrait')}
							>Portrait</button
						>
					</div>
				</div>
			</div>

			<div class="pactions">
				<button class="btn primary" type="button" onclick={() => window.print()}>Save as PDF</button>
				<button class="btn" type="button" onclick={() => window.print()}>Print</button>
			</div>
		</section>
	</aside>

	<section class="preview-area" aria-label="Preview">
		<div class="preview-head">
			<b>Preview · {sheets.length <= 1 ? 'sheet 1 of 1' : `${sheets.length} sheets`}</b>
			<span class="note">{spec.label} · hours cropped to {hourText(crop.startH)}–{hourText(crop.endH)}</span>
		</div>

		<div class="sheet-wrap">
			{#each sheets as days, si (si)}
				<section
					class="sheet"
					aria-label="Sheet {si + 1}"
					data-paper={paper}
					data-layout={layout}
					style:aspect-ratio={spec.aspectRatio}
					style:--sheet-min-h="{spec.minHeightMm}mm"
				>
					<header class="sheet-head">
						<b>{prettyDate(days[0] ?? '')} – {prettyDate(days[days.length - 1] ?? '')}</b>
						<span class="brand">Life Tracker</span>
					</header>
					{#if days.every((d) => !itemsOn(d).length && !piecesOn(d).length)}
						<p class="nothing">Nothing planned in these days.</p>
					{:else}
						{@const row = days.some((d) => itemsOn(d).length)}
						<div class="grid" class:no-allday={!row} style:--n={days.length}>
							<div class="corner"></div>
							{#each days as d (d)}<div class="dh">{fmt(d)}</div>{/each}

							{#if row}
								<div class="lab">{allDay ? 'All day' : ''}</div>
								{#each days as d (d)}
									<div class="ad">
										{#each itemsOn(d) as i (i.id)}
											{@const c = colorsFor(i.type)}
											{@const ipage = pages ? plainPageName(i.page) : null}
											<span class="chip" style:--c={c.bg} class:done={i.status === 'done'}
												>{i.time ? `${t12(i.time)} ` : ''}{i.title}{#if ipage}<span class="ppage">
														→ {ipage}</span
													>{/if}</span
											>
										{/each}
									</div>
								{/each}
							{/if}

							<div class="hrs">
								{#each hours as h (h)}<span
										style:top="{((h - crop.startH) / (crop.endH - crop.startH)) * 100}%">{hourText(h)}</span
									>{/each}
							</div>
							{#each days as d (d)}
								<div class="col">
									{#each hours as h (h)}<i
											style:top="{((h - crop.startH) / (crop.endH - crop.startH)) * 100}%"
										></i>{/each}
									{#each piecesOn(d) as p (p.b.id)}
										{@const c = colorsFor(blockType(p.b))}
										{@const isShort = p.minutes < 45}
										<div
											class="blk"
											class:short={isShort}
											class:done={p.b.status === 'done'}
											style:top="{p.top}%"
											style:height="{p.h}%"
											style:left="calc({(p.lane / p.lanes) * 100}% + 2px)"
											style:width="calc({100 / p.lanes}% - 4px)"
											style:--c={c.bg}
										>
											{#if isShort}
												<span class="pblk-head"
													><b>{p.b.label}</b>{#if desc && p.lines[0]}<span class="pdesc-line">
															· {p.lines[0]}</span
														>{/if}</span
												>
												<small>{p.time}</small>
												{#if pages && p.pageName}<span class="ppage">→ {p.pageName}</span>{/if}
											{:else}
												<span class="pblk-title"><b>{p.b.label}</b></span>
												<small>{p.time}</small>
												{#if desc && p.lines.length}
													<div class="pdesc-box" use:fitLines>
														<div class="pdesc">{p.lines.join('\n')}</div>
													</div>
												{/if}
												{#if pages && p.pageName}<span class="ppage">→ {p.pageName}</span>{/if}
											{/if}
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
		</div>
	</section>
</div>

<style>
	.export-layout {
		display: flex;
		align-items: flex-start;
		gap: 24px;
		padding: 16px 20px 28px;
		max-width: 1480px;
		margin: 0 auto;
	}
	.export-panel {
		width: 340px;
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.panel-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
	}
	.panel-head h1 {
		margin: 0;
		font-size: 24px;
		line-height: 1.15;
	}
	.subtitle {
		margin: 4px 0 0;
		font-size: 13px;
		color: var(--quiet);
	}
	.pbar {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 16px;
	}
	.date-row {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.field-lbl {
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex: 1 1 130px;
		min-width: 0;
		font-size: 12px;
		font-weight: 600;
	}
	.field-lbl input {
		font: inherit;
		font-size: 14px;
		font-weight: 400;
		min-height: 36px;
		width: 100%;
		padding: 0 8px;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
	}
	.preset-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.preset-btn[aria-pressed='true'] {
		background: var(--seg-on);
		color: var(--seg-on-ink);
		border-color: var(--seg-on);
	}
	.grp-lbl {
		display: block;
		font-size: 12px;
		font-weight: 600;
		margin-bottom: 4px;
	}
	.show-group {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.ck {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 14px;
		min-height: 32px;
		cursor: pointer;
	}
	.ck input {
		width: 18px;
		height: 18px;
		margin: 0;
		accent-color: var(--ink);
		flex: none;
	}
	.seg-row {
		display: flex;
		flex-wrap: wrap;
		gap: 14px;
	}
	.seg {
		display: inline-flex;
		border: 1.5px solid var(--border);
		border-radius: 8px;
		overflow: hidden;
	}
	.seg button {
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		border: 0;
		padding: 7px 12px;
		background: var(--card);
		color: var(--ink);
		cursor: pointer;
		min-height: 34px;
	}
	.seg button + button {
		border-left: 1.5px solid var(--border);
	}
	.seg button[aria-pressed='true'] {
		background: var(--seg-on);
		color: var(--seg-on-ink);
	}
	.pactions {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		padding-top: 2px;
	}
	.preview-area {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.preview-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 10px;
		font-size: 14px;
	}
	.note {
		font-size: 12.5px;
		color: var(--quiet);
	}
	.sheet-wrap {
		display: flex;
		flex-direction: column;
		gap: 16px;
		max-width: 100%;
		overflow-x: auto;
	}
	.sheet {
		background: #fff;
		color: #111;
		border: 1.5px solid var(--card-edge);
		border-radius: 12px;
		padding: 14px 16px;
		box-shadow: var(--shadow-card);
		display: flex;
		flex-direction: column;
		width: 100%;
		max-width: 100%;
		min-width: 0;
		/* type colours print as they show */
		print-color-adjust: exact;
		-webkit-print-color-adjust: exact;
	}
	.sheet-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 8px;
		font-size: 13px;
		margin: 0 0 8px;
	}
	.brand {
		font-size: 11px;
		color: #555;
		font-weight: 600;
	}
	.grid {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 44px repeat(var(--n), minmax(0, 1fr));
		grid-template-rows: auto auto minmax(260px, 1fr);
		border: 1px solid #c9c9d1;
		border-radius: 8px;
		overflow: hidden;
	}
	.grid.no-allday {
		grid-template-rows: auto minmax(260px, 1fr);
	}
	.corner,
	.dh {
		padding: 6px;
		font-size: 11px;
		font-weight: 700;
		background: #f2f2f6;
		border-bottom: 1px solid #c9c9d1;
	}
	.dh {
		border-left: 1px solid #c9c9d1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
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
		min-width: 0;
	}
	.chip {
		font-size: 10px;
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
		min-height: 0;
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
		font-size: 10px;
		line-height: 1.25;
		display: flex;
		flex-direction: column;
		gap: 1px;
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
	.pblk-head {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pblk-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pdesc-line {
		font-weight: 400;
		opacity: 0.9;
	}
	.pdesc-box {
		flex: 1;
		min-height: 0;
		position: relative;
		overflow: hidden;
	}
	.pdesc {
		position: absolute;
		inset: 0 0 auto;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		overflow: hidden;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 9px;
		line-height: 1.3;
		opacity: 0.92;
	}
	.ppage {
		flex: none;
		font-size: 9px;
		font-weight: 600;
		opacity: 0.9;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.blk small {
		flex: none;
		font-size: 9px;
		opacity: 0.8;
	}
	.done {
		text-decoration: line-through;
		opacity: 0.7;
	}

	@media (max-width: 960px) {
		.export-layout {
			flex-direction: column;
			align-items: stretch;
			padding: 12px 14px 24px;
			gap: 16px;
		}
		.export-panel {
			width: 100%;
		}
	}

	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.export-layout {
			padding: 10px 12px 16px;
			overflow-x: clip;
		}
		.panel-head h1 {
			font-size: 20px;
		}
		.field-lbl input,
		.preset-btn,
		.seg button,
		.pactions .btn,
		.ck {
			min-height: 48px;
		}
		.preset-btn,
		.seg button,
		.pactions .btn {
			min-width: 48px;
		}
		.seg {
			display: flex;
			width: 100%;
		}
		.seg button {
			flex: 1;
		}
		.seg-row > div {
			/* both groups side by side only where "Landscape" fits in one piece */
			flex: 1 1 200px;
		}
		.pactions .btn {
			flex: 1 1 120px;
		}
		.sheet {
			min-width: 620px;
		}
	}

	@media print {
		.export-layout {
			display: block;
			padding: 0;
			margin: 0;
			max-width: none;
		}
		.export-panel,
		.preview-head {
			display: none !important;
		}
		.sheet-wrap {
			display: block;
			overflow: visible;
		}
		.sheet {
			box-shadow: none;
			border: 0;
			border-radius: 0;
			padding: 0;
			margin: 0;
			min-width: 0;
			aspect-ratio: auto !important;
			break-after: page;
			/* a sheet after an empty one starts on that page: it moves on whole instead of being cut */
			break-inside: avoid;
			/* the sheet may grow (min-height, not height): long all-day lists stay readable,
			   and a normal week stays on one printed sheet */
			min-height: var(--sheet-min-h, 188mm);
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
		.grid.no-allday {
			grid-template-rows: auto minmax(80mm, 1fr);
		}
	}
</style>
