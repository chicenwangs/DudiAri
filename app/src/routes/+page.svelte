<!-- HOME (FR-H1): month calendar 2/3 | planner 1/3 (due chips + planner). < ~1000px stacks. -->
<script lang="ts">
	import { isPhone } from '$lib/client/phone';
	import { shown } from '$lib/client/itemtypes.svelte';
	import { goto } from '$app/navigation';
	import { invalidateAll } from '$lib/client/refresh';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import MonthCalendar from '$lib/components/MonthCalendar.svelte';
	import DayPlanner from '$lib/components/DayPlanner.svelte';
	import DueTodayChips from '$lib/components/DueTodayChips.svelte';
	import SlippedList from '$lib/components/SlippedList.svelte';
	import { patch } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { calendarBus } from '$lib/client/bus.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import { nextStatus, type ItemDTO, type Status, type UndoRef } from '$lib/types';
	import { prettyDate } from '$lib/time';
	import { without } from '$lib/client/obj';
	import { openItem } from '$lib/client/peek.svelte';
	import { removeItem } from '$lib/client/remove';
	import { cycleRow } from '$lib/client/rowOps';
	import { lookState, themeState } from '$lib/client/prefs.svelte';
	import Duck from '$lib/components/Duck.svelte';
	import SpeechBubble from '$lib/components/SpeechBubble.svelte';

	let { data } = $props();
	let planner: DayPlanner | undefined = $state();

	// optimistic status overrides until refetch lands
	let statusOver = $state<Record<string, Status>>({});
	const monthItems = $derived(
		shown(data.month_.items).map((i: ItemDTO) =>
			statusOver[i.id] ? { ...i, status: statusOver[i.id] as Status } : i,
		),
	);
	const plannerBlocks = $derived(
		shown(data.planner.blocks).map((b) =>
			statusOver[b.id] ? { ...b, status: statusOver[b.id] as Status } : b,
		),
	);

	// #265 duck perch: what is left today (items + today's planner blocks not done), from data already loaded
	const left = $derived(
		monthItems.filter((i) => i.date === data.today && i.status !== 'done').length +
			(data.day === data.today ? plannerBlocks.filter((b) => b.status !== 'done').length : 0),
	);
	const perch = $derived(
		left === 0
			? { mood: 'cheer' as const, text: 'All done! Quack quack' }
			: themeState.value === 'dark'
				? { mood: 'sleepy' as const, text: `Zzz… ${left} left, no rush` }
				: { mood: 'happy' as const, text: `Quack! ${left} left today` },
	);

	// serialise: a refresh asked for while one is in flight runs again after it (a load that started
	// before the latest write could otherwise be the last one to land, e.g. closing the item peek)
	let refreshing: Promise<void> | null = null;
	let again = false;
	async function refresh(): Promise<void> {
		if (refreshing) {
			again = true;
			return refreshing;
		}
		refreshing = (async () => {
			do {
				again = false;
				await invalidateAll();
			} while (again);
			statusOver = {};
		})().finally(() => (refreshing = null));
		return refreshing;
	}

	function nav(params: Record<string, string>) {
		const u = new URL(page.url);
		for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
		goto(u, { keepFocus: true, noScroll: true, replaceState: true });
	}

	async function cycleItem(id: string) {
		const cur = monthItems.find((i) => i.id === id) ?? data.due.find((i) => i.id === id);
		if (cur) statusOver[id] = nextStatus(cur.status);
		if (!cur) return;
		// shared tick path: offline it queues the change and says "Waiting to sync" (#277)
		if ((await cycleRow('items', id, cur.status, cur.title, refresh, undefined, cur.date)) === 'failed')
			statusOver = without(statusOver, id);
	}

	async function cycleBlock(id: string) {
		const cur = plannerBlocks.find((b) => b.id === id); // with overrides: fast clicks keep advancing
		if (cur) statusOver[id] = nextStatus(cur.status);
		if (!cur) return;
		// shared tick path: offline it queues the change and says "Waiting to sync" (#277)
		if ((await cycleRow('blocks', id, cur.status, cur.label, refresh)) === 'failed')
			statusOver = without(statusOver, id);
	}

	async function moveItem(id: string, date: string, endDate: string | null) {
		const orig = data.month_.items.find((i) => i.id === id);
		let undo: UndoRef | undefined;
		try {
			({ undo } = await patch<{ undo?: UndoRef }>(`/api/items/${id}`, { date, endDate }));
		} catch (e) {
			showError(e);
			throw e;
		}
		await refresh();
		if (orig?.date) {
			// the journal, not a second PATCH: a moved date of a series has left `id@date` behind
			showToast(`Moved "${orig.title}" to ${prettyDate(date)}`, {
				undo: undo ? async () => void ((await undoLast(undo.id)) && (await refresh())) : undefined,
			});
		}
	}

	function dropOut(id: string, x: number, y: number): boolean {
		const m = planner?.timeAt(x, y);
		if (m === null || m === undefined) return false;
		planner?.createLinked(id, m);
		return true;
	}

	// refetch: after quick add etc, every 60 s, on window focus
	$effect(() => {
		void calendarBus.version;
		untrack(() => {
			if (calendarBus.version > 0) refresh();
		});
	});
	onMount(() => {
		// phone opens on Today (FEATURES §10). ?d / ?m / ?desktop = the user asked for this page.
		const q = new URL(location.href).searchParams;
		if (isPhone() && !q.has('d') && !q.has('m') && !q.has('desktop'))
			void goto('/today', { replaceState: true });
		const t = setInterval(() => document.visibilityState === 'visible' && refresh(), 60_000);
		const f = () => refresh();
		window.addEventListener('focus', f);
		return () => {
			clearInterval(t);
			window.removeEventListener('focus', f);
		};
	});
