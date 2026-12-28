<!-- Board view (card 23, D-V4-35, DESIGN §2.7, boards D-DB1 / M-DB1 / D-DB4): one column per option of the
     grouped select property (option order) plus a last "No value"; a card = title + up to two property chips.
     Every move is a write to the select value, one undo step (message Undo or Ctrl+Z).
     Desktop drags or uses Card ⋯ → Move to ▸; phone shows one column at a time and long-press picks a card up, then a column chip moves it. -->
<script lang="ts">
	import { menu as menuLayer } from '$lib/client/modal';
	import { onDestroy, onMount } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { del, post, ApiError, isNoReply, mayHaveLanded, NO_REPLY } from '$lib/client/api';
	import { isPhone } from '$lib/client/phone';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { uid } from '$lib/client/uid';
	import { undoLast } from '$lib/client/undo.svelte';
	import ActionSheet from '$lib/components/ActionSheet.svelte';
	import { asText, cardText, groupRows, uniqueOptions, type BoardColumn } from '$lib/dbvalues';
	import type { DatabaseDTO, DbProp, DbRow, UndoRef } from '$lib/types';

	let {
		db,
		groupBy,
		cardProps,
		canWrite,
		filtered,
		onsave,
		onreload,
		onopen,
		ondelete,
	}: {
		db: DatabaseDTO;
		groupBy: string;
		cardProps: string[];
		canWrite: boolean;
		/** the view has a filter or a sort: a write can change the set, so re-read it after one */
		filtered: boolean;
		/** the parent's queued cell write (it sends the revision this card was loaded with) */
		onsave: (r: DbRow, p: DbProp, v: unknown) => Promise<{ undo?: UndoRef }>;
		/** the parent's load(): re-reads the database through the view (and its 500-row window) */
		onreload: () => Promise<unknown>;
		onopen: (r: DbRow) => void;
		ondelete: (r: DbRow) => void;
	} = $props();

	const groupProp = $derived(db.props.find((p) => p.id === groupBy));
	const groupOptions = $derived(uniqueOptions(groupProp?.config.options));
	const columns = $derived(groupRows(db.rows, groupBy, groupOptions));
	const chips = $derived(
		cardProps.map((id) => db.props.find((p) => p.id === id)).filter(Boolean) as DbProp[],
	);
	const titleProp = $derived(db.props.find((p) => p.type === 'title'));
	const title = (r: DbRow) => (titleProp && (r.values[titleProp.id] as string)) || 'Untitled';
	const label = (c: BoardColumn<DbRow>) => c.option?.label ?? 'No value';
	// colour is a token name; anything else falls back, never raw CSS (same rule as DbCell)
	const dot = (c?: string) => `background: var(--${c && /^[a-z0-9-]{1,20}$/.test(c) ? c : 'none'}-bg)`;

	let phone = $state(false);
	let online = $state(true);
	let active = $state(0); // phone: the column on screen
	let pickedCol = false;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- request key map, never rendered
	const pendingAddKeys = new Map<string, string>(); // #593: scoped by db.id + groupBy + column
	let prevAddScope = '';
	$effect(() => {
		const scope = `${db.id}:${groupBy}`;
		if (scope !== prevAddScope) {
			prevAddScope = scope;
			pendingAddKeys.clear();
		}
	});
	let picked = $state<DbRow | null>(null); // phone: long-press pick up
	let sheet = $state<DbRow | null>(null); // phone: card ⋯ sheet
	let menu = $state<DbRow | null>(null); // desktop: card ⋯ popover
	let moveOpen = $state(false);
	let drag: DbRow | null = null;
	let over = $state<number | null>(null);
	let adding = $state(false);
	const current = $derived(Math.min(active, columns.length - 1));

	onMount(() => {
		phone = isPhone();
		const set = () => (online = navigator.onLine);
		set();
		addEventListener('online', set);
		addEventListener('offline', set);
		return () => {
			removeEventListener('online', set);
			removeEventListener('offline', set);
		};
	});
	/** the record's page exists or this viewer may make one; a view-only share cannot create it (D-V4-35) */
	const canOpen = (r: DbRow) => canWrite || !!r.pageId;

	/** moves on their way: a second quick move starts from where the first one goes */
	const moving = new SvelteMap<string, string | null>();
	async function move(r: DbRow, value: string | null) {
		const raw = moving.has(r.id) ? moving.get(r.id) : ((r.values[groupBy] as string | undefined) ?? null);
		menu = null;
		moveOpen = false;
		sheet = null;
		picked = null;
		if (raw === value || !groupProp) return;
		const to =
			value === null
				? 'No value'
				: (groupProp?.config.options?.find((o) => o.id === value)?.label ?? 'No value');
		moving.set(r.id, value);
		try {
			const u = (await onsave(r, groupProp, value)).undo;
			showToast(`Moved to ${to}`, { undo: u && (async () => void (await undoLast(u.id))) });
			if (filtered) await onreload();
		} catch (e) {
			if (e instanceof ApiError && e.status === 409)
				showToast('Changed elsewhere', {
					kind: 'error',
					ms: 8000,
					actions: [{ label: 'Reload', run: () => location.reload() }],
				});
			else showError(e);
		} finally {
			if (moving.get(r.id) === value) moving.delete(r.id);
		}
	}
	// #550 DB-16: on phone, open on the first non-empty column when the first column is empty
	$effect(() => {
		if (!phone || pickedCol || !db.rows.length) return;
		pickedCol = true;
		if ((columns[0]?.rows.length ?? 0) === 0) {
			const first = columns.findIndex((c) => c.rows.length > 0);
			if (first > 0) active = first;
		}
	});
	async function add(col: BoardColumn<DbRow>) {
		if (adding) return;
		adding = true;
		const colKey = col.option?.id ?? '__none';
		const attemptKey = `${db.id}:${groupBy}:${colKey}`;
		const wasRetry = pendingAddKeys.has(attemptKey);
		const key = pendingAddKeys.get(attemptKey) ?? uid();
		pendingAddKeys.set(attemptKey, key);
		try {
			const out = await post<{ row: DbRow }>(
				`/api/databases/${db.id}/records`,
				{ values: col.option ? { [groupBy]: col.option.id } : {} },
				{ 'x-idempotency-key': key },
			);
			pendingAddKeys.delete(attemptKey);
			if (wasRetry) {
				await onreload();
			} else {
				// a concurrent load may already hold it: never push the same key twice
				if (!db.rows.some((x) => x.id === out.row.id)) {
					db.rows.push(out.row);
					db.total++;
				}
				if (filtered) await onreload();
			}
			showToast('Item added', {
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

	// ---------- phone: long press picks up, a column chip drops ----------
	let press: ReturnType<typeof setTimeout> | null = null;
	let x0 = 0;
	let y0 = 0;
	let swallow = false; // the tap that ends a swipe or a pick-up never opens the record
	const stopPress = () => {
		if (press) clearTimeout(press);
		press = null;
	};
	onDestroy(stopPress);
	function cardDown(e: PointerEvent, r: DbRow) {
		if (e.pointerType === 'mouse') return;
		const el = e.target as Element;
		// controls inside the card never start a pick-up: ⋯ opens its own sheet and the menu rows are buttons.
		// The title stays the card's large press surface (the phone C11 long press lands on it).
		if (el.closest('button:not(.ct), a, .cmenu')) return;
		x0 = e.clientX;
		y0 = e.clientY;
		swallow = false;
		stopPress();
		if (!canWrite || !online) return;
		press = setTimeout(() => {
			press = null;
			picked = r;
			swallow = true;
		}, 500);
	}
	function cardUp(e: PointerEvent) {
		if (e.pointerType === 'mouse') return;
		stopPress();
		if (Math.abs(e.clientX - x0) > 10 || Math.abs(e.clientY - y0) > 10) swallow = true;
	}
	function cardCancel(e: PointerEvent) {
		if (e.pointerType === 'mouse') return;
		stopPress();
		swallow = true;
	}
	function open(r: DbRow) {
		// a view-only viewer can only open a record whose page already exists: the route's create needs edit
		if (!canOpen(r)) return;
		if (swallow) return void (swallow = false);
		onopen(r);
	}
	function choose(i: number) {
		pickedCol = true;
		active = i;
		if (picked) void move(picked, columns[i]?.option?.id ?? null);
	}
	// ---------- phone: swipe between columns (peers only, never the tabs) ----------
	// touch events, like rowGestures: a pointer event is cancelled once the page starts panning
	let swipeX: number | null = null;
	function swStart(e: TouchEvent) {
		const t = e.touches[0];
		swipeX = t ? t.clientX : null;
	}
	function swEnd(e: TouchEvent) {
		if (swipeX === null) return;
		const dx = (e.changedTouches[0]?.clientX ?? swipeX) - swipeX;
		swipeX = null;
		if (Math.abs(dx) < 50) return;
		active = Math.max(0, Math.min(columns.length - 1, current + (dx < 0 ? 1 : -1)));
	}
	// ---------- desktop: drag is an equal path, never the only one ----------
	function dragStart(e: DragEvent, r: DbRow) {
		drag = r;
		e.dataTransfer?.setData('text/plain', r.id);
	}
	function drop(e: DragEvent, i: number) {
		e.preventDefault();
		over = null;
		const r = drag;
		drag = null;
		if (r) void move(r, columns[i]?.option?.id ?? null);
	}
	function openMenu(r: DbRow) {
		// opening the card menu always drops a pick-up (a hold on ⋯ must never leave one behind)
		picked = null;
		moveOpen = false;
		if (isPhone()) {
			menu = null;
			sheet = r;
		} else {
			sheet = null;
			menu = menu?.id === r.id ? null : r;
		}
	}
	const sheetActions = $derived.by(() => {
		const r = sheet;
		if (!r) return [];
		const acts: { label: string; danger?: boolean; disabled?: boolean; run: () => unknown }[] = [
			{ label: 'Open', disabled: !canOpen(r), run: () => onopen(r) },
		];
		if (canWrite && online)
			for (const c of columns) acts.push({ label: `Move to ${label(c)}`, run: () => move(r, c.option?.id ?? null) }); // prettier-ignore
		if (canWrite) acts.push({ label: 'Delete', danger: true, run: () => ondelete(r) });
		return acts;
	});
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (picked = null)} />

<div class="board">
	{#if picked}
		<div class="movebar">
			<p class="hint" role="status">Moving "{title(picked)}". Tap a column.</p>
			<button type="button" class="cancel" onclick={() => (picked = null)}>Cancel</button>
		</div>
	{:else if !online}
		<p class="hint" role="status">You're offline</p>
	{/if}

	<div class="chipsbar" role="tablist" aria-label="Board columns">
		{#each columns as c, i (c.option ? `opt:${c.option.id}` : '__none')}
			<button type="button" role="tab" class="chipbtn" aria-selected={current === i} onclick={() => choose(i)}
				>{label(c)} {c.rows.length}</button
			>
		{/each}
	</div>

	<div
		class="cols"
		role="group"
		aria-label="Board"
		ontouchstart={swStart}
		ontouchend={swEnd}
		ontouchcancel={() => (swipeX = null)}
	>
		{#each columns as c, i (c.option ? `opt:${c.option.id}` : '__none')}
			<div
				class="col"
				role="group"
				aria-label="{label(c)} column"
				class:on={current === i}
				class:over={over === i}
				data-column={label(c)}
				ondragover={(e) => {
					if (!canWrite || !online || !drag) return;
					e.preventDefault();
					over = i;
				}}
				ondragleave={() => (over = null)}
				ondrop={(e) => drop(e, i)}
			>
				<div class="ch">
					<span class="dot" style={dot(c.option?.color)} aria-hidden="true"></span>
					<span class="nm">{label(c)}</span>
					<span class="n">{c.rows.length}</span>
				</div>
				{#each c.rows as r (r.id)}
					<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
					<article
						class="card"
						class:mine={picked?.id === r.id}
						draggable={canWrite && online && !phone}
						ondragstart={(e) => dragStart(e, r)}
						ondragend={() => {
							drag = null;
							over = null;
						}}
						onpointerdown={(e) => cardDown(e, r)}
						onpointerup={cardUp}
						onpointercancel={cardCancel}
						onclick={(e) => {
							// the whole card body opens the record: chips are labels, ⋯ and its menu are controls
							const el = e.target as Element;
							if (el.closest('button, a, .chips, .cmenu')) return;
							open(r);
						}}
					>
						<button
							type="button"
							class="ct"
							aria-label="Open {title(r)}"
							disabled={!canOpen(r)}
							onclick={() => open(r)}>{title(r)}</button
						>
						{#if chips.some((p) => asText(p.type, r.values[p.id] ?? null, p.config))}
							<div class="chips">
								{#each chips as p (p.id)}
									{@const text = cardText(p.type, r.values[p.id] ?? null, p.config)}
									{#if text}<span class="pv"
											><span class="pn">{p.name}</span> <span class="chip">{text}</span></span
										>{/if}
								{/each}
							</div>
						{/if}
						<button
							type="button"
							class="more"
							aria-label="Card actions for {title(r)}"
							aria-haspopup="menu"
							aria-expanded={menu?.id === r.id || sheet?.id === r.id}
							onclick={() => openMenu(r)}>⋯</button
						>
						{#if menu?.id === r.id}
							<div
								class="cmenu"
								role="menu"
								aria-label="Card {title(r)}"
								use:menuLayer={() => ((menu = null), (moveOpen = false))}
							>
								<button
									type="button"
									role="menuitem"
									disabled={!canOpen(r)}
									onclick={() => {
										menu = null;
										onopen(r);
									}}>Open</button
								>
								{#if canWrite && online}
									<button
										type="button"
										role="menuitem"
										aria-expanded={moveOpen}
										onclick={() => (moveOpen = !moveOpen)}>Move to ▸</button
									>
									{#if moveOpen}
										{#each columns as col (col.option ? `opt:${col.option.id}` : '__none')}
											<button type="button" role="menuitem" onclick={() => move(r, col.option?.id ?? null)}
												>Move to {label(col)}</button
											>
										{/each}
									{/if}
								{/if}
								{#if canWrite}
									<button type="button" role="menuitem" onclick={() => ondelete(r)}>Delete</button>
								{/if}
							</div>
						{/if}
					</article>
				{/each}
				{#if !c.rows.length}
					<p class="emptycol" class:over={over === i}>
						<span class="desk">Drop a card here, or + New</span><span class="ph"
							>No cards here. Tap + New.</span
						>
					</p>
				{/if}
				{#if canWrite}
					<button type="button" class="new" disabled={!online} onclick={() => add(c)}>+ New</button>
				{/if}
			</div>
		{/each}
	</div>
</div>

{#if sheet}
	<ActionSheet title={title(sheet)} actions={sheetActions} onclose={() => (sheet = null)} />
{/if}

<style>
	.pn {
		color: var(--muted);
		font-size: 11px;
	}
	.board {
		margin-bottom: 4px;
	}
	.hint {
		margin: 0 0 8px;
		color: var(--muted);
		font-size: 12.5px;
	}
	.chipsbar {
		display: none;
	}
	.cols {
		display: flex;
		gap: 10px;
		overflow-x: auto;
		scrollbar-width: none;
		padding-bottom: 4px;
		align-items: flex-start;
	}
	.cols::-webkit-scrollbar {
		display: none;
	}
	.col {
		flex: 0 0 260px;
		width: 260px;
		min-height: 120px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		background: var(--ground);
		border: 1.5px solid var(--rule);
		border-radius: 12px;
		padding: 8px;
	}
	.col.over {
		border-color: var(--ink);
		border-style: dashed;
	}
	.ch {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}
	.dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		flex: 0 0 10px;
	}
	.nm {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.n {
		margin-left: auto;
		color: var(--muted);
		font-weight: 500;
	}
	.movebar {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 8px;
	}
	.movebar .hint {
		margin: 0;
	}
	.cancel {
		font: inherit;
		font-size: 12.5px;
		color: var(--ink);
		background: var(--card);
		border: 1.5px solid var(--rule);
		border-radius: 8px;
		min-height: 28px;
		padding: 0 10px;
		cursor: pointer;
	}
	.emptycol {
		margin: 0;
		padding: 14px 8px;
		text-align: center;
		font-size: 12.5px;
		color: var(--muted);
		border: 1.5px dashed var(--rule);
		border-radius: 8px;
	}
	.emptycol.over {
		border-color: var(--ink);
	}
	.emptycol .ph {
		display: none;
	}
	.card {
		animation: lt-fade 140ms var(--ease) both; /* opacity only: no scale, so 48 dp checks never catch it small */
		position: relative;
		background: var(--card);
		border: 1.5px solid var(--card-edge);
		border-radius: 10px;
		padding: 6px 8px;
		box-shadow: 2px 2px 0 var(--rule);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.card.mine {
		box-shadow: 3px 3px 0 var(--accent);
	}
	.ct {
		font: inherit;
		font-weight: 600;
		text-align: left;
		color: var(--ink);
		background: none;
		border: 0;
		padding: 0 24px 0 0;
		min-height: 24px;
		cursor: pointer;
	}
	.chips {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}
	.chip {
		font-size: 12px;
		padding: 1px 8px;
		border-radius: 999px;
		background: var(--pill);
		color: var(--pill-ink);
	}
	.more {
		position: absolute;
		top: 2px;
		right: 2px;
		font: inherit;
		min-width: 24px;
		min-height: 24px;
		color: var(--muted);
		background: none;
		border: 0;
		border-radius: 6px;
		cursor: pointer;
	}
	.more:hover {
		background: var(--hover);
		color: var(--ink);
	}
	.cmenu {
		position: absolute;
		z-index: 8;
		top: 24px;
		right: 0;
		width: 200px;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 6px;
		background: var(--card);
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		box-shadow: -4px 4px 0 var(--accent);
	}
	.cmenu button {
		font: inherit;
		text-align: left;
		color: var(--ink);
		background: none;
		border: 0;
		border-radius: 6px;
		padding: 4px 8px;
		min-height: 28px;
		cursor: pointer;
	}
	.cmenu button:hover {
		background: var(--hover);
	}
	.new {
		font: inherit;
		color: var(--muted);
		background: none;
		border: 1.5px dashed var(--muted);
		border-radius: 8px;
		min-height: 32px;
		cursor: pointer;
	}
	.new:disabled {
		opacity: 0.5;
		cursor: default;
	}
	/* phone (M-DB1): one column at a time, chips row on top, 48 dp targets */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.chipsbar {
			display: flex;
			gap: 6px;
			overflow-x: auto;
			scrollbar-width: none;
			margin-bottom: 10px;
		}
		.chipsbar::-webkit-scrollbar {
			display: none;
		}
		.chipbtn {
			font: inherit;
			font-size: 13px;
			white-space: nowrap;
			color: var(--ink);
			background: var(--card);
			border: 1.5px solid var(--rule);
			border-radius: 999px;
			min-height: 48px;
			padding: 0 14px;
			cursor: pointer;
		}
		.chipbtn[aria-selected='true'] {
			background: var(--pill);
			color: var(--pill-ink);
			font-weight: 600;
			border-color: var(--ink);
		}
		.cols {
			display: block;
			overflow: visible;
		}
		.col {
			display: none;
			width: auto;
			flex: none;
		}
		.col.on {
			display: flex;
		}
		.ct,
		.new,
		.more,
		.cancel {
			min-height: 48px;
		}
		.emptycol .desk {
			display: none;
		}
		.emptycol .ph {
			display: inline;
		}
		.more {
			min-width: 48px;
			top: 4px;
			right: 4px;
		}
		.ct {
			padding-right: 52px;
		}
	}
	/* a long choice name ends in "…" in its tab */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.chipbtn {
			flex: none;
			max-width: 75vw;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}
</style>
