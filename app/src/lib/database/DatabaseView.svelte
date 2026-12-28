<!-- Database block (FEATURES PG-DB / PG-RECORDS / PG-VIEWS, wireframes Database + MDb / M-DB1): view tabs (each view's
     type decides the layout — Table, Board, Calendar or Gallery), filter + sort pills, Columns, the table with
     in-place cells (DbTable.svelte) or the board (BoardView.svelte), calendar (CalendarView.svelte) or gallery
     (GalleryView.svelte), column menu (DbColumnMenu.svelte), new row. Phone (≤700 px) = cards, or one board column at a time.
     Every action has a button or field: a board card also drags on desktop. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { del, get, patch, post, ApiError, isNoReply, NO_REPLY } from '$lib/client/api';
	import { askConfirm, askText } from '$lib/client/dialog.svelte';
	import { isPhone } from '$lib/client/phone';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { uid } from '$lib/client/uid';
	import { openEditors, undoLast } from '$lib/client/undo.svelte';
	import { boardDefaults, cardDefaults, dateProps, isValidFilter, reconcileOptions, uniqueOptions, type Filter, type PropType, type ViewConfig } from '$lib/dbvalues'; // prettier-ignore
	import type { DatabaseDTO, DbProp, DbRow, UndoRef } from '$lib/types';
	import BoardView from './BoardView.svelte';
	import CalendarView from './CalendarView.svelte';
	import DbColumnMenu from './DbColumnMenu.svelte';
	import DbTable from './DbTable.svelte';
	import DbToolbar from './DbToolbar.svelte';
	import GalleryView from './GalleryView.svelte';
	import { NEW_VIEW_TYPES, orderedPropIds, orderProps, quickPropBody, swappedCardProps, type ViewPanel, type ViewPatch } from './dbHelpers'; // prettier-ignore

	let { databaseId, access = 'view' }: { databaseId: string; access?: 'owner' | 'edit' | 'view' } = $props();
	// D-V4-35: only the page owner may change the schema or a view (those routes are owner-scoped); an edit
	// share may write records; a view share writes nothing.
	const owner = $derived(access === 'owner');
	const writable = $derived(access !== 'view');
	/** a record page exists or this viewer may make one; a view-only share cannot create it (D-V4-35) */
	const canOpen = (r: DbRow) => writable || !!r.pageId;

	let d = $state<DatabaseDTO | null>(null);
	let gone = $state(false);
	let panel = $state<ViewPanel>(null);
	let openProp = $state<string | null>(null);
	let openPropAnchor = $state<HTMLElement | null>(null);
	let colMenu = $state<DbColumnMenu | undefined>(undefined);
	// column menu as sheet or popup: decided when it opens, kept until it closes (a tablet keyboard shrinks the screen)
	let narrow = $state(false);
	// a view config save is queued per call against server-confirmed config so rapid toggles never drop one
	// and a failed save is never silently re-applied by the next queued save (#764)
	let saveCount = $state(0);
	const saving = $derived(saveCount > 0);
	let viewChain: Promise<unknown> = Promise.resolve();
	const viewConfirmed = new SvelteMap<string, ViewConfig>();
	const viewOps = new SvelteMap<string, ViewPatch[]>();
	let online = $state(true);
	let loadingMore = $state(false);
	let failedMsg = $state<string | null>(null); // #569: a failed load is a message + Retry, not an endless skeleton
	// this block's own root: one page can hold several databases with the same column names
	let root = $state<HTMLElement | undefined>(undefined);

	const view = $derived(d?.views.find((v) => v.id === d?.viewId));
	const cfg = $derived<ViewConfig>(view?.config ?? {});
	const ordered = $derived(d ? orderProps(d.props, cfg.order) : []);
	const cols = $derived(ordered.filter((p) => !(cfg.hidden ?? []).includes(p.id)));
	const prop = (id: string) => d?.props.find((p) => p.id === id);
	const titleProp = $derived(d?.props.find((p) => p.type === 'title'));
	const title = (r: DbRow) => (titleProp && (r.values[titleProp.id] as string)) || 'Untitled';
	// board (card 23): config wins when it names real properties, else first select + first two non-title
	const bset = $derived(d ? boardDefaults(d.props, cfg) : { groupBy: '', cardProps: [] as string[] });
	const selectProps = $derived(d?.props.filter((p) => p.type === 'select') ?? []);
	const showProps = $derived(d?.props.filter((p) => p.type !== 'title') ?? []);
	// gallery (card 25): the same two Card shows properties; size S / M / L, M when none is saved
	const cardShows = $derived(d ? cardDefaults(d.props, cfg) : []);
	const cardSize = $derived<'s' | 'm' | 'l'>(cfg.cardSize ?? 'm');
	// calendar (card 24): date properties only; a configured id that is no longer a date property is "gone"
	const dateCols = $derived(dateProps(d?.props ?? []));
	const dateCol = $derived(cfg.dateProp ?? dateCols[0]?.id ?? '');
	const staleDate = $derived(!!cfg.dateProp && !dateCols.some((p) => p.id === cfg.dateProp));
	const filtered = $derived((cfg.filters ?? []).length > 0 || !!cfg.sort);

	async function load(viewId: string | undefined = d?.viewId) {
		try {
			const q = viewId ? `&view=${viewId}` : '';
			// C10: a board, calendar or gallery asks for the 500-row cap (the table keeps 100 + Load more)
			const vt = viewId ? d?.views.find((v) => v.id === viewId)?.type : undefined;
			const want = vt === 'board' || vt === 'calendar' || vt === 'gallery' ? 500 : 100;
			d = (await get<{ database: DatabaseDTO }>(`/api/databases/${databaseId}?limit=${want}${q}`)).database;
			// a default view that is a board/calendar/gallery (its Table view was deleted): one more ask, once
			const first = d.views.find((v) => v.id === d?.viewId);
			const cap = first?.type === 'board' || first?.type === 'calendar' || first?.type === 'gallery';
			if (want < 500 && cap && d.rows.length < d.total)
				d = (await get<{ database: DatabaseDTO }>(`/api/databases/${databaseId}?limit=500${q}`)).database;
			// preserve optimistic view edits still in flight so a concurrent load never flashes stale state (#764)
			const active = d.views.find((v) => v.id === d?.viewId);
			if (active && viewOps.get(active.id)?.length) recomputeViewPreview(active.id);
			failedMsg = null;
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) gone = true;
			else {
				failedMsg = e instanceof Error ? e.message : 'Could not load this database.';
				showError(e);
			}
		}
	}
	async function more() {
		if (!d) return;
		loadingMore = true;
		const cur = d;
		try {
			const r = await get<{ database: DatabaseDTO }>(
				`/api/databases/${databaseId}?limit=100&offset=${d.rows.length}&view=${d.viewId}`,
			);
			// a load() meanwhile is newer than this reply
			if (d !== cur) return;
			// columns come with the rows: a choice added elsewhere must not be dropped by the next tick (#726)
			d.props = r.database.props;
			d.rows.push(...r.database.rows);
		} catch (e) {
			showError(e);
		} finally {
			loadingMore = false;
		}
	}
	$effect(() => {
		void databaseId;
		void load('');
	});
	onMount(() => {
		// an undo waits for the saves on their way (they are the newest change), then re-reads
		const editor = {
			save: async () => void (await Promise.all([viewChain, ...Object.values(saves)])),
			reload: () => load(),
		};
		openEditors.add(editor);
		const set = () => (online = navigator.onLine);
		set();
		addEventListener('online', set);
		addEventListener('offline', set);
		return () => {
			openEditors.delete(editor);
			removeEventListener('online', set);
			removeEventListener('offline', set);
		};
	});

	async function run(f: () => Promise<unknown>, reload = true): Promise<boolean> {
		try {
			await f();
			if (reload) await load();
			return true;
		} catch (e) {
			showError(e);
			return false;
		}
	}
	/** D-19: the server answers 409 with what would be lost; ask, then send again with confirm.
	 *  true = saved, false = failed, null = the user said no */
	async function confirmed(send: (confirm: boolean) => Promise<unknown>): Promise<boolean | null> {
		try {
			await send(false);
		} catch (e) {
			const rename = e instanceof ApiError && e.code === 'choices_renamed';
			if (!(e instanceof ApiError) || (!rename && e.code !== 'values_lost')) return (showError(e), false);
			const ask = rename
				? askConfirm(e.message, { ok: 'Rename' })
				: askConfirm(`${e.message}\n\nGo ahead?`, { ok: 'Go ahead', danger: true });
			if (!(await ask)) return null;
			try {
				await send(true);
			} catch (x) {
				return (showError(x), false);
			}
		}
		await load();
		return true;
	}
	function applyViewPatch(base: ViewConfig, op: ViewPatch): Partial<ViewConfig> {
		const raw = typeof op === 'function' ? op(base) : op;
		const clean: Partial<ViewConfig> = { ...raw };
		// a dead dateProp (deleted or retyped) must not block an unrelated filter/sort save
		if (clean.dateProp && !dateCols.some((p) => p.id === clean.dateProp)) delete clean.dateProp;
		return clean;
	}
	function recomputeViewPreview(viewId: string) {
		const target = d?.views.find((v) => v.id === viewId);
		const confirmed = viewConfirmed.get(viewId);
		if (!target || !confirmed) return;
		const ops = viewOps.get(viewId) ?? [];
		let preview: ViewConfig = { ...confirmed };
		for (const op of ops) preview = { ...preview, ...applyViewPatch(preview, op) };
		target.config = preview;
	}
	const saveView = (op: ViewPatch): Promise<void> => {
		const viewId = d?.viewId;
		if (!viewId) return Promise.resolve();
		const target = d?.views.find((v) => v.id === viewId);
		if (!viewConfirmed.has(viewId)) viewConfirmed.set(viewId, { ...(target?.config ?? {}) });
		const ops = viewOps.get(viewId) ?? [];
		ops.push(op);
		viewOps.set(viewId, ops);
		recomputeViewPreview(viewId);
		saveCount++;
		const next = viewChain.then(async () => {
			const queue = viewOps.get(viewId);
			const current = queue?.[0];
			if (!current) {
				saveCount--;
				return;
			}
			const confirmed = viewConfirmed.get(viewId) ?? {};
			const clean = applyViewPatch(confirmed, current);
			try {
				if (Object.keys(clean).length) {
					await patch(`/api/database-views/${viewId}`, { config: clean });
					viewConfirmed.set(viewId, { ...confirmed, ...clean });
				}
			} catch (e) {
				showError(e);
				const t = d?.views.find((v) => v.id === viewId);
				if (queue.length === 1 && t) t.config = { ...confirmed };
			} finally {
				queue.shift();
				saveCount--;
				if (queue.length === 0) {
					viewOps.delete(viewId);
					viewConfirmed.delete(viewId);
					if (d?.viewId === viewId) await load(viewId);
				} else {
					recomputeViewPreview(viewId);
				}
			}
		});
		viewChain = next.catch(() => null);
		return next;
	};

	// ---------- views ----------
	async function createView(type: 'table' | 'board' | 'calendar' | 'gallery', rawName: string) {
		const name = rawName.trim() || NEW_VIEW_TYPES.find((t) => t.type === type)?.label || 'Table';
		panel = null;
		await run(async () => {
			const r = await post<{ view: { id: string } }>(`/api/databases/${databaseId}/views`, {
				name,
				type,
			});
			await load(r.view.id);
		}, false);
	}
	function setCard(i: number, v: string) {
		if (!d) return;
		const props = d.props;
		void saveView((c) => ({ cardProps: swappedCardProps(props, c, i, v) }));
	}
	async function renameView() {
		const name = await askText('Rename the view', { value: view?.name, ok: 'Rename' });
		if (name) void run(() => patch(`/api/database-views/${d?.viewId}`, { name }));
	}
	async function deleteView() {
		if (!(await askConfirm(`Delete the view "${view?.name}"? Records stay.`, { ok: 'Delete', danger: true })))
			return;
		void run(async () => {
			const res = await del<{ undo?: UndoRef }>(`/api/database-views/${d?.viewId}`);
			await load('');
			undoToast('View deleted', res.undo);
		}, false);
	}
	const undoToast = (text: string, u?: UndoRef) =>
		showToast(text, { undo: u && (async () => void (await undoLast(u.id))) });

	// ---------- filter + sort ----------
	function addFilter(f: Filter) {
		void saveView((c) => ({
			filters: [...(c.filters ?? []).filter((x) => isValidFilter(x, d?.props ?? [])), f],
		}));
		panel = null;
	}
	/** by content, not index: an earlier queued removal may have failed and shifted the list */
	function removeFilter({ prop, op, value }: Filter) {
		void saveView((c) => {
			const all = c.filters ?? [];
			const at = all.findIndex((x) => x.prop === prop && x.op === op && x.value === value);
			return { filters: all.filter((x, j) => j !== at && isValidFilter(x, d?.props ?? [])) };
		});
	}

	// ---------- columns ----------
	// queued saves replay on the confirmed config, so each one names the wanted state, never "toggle" (#764)
	function setHidden(id: string, hide: boolean) {
		void saveView((c) => {
			const h = (c.hidden ?? []).filter((x) => x !== id);
			return { hidden: hide ? [...h, id] : h };
		});
	}
	// names where the column goes (before / after its neighbour), so a failed earlier move is not replayed (#764)
	function shift(id: string, dir: -1 | 1) {
		if (!d) return;
		const seen = orderedPropIds(d.props, cfg.order);
		const next = seen[seen.indexOf(id) + dir];
		if (!next) return;
		const props = d.props;
		void saveView((c) => {
			const ids = orderedPropIds(props, c.order).filter((x) => x !== id);
			const at = ids.indexOf(next);
			if (at < 0) return {};
			ids.splice(dir < 0 ? at : at + 1, 0, id);
			return { order: ids };
		});
		if (openProp && !narrow) void tick().then(() => colMenu?.place());
	}
	const header = (name: string) =>
		[...(root?.querySelectorAll<HTMLElement>('button.th') ?? [])].find((b) => b.getAttribute('aria-label') === `Column ${name}`); // prettier-ignore
	const fallbackMenuAnchor = () => root?.querySelector<HTMLElement>('.tools button') ?? null;

	async function addProp(name: string, type: PropType) {
		panel = null;
		if (!(await run(() => post(`/api/databases/${databaseId}/properties`, { name, type })))) return;
		showToast(`Added column "${name}"`);
		await tick();
		header(name)?.focus();
	}
	/** one click: a Status select (To do / Doing / Done) for a board, a Date column for a calendar */
	async function quickAdd(kind: 'status' | 'date') {
		const body = quickPropBody(kind, () => uid().slice(0, 8));
		panel = null;
		if (await run(() => post(`/api/databases/${databaseId}/properties`, body)))
			showToast(`Added column "${body.name}"`);
	}
	function renameProp(p: DbProp, name: string) {
		if (name.trim() && name.trim() !== p.name)
			void run(() => patch(`/api/database-properties/${p.id}`, { name }));
	}
	async function retype(p: DbProp, box: HTMLSelectElement) {
		const type = box.value as PropType;
		// not saved: the box must not go on showing a type the column does not have
		if (!(await confirmed((confirm) => patch(`/api/database-properties/${p.id}`, { type, confirm }))))
			box.value = p.type;
	}
	function setOptions(p: DbProp, text: string, input?: HTMLInputElement) {
		const options = reconcileOptions(p.config.options ?? [], text, () => uid().slice(0, 8));
		const id = p.id; // the menu (and `p` with it) may be gone by the time a question is answered
		void confirmed((confirm) =>
			patch(`/api/database-properties/${id}`, { config: { options }, confirm }),
		).then((ok) => {
			if (ok) showToast('Saved');
			// after a failed save the typed text stays. A "no" puts the saved choices back; a save shows them as
			// stored (no duplicates or spare spaces), unless the box was typed in again meanwhile
			if (ok === false || !input || !document.contains(input) || (ok && input.value !== text)) return;
			input.value = (ok ? options : uniqueOptions(p.config.options)).map((o) => o.label).join(', ');
		});
	}
	function deleteProp(id: string) {
		closePropMenu();
		let undo: UndoRef | undefined;
		void confirmed(async (c) => {
			({ undo } = await del<{ undo?: UndoRef }>(`/api/database-properties/${id}${c ? '?confirm=1' : ''}`));
		}).then((ok) => ok && undoToast('Column deleted', undo));
	}
	function openColMenu(id: string, anchor: HTMLElement | null) {
		if (openProp === id) {
			closePropMenu();
			return;
		}
		panel = null;
		openPropAnchor = anchor;
		openProp = id;
		narrow = isPhone();
	}
	function openEditFromPanel(p: DbProp, trigger: HTMLElement) {
		const anchor = isPhone()
			? trigger
			: (header(p.name) ??
				root?.querySelector<HTMLElement>('.tools button[aria-expanded="true"]') ??
				trigger);
		panel = null;
		openColMenu(p.id, anchor);
	}
	function closePropMenu(restoreFocus = false) {
		// save typed text first (its change event): Esc and Back remove the box while it still has the focus
		const act = document.activeElement;
		if (act instanceof HTMLInputElement && act.closest('.pmenu') && root?.contains(act)) act.blur();
		const anchor = openPropAnchor;
		openProp = null;
		openPropAnchor = null;
		if (restoreFocus && anchor && document.contains(anchor)) anchor.focus();
	}
	function onWindowKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented) return;
		if (document.querySelector('[role="alertdialog"]')) return;
		if (openProp) {
			e.preventDefault();
			closePropMenu(true);
		} else if (panel) {
			e.preventDefault();
			panel = null;
		}
	}
	// a toolbar panel takes layout space: closing it on pointerdown would move the target before the click lands
	let closeOnClick = false;
	const KEEPS = '[role="alertdialog"], .dlg, .pmenu, .panel, .tool, .tabs, button.th, .toast';
	/** dialogs, toasts and this block's own controls; another database's are outside */
	function keeps(t: Element) {
		const block = t.closest('section[data-db]');
		return (!block || block === root) && !!t.closest(KEEPS);
	}
	function onWindowDown(e: PointerEvent) {
		closeOnClick = false;
		if (!openProp && !panel) return;
		const t = e.target as Element | null;
		if (!t) return;
		if (keeps(t)) return;
		// another database's control may open its own menu: closing on the press would send a history.back() that
		// races that menu's new entry, so ours closes on the click
		const block = t.closest('section[data-db]');
		if (openProp && !narrow && (!block || block === root)) closePropMenu();
		// only the main button ends in a click; another one must not arm a later keyboard click
		closeOnClick = e.button === 0 && !!(panel || openProp) && !t.closest('.scrim');
	}
	/** a press released inside a panel is not an outside click */
	function onWindowUp(e: PointerEvent) {
		const t = e.target as Element | null;
		if (t && keeps(t)) closeOnClick = false;
	}
	function onWindowClick(e: MouseEvent) {
		// detail 0 = keyboard: a press whose release never clicked (outside the window) stays harmless
		if (closeOnClick && e.detail) {
			panel = null;
			if (openProp && !narrow) closePropMenu();
		}
		closeOnClick = false;
	}

	// ---------- records ----------
	// #620: serialize saves per record so Tabbing between cells reads the updated revision after the first PATCH returns
	const saves: Record<string, Promise<unknown>> = {};
	type Written = { values: Record<string, unknown>; revision?: number; undo?: UndoRef };
	/** every cell write of this view, table and board: one queue per record, each with the revision it saw */
	function write(r: DbRow, p: DbProp, v: unknown): Promise<Written> {
		const next = (saves[r.id] ?? Promise.resolve()).then(async () => {
			const sent = r.revision;
			const rename = p.type === 'title';
			const out = await patch<Written>(`/api/database-records/${r.id}`, {
				values: { [p.id]: v },
				...(sent !== undefined ? { revision: sent } : {}),
				...(rename ? { titleWas: r.values[p.id] ?? null } : {}),
			});
			// a rename can pass over other cells changed elsewhere: they are not on screen, so keep the old revision
			const passed = rename && sent !== undefined && (out.revision ?? 0) > sent + 1;
			if (out.revision !== undefined && !passed) r.revision = out.revision;
			r.values[p.id] = out.values[p.id];
			r.invalid = r.invalid?.filter((x) => x !== p.id);
			return out;
		});
		saves[r.id] = next.catch(() => null);
		return next;
	}
	async function setValue(r: DbRow, p: DbProp, v: unknown): Promise<string | null> {
		try {
			await write(r, p, v);
			// #602: a filter or sort on this column must see the new value (a plain Tab between cells is not reloaded)
			if (cfg.filters?.some((f) => f.prop === p.id) || cfg.sort?.prop === p.id) await load();
			return null;
		} catch (e) {
			return e instanceof Error ? e.message : 'Not saved';
		}
	}
	// a new record joins the list as is, even when the current filter would hide it: it must be fillable
	const addRecord = () =>
		run(async () => {
			try {
				const r = await post<{ row: DbRow }>(`/api/databases/${databaseId}/records`, {});
				d?.rows.push(r.row);
				if (d) d.total++;
			} catch (e) {
				// #593: the POST may have landed with its reply lost: show what the server has before another click
				await load();
				if (isNoReply(e)) return void showToast(NO_REPLY, { kind: 'error' });
				throw e;
			}
		}, false);
	const openRecord = (r: DbRow) =>
		run(async () => {
			const p = await post<{ pageId: string }>(`/api/database-records/${r.id}/page`);
			await goto(`/pages/${p.pageId}`);
		}, false);
	async function deleteRecord(r: DbRow) {
		if (
			!(await askConfirm(`Delete "${title(r)}"? Its page goes to Trash for 30 days; its values are gone.`, {
				ok: 'Delete',
				danger: true,
			}))
		)
			return;
		void run(async () => {
			const res = await del<{ ok: true; undo?: UndoRef }>(`/api/database-records/${r.id}`);
			const u = res.undo;
			// #542: restore via server undo journal (exact id, position, raw values, and un-trashed page)
			showToast('Row deleted', {
				undo: u
					? async () => {
							if (await undoLast(u.id)) await load();
						}
					: undefined,
			});
		});
	}
	const toggle = (p: ViewPanel) => {
		if (panel !== p) closePropMenu();
		panel = panel === p ? null : p;
	};
