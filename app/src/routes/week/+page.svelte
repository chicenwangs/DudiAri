<!-- FR-H8 (DesktopWeek.dc.html): 7-col time grid + all-day row.
     Right column (top to bottom): month heatmap with this week highlighted · Not scheduled (all-day items with
     no block; drag onto the grid to block time, drag a block here to unschedule it) · stats. -->
<script lang="ts">
	import { showMore } from '$lib/client/showMore';
	import GestureHint from '$lib/components/GestureHint.svelte';
	import CalSwitch from '$lib/components/CalSwitch.svelte';
	import { peerSwipe } from '$lib/client/peerSwipe';
	import { backCloses } from '$lib/client/layers';
	import { shown } from '$lib/client/itemtypes.svelte';
	import TypeBar from '$lib/components/TypeBar.svelte';
	import ScheduleButton from '$lib/components/ScheduleButton.svelte';
	import { goto } from '$app/navigation';
	import { invalidateAll } from '$lib/client/refresh';
	import { onMount, untrack } from 'svelte';
	import WeekCalendar from '$lib/components/WeekCalendar.svelte';
	import PhoneWeek from '$lib/components/PhoneWeek.svelte';
	import SlotCommand from '$lib/components/SlotCommand.svelte';
	import WeekMap from '$lib/components/WeekMap.svelte';
	import OverlapToggle from '$lib/components/OverlapToggle.svelte';
	import FeatureOffBanner from '$lib/components/FeatureOffBanner.svelte';
	import { del } from '$lib/client/api';
	import { blockScope, removeBlock, removeItem } from '$lib/client/remove';
	import { undoLast } from '$lib/client/undo.svelte';
	import type { UndoRef } from '$lib/types';
	import type { QAParse } from '$lib/quickadd';
	import { patch, post } from '$lib/client/api';
	import { enqueueAction, isOffline, pendingPatch } from '$lib/client/offline';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { calendarBus } from '$lib/client/bus.svelte';
	import { colorsFor } from '$lib/colors';
	import { openItem } from '$lib/client/peek.svelte';
	import {
		addDays,
		clock,
		diffDays,
		isoPlus,
		localToUtc,
		prettyDate,
		prettyTime,
		utcToLocal,
	} from '$lib/time';

	let { data } = $props();
	let side: HTMLElement | undefined = $state();
	let notEl: HTMLElement | undefined = $state();
	let dragging = $state<'block' | 'item' | null>(null);
	let menu = $state(false);
	let weekCal: WeekCalendar | undefined = $state();
	let slotPopEl: HTMLDivElement | undefined = $state();
	// empty-slot drag -> command box (same grammar as N; default planner, /calendar optional)
	let slot = $state<{ key: number; date: string; start: number; end: number; x: number; y: number } | null>(
		null,
	);
	let slotSeq = 0;
	const NOT_SCH_CAP = 20;
	let showAllNotSch = $state(false);
	// a derived, so a refresh of the same week does not collapse the list
	const listWeek = $derived(data.from);
	$effect(() => {
		void listWeek;
		showAllNotSch = false;
	});
	const visibleNotBlocked = $derived(showAllNotSch ? data.notBlocked : data.notBlocked.slice(0, NOT_SCH_CAP));
	const moreNotBlocked = $derived(data.notBlocked.length - visibleNotBlocked.length);
	const tz = $derived(data.user?.timezone ?? 'Asia/Kuala_Lumpur');

	const MONTHS = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December',
	];
	const title = $derived.by(() => {
		const a = data.from;
		const b = addDays(data.to, -1);
		const ma = MONTHS[Number(a.slice(5, 7)) - 1];
		const mb = MONTHS[Number(b.slice(5, 7)) - 1];
		return ma === mb
			? `${Number(a.slice(8))} – ${Number(b.slice(8))} ${ma} ${b.slice(0, 4)}`
			: `${Number(a.slice(8))} ${ma} – ${Number(b.slice(8))} ${mb} ${b.slice(0, 4)}`;
	});

	const refresh = () => invalidateAll();
	// #277: overlay pending offline block moves onto cached /week data so offline reloads keep the new time
	let qTick = $state(0);
	onMount(() => {
		const bump = () => qTick++;
		addEventListener('lt:queue', bump);
		return () => removeEventListener('lt:queue', bump);
	});
	const weekBlocks = $derived.by(() => {
		void qTick;
		return data.cal.blocks.map((b) => {
			const p = pendingPatch(`/api/blocks/${b.id}`);
			if (!p) return b;
			return {
				...b,
				...(typeof p.startAt === 'string' ? { startAt: p.startAt } : {}),
				...(typeof p.endAt === 'string' ? { endAt: p.endAt } : {}),
				...(typeof p.label === 'string' ? { label: p.label } : {}),
			};
		});
	});
	const weekCalData = $derived({ ...data.cal, blocks: weekBlocks });
	// "16 Nov – 22 Nov" (phone week bar + swipe peek)
	const noYear = (d: string) => prettyDate(d).split(' ').slice(1, 3).join(' ');
	const weekLabel = (from: string) => `${noYear(from)} – ${noYear(addDays(from, 6))}`;
	const go = (w: string) => goto(`/week?w=${w}`, { keepFocus: true, noScroll: true, replaceState: true });
	/** a repeating block's date asks which dates move (owner timetable); Cancel leaves it where it was */
	async function moveBlock(id: string, startAt: string, endAt: string) {
		const label = data.cal.blocks.find((b) => b.id === id)?.label ?? '';
		const scope = await blockScope(id, `Move repeating block "${label}"?`, 'Move');
		if (scope === null) return void (await refresh());
		const p = `/api/blocks/${encodeURIComponent(id)}`;
		const body = { startAt, endAt, ...(scope ? { scope } : {}) };
		try {
			await patch(p, body);
			await refresh();
		} catch (e) {
			if (isOffline(e)) {
				enqueueAction({ key: p, method: 'PATCH', path: p, payload: body });
				showToast(`Moved "${label}" · Waiting to sync`);
				return;
			}
			showError(e);
			throw e;
		}
	}
	const wrap = async (fn: () => Promise<unknown>) => {
		try {
			await fn();
			await refresh();
		} catch (e) {
			showError(e);
			throw e;
		}
	};

	async function moveItem(id: string, date: string, endDate: string | null) {
		const orig = data.cal.items.find((i) => i.id === id);
		let undo: UndoRef | undefined;
		await wrap(
			async () => ({ undo } = await patch<{ undo?: UndoRef }>(`/api/items/${id}`, { date, endDate })),
		);
		const u = undo as UndoRef | undefined; // set inside wrap, which TS cannot see
		if (orig?.date)
			// the journal, not a second PATCH: a moved date of a series has left `id@date` behind
			showToast(`Moved "${orig.title}" to ${prettyDate(date)}`, {
				undo: u ? async () => void ((await undoLast(u.id)) && (await refresh())) : undefined,
			});
	}

	async function dropItem(id: string, date: string, minutes: number | null) {
		const it = data.notBlocked.find((i) => i.id === id);
		await wrap(async () => {
			if (it && !it.date) await patch(`/api/items/${id}`, { date });
			else if (it?.date && it.date !== date && minutes === null)
				await patch(`/api/items/${id}`, {
					date,
					endDate: it.endDate ? addDays(it.endDate, diffDays(it.date, date)) : null,
				});
			if (minutes !== null) {
				const s = localToUtc(date, minutes, tz);
				await post('/api/blocks', {
					itemId: id,
					startAt: s,
					endAt: isoPlus(s, (data.user?.blockMin ?? 60) * 60_000),
				});
			}
		}).catch(() => {});
	}

	function createBlock(date: string, start: number, end: number, at: { x: number; y: number }) {
		live = null;
		const W = 460;
		const H = 300;
		slot = {
			key: ++slotSeq,
			date,
			start,
			end,
			x: Math.max(12, Math.min(at.x + 12, window.innerWidth - W - 12)),
			y: Math.max(12, Math.min(at.y + 12, window.innerHeight - H - 12)),
		};
	}
	// ---------- block -> Not scheduled ----------
	function inside(el: HTMLElement | undefined, x: number, y: number) {
		const r = el?.getBoundingClientRect();
		return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
	}
	function blockOut(id: string, x: number, y: number): boolean {
		if (!inside(notEl, x, y)) return false;
		void unschedule(id);
		return true;
	}
	/** drop the block, keep the item (it shows in the list). An item without a date takes the block's day. */
	async function unschedule(id: string) {
		const b = data.cal.blocks.find((x) => x.id === id);
		if (!b) return;
		try {
			// block first: if it fails nothing changed; if the item create fails, undo the block change
			const blockDel = await del<{ batch?: string; undo?: UndoRef }>(`/api/blocks/${id}?keep=item`);
			let itemUndo: UndoRef | undefined;
			if (!b.itemDated) {
				try {
					const date = utcToLocal(b.startAt, tz).date;
					// a repeating block's item stands for the whole series: this date gets an item of its own
					const r = b.rrule
						? await post<{ undo?: UndoRef }>('/api/items', { title: b.label, type: b.itemType ?? b.type, date }) // prettier-ignore
						: await patch<{ undo?: UndoRef }>(`/api/items/${b.itemId}`, { date });
					itemUndo = r.undo;
				} catch (e) {
					if (blockDel.undo) await undoLast(blockDel.undo.id);
					await refresh();
					throw e;
				}
			}
			await refresh();
			// #565: both actions are journaled; undo the newer one first (item create), then the block change
			showToast(`Moved "${b.label}" to Not scheduled`, {
				undo: async () => {
					// review: if the first undo fails, stop - restoring the block as well would leave both
					if (itemUndo && !(await undoLast(itemUndo.id))) return void (await refresh());
					if (blockDel.undo) await undoLast(blockDel.undo.id);
					await refresh();
				},
			});
		} catch (e) {
			showError(e);
		}
	}
	const onDelete = (kind: 'item' | 'block', id: string, label: string) =>
		kind === 'item' ? removeItem(id, label, refresh) : removeBlock(id, label, refresh);

	function closeSlot() {
		slot = null;
		live = null;
		weekCal?.clearSlot();
	}
	/** #624: an empty-box blur closes only if no new slot opened meanwhile (destroying the old SlotCommand
	 *  via {#key slot.key} fires blur after `slot` already holds the next key, so bind the instance's own key) */
	function closeSlotIfStale(key: number) {
		if (slot?.key !== key) return;
		setTimeout(() => {
			if (slot?.key === key && !slotPopEl?.contains(document.activeElement)) closeSlot();
		}, 250);
	}
	// typed day/time moves the grid selection live (only within the shown week)
	let live = $state<{ date: string; start: number; end: number; thin: boolean } | null>(null);
	function onSlotParsed(p: QAParse) {
		if (!slot || !weekCal) return;
		live = null;
		if (p.startMinutes === null) return weekCal.clearSlot();
		const thin = p.target === 'calendar';
		const end = thin ? p.startMinutes + 30 : (p.endMinutes ?? p.startMinutes + 60);
		live = { date: p.date, start: p.startMinutes, end, thin };
		if (p.date >= data.from && p.date < data.to) weekCal.showSlot(p.date, p.startMinutes, end);
		else weekCal.clearSlot();
	}
	// #624: the stale blur of the previous slot can null `slot` while the header still renders it
	const fmtSlot = (s: { date: string; start: number; end: number; thin?: boolean } | null) =>
		!s
			? ''
			: `${prettyDate(s.date).split(' ').slice(0, 3).join(' ')} · ${clock(s.start, data.user?.region === 'us')}` +
				(s.thin
					? ' · calendar item'
					: ` – ${s.end === 1440 ? prettyTime('24:00', data.user?.region === 'us') : clock(s.end, data.user?.region === 'us')}${s.end > 1440 ? ' (+1 day)' : ''}`);

	$effect(() => {
		void calendarBus.version;
		untrack(() => calendarBus.version > 0 && refresh());
	});
	onMount(() => {
		const t = setInterval(() => document.visibilityState === 'visible' && refresh(), 60_000);
		return () => clearInterval(t);
	});
