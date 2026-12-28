<!-- Database calendar view (card 24, D-V4-36, DESIGN §2.7, boards D-DB2 / M-DB1): a month grid fed by one date
     property. Desk: a chip per record on its stored YYYY-MM-DD day, an empty-day click creates a record dated
     that day, and a 220 px "No date" rail. Phone: dots, a day tap lists that day under the grid, and a "No date"
     chip at the bottom. Records never touch the planner calendar. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { del, post, isNoReply, mayHaveLanded, NO_REPLY } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { uid } from '$lib/client/uid';
	import { calendarRows } from '$lib/dbvalues';
	import {
		addDays,
		addMonths,
		DEFAULT_TZ,
		makeDate,
		monthGridRange,
		weekStartDay,
		monthLabel,
		monthOf,
		prettyDate,
		todayLocal,
	} from '$lib/time';
	import type { DatabaseDTO, DbRow } from '$lib/types';

	let {
		db,
		dateProp,
		canWrite,
		canOpen,
		filtered,
		onreload,
		onopen,
	}: {
		db: DatabaseDTO;
		dateProp: string;
		canWrite: boolean;
		/** a record page exists or this viewer may make one (D-V4-35): a view-only share only opens real pages */
		canOpen: (r: DbRow) => boolean;
		/** the view has a filter or sort: a write may change the set, so re-read it after one */
		filtered: boolean;
		onreload: () => Promise<unknown>;
		onopen: (r: DbRow) => void;
	} = $props();

	const tz = page.data.user?.timezone || DEFAULT_TZ;
	const today = todayLocal(tz);
	const start = monthOf(today);
	const ws = weekStartDay(page.data.user);
	const weekdays = ws === 1 ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; // prettier-ignore
	const titleProp = $derived(db.props.find((p) => p.type === 'title'));
	const title = (r: DbRow) => (titleProp && (r.values[titleProp.id] as string)) || 'Untitled';

	let year = $state(start.year);
	let month = $state(start.month);
	let sel = $state<{ kind: 'day'; day: string } | { kind: 'nodate' } | null>(null);
	let online = $state(true);
	let adding = $state(false);
	let lastDay: string | null = null;
	let lastAt = 0;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- request key map, never rendered
	const pendingAddKeys = new Map<string, string>(); // #593: scoped by db.id + dateProp + day
	let prevAddScope = '';
	$effect(() => {
		const scope = `${db.id}:${dateProp}`;
		if (scope !== prevAddScope) {
			prevAddScope = scope;
			pendingAddKeys.clear();
		}
	});

	const monthKey = $derived(`${year}-${String(month).padStart(2, '0')}`);
	// the same dbs.get() rows the table shows: the view's filter and sort already ran on the server
	const cal = $derived(calendarRows(db.rows, dateProp, monthKey));
	const days = $derived.by(() => {
		const { from } = monthGridRange(year, month, ws);
		return Array.from({ length: 42 }, (_, i) => addDays(from, i));
	});
	const recordsOn = (day: string) => cal.days[day] ?? [];

	onMount(() => {
		const set = () => (online = navigator.onLine);
		set();
		addEventListener('online', set);
		addEventListener('offline', set);
		return () => {
			removeEventListener('online', set);
			removeEventListener('offline', set);
		};
	});

	function nav(n: number) {
		const m = monthOf(addMonths(makeDate(year, month, 1), n));
		year = m.year;
		month = m.month;
		sel = null;
	}
	function goToday() {
		year = start.year;
		month = start.month;
		sel = null;
	}
	/** D-V4-36: the day click creates the record and leaves it as a chip; the toast Undo deletes it (no journal) */
	async function create(day: string) {
		if (!canWrite || !online || adding) return;
		// a double click on the same day is one record; a click on another day is a new one
		if (day === lastDay && Date.now() - lastAt < 400) return;
		adding = true;
		lastDay = day;
		lastAt = Date.now();
		const attemptKey = `${db.id}:${dateProp}:${day}`;
		const wasRetry = pendingAddKeys.has(attemptKey);
		const key = pendingAddKeys.get(attemptKey) ?? uid();
		pendingAddKeys.set(attemptKey, key);
		try {
			const out = await post<{ row: DbRow }>(
				`/api/databases/${db.id}/records`,
				{ values: { [dateProp]: day } },
				{ 'x-idempotency-key': key },
			);
			pendingAddKeys.delete(attemptKey);
			if (wasRetry) {
				await onreload();
			} else {
				if (!db.rows.some((x) => x.id === out.row.id)) {
					db.rows.push(out.row);
					db.total++;
				}
				if (filtered) await onreload();
			}
			showToast('Created', {
				undo: async () => {
					try {
						await del(`/api/database-records/${out.row.id}?noUndo=1`);
						await onreload();
					} catch (e) {
						showError(e);
					}
				},
			});
		} catch (e) {
			await onreload(); // #593: the POST may have landed with its reply lost: show what the server has
			if (isNoReply(e)) showToast(NO_REPLY, { kind: 'error' });
			else {
				if (!mayHaveLanded(e)) pendingAddKeys.delete(attemptKey);
				showError(e);
			}
		} finally {
			adding = false;
		}
	}
	const open = (r: DbRow) => canOpen(r) && onopen(r);