</script>

<svelte:window
	onkeydown={onWindowKey}
	onpointerdown={onWindowDown}
	onpointerup={onWindowUp}
	onclick={onWindowClick}
/>

{#if gone}
	<p class="hint dbv">This database is unavailable.</p>
{:else if !d}
	{#if failedMsg}
		<div class="dbv alert">
			{failedMsg}
			<button class="btn sm" type="button" onclick={() => load(d?.viewId)}>Retry</button>
		</div>
	{:else}
		<div class="dbv" aria-busy="true">
			<p class="sr-only" role="status">Loading database…</p>
			<div class="lt-skel" style="height: 22px; width: 40%; margin-bottom: 12px"></div>
			<div class="lt-skel" style="height: 30px; width: 70%; margin-bottom: 12px"></div>
			{#each [0, 1, 2, 3] as i (i)}<div class="lt-skel" style="height: 34px; margin-bottom: 6px"></div>{/each}
		</div>
	{/if}
{:else}
	<section class="dbv" aria-label="Database {d.title || 'Untitled'}" data-db={d.id} bind:this={root}>
		{#if owner}
			<input
				class="dbtitle"
				aria-label="Database name"
				placeholder="Untitled database"
				maxlength="300"
				value={d.title}
				onchange={(e) => {
					const t = e.currentTarget.value;
					void run(() => patch(`/api/databases/${databaseId}`, { title: t }));
				}}
			/>
		{:else}
			<p class="dbtitle">{d.title || 'Untitled database'}</p>
		{/if}

		<DbToolbar
			db={d}
			{view}
			{cfg}
			{ordered}
			{access}
			{owner}
			{writable}
			{online}
			{saving}
			{panel}
			{bset}
			{selectProps}
			{showProps}
			{cardShows}
			{cardSize}
			{dateCols}
			{dateCol}
			{staleDate}
			ontogglepanel={toggle}
			onclosepanel={() => (panel = null)}
			onselectview={(viewId) => {
				closePropMenu();
				panel = null;
				void load(viewId);
			}}
			oncreateview={createView}
			onrenameview={renameView}
			ondeleteview={deleteView}
			onsaveview={saveView}
			onaddfilter={addFilter}
			onremovefilter={removeFilter}
			onsethidden={setHidden}
			onshift={shift}
			onopenedit={openEditFromPanel}
			onaddprop={addProp}
			onquickadd={quickAdd}
			onsetcard={setCard}
			onaddrecord={addRecord}
		/>

		{#if view?.type === 'board'}
			{#if bset.groupBy}
				<BoardView
					db={d}
					groupBy={bset.groupBy}
					cardProps={bset.cardProps}
					canWrite={writable}
					{filtered}
					onsave={write}
					onreload={load}
					onopen={openRecord}
					ondelete={deleteRecord}
				/>
			{:else}
				<div class="noboard">
					<p>A board needs a column to sort cards by, like Status.</p>
					{#if owner}
						<button type="button" class="btn sm" onclick={() => quickAdd('status')}
							>Add a Status column</button
						>
					{/if}
				</div>
			{/if}
		{:else if view?.type === 'calendar'}
			{#if staleDate}
				<div class="noboard">
					<p>The date property is gone. Pick another one in the view settings.</p>
				</div>
			{:else if dateCol}
				<CalendarView
					db={d}
					dateProp={dateCol}
					canWrite={writable}
					{canOpen}
					{filtered}
					onreload={load}
					onopen={openRecord}
				/>
			{:else}
				<div class="noboard">
					<p>A calendar needs a column with dates.</p>
					{#if owner}
						<button type="button" class="btn sm" onclick={() => quickAdd('date')}>Add a Date column</button>
					{/if}
				</div>
			{/if}
		{:else if view?.type === 'gallery'}
			<GalleryView
				db={d}
				cardProps={cardShows}
				size={cardSize}
				{canOpen}
				onopen={openRecord}
				canWrite={writable}
				{online}
				onadd={addRecord}
			/>
		{:else}
			<DbTable
				db={d}
				{cols}
				{title}
				{owner}
				{writable}
				{openProp}
				panelAddOpen={panel === 'add'}
				{loadingMore}
				filtered={(cfg.filters ?? []).length > 0}
				{canOpen}
				onopenmenu={openColMenu}
				onaddpanel={() => toggle('add')}
				onsetvalue={setValue}
				onopen={openRecord}
				ondelete={deleteRecord}
				onadd={addRecord}
				onmore={more}
			/>
		{/if}
		{#if (view?.type === 'board' || view?.type === 'calendar' || view?.type === 'gallery') && d.rows.length < d.total}
			<p class="hint">Showing {d.rows.length} of {d.total}</p>
		{/if}
		{#if openProp}
			{@const op = prop(openProp)}
			{#if op}
				<DbColumnMenu
					bind:this={colMenu}
					prop={op}
					{ordered}
					hidden={(cfg.hidden ?? []).includes(op.id)}
					{narrow}
					anchor={openPropAnchor}
					fallbackAnchor={fallbackMenuAnchor}
					onclose={closePropMenu}
					onrename={renameProp}
					onretype={retype}
					onsetoptions={setOptions}
					onshift={shift}
					onsethidden={setHidden}
					ondelete={deleteProp}
				/>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.dbv {
		margin: 12px 0;
		font-size: 13.5px;
		white-space: normal;
	}
	.dbtitle {
		font: inherit;
		font-size: 16px;
		font-weight: 600;
		color: var(--ink);
		background: transparent;
		border: 0;
		width: 100%;
		min-height: 28px;
	}
	p.dbtitle {
		margin: 0;
	}
	.noboard {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 10px;
		padding: 24px;
		border: 1.5px dashed var(--rule);
		border-radius: 10px;
		color: var(--muted);
	}
	.noboard p {
		margin: 0;
	}
	/* phone: 48 dp hit areas (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.dbtitle {
			min-height: 48px;
		}
	}
</style>