</script>

<svelte:head><title>Week · Life Tracker</title></svelte:head>

<FeatureOffBanner feature="calendar" />
<!-- phone (< 700 px): read-first agenda; the grid below is for the PC -->
<main class="phone" aria-label="Week agenda">
	<CalSwitch on="week" week="/week?w={data.from}" month="/month?m={data.from.slice(0, 7)}" />
	<GestureHint
		id="calendar"
		text="Swipe sideways for the week before or after. Hold a plan and drag it onto another day; ⋯ moves it by tap."
	/>
	<OverlapToggle />
	<div class="pbar">
		<a class="btn sm" href="/week?w={addDays(data.from, -7)}" aria-label="Previous week">‹</a>
		<strong>{weekLabel(data.from)}</strong>
		<a class="btn sm" href="/week?w={addDays(data.from, 7)}" aria-label="Next week">›</a>
	</div>
	<div
		role="group"
		aria-label="The week. Swipe sideways for the week before or after"
		use:peerSwipe={{
			step: (n) => goto(`/week?w=${addDays(data.from, 7 * n)}`, { noScroll: true }),
			peek: (n) => weekLabel(addDays(data.from, 7 * n)),
		}}
	>
		<PhoneWeek from={data.from} to={data.to} today={data.today} {tz} cal={weekCalData} />
	</div>