</script>

<div class="cal" data-calendar={dateProp}>
	{#if !online}
		<p class="hint" role="status">You're offline</p>
	{/if}
	<div class="main">
		<div class="top">
			<b class="m">{monthLabel(year, month)}</b>
			<div class="nav">
				<button type="button" class="navbtn" aria-label="‹ Previous month" onclick={() => nav(-1)}>‹</button>
				<button type="button" class="navbtn" onclick={goToday}>Today</button>
				<button type="button" class="navbtn" aria-label="› Next month" onclick={() => nav(1)}>›</button>
			</div>
		</div>
		<div class="grid" aria-label={monthLabel(year, month)}>
			<div class="wk" aria-hidden="true">
				{#each weekdays as w (w)}<span>{w}</span>{/each}
			</div>
			<div class="cells">
				{#each days as day (day)}
					<div
						class="cell"
						class:out={!day.startsWith(`${monthKey}-`)}
						class:today={day === today}
						class:picked={sel?.kind === 'day' && sel.day === day}
						data-day={day}
					>
						{#if canWrite && day.startsWith(`${monthKey}-`)}
							<button
								type="button"
								class="newday"
								aria-label="New record on {prettyDate(day)}"
								title="Add on {prettyDate(day)}"
								disabled={!online}
								onclick={() => create(day)}>+</button
							>
						{/if}
						{#if day.startsWith(`${monthKey}-`)}
							<button
								type="button"
								class="sel"
								aria-label="Show records on {prettyDate(day)}"
								disabled={!online}
								onclick={() => (sel = { kind: 'day', day })}
							></button>
						{/if}
						<span class="num" aria-hidden="true">{Number(day.slice(8))}</span>
						{#if recordsOn(day).length}
							<span class="dots" aria-hidden="true">
								{#each recordsOn(day).slice(0, 3) as r (r.id)}<span class="dot"></span>{/each}
							</span>
						{/if}
						<div class="chips">
							{#each recordsOn(day) as r (r.id)}
								<button type="button" class="chip" disabled={!canOpen(r)} onclick={() => open(r)}
									>{title(r)}</button
								>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		</div>
		{#if sel}
			<section class="daylist" aria-label="Records on {sel.kind === 'day' ? prettyDate(sel.day) : 'No date'}">
				<h3>{sel.kind === 'day' ? prettyDate(sel.day) : 'No date'}</h3>
				{#if sel.kind === 'day'}
					{#each recordsOn(sel.day) as r (r.id)}
						<button type="button" class="dayrow" disabled={!canOpen(r)} onclick={() => open(r)}
							>{title(r)}</button
						>
					{:else}
						<p class="hint">Nothing on {prettyDate(sel.day)}</p>
					{/each}
				{:else}
					{#each cal.undated as r (r.id)}
						<button type="button" class="dayrow" disabled={!canOpen(r)} onclick={() => open(r)}
							>{title(r)}</button
						>
					{:else}
						<p class="hint">Nothing without a date</p>
					{/each}
				{/if}
				{#if sel.kind === 'day' && canWrite && sel.day.startsWith(`${monthKey}-`)}
					{@const d = sel.day}
					<button type="button" class="newrow" disabled={!online} onclick={() => create(d)}
						>+ New item on {prettyDate(d)}</button
					>
				{/if}
			</section>
		{/if}
		<button type="button" class="nodate" onclick={() => (sel = { kind: 'nodate' })}
			>No date ({cal.undated.length})</button
		>
	</div>
	<aside class="rail" aria-label="No date">
		<h3>No date ({cal.undated.length})</h3>
		{#each cal.undated as r (r.id)}
			<button type="button" class="ndrow" disabled={!canOpen(r)} onclick={() => open(r)}>{title(r)}</button>
		{/each}
	</aside>
</div>

<style>
	.cal {
		display: flex;
		gap: 10px;
		align-items: stretch;
		margin-bottom: 4px;
	}
	.hint {
		margin: 0 0 8px;
		color: var(--muted);
		font-size: 12.5px;
	}
	.main {
		flex: 1;
		min-width: 0;
	}
	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	.m {
		font-size: 14px;
		color: var(--ink);
	}
	.nav {
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.navbtn {
		font: inherit;
		min-height: 24px;
		min-width: 24px;
		padding: 0 8px;
		color: var(--ink);
		background: var(--card);
		border: 1.5px solid var(--rule);
		border-radius: 8px;
		cursor: pointer;
	}
	.navbtn:hover {
		border-color: var(--ink);
	}
	.grid {
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		overflow: hidden;
	}
	.wk {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		background: var(--ground);
		border-bottom: 1.5px solid var(--ink);
	}
	.wk span {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--muted);
		padding: 4px 6px;
		text-align: left;
	}
	.cells {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
	}
	.cell {
		position: relative;
		min-height: 80px;
		border-right: 1px solid var(--rule);
		border-bottom: 1px solid var(--rule);
		padding: 4px 5px;
		display: flex;
		flex-direction: column;
		gap: 3px;
		background: var(--card);
	}
	.cell:nth-child(7n) {
		border-right: 0;
	}
	.cell.out {
		background: var(--ground);
	}
	.cell.out .num {
		color: var(--faint);
	}
	.cell.picked {
		background: var(--hover);
		box-shadow: inset 0 0 0 3px var(--accent);
	}
	.cell.today {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.num {
		position: relative;
		z-index: 1;
		pointer-events: none;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--muted);
	}
	.sel {
		position: absolute;
		inset: 0;
		z-index: 0;
		background: none;
		border: 0;
		padding: 0;
		cursor: pointer;
	}
	/* owner review: a click on a day no longer creates; a "+" in the corner does (Notion's month view) */
	.newday {
		position: absolute;
		top: 2px;
		right: 2px;
		z-index: 2;
		width: 24px;
		height: 24px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-radius: 6px;
		background: var(--card);
		color: var(--quiet);
		font: inherit;
		font-size: 16px;
		line-height: 1;
		cursor: pointer;
		opacity: 0;
		transition: opacity 100ms;
	}
	.cell.today .newday {
		opacity: 0.45;
	}
	.cell:hover .newday,
	.newday:focus-visible {
		opacity: 1;
	}
	.newday:hover {
		background: var(--hover);
		color: var(--ink);
	}
	.sel {
		display: none;
	}
	.newday:disabled,
	.sel:disabled {
		cursor: default;
	}
	.chips {
		position: relative;
		z-index: 1;
		display: flex;
		flex-direction: column;
		gap: 2px;
		pointer-events: none;
	}
	.chip {
		font: inherit;
		font-size: 12px;
		text-align: left;
		min-height: 24px;
		padding: 1px 6px;
		border-radius: 6px;
		background: var(--pill);
		color: var(--pill-ink);
		border: 1px solid var(--rule);
		cursor: pointer;
		pointer-events: auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chip:disabled {
		cursor: default;
		opacity: 0.7;
	}
	.dots {
		display: none;
	}
	.daylist,
	.nodate {
		display: none;
	}
	.rail {
		width: 220px;
		flex: 0 0 220px;
		border-left: 1px solid var(--rule);
		padding: 4px 10px;
		background: var(--ground);
		border-radius: 10px;
		/* up to 500 undated rows: the rail scrolls instead of growing without limit */
		max-height: 60vh;
		overflow-y: auto;
		scrollbar-width: none;
	}
	.rail::-webkit-scrollbar {
		display: none;
	}
	.rail h3 {
		margin: 2px 0 8px;
		font-size: 12.5px;
		color: var(--ink);
	}
	.ndrow {
		display: block;
		width: 100%;
		font: inherit;
		font-size: 12.5px;
		text-align: left;
		min-height: 28px;
		padding: 2px 6px;
		margin-bottom: 2px;
		color: var(--ink);
		background: var(--card);
		border: 1px solid var(--rule);
		border-radius: 6px;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ndrow:disabled {
		cursor: default;
		opacity: 0.7;
	}
	/* phone (M-DB1): dots, a day tap lists that day under the grid, the No date chip at the bottom */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.cal {
			display: block;
		}
		.rail {
			display: none;
		}
		.newday {
			display: none;
		}
		.sel {
			display: block;
		}
		/* a 7-column grid is narrower than 48 px per cell inside the page column: keep a 48 dp hit area */
		.sel::after {
			content: '';
			position: absolute;
			left: 50%;
			top: 50%;
			width: 48px;
			height: 48px;
			translate: -50% -50%;
		}
		.chips {
			display: none;
		}
		.cell {
			min-height: 48px;
			padding: 3px 4px;
		}
		.navbtn {
			min-height: 48px;
			min-width: 48px;
		}
		.dots {
			display: flex;
			gap: 3px;
			position: relative;
			z-index: 1;
			pointer-events: none;
			margin-top: auto;
		}
		.dot {
			width: 6px;
			height: 6px;
			border-radius: 50%;
			background: var(--ink);
		}
		.daylist {
			display: block;
			margin-top: 10px;
			border-top: 1.5px solid var(--rule);
			padding-top: 8px;
		}
		.daylist h3 {
			margin: 0 0 6px;
			font-size: 14px;
			color: var(--ink);
		}
		.dayrow,
		.newrow {
			display: block;
			width: 100%;
			min-height: 48px;
			font: inherit;
			text-align: left;
			padding: 0 6px;
			margin-bottom: 4px;
			color: var(--ink);
			background: var(--card);
			border: 1px solid var(--rule);
			border-radius: 8px;
			cursor: pointer;
		}
		.dayrow:disabled,
		.newrow:disabled {
			cursor: default;
			opacity: 0.7;
		}
		.nodate {
			display: block;
			width: 100%;
			min-height: 48px;
			margin-top: 10px;
			font: inherit;
			color: var(--ink);
			background: var(--card);
			border: 1.5px solid var(--rule);
			border-radius: 999px;
			cursor: pointer;
		}
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.nav {
			flex-wrap: wrap;
		}
		.wk,
		.cells {
			grid-template-columns: repeat(7, minmax(0, 1fr));
		}
	}
	/* small phones: seven days need the page's side margins */
	@media (max-width: 399px) {
		.cal {
			margin: 0 -8px 4px;
		}
		.wk span {
			padding: 4px 0;
		}
	}
</style>
