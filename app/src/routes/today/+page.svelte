<!-- Phone Today (FEATURES §10, MOB-001..006): date header with day step + swipe, Now card, timeline top-aligned on
     now (owner 2026-11-14). Hold a row ~0.5 s = delete with Undo. No "To do today" list (owner 2026-11-16).
     Glance + capture; planning stays on the PC. Works on desktop too. -->
<script lang="ts">
	import { showMore } from '$lib/client/showMore';
	import GestureHint from '$lib/components/GestureHint.svelte';
	import ActionSheet from '$lib/components/ActionSheet.svelte';
	import SlippedList from '$lib/components/SlippedList.svelte';
	import { askDate } from '$lib/client/dialog.svelte';
	import { cycleRow, deleteRow, moveRow, toggleDone } from '$lib/client/rowOps';
	import MoveSheet from '$lib/components/MoveSheet.svelte';
	import HiddenTypes from '$lib/components/HiddenTypes.svelte';
	import {
		isOccurrence,
		PICK_DATE,
		reschedule,
		rescheduleTo,
		RESCHEDULE,
		SKIP_LABEL,
		skipRow,
	} from '$lib/client/reschedule';
	import { rowGestures } from '$lib/client/rowGestures';
	import { peerSwipe } from '$lib/client/peerSwipe';
	import { buzz } from '$lib/client/haptics';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { invalidateAll } from '$lib/client/refresh';
	import { onMount, tick } from 'svelte';
	import { pendingPatch } from '$lib/client/offline';
	import { calendarBus } from '$lib/client/bus.svelte';
	import { shown } from '$lib/client/itemtypes.svelte';
	import { openItem } from '$lib/client/peek.svelte';
	import { entryColors, theirClasses } from '$lib/client/partner';
	import PartnerBadge from '$lib/components/PartnerBadge.svelte';
	import { without } from '$lib/client/obj';
	import { openAdd } from '$lib/client/mobile.svelte';
	import StatusSquare from '$lib/components/StatusSquare.svelte';
	import TodayWords from '$lib/components/TodayWords.svelte';
	import FeatureOffBanner from '$lib/components/FeatureOffBanner.svelte';
	import { addDays, clock, isDate, nowLocalMinutes, prettyDate, todayLocal, utcToLocal } from '$lib/time';
	import { get } from '$lib/client/api';
	import { baseItemId } from '$lib/rrule';
	import { nextStatus, type BlockDTO, type ItemDTO, type Status } from '$lib/types';

	let { data } = $props();
	const tz = $derived(data.user?.timezone ?? 'Asia/Kuala_Lumpur');
	const h12 = $derived(data.user?.region === 'us');
	let now = $state(Date.now());
	// Android widget "+" opens /today?add
	afterNavigate(() => {
		if (!new URLSearchParams(location.search).has('add')) return;
		// router not ready yet on first load; drop ?add first so the sheet's own Back entry sits on a clean /today
		setTimeout(() => {
			replaceState(location.pathname, {});
			openAdd('');
		});
	});
	onMount(() => {
		let rolling = false;
		const tick = () => {
			now = Date.now();
			// left open past midnight: show the new day, unless another day was chosen
			if (rolling || document.visibilityState === 'hidden' || page.url.searchParams.get('d')) return;
			if (!navigator.onLine || todayLocal(tz, now) === data.today) return;
			rolling = true;
			void invalidateAll().finally(() => (rolling = false));
		};
		const t = setInterval(tick, 30_000);
		document.addEventListener('visibilitychange', tick); // back to the front: Now jumps to the real time (#113)
		return () => {
			clearInterval(t);
			document.removeEventListener('visibilitychange', tick);
		};
	});
	const isToday = $derived(data.day === data.today);
	const nowMin = $derived(nowLocalMinutes(tz, now));

	interface Entry {
		key: string;
		start: number; // minutes from the day's 00:00 (can be < 0 / > 1440 for overnight pieces)
		end: number;
		label: string;
		block?: BlockDTO;
		item?: ItemDTO;
	}
	const mins = (iso: string) => {
		const l = utcToLocal(iso, tz);
		return l.minutes + (l.date < data.day ? -1440 : l.date > data.day ? 1440 : 0);
	};
	const entries = $derived<Entry[]>(
		(() => {
			const its = shown(data.cal.items).filter((i: ItemDTO) => i.time && i.date === data.day);
			// #622: a repeating /both entry lists its item occurrence too; hide the linked block row for the
			// same day AND time (a block at another hour is a real row). Skip this one lives on the item row.
			const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
			const slots = new Set(its.map((i: ItemDTO) => `${baseItemId(i.id)}@${at(i.time as string)}`));
			const bls = shown(data.cal.blocks).filter(
				(b: BlockDTO) => !(b.rrule && b.itemId && slots.has(`${b.itemId}@${mins(b.startAt)}`)),
			);
			return [
				...bls.map((b: BlockDTO) => ({ key: b.id, start: mins(b.startAt), end: mins(b.endAt), label: b.label, block: b })),
				...its.map((i: ItemDTO) => {
					const s = Number(i.time?.slice(0, 2)) * 60 + Number(i.time?.slice(3, 5));
					return { key: i.id, start: s, end: s + 60, label: i.title, item: i }; // timed items count as 60 min (plan-ahead rule)
				}),
			]
				.filter((e) => e.end > 0 && e.start < 1440)
				.sort((a, b) => a.start - b.start);
		})(),
	); // prettier-ignore

	// ---------- Now card ----------
	const rowData = (e: Entry) => (e.block ?? e.item) as ItemDTO;
	// the Now card says who is busy: one row a person, mine and each partner's
	const running = $derived.by(() => {
		if (!isToday) return [];
		const all = entries.filter((e) => e.start <= nowMin && nowMin < e.end);
		const who = (e: Entry) => (rowData(e).theirs ? (rowData(e).owner?.name ?? '') : '');
		return all.filter((e, i) => all.findIndex((o) => who(o) === who(e)) === i);
	});
	const current = $derived(running[0]);
	/** "Free until" counts only my own */
	const ownRunning = $derived(running.some((e) => !rowData(e).theirs));
	const mineNext = $derived(
		isToday ? entries.find((e) => e.start > nowMin && !rowData(e).theirs) : undefined,
	);
	const next = $derived(isToday ? entries.find((e) => e.start > nowMin) : undefined);
	const fmt = (m: number) => clock(((m % 1440) + 1440) % 1440, h12);
	const left = (m: number) =>
		m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}` : `${m} min`;

	// ---------- status (optimistic + offline queue #105) ----------
	let over = $state<Record<string, Status>>({});
	let qTick = $state(0);
	onMount(() => {
		const bump = () => qTick++;
		addEventListener('lt:queue', bump);
		return () => removeEventListener('lt:queue', bump);
	});
	const statusOf = (kind: 'items' | 'blocks', id: string, cur: Status): Status => {
		void qTick;
		return over[id] ?? (pendingPatch(`/api/${kind}/${id}`)?.status as Status | undefined) ?? cur;
	};
	async function cycle(
		kind: 'items' | 'blocks',
		id: string,
		cur: Status,
		name: string,
		seenDate?: string | null,
	) {
		over[id] = nextStatus(cur);
		// #310: the same tick + Undo toast + offline queue as the item sheet; a queued tick keeps its optimistic status
		const r = await cycleRow(kind, id, cur, name, invalidateAll, undefined, seenDate);
		if (r !== 'queued') over = without(over, id);
	}

	// ---------- row gestures (#96): swipe right = done, left = delete, hold + drag = move (15 min steps) ----------
	const refreshDay = () => invalidateAll();
	const rowOf = (e: Entry) => {
		const r = e.block ?? e.item;
		return r && r.editable && !r.theirs ? r : null;
	};
	const STEP_PX = 24; // finger travel per 15 minutes
	let carry = $state<{ key: string; min: number } | null>(null);
	let acting = $state<Entry | null>(null);
	function gestures(e: Entry) {
		const r = rowOf(e);
		if (!r) return {};
		const at = (dy: number) => Math.round(dy / STEP_PX) * 15;
		return {
			done: () => toggleDone(r, refreshDay),
			remove: () => deleteRow(r, refreshDay),
			drag: (dy: number) => {
				const min = at(dy);
				if (carry?.min !== min) buzz('tick');
				carry = { key: e.key, min };
			},
			drop: (dy: number) => {
				carry = null;
				return moveRow(r, { minutes: at(dy) }, refreshDay);
			},
		};
	}
	let moving = $state<ItemDTO | BlockDTO | null>(null);
	const actionsFor = (e: Entry) => {
		const r = rowOf(e);
		if (!r) return [];
		const item = e.item;
		// card 03 (D-V4-04 / D-V4-16): the shared reschedule list; Skip only on a repeating occurrence
		const move = item?.date
			? [
					...RESCHEDULE.map((a) => ({
						label: a.label,
						run: async () => {
							const blockDay = await linkedBlockDay(item.id);
							await reschedule(item, a.kind, refreshDay, { blockDay });
						},
					})),
					{ label: PICK_DATE, run: () => pickReschedule(item) },
				]
			: [];
		const skip =
			item && isOccurrence(item) ? [{ label: SKIP_LABEL, run: () => skipRow(item, refreshDay) }] : [];
		return [
			{ label: r.status === 'done' ? 'Not done' : 'Done', run: () => toggleDone(r, refreshDay) },
			{ label: 'Move…', run: () => (moving = r) },
			...move,
			...skip,
			{ label: 'Delete', danger: true, run: () => deleteRow(r, refreshDay) },
		];
	};
	/** C7: the earliest linked block's day (it stays where it is). The calendar payload only carries the viewed
	 *  day's blocks, so read the item's own blocks (the view route lists every live one). */
	async function linkedBlockDay(itemId: string): Promise<string | null> {
		try {
			const v = await get<{ blocks: BlockDTO[] }>(`/api/items/${encodeURIComponent(itemId)}/view`);
			const b = [...v.blocks].sort((a, c) => (a.startAt < c.startAt ? -1 : 1))[0];
			return b ? utcToLocal(b.startAt, tz).date : null;
		} catch {
			return null; // the move itself reports a real failure
		}
	}
	async function pickReschedule(item: ItemDTO) {
		const d = await askDate(`Postpone "${item.title}" to`, { value: item.date ?? data.day, ok: 'Move' });
		if (!d || !isDate(d)) return;
		await rescheduleTo(item, d, refreshDay, { blockDay: await linkedBlockDay(item.id) });
	}

	// ---------- "2 of 5 done": my own rows of the day; one small tick when the last one is ----------
	const mine = $derived.by(() => {
		// an item on the calendar and in the planner at one time has two rows and counts once
		const seen: Record<string, Status> = {};
		for (const e of entries) {
			if (rowData(e).theirs || rowData(e).busy) continue;
			const itemId = e.block ? e.block.itemId : e.key;
			const key = itemId ? `${baseItemId(itemId)}@${e.start}` : e.key;
			if (seen[key] !== 'done') seen[key] = statusOf(e.block ? 'blocks' : 'items', e.key, rowData(e).status);
		}
		return Object.values(seen);
	});
	const doneCount = $derived(mine.filter((s) => s === 'done').length);
	const allDone = $derived(mine.length > 0 && doneCount === mine.length);
	let seen: { day: string; all: boolean } | null = null;
	let pop = $state(false);
	$effect(() => {
		// only when it happens on screen: a day that is already done does not tick again
		if (seen?.day === data.day && seen.all !== allDone) pop = allDone;
		else if (seen?.day !== data.day) pop = false;
		seen = { day: data.day, all: allDone };
	});

	// ---------- wheel ----------
	let wheel: HTMLDivElement | undefined = $state();
	/** how far the "now" row sits below the top of the wheel (px) */
	const nowOffset = (w: HTMLElement, el: HTMLElement) =>
		el.getBoundingClientRect().top - w.getBoundingClientRect().top;
	// top-aligned: the "now" row (or the first row) starts at the very top, earlier rows scroll up
	function toNow(smooth = true) {
		const el = wheel?.querySelector<HTMLElement>('[data-now]');
		if (!wheel || !el) return;
		wheel.scrollTo({ top: wheel.scrollTop + nowOffset(wheel, el), behavior: smooth ? 'smooth' : 'instant' });
	}
	$effect(() => {
		void entries;
		void tick().then(() => toNow(false));
	});
	/** row nearest "now" (or the first upcoming); on other days the first row */
	const nowKey = $derived(isToday ? (current ?? next ?? entries.at(-1))?.key : entries[0]?.key);
	const ENTRY_CAP = 20;
	let showAllEntries = $state(false);
	// a derived, so a refresh of the same day does not collapse the list
	const listDay = $derived(data.day);
	$effect(() => {
		void listDay;
		showAllEntries = false;
	});
	// never cut off the row the list scrolls to
	const shownCount = $derived(Math.max(ENTRY_CAP, entries.findIndex((e) => e.key === nowKey) + 1));
	const visibleEntries = $derived(showAllEntries ? entries : entries.slice(0, shownCount));
	const moreEntries = $derived(entries.length - visibleEntries.length);

	// ---------- week strip + day swipe (#94, G3 / G7) ----------
	const go = (d: string) => goto(`/today?d=${d}`, { keepFocus: true, noScroll: true });
	const step = (n: number) => go(addDays(data.day, n));
	const strip = $derived(Array.from({ length: 7 }, (_, i) => addDays(data.week.from, i)));
	const busy = $derived(new Set(data.week.busy));
	let picker: HTMLInputElement | undefined = $state();
	const pick = () => (picker?.showPicker ? picker.showPicker() : picker?.click());
	// swipe the strip = the week before / after (tap path: the date picker on the title)
	let wx = 0;
	const wstart = (e: TouchEvent) => (wx = e.touches[0]?.clientX ?? 0);
	function wend(e: TouchEvent) {
		const x = (e.changedTouches[0]?.clientX ?? wx) - wx;
		if (Math.abs(x) > 50) void go(addDays(data.day, x < 0 ? 7 : -7));
	}
	$effect(() => {
		void calendarBus.version;
		if (calendarBus.version) void invalidateAll();
	});
</script>

<svelte:head><title>Today · DudiAri</title></svelte:head>

<FeatureOffBanner feature="calendar" />
<main class="today">
	<SlippedList items={data.slipped.items} total={data.slipped.total} refresh={invalidateAll} />
	<header class="day">
		<!-- date line over the title; tap it for any day (#94) -->
		<h1>
			<button
				class="pickday"
				type="button"
				aria-label="{prettyDate(data.day)} ▾ {isToday
					? 'Today'
					: prettyDate(data.day).split(' ').slice(0, 3).join(' ')}. Pick a day"
				onclick={pick}
			>
				<span class="sub">{prettyDate(data.day)} ▾</span>{isToday
					? 'Today'
					: prettyDate(data.day).split(' ').slice(0, 3).join(' ')}
			</button>
		</h1>
		<input
			class="sr-only"
			type="date"
			tabindex="-1"
			aria-hidden="true"
			bind:this={picker}
			value={data.day}
			onchange={(e) => e.currentTarget.value && go(e.currentTarget.value)}
		/>
		{#if !isToday}<a class="btn sm" href="/today">Today</a>{/if}
	</header>
	<HiddenTypes />
	<GestureHint
		id="today"
		text="Swipe sideways for other days. Swipe a plan right = done, left = delete; hold to move it. ⋯ does the same by tap."
	/>
	<nav class="strip" aria-label="This week" ontouchstart={wstart} ontouchend={wend}>
		{#each strip as d (d)}
			<button
				type="button"
				class:on={d === data.day}
				class:istoday={d === data.today}
				aria-current={d === data.day ? 'date' : undefined}
				aria-label="{prettyDate(d)}{busy.has(d) ? ', has plans' : ''}"
				onclick={() => go(d)}
			>
				<span class="wd">{prettyDate(d).split(' ')[0]}</span>
				<b>{Number(d.slice(8))}</b>
				<i class:dot={busy.has(d)} aria-hidden="true"></i>
			</button>
		{/each}
	</nav>
	<div
		class="swipe"
		role="group"
		aria-label="The day. Swipe sideways for the day before or after"
		use:peerSwipe={{ step, peek: (n) => prettyDate(addDays(data.day, n)) }}
	>
		{#if isToday}
			<section class="now card" aria-label="Now">
				<span class="k">Now</span>
				{#each running as r (r.key)}
					{@const x = r.block ?? (r.item as ItemDTO)}
					{@const c = entryColors(x)}
					<div class={['cur', 'lt-row', ...theirClasses(x)]} style:--bg={c.bg} style:--fg={c.ink}>
						<b
							>{#if x.theirs && x.owner}<PartnerBadge owner={x.owner} />
							{/if}{r.label}</b
						>
						<span>{fmt(r.start)} – {fmt(r.end)} · {left(r.end - nowMin)} left</span>
					</div>
				{/each}
				{#if !ownRunning}
					<b>{mineNext ? `Free until ${fmt(mineNext.start)}` : 'Free for the rest of the day'}</b>
				{/if}
				{#if next && current}
					{@const who = (next.block ?? next.item)?.owner}
					<span class="hint">Next: {who ? `${who.name}'s ` : ''}{next.label} at {fmt(next.start)}</span>
				{/if}
			</section>
		{/if}

		<section class="card tl" aria-label="Timeline">
			{#if mine.length}
				<p class="count">
					{doneCount} of {mine.length} done
					{#if allDone}<span class="alldone" class:pop aria-hidden="true">✓</span>{/if}
				</p>
			{/if}
			{#if entries.length}
				<div class="wheel" bind:this={wheel}>
					{#each visibleEntries as e (e.key)}
						{@const x = e.block ?? (e.item as ItemDTO)}
						{@const c = entryColors(x)}
						{@const past = isToday && e.end <= nowMin}
						<div
							class="ent"
							class:past
							class:live={current?.key === e.key}
							data-now={e.key === nowKey ? '' : undefined}
							style:--bg={c.bg}
							style:--fg={c.ink}
							style:--sq-on={c.bg}
							role="group"
							aria-label={e.label}
							use:rowGestures={gestures(e)}
						>
							<span class="tm"
								>{fmt(e.start + (carry?.key === e.key ? carry.min : 0))}<br /><span class="hint"
									>{fmt(e.end + (carry?.key === e.key ? carry.min : 0))}</span
								></span
							>
							<div class={['box', 'lt-row', ...theirClasses(x)]}>
								{#if x.theirs && x.owner}
									<PartnerBadge owner={x.owner} />
								{:else if e.block}
									{@const st = statusOf('blocks', e.key, e.block.status)}
									<StatusSquare
										status={st}
										size={20}
										oncycle={() => e.block && cycle('blocks', e.key, st, e.block.label)}
									/>
								{:else if e.item}
									{@const st = statusOf('items', e.key, e.item.status)}
									<StatusSquare
										status={st}
										size={20}
										oncycle={() => e.item && cycle('items', e.key, st, e.item.title, e.item.date)}
									/>
								{/if}
								<TodayWords
									label={e.label}
									block={x.theirs ? undefined : e.block}
									minutes={e.end - e.start}
									disabled={!!x.theirs || (!!e.block && !e.block.itemId)}
									onopen={() =>
										e.item ? openItem(e.item.id) : e.block?.itemId && openItem(e.block.itemId, e.block.id)}
								/>
								{#if rowOf(e)}<button
										class="more"
										type="button"
										aria-label="Actions for {e.label}"
										onclick={() => (acting = e)}>⋯</button
									>{/if}
							</div>
						</div>
					{/each}
					{#if moreEntries > 0}
						<button
							class="morebtn"
							type="button"
							onclick={(e) => showMore(e.currentTarget, '.ent', () => (showAllEntries = true))}
							>{moreEntries} more</button
						>
					{/if}
				</div>
			{:else}
				<div class="empty lt-enter">
					<p>Nothing planned.</p>
					<p class="hint">Add a task, or block off some time.</p>
					<button class="btn primary" type="button" onclick={() => openAdd('', 'plan', { day: data.day })}
						>+ Add something</button
					>
				</div>
			{/if}
		</section>
	</div>
	{#if acting}
		<ActionSheet title={acting.label} actions={actionsFor(acting)} onclose={() => (acting = null)} />
	{/if}
	{#if moving}
		<MoveSheet row={moving} {tz} refresh={refreshDay} onclose={() => (moving = null)} />
	{/if}
</main>

<style>
	.today {
		overflow-x: clip; /* the sliding day never makes the page scroll sideways */
		max-width: 560px;
		margin: 0 auto;
		padding: 8px 12px 24px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.day {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.day h1 {
		flex: 1;
		margin: 0;
		font-size: 28px;
		display: flex;
		flex-direction: column;
	}
	.pickday {
		all: unset;
		display: flex;
		flex-direction: column;
		cursor: pointer;
		min-height: 48px;
		border-radius: 10px;
	}
	.pickday:focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 2px;
	}
	/* week strip (#94): tap a day, swipe for the next week */
	.strip {
		display: flex;
		flex-wrap: wrap; /* one row while the seven days fit, two when big text no longer does */
		overflow-wrap: normal;
		gap: 4px;
		touch-action: pan-y;
	}
	.strip button {
		flex: 1 0 42px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		min-height: 56px;
		padding: 4px 0;
		border: 1.5px solid transparent;
		border-radius: 14px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.strip .wd {
		font-size: 12px;
		color: var(--quiet);
	}
	.strip b {
		font-size: 16px;
	}
	.strip i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
	}
	.strip i.dot {
		background: currentColor;
	}
	.strip .istoday {
		border-color: var(--border);
	}
	.strip .on {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.strip .on .wd {
		color: inherit;
	}
	.swipe {
		display: flex;
		flex-direction: column;
		gap: inherit;
	}
	/* 320 px: seven days need the side margins */
	@media (max-width: 359px) {
		.today {
			padding-left: 4px;
			padding-right: 4px;
		}
		.strip {
			gap: 0;
		}
	}
	.sub {
		font-size: 13px;
		font-weight: 600;
		color: var(--quiet);
	}
	.now,
	.tl {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.k {
		font-size: max(var(--fs-min), 11px);
		font-weight: 700;
		text-transform: uppercase;
		color: var(--muted);
	}
	.cur {
		background: var(--bg);
		color: var(--fg);
		border-radius: 10px;
		padding: 10px 12px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.cur b :global(.lt-who) {
		margin-right: 8px;
		vertical-align: text-bottom;
	}
	.more {
		flex: none;
		width: 48px;
		min-height: 48px;
		border: 0;
		background: none;
		color: inherit;
		font-size: 20px;
		cursor: pointer;
	}
	.tl {
		position: relative;
	}
	.count {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
		color: var(--quiet);
	}
	.alldone {
		display: inline-block;
		margin-left: 6px;
		color: var(--ink);
		font-weight: 800;
	}
	/* app.css stops all animation for prefers-reduced-motion */
	.alldone.pop {
		animation: tick 450ms var(--ease) both;
	}
	@keyframes tick {
		0% {
			transform: scale(0);
		}
		60% {
			transform: scale(1.6);
		}
		100% {
			transform: scale(1);
		}
	}
	.wheel {
		height: min(52vh, 420px);
		overflow-y: auto;
		scroll-snap-type: y proximity;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 0 0 8px;
	}
	.ent {
		user-select: none; /* hold lifts the row (#96); no text selection or callout */
		-webkit-touch-callout: none;
		scroll-snap-align: start;
		display: flex;
		gap: 10px;
		padding: 4px 6px;
		border-radius: 14px;
		transition: background-color var(--t) var(--ease);
	}
	/* past: grey the colour, keep the text contrast (opacity failed axe on titles and times) */
	.ent.past .box {
		filter: grayscale(0.8);
	}
	/* now: the whole row gets a band (owner 2026-11-14: the outline was too faint) */
	.ent.live {
		background: var(--now-band);
	}
	.ent.live .tm {
		color: var(--ink);
		font-weight: 700;
	}
	.tm {
		min-width: 56px;
		flex: none;
		font-size: 12px;
		text-align: right;
	}
	.box {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 8px;
		background: var(--bg);
		color: var(--fg);
		border-radius: 10px;
		padding: 8px 10px;
		min-height: 44px;
	}
	.empty {
		text-align: center;
		padding: 24px 0;
	}
	.morebtn {
		min-height: 48px;
		padding: 0 14px;
		border-radius: 10px;
		border: 1.5px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		align-self: flex-start;
	}
</style>