</main>

<main class="wrap">
	<section class="card wkc" aria-label="Week">
		<div class="bar strip">
			<button
				class="round"
				type="button"
				aria-label="Previous week"
				onclick={() => go(addDays(data.from, -7))}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg
				>
			</button>
			<h1>{title}</h1>
			<button class="round" type="button" aria-label="Next week" onclick={() => go(addDays(data.from, 7))}>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg
				>
			</button>
			<button class="btn sm" type="button" onclick={() => go(data.today)}>Today</button>
			<div class="sp"></div>
			<OverlapToggle />
			<div class="view" role="group" aria-label="View">
				<a href="/?m={data.from.slice(0, 7)}">Month</a>
				<span class="on">Week</span>
			</div>
			<div class="menu-wrap">
				<button
					class="round"
					type="button"
					aria-haspopup="menu"
					aria-expanded={menu}
					aria-label="Week menu"
					onclick={() => (menu = !menu)}>⋯</button
				>
				{#if menu}
					<div use:backCloses={() => (menu = false)} class="menu card" role="menu">
						<!-- owner review: pick a date range; hours crop to the first and last entry -->
						<a
							role="menuitem"
							href="/print?from={data.from}&to={addDays(data.to, -1)}"
							onclick={() => (menu = false)}>Print…</a
						>
					</div>
				{/if}
			</div>
		</div>
		<div class="types"><TypeBar /></div>
		{#if side}
			<WeekCalendar
				bind:this={weekCal}
				from={data.from}
				{tz}
				items={shown(data.cal.items)}
				blocks={shown(weekBlocks)}
				dragSource={side}
				oncycleitem={(id) => {
					// card 09 MUST 2: the tick carries the series date it saw, so a replay cannot complete twice
					const seen = data.cal.items.find((i) => i.id === id)?.date;
					wrap(() => post(`/api/items/${id}/cycle`, seen ? { seenDate: seen } : undefined)).catch(() => {});
				}}
				oncycleblock={(id) => wrap(() => post(`/api/blocks/${id}/cycle`)).catch(() => {})}
				onmoveitem={moveItem}
				onmoveblock={moveBlock}
				oncreateblock={createBlock}
				ondropitem={dropItem}
				onopen={openItem}
				ondelete={onDelete}
				onblockout={blockOut}
				ondragging={(k) => (dragging = k)}
			/>
		{/if}
		<div class="foot">Drag on empty time to add · drag blocks to move</div>
	</section>

	<aside class="side" aria-label="To schedule" bind:this={side}>
		<WeekMap
			year={data.month.year}
			month={data.month.month}
			heat={data.month.heat}
			from={data.from}
			today={data.today}
			ongo={go}
		/>
		<div
			class="card box notsch"
			class:drop={dragging === 'block'}
			bind:this={notEl}
			aria-label="Not scheduled"
			role="region"
		>
			<h2>Not scheduled <span class="n">{data.notBlocked.length}</span></h2>
			<span class="hint">
				{#if dragging === 'block'}Drop here to take it off the timeline{:else}Items with a date but no time
					slot. Drag one onto the grid to give it a time.{/if}
			</span>
			{#each visibleNotBlocked as i (i.id)}
				{@const c = colorsFor(i.type)}
				<div class="row" data-lt-item={i.id} data-title={i.title} style:border-left-color={c.edge}>
					<a
						href="/item/{i.id}"
						onclick={(e) => {
							e.preventDefault();
							openItem(i.id);
						}}>{i.title}</a
					>
					<span class="muted"
						>{i.date ? prettyDate(i.date).split(' ').slice(0, 1).join(' ') : ''}{i.endDate
							? ` – ${prettyDate(i.endDate).split(' ')[0]}`
							: ''}</span
					>
					<ScheduleButton itemId={i.id} title={i.title} date={i.date ?? data.from} />
					<button
						type="button"
						class="rx"
						aria-label="Delete {i.title}"
						title="Delete"
						onclick={() => onDelete('item', i.id, i.title)}
						><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"
							><circle cx="8" cy="8" r="7" fill="var(--card)" stroke="currentColor" stroke-width="1.4" /><path
								d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"
								stroke="currentColor"
								stroke-width="1.6"
								stroke-linecap="round"
							/></svg
						></button
					>
				</div>
			{:else}
				<span class="muted">Every all-day item this week has time blocked.</span>
			{/each}
			{#if moreNotBlocked > 0}
				<button
					class="morebtn"
					type="button"
					onclick={(e) => showMore(e.currentTarget, '.row', () => (showAllNotSch = true))}
					>{moreNotBlocked} more</button
				>
			{/if}
		</div>
		<div class="card box stats">
			<h2>This week</h2>
			<div><span>Completed</span><b>{data.stats.done} items</b></div>
			<div><span>In progress</span><b>{data.stats.doing} items</b></div>
			<div><span>Blocked time</span><b>{data.stats.blockedH} h</b></div>
		</div>
	</aside>
</main>

{#if slot}
	<div
		class="slotpop card"
		bind:this={slotPopEl}
		use:backCloses={closeSlot}
		style:left="{slot?.x ?? 0}px"
		style:top="{slot?.y ?? 0}px"
		role="dialog"
		tabindex="-1"
		aria-label="New entry"
		onkeydown={(e) => e.key === 'Escape' && closeSlot()}
	>
		<div class="sp-h">
			<span>{fmtSlot(live ?? slot)}</span>
			<button type="button" class="x" aria-label="Cancel" onclick={closeSlot}>×</button>
		</div>
		{#key slot.key}
			{@const slotKey = slot.key}
			<SlotCommand
				date={slot.date}
				start={slot.start}
				end={slot.end}
				onparsed={onSlotParsed}
				onleave={() => closeSlotIfStale(slotKey)}
				ondone={() => {
					closeSlot();
					refresh();
				}}
				oncancel={closeSlot}
			/>
		{/key}
	</div>
{/if}

<svelte:window onclick={(e) => menu && !(e.target as HTMLElement).closest('.menu-wrap') && (menu = false)} />

<style>
	.types {
		padding: 8px 20px;
		border-bottom: 1px solid var(--rule);
	}
	.slotpop {
		position: fixed;
		z-index: 60;
		width: min(460px, calc(100vw - 24px));
		padding: 10px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--raised);
		border: 1.5px solid var(--card-edge);
		box-shadow: -8px 8px 0 var(--accent);
	}
	/* the popup is the palette frame; the box inside drops its own */
	.slotpop :global(.sc) {
		background: none;
		border: 0;
		box-shadow: none;
		min-width: 0;
	}
	.sp-h {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 12px;
		font-weight: 600;
	}
	.x {
		border: 0;
		background: none;
		color: var(--quiet);
		font-size: 18px;
		line-height: 1;
		cursor: pointer;
		padding: 0 4px;
	}
	.phone {
		display: none;
		padding: 8px 12px 24px;
	}
	.phone :global(.cs),
	.phone :global(.ov) {
		margin-bottom: 8px;
	}
	.pbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.phone {
			display: block;
		}
		.wrap {
			display: none !important;
		}
	}
	.wrap {
		padding: 20px 24px;
		display: flex;
		gap: 20px;
		flex-wrap: wrap;
		align-items: flex-start;
	}
	.wkc {
		flex: 2 1 720px;
		min-width: 0;
		overflow: hidden;
	}
	.side {
		flex: 1 1 300px;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--rule);
		background: var(--strip-a);
		padding: 14px 20px;
	}
	h1 {
		font-size: 20px;
		font-weight: 700;
	}
	h2 {
		font-size: 15px;
		font-weight: 700;
	}
	.round {
		width: 32px;
		height: 32px;
		border-radius: 16px;
		border: 1.5px solid var(--border);
		background: var(--card);
		box-shadow: var(--shadow-btn);
		padding: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}
	.sp {
		flex: 1;
	}
	.menu-wrap {
		position: relative;
	}
	.menu {
		position: absolute;
		right: 0;
		top: 38px;
		z-index: 20;
		min-width: 160px;
		padding: 4px;
		display: flex;
		flex-direction: column;
	}
	.menu a {
		display: flex;
		align-items: center;
		text-decoration: none;
		text-align: left;
		min-height: 32px;
		padding: 0 10px;
		background: none;
		border: 0;
		border-radius: 6px;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	.menu a:hover {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.view {
		display: flex;
		border-radius: 8px;
		overflow: hidden;
		font-size: 12px;
		border: 1.5px solid var(--border);
		box-shadow: var(--shadow-btn);
	}
	.view > * {
		height: 32px;
		padding: 0 12px;
		display: flex;
		align-items: center;
		color: var(--ink);
	}
	.view .on {
		background: var(--seg-on);
		color: var(--seg-on-ink);
		font-weight: 600;
	}
	.foot {
		padding: 10px 20px;
		font-size: 12px;
		color: var(--quiet);
		border-top: 1px solid var(--rule);
	}
	.box {
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
		padding: 8px 10px;
		border: 1px solid var(--rule);
		border-left: 4px solid;
		border-radius: 8px;
		cursor: grab;
		font-size: 13px;
		background: var(--card);
	}
	.row a {
		color: var(--ink);
		font-weight: 600;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row span {
		flex: none;
		font-size: 12px;
	}
	.notsch {
		transition:
			outline-color 0.12s,
			background-color 0.12s;
		outline: 2px dashed transparent;
		outline-offset: -2px;
	}
	.notsch.drop {
		outline-color: var(--ink);
		background: var(--hover);
	}
	.n {
		font-size: 12px;
		font-weight: 600;
		color: var(--quiet);
		margin-left: 4px;
	}
	.hint {
		font-size: 12px;
		color: var(--quiet);
	}
	.row .muted {
		margin-left: auto;
	}
	.rx {
		flex: none;
		width: 16px;
		height: 16px;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		opacity: 0;
		transition: opacity 0.12s;
	}
	.row:hover .rx,
	.rx:focus-visible {
		opacity: 1;
	}
	.rx:hover circle {
		fill: currentColor;
	}
	.rx:hover path {
		stroke: var(--card);
	}
	.stats div {
		display: flex;
		justify-content: space-between;
		font-size: 13px;
	}
	.morebtn {
		min-height: 28px;
		padding: 0 10px;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
		align-self: flex-start;
	}
	.morebtn:hover {
		background: var(--hover);
	}

	/* motion */
	.round {
		transition:
			transform var(--t-fast) var(--ease),
			box-shadow var(--t-fast) var(--ease),
			background-color var(--t) var(--ease);
	}
	.round:hover {
		transform: translate(1px, -1px);
		box-shadow: -3px 3px 0 var(--accent);
	}
	.round:active {
		transform: translate(-2px, 2px);
		box-shadow: 0 0 0 var(--accent);
	}

	.slotpop {
		animation: lt-pop 160ms var(--ease) both;
		transform-origin: top left;
	}

	.row {
		transition:
			transform var(--t-fast) var(--ease),
			box-shadow var(--t-fast) var(--ease);
	}
	.row:hover {
		box-shadow: -2px 2px 0 var(--accent);
	}

	/* card 06 (D-V4-07, D-V4-18): print = the fridge plan. Shell rules are global (app.css);
	   here = the week layout: 7 columns at any width (a phone-width print is never blank). */
	@media print {
		.phone {
			display: none !important;
		}
		.wrap {
			display: block !important;
			padding: 0;
		}
		.wkc {
			overflow: visible;
		}
		.bar {
			background: none;
			padding: 0 0 8px;
		}
		/* :global: OverlapToggle's button lives in a child component */
		.bar :global(button),
		.menu-wrap,
		.bar .sp,
		.view,
		.types,
		.foot,
		.side {
			display: none !important;
		}
	}
</style>