</script>

<svelte:head><title>Home · Life Tracker</title></svelte:head>

<main class="home" class:duck={lookState.value === 'duck'}>
	<div class="left">
		{#if lookState.value === 'duck'}
			<div class="perch"><SpeechBubble text={perch.text} /><Duck size={104} flip mood={perch.mood} /></div>
		{/if}
		<MonthCalendar
			items={monthItems}
			year={data.year}
			month={data.month}
			today={data.today}
			selected={data.day}
			oncycle={cycleItem}
			onmove={moveItem}
			onopen={openItem}
			ondelete={(id) => removeItem(id, monthItems.find((i) => i.id === id)?.title ?? 'item', refresh)}
			onpick={(d) => nav({ d })}
			ondropout={dropOut}
			onnav={(y, m) => nav({ m: `${y}-${String(m).padStart(2, '0')}` })}
			ontoday={() => nav({ m: data.today.slice(0, 7), d: data.today })}
		/>
	</div>
	<aside class="right" aria-label="Daily planner">
		<SlippedList items={data.slipped.items} total={data.slipped.total} {refresh} />
		<DayPlanner
			bind:this={planner}
			date={data.day}
			tz={data.user?.timezone ?? 'Asia/Kuala_Lumpur'}
			blocks={plannerBlocks}
			onnav={(d) => nav({ d })}
			onchanged={refresh}
			oncycle={cycleBlock}
			onopenitem={openItem}
		>
			{#snippet top()}
				{#if data.planAhead}
					<p class="ahead" role="status">Today is wrapped up, so this is tomorrow. Plan away.</p>
				{/if}
				<DueTodayChips
					items={shown(data.due)}
					label={data.day === data.today ? 'Due today' : `Due ${prettyDate(data.day)}`}
				/>
			{/snippet}
		</DayPlanner>
	</aside>
</main>

<style>
	.home {
		padding: 20px 24px;
		display: flex;
		flex-wrap: wrap;
		gap: 20px;
		align-items: flex-start;
	}
	.left {
		flex: 2 1 640px;
		min-width: 0;
		position: relative;
	}
	.perch {
		position: absolute;
		right: 20px;
		top: -62px;
		z-index: 2;
		display: flex;
		align-items: center;
		gap: 6px;
		pointer-events: none;
	}
	.home.duck {
		padding-top: 64px;
	}
	@media (max-width: 999px) {
		.perch {
			display: none;
		}
		.home.duck {
			padding-top: 28px;
		}
	}
	.right {
		flex: 1 1 340px;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
		position: sticky;
		top: 84px;
	}
	.ahead {
		margin: 0;
		padding: 8px 16px;
		font-size: 12px;
		color: var(--quiet);
		border-bottom: 1px solid var(--rule);
	}
	@media (max-width: 1000px) {
		.right {
			position: static;
		}
	}
	/* a tall screen: month on top, planner below, each full width (the phone layout is its own) */
	@media (orientation: portrait) and (min-width: 700px) {
		.left,
		.right {
			flex-basis: 100%;
		}
		.right {
			position: static;
		}
	}
</style>
