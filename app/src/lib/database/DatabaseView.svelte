<!-- Database block (FEATURES PG-DB / PG-RECORDS / PG-VIEWS, wireframes Database + MDb / M-DB1): view tabs (each view's
     type decides the layout — Table, Board, Calendar or Gallery), filter + sort pills, Columns, the table with
     in-place cells or the board (BoardView.svelte), calendar (CalendarView.svelte) or gallery (GalleryView.svelte),
     column menu, new row. Phone (≤700 px) = cards, or one board column at a time.
     Every action has a button or field: a board card also drags on desktop. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { askConfirm, askText } from '$lib/client/dialog.svelte';
	import { goto } from '$app/navigation';
	import { del, get, patch, post, ApiError, isNoReply, mayHaveLanded, NO_REPLY } from '$lib/client/api';
	import { backCloses } from '$lib/client/layers';
	import { isPhone } from '$lib/client/phone';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { openEditors, undoLast } from '$lib/client/undo.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import { boardDefaults, cardDefaults, cardText, dateProps, isValidFilter, NO_VALUE_OPS, OP_LABEL, OPTION_COLORS, OPS, PROP_TYPES, reconcileOptions, uniqueOptions, type Filter, type PropType, type ViewConfig } from '$lib/dbvalues'; // prettier-ignore
	import type { DatabaseDTO, DbProp, DbRow, UndoRef } from '$lib/types';
	import BoardView from './BoardView.svelte';
	import CalendarView from './CalendarView.svelte';
	import DbCell from './DbCell.svelte';
	import GalleryView from './GalleryView.svelte';
	import { uid } from '$lib/client/uid';
	import { clampTitle } from '$lib/page-rules';

	let { databaseId, access = 'view' }: { databaseId: string; access?: 'owner' | 'edit' | 'view' } = $props();

	function onDbTitleInput(e: Event) {
		const el = e.currentTarget as HTMLInputElement | null;
		if (el && !(e as InputEvent | undefined)?.isComposing) {
			const [fit, caret] = clampTitle(el.value, el.selectionStart ?? el.value.length);
			if (fit !== el.value) {
				el.value = fit;
				el.setSelectionRange(caret, caret);
			}
		}
	}
	// D-V4-35: only the page owner may change the schema or a view (those routes are owner-scoped); an edit
	// share may write records; a view share writes nothing.
	const owner = $derived(access === 'owner');
	const writable = $derived(access !== 'view');
	/** a record page exists or this viewer may make one; a view-only share cannot create it (D-V4-35) */
	const canOpen = (r: DbRow) => writable || !!r.pageId;
	const TYPE_LABEL: Record<PropType, string> = { title: 'Aa Title', text: '¶ Text', number: '# Number', date: '▦ Date', checkbox: '☑ Checkbox', select: '◉ Select', multi_select: '◎ Multi-select', url: '↗ URL' }; // prettier-ignore
	const VIEW_ICON: Record<string, string> = {
		table: '▤',
		board: '▦',
		calendar: '▦',
		gallery: '▧',
		list: '☰',
	};
	// D-V4-35: the picker offered Table and Board; card 24 adds Calendar, card 25 Gallery
	const NEW_VIEW_TYPES = [
		{ type: 'table' as const, label: 'Table', cap: 'Rows and columns' },
		{ type: 'board' as const, label: 'Board', cap: 'Cards in columns' },
		{ type: 'calendar' as const, label: 'Calendar', cap: 'By date' },
		{ type: 'gallery' as const, label: 'Gallery', cap: 'Cards with cover' },
	];

	let d = $state<DatabaseDTO | null>(null);
	let gone = $state(false);
	let panel = $state<'filter' | 'sort' | 'cols' | 'add' | 'view' | 'settings' | null>(null);
	let openProp = $state<string | null>(null);
	let openPropAnchor: HTMLElement | null = null;
	let menuEl = $state<HTMLDivElement | undefined>(undefined);
	let menuPos = $state<{ left: number; top: number; maxHeight: number }>({ left: 8, top: 8, maxHeight: 400 });
	// column menu as sheet or popup: decided when it opens, kept until it closes (a tablet keyboard shrinks the screen)
	let narrow = $state(false);
	let nf = $state<{ prop: string; op: string; value: string }>({ prop: '', op: '', value: '' });
	let ns = $state<{ prop: string; dir: 'asc' | 'desc' }>({ prop: '', dir: 'asc' });
	let np = $state('');
	let nv = $state<{ type: 'table' | 'board' | 'calendar' | 'gallery'; name: string }>({
		type: 'table',
		name: '',
	});
	// a view config save is queued per call against server-confirmed config so rapid toggles never drop one
	// and a failed save is never silently re-applied by the next queued save (#764)
	type ViewPatch = Partial<ViewConfig> | ((cur: ViewConfig) => Partial<ViewConfig>);
	let saveCount = $state(0);
	const saving = $derived(saveCount > 0);
	let viewChain: Promise<unknown> = Promise.resolve();
	const viewConfirmed = new SvelteMap<string, ViewConfig>();
	const viewOps = new SvelteMap<string, ViewPatch[]>();
	let online = $state(true);
	let loadingMore = $state(false);
	let serverOffset = 0; // #697: offset of rows loaded from the server, excluding locally added rows
	let addSeq = 0; // guards more() from overwriting d.total with a pre-add snapshot
	let addingRecord = false;
	let pendingAddKey: string | null = null; // #593: reused across retries after a lost reply
	let failedMsg = $state<string | null>(null); // #569: a failed load is a message + Retry, not an endless skeleton
	let optDraft = $state<Record<string, string | undefined>>({}); // live preview of the choices being typed

	const view = $derived(d?.views.find((v) => v.id === d?.viewId));
	const cfg = $derived<ViewConfig>(view?.config ?? {});
	const ordered = $derived.by(() => {
		if (!d) return [];
		const order = cfg.order ?? [];
		const ix = (p: DbProp) => (order.includes(p.id) ? order.indexOf(p.id) : 1e6);
		return [...d.props].sort((a, b) => ix(a) - ix(b));
	});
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

	let loadSeq = 0;
	// new rows can move the row being typed in: its box would lose the focus and the rest of the text
	let loadLater = false;
	const typing = () => !!root?.querySelector('input[data-typing]:focus');
	function onLeave() {
		if (!loadLater || typing()) return;
		loadLater = false;
		void load();
	}
	async function load(viewId: string | undefined = d?.viewId) {
		const seq = ++loadSeq;
		const q = viewId ? `&view=${viewId}` : '';
		// C10: a board, calendar or gallery asks for the 500-row cap (the table keeps 100 + Load more)
		const vt = viewId ? d?.views.find((v) => v.id === viewId)?.type : undefined;
		const want = vt === 'board' || vt === 'calendar' || vt === 'gallery' ? 500 : 100;
		try {
			let next = (await get<{ database: DatabaseDTO }>(`/api/databases/${databaseId}?limit=${want}${q}`))
				.database;
			if (seq !== loadSeq) return;
			// a default view that is a board/calendar/gallery (its Table view was deleted): one more ask, once
			const first = next.views.find((v) => v.id === next.viewId);
			const cap = first?.type === 'board' || first?.type === 'calendar' || first?.type === 'gallery';
			if (want < 500 && cap && next.rows.length < next.total) {
				next = (await get<{ database: DatabaseDTO }>(`/api/databases/${databaseId}?limit=500${q}`)).database;
				if (seq !== loadSeq) return;
			}
			if (typing()) return void (loadLater = true);
			// keep any live row whose revision is already newer than a delayed snapshot
			if (d && next.id === d.id) {
				const liveRows = new SvelteMap(d.rows.map((r) => [r.id, r]));
				next.rows = next.rows.map((r) => {
					const cur = liveRows.get(r.id);
					return cur && cur.revision !== undefined && r.revision !== undefined && cur.revision > r.revision
						? cur
						: r;
				});
			}
			const at = root?.querySelector<HTMLElement>('td :focus');
			d = next;
			serverOffset = next.rows.length;
			loadingMore = false;
			// a row that moved lets go of the focus: give it back, or the next keys go nowhere
			if (at)
				void tick().then(() => document.activeElement === document.body && at.isConnected && at.focus());
			// preserve optimistic view edits still in flight so a concurrent load never flashes stale state (#764)
			const active = d.views.find((v) => v.id === d?.viewId);
			if (active && viewOps.get(active.id)?.length) recomputeViewPreview(active.id);
			failedMsg = null;
		} catch (e) {
			if (seq !== loadSeq) return;
			loadingMore = false;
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
		const seq = loadSeq;
		const startAddSeq = addSeq;
		try {
			const r = await get<{ database: DatabaseDTO }>(
				`/api/databases/${databaseId}?limit=100&offset=${serverOffset}&view=${d.viewId}`,
			);
			// a load() meanwhile is newer than this reply
			if (seq !== loadSeq || d !== cur) return;
			// columns come with the rows: a choice added elsewhere must not be dropped by the next tick (#726)
			d.props = r.database.props;
			if (addSeq === startAddSeq) d.total = r.database.total;
			// #697: advance by server rows fetched and deduplicate so locally added rows never trigger each_key_duplicate
			serverOffset += r.database.rows.length;
			const have = new Set(d.rows.map((x) => x.id));
			d.rows.push(...r.database.rows.filter((x) => !have.has(x.id)));
		} catch (e) {
			if (seq === loadSeq && d === cur) showError(e);
		} finally {
			if (seq === loadSeq && d === cur) loadingMore = false;
		}
	}
	$effect(() => {
		void databaseId;
		pendingAddKey = null;
		serverOffset = 0;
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
		const onScroll = () => {
			if (openProp && !narrow) placeMenu();
		};
		document.addEventListener('scroll', onScroll, true);
		return () => {
			openEditors.delete(editor);
			removeEventListener('online', set);
			removeEventListener('offline', set);
			document.removeEventListener('scroll', onScroll, true);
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
	function addView() {
		nv = { type: 'table', name: '' };
		panel = panel === 'view' ? null : 'view';
	}
	async function createView() {
		const name = nv.name.trim() || NEW_VIEW_TYPES.find((t) => t.type === nv.type)?.label || 'Table';
		panel = null;
		await run(async () => {
			const r = await post<{ view: { id: string } }>(`/api/databases/${databaseId}/views`, {
				name,
				type: nv.type,
			});
			await load(r.view.id);
		}, false);
	}
	function setCard(i: number, v: string) {
		if (!d) return;
		const props = d.props;
		void saveView((c) => {
			const next = [...cardDefaults(props, c)];
			const j = next.indexOf(v); // picking the other slot's property swaps the two
			if (j >= 0 && j !== i) next[j] = next[i] ?? '';
			next[i] = v;
			return { cardProps: [...new Set(next.filter(Boolean))].slice(0, 2) };
		});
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
	function addFilter() {
		const p = prop(nf.prop);
		if (!p || !nf.op) return;
		const noValue = NO_VALUE_OPS.includes(nf.op);
		if (p.type === 'number' && !noValue && (nf.value.trim() === '' || !Number.isFinite(Number(nf.value))))
			return showError(new Error('Number filters need a number, like 40.'));
		const value =
			p.type === 'number' ? Number(nf.value) : p.type === 'checkbox' ? nf.value === 'yes' : nf.value;
		const f: Filter = noValue ? { prop: p.id, op: nf.op } : { prop: p.id, op: nf.op, value };
		void saveView((c) => ({
			filters: [...(c.filters ?? []).filter((x) => isValidFilter(x, d?.props ?? [])), f],
		}));
		panel = null;
		nf = { prop: '', op: '', value: '' };
	}
	function filterText(f: Filter) {
		const p = prop(f.prop);
		if (!p) return 'removed column';
		let v = '';
		if (!NO_VALUE_OPS.includes(f.op))
			v =
				p.type === 'checkbox'
					? f.value
						? 'checked'
						: 'unchecked'
					: cardText(p.type === 'multi_select' ? 'select' : p.type, f.value, p.config);
		return `${p.name} ${OP_LABEL[f.op] ?? f.op} ${v}`.trim();
	}

	// ---------- columns ----------
	// queued saves replay on the confirmed config, so each one names the wanted state, never "toggle" (#764)
	function setHidden(id: string, hide: boolean) {
		void saveView((c) => {
			const h = (c.hidden ?? []).filter((x) => x !== id);
			return { hidden: hide ? [...h, id] : h };
		});
	}
	/** by content, not index: an earlier queued removal may have failed and shifted the list */
	function removeFilter({ prop, op, value }: Filter) {
		void saveView((c) => {
			const all = c.filters ?? [];
			const at = all.findIndex((x) => x.prop === prop && x.op === op && x.value === value);
			return { filters: all.filter((x, j) => j !== at && isValidFilter(x, d?.props ?? [])) };
		});
	}
	function orderedIds(c: ViewConfig): string[] {
		if (!d) return [];
		const order = c.order ?? [];
		const ix = (p: DbProp) => (order.includes(p.id) ? order.indexOf(p.id) : 1e6);
		return [...d.props].sort((a, b) => ix(a) - ix(b)).map((p) => p.id);
	}
	// names where the column goes (before / after its neighbour), so a failed earlier move is not replayed (#764)
	function shift(id: string, dir: -1 | 1) {
		const seen = orderedIds(cfg);
		const next = seen[seen.indexOf(id) + dir];
		if (!next) return;
		void saveView((c) => {
			const ids = orderedIds(c).filter((x) => x !== id);
			const at = ids.indexOf(next);
			if (at < 0) return {};
			ids.splice(dir < 0 ? at : at + 1, 0, id);
			return { order: ids };
		});
		if (openProp && !narrow) void tick().then(placeMenu);
	}
	// this block's own root: one page can hold several databases with the same column names
	let root = $state<HTMLElement | undefined>(undefined);
	const header = (name: string) =>
		[...(root?.querySelectorAll<HTMLElement>('button.th') ?? [])].find((b) => b.getAttribute('aria-label') === `Column ${name}`); // prettier-ignore

	async function addProp(type: PropType) {
		const name = np.trim() || TYPE_LABEL[type].replace(/^\S+ /, '');
		np = '';
		panel = null;
		if (!(await run(() => post(`/api/databases/${databaseId}/properties`, { name, type })))) return;
		showToast(`Added column "${name}"`);
		await tick();
		header(name)?.focus();
	}
	/** one click: a Status select (To do / Doing / Done) for a board, a Date column for a calendar */
	async function quickAdd(kind: 'status' | 'date') {
		const body =
			kind === 'date'
				? { name: 'Date', type: 'date' }
				: {
						name: 'Status',
						type: 'select',
						config: {
							options: ['To do', 'Doing', 'Done'].map((label, i) => ({
								id: uid().slice(0, 8),
								label,
								color: OPTION_COLORS[i % OPTION_COLORS.length] as string,
							})),
						},
					};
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
		optDraft[p.id] = undefined;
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
	/** chips under the choices box: what the typed text will become (existing colours kept, duplicates dropped) */
	const previewOpts = (p: DbProp) => {
		let n = 0;
		return reconcileOptions(p.config.options ?? [], optDraft[p.id] ?? '', () => `preview${n++}`);
	};
	function deleteProp(id: string) {
		closePropMenu();
		let undo: UndoRef | undefined;
		void confirmed(async (c) => {
			({ undo } = await del<{ undo?: UndoRef }>(`/api/database-properties/${id}${c ? '?confirm=1' : ''}`));
		}).then((ok) => ok && undoToast('Column deleted', undo));
	}
	function placeMenu() {
		if (!openPropAnchor || narrow) return;
		const live = document.contains(openPropAnchor)
			? openPropAnchor
			: root?.querySelector<HTMLElement>('.tools button');
		if (!live) return;
		const r = live.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const mw = menuEl?.offsetWidth || 240;
		const mh = menuEl?.scrollHeight || 300;
		const maxHeight = Math.max(120, vh - 16);
		const wantH = Math.min(mh, maxHeight);
		let top = r.bottom + 4;
		if (top + wantH > vh - 8) {
			if (r.top - 4 - wantH >= 8) top = r.top - 4 - wantH;
			else top = Math.max(8, vh - wantH - 8);
		}
		top = Math.max(8, top);
		const left = Math.max(8, Math.min(r.left, vw - mw - 8));
		menuPos = { left, top, maxHeight };
	}
	// content that grows (Text -> Select adds Choices) places the menu again; placing changes no size, so no loop
	function replaceOnResize(node: HTMLElement) {
		const ro = new ResizeObserver(() => placeMenu());
		ro.observe(node);
		return { destroy: () => ro.disconnect() };
	}
	async function openColMenu(id: string, anchor: HTMLElement | null) {
		if (openProp === id) {
			closePropMenu();
			return;
		}
		panel = null;
		openPropAnchor = anchor;
		openProp = id;
		narrow = isPhone();
		if (!narrow) {
			placeMenu();
			await tick();
			placeMenu();
			menuEl?.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
		}
	}
	function closePropMenu(restoreFocus = false) {
		// save typed text first (its change event): Esc and Back remove the box while it still has the focus
		const act = document.activeElement;
		if (act instanceof HTMLInputElement && act.closest('.pmenu') && root?.contains(act)) act.blur();
		const anchor = openPropAnchor;
		if (openProp) optDraft[openProp] = undefined;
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
	/** answered saves of a record, oldest first: revision sent -> revision after, and the new name of a rename */
	const own: Record<string, { sent?: number; to?: number; title?: unknown }[]> = {};
	/** the row as it is on screen now, and how many own saves were answered by then */
	function see(r: DbRow, p: DbProp) {
		const row = d?.rows.find((x) => x.id === r.id) ?? r;
		return { revision: row.revision, title: row.values[p.id] ?? null, from: own[r.id]?.length ?? 0 };
	}
	const edits: Record<string, ReturnType<typeof see> | undefined> = {}; // cells being typed in
	/** every cell write of this view, table and board: one queue per record, each held to the row it was made on */
	function write(r: DbRow, p: DbProp, v: unknown): Promise<Written> {
		const seen = edits[`${r.id} ${p.id}`] ?? see(r, p);
		edits[`${r.id} ${p.id}`] = undefined;
		const next = (saves[r.id] ?? Promise.resolve()).then(async () => {
			let sent = seen.revision;
			let was: unknown = seen.title;
			// only this view's own saves move it on: a row loaded meanwhile may hold someone else's change
			for (const o of (own[r.id] ?? []).slice(seen.from)) {
				if (o.sent !== sent) continue;
				sent = o.to;
				if ('title' in o) was = o.title;
			}
			const rename = p.type === 'title';
			const out = await patch<Written>(`/api/database-records/${r.id}`, {
				values: { [p.id]: v },
				...(sent !== undefined ? { revision: sent } : {}),
				...(rename ? { titleWas: was } : {}),
			});
			const live = d?.rows.find((x) => x.id === r.id) ?? r;
			// a rename can pass over other cells changed elsewhere: they are not on screen, so keep the old revision
			const passed = rename && sent !== undefined && (out.revision ?? 0) > sent + 1;
			(own[r.id] ??= []).push({
				sent,
				to: passed ? sent : (out.revision ?? sent),
				...(rename ? { title: out.values[p.id] ?? null } : {}),
			});
			const stale = live.revision !== undefined && out.revision !== undefined && live.revision > out.revision;
			if (!stale) {
				if (out.revision !== undefined && !passed) live.revision = out.revision;
				live.values[p.id] = out.values[p.id];
				live.invalid = live.invalid?.filter((x) => x !== p.id);
			}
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
	async function addRecord() {
		if (addingRecord) return;
		addingRecord = true;
		const wasRetry = pendingAddKey !== null;
		const key = pendingAddKey ?? (pendingAddKey = uid());
		try {
			const r = await post<{ row: DbRow }>(
				`/api/databases/${databaseId}/records`,
				{},
				{ 'x-idempotency-key': key },
			);
			pendingAddKey = null;
			if (wasRetry) {
				await load();
			} else if (d && !d.rows.some((x) => x.id === r.row.id)) {
				d.rows.push(r.row);
				d.total++;
				addSeq++;
			}
		} catch (e) {
			// #593: the POST may have landed with its reply lost: keep the key so retrying replays instead of duplicating
			await load();
			if (isNoReply(e)) {
				showToast(NO_REPLY, { kind: 'error' });
			} else {
				if (!mayHaveLanded(e)) pendingAddKey = null;
				showError(e);
			}
		} finally {
			addingRecord = false;
		}
	}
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
	const toggle = (p: typeof panel) => {
		if (panel !== p) closePropMenu();
		panel = panel === p ? null : p;
	};
</script>

<svelte:window
	onkeydown={onWindowKey}
	onpointerdown={onWindowDown}
	onpointerup={onWindowUp}
	onclick={onWindowClick}
	onresize={() => openProp && !narrow && placeMenu()}
/>

{#snippet viewActions()}
	{#if owner}
		<div class="colrow">
			<button type="button" class="btn sm" onclick={renameView}>Rename view</button>
			{#if d && d.views.length > 1}
				<button type="button" class="btn sm danger" onclick={deleteView}>Delete view</button>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet propSettings(p: DbProp)}
	<label
		>Name
		<input value={p.name} maxlength="100" onchange={(e) => renameProp(p, e.currentTarget.value)} /></label
	>
	{#if p.type !== 'title'}
		<label
			>Type
			<select value={p.type} onchange={(e) => retype(p, e.currentTarget)}>
				{#each PROP_TYPES.filter((t) => t !== 'title') as t (t)}
					<option value={t}>{TYPE_LABEL[t]}</option>
				{/each}
			</select></label
		>
	{/if}
	{#if p.type === 'select' || p.type === 'multi_select'}
		<label
			>Choices, separated by commas
			<input
				value={uniqueOptions(p.config.options)
					.map((o) => o.label)
					.join(', ')}
				placeholder="Light, Moderate, Heavy"
				oninput={(e) => (optDraft[p.id] = e.currentTarget.value)}
				onchange={(e) => setOptions(p, e.currentTarget.value, e.currentTarget)}
			/></label
		>
		{#if optDraft[p.id] !== undefined}
			<div class="prev" aria-hidden="true">
				{#each previewOpts(p) as o (o.label)}
					<span class="pchip" style="background: var(--{o.color}-bg); color: var(--{o.color}-ink)"
						>{o.label}</span
					>
				{/each}
			</div>
		{/if}
	{/if}
	{@const pIdx = ordered.findIndex((x) => x.id === p.id)}
	<div class="colrow">
		<button type="button" class="btn sm" disabled={pIdx <= 0} onclick={() => shift(p.id, -1)}>← Move</button>
		<button
			type="button"
			class="btn sm"
			disabled={pIdx === -1 || pIdx >= ordered.length - 1}
			onclick={() => shift(p.id, 1)}>Move →</button
		>
	</div>
	{#if p.type !== 'title'}
		<div class="colrow">
			<button
				type="button"
				class="btn sm"
				onclick={() => {
					const id = p.id;
					const hide = !(cfg.hidden ?? []).includes(id);
					closePropMenu();
					setHidden(id, hide);
				}}>{(cfg.hidden ?? []).includes(p.id) ? 'Show' : 'Hide'}</button
			>
			<button type="button" class="btn sm danger" onclick={() => deleteProp(p.id)}>Delete…</button>
		</div>
	{/if}
{/snippet}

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
	<section
		class="dbv"
		aria-label="Database {d.title || 'Untitled'}"
		data-db={d.id}
		bind:this={root}
		onfocusout={onLeave}
	>
		{#if owner}
			<input
				class="dbtitle"
				aria-label="Database name"
				placeholder="Untitled database"
				value={d.title}
				oninput={onDbTitleInput}
				oncompositionend={onDbTitleInput}
				onchange={(e) => {
					const t = e.currentTarget.value;
					void run(() => patch(`/api/databases/${databaseId}`, { title: t }));
				}}
			/>
		{:else}
			<p class="dbtitle">{d.title || 'Untitled database'}</p>
		{/if}
		<!-- owner review (Notion-like): one toolbar — views on the left, tools on the right, New on the end;
		     filters/sorts in use show as pills under it; view rename/delete live in ⚙ -->
		<div class="tabs">
			<span class="vlab">View:</span>
			<div class="tl" role="tablist" aria-label="Views">
				{#each d.views as v (v.id)}
					<button
						type="button"
						role="tab"
						aria-selected={v.id === d.viewId}
						onclick={() => {
							closePropMenu();
							panel = null;
							void load(v.id);
						}}>{VIEW_ICON[v.type] ?? '▤'} {v.name}</button
					>
				{/each}
			</div>
			{#if owner}
				<button
					type="button"
					class="soft"
					title="Add a view: table, board, calendar or gallery"
					aria-expanded={panel === 'view'}
					onclick={addView}>+ Add view</button
				>
			{/if}
			<span class="grow"></span>
			<div class="tools">
				{#if owner}
					<button
						type="button"
						class="tool"
						aria-expanded={panel === 'filter'}
						onclick={() => toggle('filter')}>+ Filter</button
					>
					<button type="button" class="tool" aria-expanded={panel === 'sort'} onclick={() => toggle('sort')}
						>+ Sort</button
					>
					<button type="button" class="tool" aria-expanded={panel === 'add'} onclick={() => toggle('add')}
						>+ Column</button
					>
					<button type="button" class="tool" aria-expanded={panel === 'cols'} onclick={() => toggle('cols')}
						>Show/hide columns</button
					>
				{/if}
				{#if access !== 'edit'}
					<button
						type="button"
						class="tool"
						aria-label="View settings"
						title="View settings"
						aria-expanded={panel === 'settings'}
						onclick={() => toggle('settings')}>⚙</button
					>
				{/if}
				{#if writable}
					<button
						type="button"
						class="btn sm primary"
						disabled={view?.type === 'gallery' && !online}
						aria-label="New record"
						onclick={addRecord}>New</button
					>
				{/if}
			</div>
		</div>

		{#if (cfg.filters ?? []).length || (cfg.sort && prop(cfg.sort.prop))}
			<div class="bar">
				{#each cfg.filters ?? [] as f, i (i)}
					{#if owner}
						<button
							type="button"
							class="pill on"
							aria-label="Remove filter: {filterText(f)}"
							onclick={() => removeFilter(f)}>{filterText(f)} ✕</button
						>
					{:else}
						<span class="pill on">{filterText(f)}</span>
					{/if}
				{/each}
				{#if cfg.sort && prop(cfg.sort.prop)}
					{#if owner}
						<button
							type="button"
							class="pill on"
							aria-label="Remove sort: {prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'}"
							onclick={() => saveView({ sort: null })}
							>{prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'} ✕</button
						>
					{:else}
						<span class="pill on">{prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'}</span>
					{/if}
				{/if}
				{#if owner && (cfg.filters ?? []).length > 1}
					<button type="button" class="pill" onclick={() => saveView({ filters: [] })}>Clear all</button>
					<button
						type="button"
						class="pill"
						title="Switch how filters combine"
						onclick={() => saveView({ conj: cfg.conj === 'or' ? 'and' : 'or' })}
						>{cfg.conj === 'or' ? 'Any filter can match' : 'All filters must match'}</button
					>
				{/if}
			</div>
		{/if}
		{#if view?.type === 'gallery' && !online}
			<p class="hint" role="status">You're offline</p>
		{/if}

		{#if panel === 'filter'}
			{@const fp = prop(nf.prop)}
			<form
				class="panel"
				use:backCloses={() => (panel = null)}
				onsubmit={(e) => {
					e.preventDefault();
					addFilter();
				}}
			>
				<select
					aria-label="Filter column"
					bind:value={nf.prop}
					onchange={() => {
						nf.op = OPS[prop(nf.prop)?.type ?? 'text'][0] ?? '';
						const t = prop(nf.prop);
						nf.value =
							t?.type === 'select' || t?.type === 'multi_select' ? (t.config.options?.[0]?.id ?? '') : '';
					}}
				>
					<option value="" disabled>Choose a column</option>
					{#each d.props as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
				{#if fp}
					<select aria-label="Filter rule" bind:value={nf.op}>
						{#each OPS[fp.type] as o (o)}<option value={o}>{OP_LABEL[o]}</option>{/each}
					</select>
					{#if !NO_VALUE_OPS.includes(nf.op)}
						{#if fp.type === 'checkbox'}
							<select aria-label="Filter value" bind:value={nf.value}>
								<option value="yes">checked</option>
								<option value="">unchecked</option>
							</select>
						{:else if fp.type === 'select' || fp.type === 'multi_select'}
							<select aria-label="Filter value" bind:value={nf.value}>
								{#each uniqueOptions(fp.config.options) as o (o.id)}<option value={o.id}>{o.label}</option
									>{/each}
							</select>
						{:else}
							<input
								aria-label="Filter value"
								type={fp.type === 'date' ? 'date' : 'text'}
								inputmode={fp.type === 'number' ? 'decimal' : undefined}
								bind:value={nf.value}
							/>
						{/if}
					{/if}
					<button class="btn sm" type="submit">Add filter</button>
				{/if}
			</form>
		{:else if panel === 'sort'}
			<form
				class="panel"
				use:backCloses={() => (panel = null)}
				onsubmit={(e) => {
					e.preventDefault();
					if (ns.prop) void saveView({ sort: { ...ns } });
					panel = null;
				}}
			>
				<select aria-label="Sort column" bind:value={ns.prop}>
					<option value="" disabled>Choose a column</option>
					{#each d.props as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
				<select aria-label="Sort direction" bind:value={ns.dir}>
					<option value="asc">Ascending ↑</option>
					<option value="desc">Descending ↓</option>
				</select>
				<button class="btn sm" type="submit">Sort</button>
			</form>
		{:else if panel === 'cols'}
			<div class="panel col" role="group" aria-label="Columns" use:backCloses={() => (panel = null)}>
				{#each ordered as p, i (p.id)}
					<div class="colrow">
						<label
							><input
								type="checkbox"
								data-undo
								checked={!(cfg.hidden ?? []).includes(p.id)}
								disabled={p.type === 'title'}
								onchange={(e) => setHidden(p.id, !e.currentTarget.checked)}
							/>
							{p.name}</label
						>
						<button
							type="button"
							class="mini editbtn"
							aria-label="Edit {p.name}"
							onclick={(e) => {
								const anchor = isPhone()
									? e.currentTarget
									: (header(p.name) ??
										root?.querySelector<HTMLElement>('.tools button[aria-expanded="true"]') ??
										e.currentTarget);
								panel = null;
								void openColMenu(p.id, anchor);
							}}>Edit</button
						>
						<button
							type="button"
							class="mini"
							aria-label="Move {p.name} left"
							disabled={i === 0}
							onclick={() => shift(p.id, -1)}>←</button
						>
						<button
							type="button"
							class="mini"
							aria-label="Move {p.name} right"
							disabled={i === ordered.length - 1}
							onclick={() => shift(p.id, 1)}>→</button
						>
					</div>
				{/each}
			</div>
		{:else if panel === 'add'}
			<div class="panel col" role="group" aria-label="Add property" use:backCloses={() => (panel = null)}>
				<p class="hint">Name it, then pick a type to add it.</p>
				<input
					aria-label="Property name"
					placeholder="Column name (optional)"
					maxlength="100"
					bind:value={np}
				/>
				<div class="types">
					{#each PROP_TYPES.filter((t) => t !== 'title') as t (t)}
						<button type="button" onclick={() => addProp(t)}>{TYPE_LABEL[t]}</button>
					{/each}
				</div>
			</div>
		{:else if panel === 'view'}
			<form
				class="panel col"
				role="group"
				aria-label="New view"
				use:backCloses={() => (panel = null)}
				onsubmit={(e) => {
					e.preventDefault();
					void createView();
				}}
			>
				<p class="hint">Show this data as…</p>
				<div class="types">
					{#each NEW_VIEW_TYPES as t (t.type)}
						<div class="vt">
							<button type="button" aria-pressed={nv.type === t.type} onclick={() => (nv.type = t.type)}
								>{t.label}</button
							>
							<small>{t.cap}</small>
						</div>
					{/each}
				</div>
				<input
					aria-label="View name"
					placeholder={nv.type === 'board'
						? 'Board'
						: nv.type === 'calendar'
							? 'Calendar'
							: nv.type === 'gallery'
								? 'Gallery'
								: 'Table'}
					maxlength="60"
					bind:value={nv.name}
				/>
				<button class="btn sm primary" type="submit">Add view</button>
			</form>
		{:else if panel === 'settings' && (!view || view.type === 'table')}
			<div
				class="panel col vset"
				role="group"
				aria-label="View settings"
				use:backCloses={() => (panel = null)}
			>
				{@render viewActions()}
				{#if !owner}<p class="hint">Only the page owner changes views.</p>{/if}
			</div>
		{:else if panel === 'settings' && view?.type === 'board'}
			<div
				class="panel col vset"
				role="group"
				aria-label="View settings"
				use:backCloses={() => (panel = null)}
			>
				{@render viewActions()}
				<label
					>Group by
					<select
						aria-label="Group by"
						disabled={!owner || saving}
						value={bset.groupBy}
						onchange={(e) => saveView({ groupBy: e.currentTarget.value })}
					>
						{#each selectProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
				</label>
				<label
					>Card shows
					<select
						aria-label="Card shows 1"
						disabled={!owner || saving}
						value={bset.cardProps[0] ?? ''}
						onchange={(e) => setCard(0, e.currentTarget.value)}
					>
						{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
					<select
						aria-label="Card shows 2"
						disabled={!owner || saving}
						value={bset.cardProps[1] ?? ''}
						onchange={(e) => setCard(1, e.currentTarget.value)}
					>
						<option value="">None</option>
						{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
				</label>
			</div>
		{:else if panel === 'settings' && view?.type === 'calendar'}
			<div
				class="panel col vset"
				role="group"
				aria-label="View settings"
				use:backCloses={() => (panel = null)}
			>
				{@render viewActions()}
				{#if dateCols.length}
					<label
						>Date property
						<select
							aria-label="Date property"
							disabled={!owner || saving}
							value={dateCol}
							onchange={(e) => saveView({ dateProp: e.currentTarget.value })}
						>
							{#if staleDate}<option value={cfg.dateProp} disabled>(gone)</option>{/if}
							{#each dateCols as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
						</select>
					</label>
				{:else}
					<p class="hint">A calendar needs a column with dates.</p>
					{#if owner}
						<button type="button" class="btn sm" onclick={() => quickAdd('date')}>Add a Date column</button>
					{/if}
				{/if}
			</div>
		{:else if panel === 'settings' && view?.type === 'gallery'}
			<div
				class="panel col vset"
				role="group"
				aria-label="View settings"
				use:backCloses={() => (panel = null)}
			>
				{@render viewActions()}
				<label
					>Card size
					<select
						aria-label="Card size"
						disabled={!owner || saving}
						value={cardSize}
						onchange={(e) =>
							saveView({
								// a deleted Card shows pick must not 400 the size save: write the sanitised pair too
								cardProps: cardShows,
								cardSize: e.currentTarget.value as 's' | 'm' | 'l',
							})}
					>
						<option value="s">S</option>
						<option value="m">M</option>
						<option value="l">L</option>
					</select>
				</label>
				<label
					>Card shows
					<select
						aria-label="Card shows 1"
						disabled={!owner || saving}
						value={cardShows[0] ?? ''}
						onchange={(e) => setCard(0, e.currentTarget.value)}
					>
						{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
					<select
						aria-label="Card shows 2"
						disabled={!owner || saving}
						value={cardShows[1] ?? ''}
						onchange={(e) => setCard(1, e.currentTarget.value)}
					>
						<option value="">None</option>
						{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
				</label>
			</div>
		{/if}

		{#if view?.type === 'board'}
			{#if bset.groupBy}
				<BoardView
					db={d}
					groupBy={bset.groupBy}
					cardProps={bset.cardProps}
					canWrite={writable}
					filtered={(cfg.filters ?? []).length > 0 || !!cfg.sort}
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
					filtered={(cfg.filters ?? []).length > 0 || !!cfg.sort}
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
			<div class="scroll">
				<table>
					<thead>
						<tr>
							{#each cols as p (p.id)}
								<th>
									{#if owner}
										<button
											type="button"
											class="th"
											aria-expanded={openProp === p.id}
											aria-label="Column {p.name}"
											data-ico={TYPE_LABEL[p.type].split(' ')[0]}
											onclick={(e) => void openColMenu(p.id, e.currentTarget)}>{p.name}</button
										>
									{:else}
										<span class="th" data-ico={TYPE_LABEL[p.type].split(' ')[0]}>{p.name}</span>
									{/if}
								</th>
							{/each}
							<th class="act">
								{#if owner}
									<button
										type="button"
										class="th"
										aria-label="Add property"
										aria-expanded={panel === 'add'}
										onclick={() => toggle('add')}>+</button
									>
								{/if}
							</th>
						</tr>
					</thead>
					<tbody>
						{#each d.rows as r (r.id)}
							<tr>
								{#each cols as p (p.id)}
									<td data-label={p.name} class:ttl={p.type === 'title'}>
										<DbCell
											prop={p}
											value={r.values[p.id] ?? null}
											invalid={r.invalid?.includes(p.id)}
											label="{p.name} of {title(r)}"
											readonly={!writable}
											onedit={() => (edits[`${r.id} ${p.id}`] = see(r, p))}
											onsave={(v) => setValue(r, p, v)}
										/>
									</td>
								{/each}
								<td class="act">
									<button
										type="button"
										class="mini open-row"
										aria-label="Open {title(r)} as page"
										disabled={!canOpen(r)}
										onclick={() => openRecord(r)}>Open</button
									>
									{#if writable}
										<button
											type="button"
											class="mini"
											aria-label="Delete {title(r)}"
											title="Delete row"
											onclick={() => deleteRecord(r)}>✕</button
										>
									{/if}
								</td>
							</tr>
						{/each}
						{#if d.total === 0 && !d.rows.length}
							<tr class="empty"
								><td colspan={cols.length + 1}
									><p>
										{writable
											? 'Nothing here yet. Add your first row to start. Each row is also its own page.'
											: 'This database has no rows yet.'}
									</p>
									{#if writable}<button type="button" class="btn sm primary" onclick={addRecord}
											>Add first row</button
										>{/if}</td
								></tr
							>
						{:else if writable}
							<tr class="new"
								><td colspan={cols.length + 1}
									><button type="button" class="soft" onclick={addRecord}>+ New</button></td
								></tr
							>
						{/if}
						{#if loadingMore}
							{#each [0, 1] as i (i)}
								<tr aria-hidden="true"
									><td colspan={cols.length + 1}><div class="lt-skel" style="height: 24px"></div></td></tr
								>
							{/each}
						{/if}
					</tbody>
				</table>
			</div>
			<div class="hint foot">
				{#if d.rows.length < d.total}
					Showing {d.rows.length} of {d.total}{(cfg.filters ?? []).length ? ' (filtered)' : ''} ·
					<button type="button" class="btn sm" disabled={loadingMore} onclick={more}
						>Load {Math.min(100, d.total - d.rows.length)} more</button
					>
				{:else}
					{d.total} row{d.total === 1 ? '' : 's'}{(cfg.filters ?? []).length
						? d.total === 1
							? ' matches the filters'
							: ' match the filters'
						: ''}
				{/if}
			</div>
		{/if}
		{#if (view?.type === 'board' || view?.type === 'calendar' || view?.type === 'gallery') && d.rows.length < d.total}
			<p class="hint">Showing {d.rows.length} of {d.total}</p>
		{/if}
		{#if openProp}
			{@const op = prop(openProp)}
			{#if op}
				{#if narrow}
					<BottomSheet label="{op.name} column settings" onclose={() => closePropMenu()}>
						<div class="pmenu sheet-inner">
							{#key openProp}{@render propSettings(op)}{/key}
						</div>
					</BottomSheet>
				{:else}
					<div
						class="pmenu"
						role="group"
						aria-label="{op.name} column settings"
						bind:this={menuEl}
						use:backCloses={() => closePropMenu(true)}
						use:replaceOnResize
						style:left="{menuPos.left}px"
						style:top="{menuPos.top}px"
						style:max-height="{menuPos.maxHeight}px"
					>
						<!-- own inputs per column: a late answer for one never writes into another's box -->
						{#key openProp}{@render propSettings(op)}{/key}
					</div>
				{/if}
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
	.tabs,
	.bar,
	.panel,
	.colrow {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.tabs {
		border-bottom: 1.5px solid var(--rule);
		margin-bottom: 10px;
		gap: 2px;
	}
	.tl {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
	}
	.tabs button {
		font: inherit;
		font-weight: 600;
		color: var(--ink);
		background: transparent;
		border: 0;
		border-bottom: 2.5px solid transparent;
		padding: 6px 10px;
		min-height: 32px;
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		border-bottom-color: var(--ink);
	}
	.tabs .soft,
	.soft {
		font: inherit;
		font-weight: 500;
		color: var(--muted);
		background: transparent;
		border: 0;
		min-height: 28px;
		padding: 0 8px;
		cursor: pointer;
	}
	.grow {
		flex: 1;
	}
	.vlab {
		font-size: 12px;
		color: var(--quiet);
		padding: 0 4px;
	}
	.vt {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.vt small {
		color: var(--muted);
		font-size: 11.5px;
	}
	.prev {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.pchip {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
	}
	tr.empty td {
		padding: 24px 12px;
		white-space: normal;
		color: var(--muted);
	}
	tr.empty p {
		margin: 0 0 10px;
	}
	.bar {
		margin-bottom: 10px;
	}
	.pill {
		font: inherit;
		font-size: 12.5px;
		color: var(--ink);
		background: var(--card);
		border: 1.5px dashed var(--muted);
		border-radius: 999px;
		min-height: 28px;
		padding: 0 10px;
		cursor: pointer;
	}
	.pill.on {
		animation: lt-fade 140ms var(--ease) both; /* opacity only: no scale, so 48 dp checks never catch it small */
		border-style: solid;
		border-color: var(--ink);
		background: var(--pill);
		color: var(--pill-ink);
	}
	.panel {
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		padding: 10px;
		margin-bottom: 10px;
	}
	.panel.col {
		flex-direction: column;
		align-items: stretch;
	}
	.panel input:not([type='checkbox']),
	.panel select,
	.pmenu input,
	.pmenu select {
		font: inherit;
		min-height: 30px;
		padding: 0 8px;
		border: 1.5px solid var(--border);
		border-radius: 8px;
		background: var(--card);
		color: var(--ink);
	}
	.colrow label {
		flex: 1;
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.types {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
		gap: 6px;
		align-items: start;
		align-content: start;
	}
	.types button {
		font: inherit;
		text-align: left;
		background: var(--pill);
		color: var(--pill-ink);
		border: 1px solid var(--rule);
		border-radius: 8px;
		min-height: 32px;
		padding: 0 8px;
		cursor: pointer;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
	}
	.tool {
		font: inherit;
		font-size: 13px;
		color: var(--quiet);
		background: transparent;
		border: 0;
		border-radius: 6px;
		min-height: 28px;
		padding: 0 8px;
		cursor: pointer;
	}
	.tool:hover,
	.tool[aria-expanded='true'] {
		background: var(--hover);
		color: var(--ink);
	}
	@media (hover: hover) and (pointer: fine) {
		tbody tr td.act .mini {
			opacity: 0;
			transition: opacity 100ms;
		}
		tbody tr td.act .mini.open-row {
			opacity: 0.65;
		}
		tbody tr:hover td.act .mini,
		tbody tr:focus-within td.act .mini {
			opacity: 1;
		}
	}
	.mini {
		font: inherit;
		font-size: 12px;
		min-width: 24px;
		min-height: 24px;
		color: var(--ink);
		background: transparent;
		border: 1px solid var(--rule);
		border-radius: 6px;
		cursor: pointer;
	}
	.scroll {
		overflow-x: auto;
		scrollbar-width: none;
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		min-height: 120px;
	}
	.scroll::-webkit-scrollbar {
		display: none;
	}
	section.dbv table {
		border-collapse: collapse;
		table-layout: auto;
		width: 100%;
		margin: 0;
	}
	section.dbv th,
	section.dbv td {
		border: 0;
		border-bottom: 1px solid var(--rule);
		padding: 4px 8px;
		text-align: left;
		vertical-align: top;
		white-space: nowrap;
		min-width: 90px;
	}
	section.dbv th {
		position: relative;
		border-bottom: 1.5px solid var(--ink);
	}
	.th::before {
		content: attr(data-ico) ' '; /* icon kept out of the text so "Column X" holds all visible text */
	}
	.th {
		font: inherit;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted);
		background: transparent;
		border: 0;
		min-height: 28px;
		min-width: 24px;
		cursor: pointer;
	}
	span.th {
		cursor: default;
	}
	section.dbv th.act,
	section.dbv td.act {
		min-width: 0;
		width: 1%;
	}
	section.dbv td.ttl {
		font-weight: 600;
		min-width: 200px;
	}
	.pmenu {
		position: fixed;
		z-index: 40;
		width: 240px;
		overflow-y: auto;
		background: var(--card);
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		padding: 10px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		white-space: normal;
		font-weight: 400;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.16);
	}
	.pmenu.sheet-inner {
		position: static;
		z-index: auto;
		width: auto;
		max-height: none;
		overflow: visible;
		background: transparent;
		border: 0;
		border-radius: 0;
		padding: 0 0 8px;
		box-shadow: none;
	}
	.pmenu input,
	.pmenu select {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
	}
	.editbtn {
		padding: 0 8px;
	}
	.pmenu label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 12px;
		color: var(--muted);
	}
	.foot {
		margin-top: 6px;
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
	.vset label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 12px;
		color: var(--muted);
	}
	.types button[aria-pressed='true'] {
		border-color: var(--ink);
		background: var(--pill);
		color: var(--pill-ink);
		font-weight: 600;
	}
	/* phone: 48 dp hit areas (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.dbtitle,
		.tabs button,
		.tabs .soft,
		.soft,
		.pill,
		.types button,
		.th,
		.mini,
		.colrow label,
		.panel input:not([type='checkbox']),
		.panel select,
		.pmenu input,
		.pmenu select,
		.pmenu .btn {
			min-height: 48px;
		}
		.tool {
			min-height: 48px;
		}
		.mini,
		.th,
		.soft,
		.tool {
			min-width: 48px;
		}
		.panel.col .colrow {
			min-width: 0;
			max-width: 100%;
			box-sizing: border-box;
		}
		.panel.col .colrow label {
			flex: 1 0 100%;
			min-width: 0;
			overflow-wrap: anywhere;
		}
	}
	@media (max-width: 699px) {
		.vlab {
			display: none;
		}
	}
	@media (max-width: 699px) {
		/* MDb: one card per record */
		thead {
			display: none;
		}
		.scroll {
			border: 0;
		}
		tr {
			display: block;
			border: 1.5px solid var(--ink);
			border-radius: 12px;
			padding: 8px;
			margin-bottom: 8px;
		}
		tr.new {
			border-style: dashed;
		}
		section.dbv td {
			display: flex;
			gap: 8px;
			align-items: center;
			border: 0;
			white-space: normal;
			width: auto;
			min-width: 0;
		}
		section.dbv td.ttl {
			min-width: 0;
		}
		td[data-label]::before {
			content: attr(data-label);
			flex: 0 0 90px;
			font-size: 12px;
			color: var(--muted);
		}
		td.ttl::before {
			display: none;
		}
		section.dbv td.act {
			width: auto; /* the table's 1% column width would squeeze "Open" in a card */
		}
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		button.th {
			max-width: 14em;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}
</style>
