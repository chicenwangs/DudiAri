<!-- One page: breadcrumbs, title, ⋯ menu (pin, move, export markdown, archive, delete, copy link), "Archived · Restore" bar, editor. -->
<script lang="ts">
	import { clampTitle, cutTitle } from '$lib/page-rules';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { leave } from '$lib/client/layers';
	import { menu as menuLayer } from '$lib/client/modal';
	import { beforeNavigate, goto } from '$app/navigation';
	import { askConfirm } from '$lib/client/dialog.svelte';
	import { invalidateAll, refreshing } from '$lib/client/refresh';
	import {
		del,
		get,
		patch,
		post,
		apiFetch,
		ApiError,
		failedText,
		NO_UNDO,
		onSignedOut,
		apiRaw,
	} from '$lib/client/api';
	import { dropPageDraft, pageDraft } from '$lib/client/offline';
	import { takeFocusTitle, takeStarterHint } from '$lib/client/newPage';
	import { copyText } from '$lib/client/clipboard';
	import { closeToast, showError, showToast, toast } from '$lib/client/toast.svelte';
	import { openEditors, undoLast } from '$lib/client/undo.svelte';
	import { saveLine, type SaveLine } from '$lib/client/page-saves';
	import PageEditor from '$lib/editor/PageEditor.svelte';
	import DbCell from '$lib/database/DbCell.svelte';
	import ShareDialog from '$lib/components/ShareDialog.svelte';
	import IconPicker from '$lib/components/IconPicker.svelte';
	import LocalGraph from '$lib/components/LocalGraph.svelte';
	import { resolveFeatures } from '$lib/features';
	import MarkdownImport from '$lib/components/MarkdownImport.svelte';
	import PagePdfDialog from '$lib/components/PagePdfDialog.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import { isPhone } from '$lib/client/phone';
	import { isApp } from '$lib/client/native';
	import { DEFAULT_TZ } from '$lib/time';
	import { uid } from '$lib/client/uid';
	import { forgetStoredPage } from '$lib/client/offline';
	import type { PageDTO, PageNode, BacklinkDTO, UndoRef } from '$lib/types';

	let { data } = $props();
	const pg = $derived(data.page as PageDTO);
	const tree = $derived(data.tree as PageNode[]);
	const backlinks = $derived(data.backlinks as BacklinkDTO[]);
	const phone = isPhone(); // the menu opens after mount: the phone sheet vs the desktop popover
	let title = $state('');
	/** worst last: the status bar shows the worse of the title's and the text's state */
	const STATES = ['idle', 'saved', 'saving', 'failed', 'conflict'] as const;
	type SaveState = (typeof STATES)[number];
	let titleState = $state<SaveState>('idle');
	let bodyState = $state<SaveState>('idle');
	const saveState = $derived(
		STATES[Math.max(STATES.indexOf(titleState), STATES.indexOf(bodyState))] ?? 'idle',
	);
	// one save line per page: a refresh of the same page must not hand it a newer revision
	const pageId = $derived(pg.id);
	const line = $derived.by(() => {
		void pageId;
		return untrack(() => saveLine(pg));
	});
	$effect(() => {
		const fresh = pg;
		untrack(() => line.sync(fresh, titleDirty));
	});
	/** C2: open by default at 1-5 rows, closed above 5 (a page change resets it) */
	// svelte-ignore state_referenced_locally
	let blOpen = $state(backlinks.length > 0 && backlinks.length <= 5);
	let editor: PageEditor | undefined = $state();
	let menu = $state(false);
	let moving = $state(false);
	let sharing = $state(false);
	let iconOpen = $state(false);
	let localOpen = $state(false);
	let importing = $state(false);
	let exporting = $state(false);
	let pdfOpen = $state(false);
	let copied = $state(false);
	let online = $state(true);
	let mdExport = $state<string | null>(null);
	let mdExportCols = $state(false);
	let duping = $state(false);
	let templating = $state(false);
	let iconBtn: HTMLButtonElement | undefined = $state();
	// card 31 (D-V4-47): the cover banner, its hidden picker and busy state
	let coverBtn: HTMLButtonElement | undefined = $state();
	let coverArea: HTMLDivElement | undefined = $state();
	let coverInput: HTMLInputElement | undefined = $state();
	const coverBusyOn = new SvelteSet<string>(); // the pages whose cover is being saved
	const coverBusy = $derived(coverBusyOn.has(pg.id));
	const coverUrl = $derived(pg.coverAttachmentId ? `/api/attachments/${pg.coverAttachmentId}` : null);
	const mine = $derived(pg.access === 'owner');
	const canEdit = $derived(pg.access !== 'view');
	// card 28 (D-V4-44): a page with accessible children exports its subtree as one file; the server counts them
	// (a shared page's independently shared child and an archived/template subtree count too)
	const hasChildren = $derived((data.exportChildren ?? 0) > 0);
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
	// an undo waits for a field save still queued behind another (and a title not sent yet)
	onMount(() => {
		const editor = {
			save: async () => void (await Promise.all([...Object.values(recChains), flushTitle()])),
			reload: async () => {}, // every Undo refreshes the route itself
		};
		openEditors.add(editor);
		return () => void openEditors.delete(editor);
	});
	// new page opened: take its title; a reload of the same page keeps what is being typed
	let tt: ReturnType<typeof setTimeout> | null = null;
	let coverRaf: number | null = null;
	let titleDirty = false;
	let titleEditId: string | null = null;
	let pendingEditId: string | null = null;
	let serverTitle = '';
	let leaving = false;
	let shownId = '';
	let shownLine: SaveLine;
	let titleSave: Promise<boolean> = Promise.resolve(true);
	let titleEl: HTMLInputElement | undefined = $state();
	// card 26 C7: the starter hint shows once, right after creation; consumed so a reload or later visit drops it
	let starterHint = $state(false);
	$effect.pre(() => {
		if (pg.id !== shownId) {
			// typed after the leave guard saved: it belongs to the page being left
			untrack(sendLateTitle);
			shownId = pg.id;
			shownLine = line;
			titleSave = Promise.resolve(true);
			serverTitle = pg.title;
			title = pg.title;
			titleState = 'idle';
			bodyState = 'idle';
			titleDirty = false;
			titleEditId = null;
			pendingEditId = null;
			leaving = false;
			if (tt) {
				clearTimeout(tt);
				tt = null;
			}
			if (coverRaf !== null) {
				cancelAnimationFrame(coverRaf);
				coverRaf = null;
			}
			blOpen = backlinks.length > 0 && backlinks.length <= 5;
			starterHint = takeStarterHint(pg.id);
			// #545: a page just created from the New page button opens with the title focused
			if (takeFocusTitle(pg.id)) void tick().then(() => titleEl?.focus());
			return;
		}
		// #575: reflect external / undo title changes when the user is not mid-edit
		if (pg.title !== serverTitle) {
			serverTitle = pg.title;
			if (!titleDirty) title = pg.title;
		}
	});

	// the session ended: title and text stay on this device and come back on the next visit
	onMount(() => {
		const keep = () => {
			if (!canEdit) return true;
			const doc = editor?.unsaved();
			return line.keep({ ...(titleDirty ? { title: cutTitle(title) } : {}), ...(doc ? { doc } : {}) });
		};
		onSignedOut.add(keep);
		return () => void onSignedOut.delete(keep);
	});
	let offered: PageEditor | undefined;
	/** the page whose draft is newer than the copy on screen: it is not dropped before it could be shown */
	let waitingFor = '';
	const dropShown = (id: string) => void (id !== waitingFor && dropPageDraft(id));
	$effect(() => {
		const into = editor;
		if (!into || into === offered) return;
		offered = into;
		untrack(() => {
			const d = pageDraft(pg.id);
			waitingFor = d && d.revision > pg.revision ? pg.id : '';
			// newer than this (offline) copy: putting it back here would save over text that is not on screen
			if (!d || !canEdit || waitingFor) return;
			const has = (d.title ?? pg.title) === pg.title && (!d.doc || JSON.stringify(d.doc) === JSON.stringify(pg.doc)); // prettier-ignore
			if (has) return dropPageDraft(pg.id);
			// same revision: it goes back as an unsaved edit. Another one: saving meets "changed elsewhere"
			line.rebase(d);
			if (d.title !== undefined && d.title !== pg.title) {
				title = d.title;
				onTitle();
			}
			if (d.doc) into.restore(d.doc as PageDTO['doc']);
		});
	});
	$effect(() => {
		if (saveState !== 'saved') return;
		const id = pg.id;
		// after the save has let go of the text: until then the editor still calls itself dirty
		setTimeout(() => pg.id === id && !titleDirty && !editor?.dirty() && dropShown(id));
	});

	// the editor reads the access once, so another access remounts it, but never over text that is not saved yet
	let editorKey = $state(untrack(() => `${pg.id}:${pg.access}`));
	function follow() {
		const key = `${pg.id}:${pg.access}`;
		if (key !== editorKey && !(editorKey.startsWith(`${pg.id}:`) && editor?.dirty())) editorKey = key;
	}
	$effect.pre(() => {
		void pg;
		untrack(follow);
	});

	const rec = $derived(data.record);
	// #620: capture the row at edit time and keep queue + revision per record so in-app navigation
	// between two /pages/[id] record pages never writes a queued edit into the newly opened row.
	const recRevs: Record<string, number> = {};
	const recChains: Record<string, Promise<unknown>> = {};
	// the value a cell showed when typing began, and those saved from here (a slow reload may show an older one)
	const typedOver: Record<string, { was: unknown } | undefined> = {};
	const savedHere: Record<string, unknown[]> = {};
	const cellNow = (propId: string) => rec?.row.values[propId] ?? null;
	function setValue(propId: string, v: unknown): Promise<string | null> {
		const row = rec;
		if (!row) return Promise.resolve(null);
		const id = row.recordId;
		const key = `${id} ${propId}`;
		const over = typedOver[key];
		typedOver[key] = undefined;
		// loaded while typing hid it: not seen, so not to be overwritten
		const mine = savedHere[key] ?? [];
		const since = over && mine.slice(mine.lastIndexOf(over.was) + 1); // an older own value is someone else's change by now
		if (over && cellNow(propId) !== over.was && !since?.includes(cellNow(propId)))
			return Promise.resolve('Changed elsewhere');
		const next = (recChains[id] ?? Promise.resolve()).then(() => setValueNow(row, propId, v));
		recChains[id] = next.catch(() => null);
		return next;
	}
	async function setValueNow(
		row: NonNullable<typeof rec>,
		propId: string,
		v: unknown,
	): Promise<string | null> {
		const id = row.recordId;
		await flushTitle(); // a title on its way moves the row's revision
		const rev = Math.max(recRevs[id] ?? 0, row.row.revision ?? 0) || undefined;
		try {
			const out = await patch<{ values: Record<string, unknown>; revision?: number }>(
				`/api/database-records/${id}`,
				{
					values: { [propId]: v },
					...(rev !== undefined ? { revision: rev } : {}),
				},
			);
			(savedHere[`${id} ${propId}`] ??= []).push(out.values[propId] ?? null);
			if (out.revision !== undefined) recRevs[id] = Math.max(recRevs[id] ?? 0, out.revision);
			if (rec?.recordId === id) await invalidateAll();
			return null;
		} catch (e) {
			return e instanceof Error ? e.message : 'Not saved';
		}
	}

	function onTitle(e?: Event) {
		// #807: 300 characters as the server counts them (maxlength counts an emoji twice). Never rewrite the box
		// mid-composition: compositionend comes here again
		if (titleEl && !(e as InputEvent | undefined)?.isComposing) {
			const [fit, caret] = clampTitle(titleEl.value, titleEl.selectionStart ?? titleEl.value.length);
			if (fit !== titleEl.value) {
				title = titleEl.value = fit;
				titleEl.setSelectionRange(caret, caret);
			}
		}
		titleDirty = true;
		pendingEditId = titleEditId ??= uid();
		titleState = 'saving';
		if (tt) clearTimeout(tt);
		// an over-long half-composed title waits for compositionend
		tt = cutTitle(title) === title ? setTimeout(() => void saveTitle(), 500) : null;
	}
	function saveTitle(): Promise<boolean> {
		if (tt) clearTimeout(tt);
		tt = null;
		titleSave = sendTitle();
		return titleSave;
	}
	/** card 20 (SHOULD 2): one route refresh at a time; a save landing during a running load rides it */
	const refresh = () => (refreshing() ? Promise.resolve() : invalidateAll().catch(() => {}));
	let titleSends = 0;
	async function sendTitle(): Promise<boolean> {
		const to = line;
		const n = ++titleSends;
		titleState = 'saving';
		try {
			const r = await to.save({ title: cutTitle(title) }, pendingEditId ?? undefined);
			if (destroyed || to !== shownLine) return true;
			serverTitle = r.page.title;
			// more typed meanwhile: its own save is still to come (the text alone can't tell: it may be typed back)
			if (n === titleSends && !tt) {
				titleDirty = false;
				titleState = 'saved';
			}
			await refresh();
			return true;
		} catch (e) {
			if (destroyed) return false;
			if (to === shownLine) titleState = (e as { status?: number }).status === 409 ? 'conflict' : 'failed';
			showError(e);
			return false;
		}
	}
	function sendLateTitle() {
		if (titleDirty)
			void shownLine.save({ title: cutTitle(title) }, pendingEditId ?? undefined).catch(showError);
	}
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
		if (tt) {
			clearTimeout(tt);
			tt = null;
		}
		if (coverRaf !== null) {
			cancelAnimationFrame(coverRaf);
			coverRaf = null;
		}
		sendLateTitle();
	});
	/** #591: Retry must resend a failed title save as well as any pending body save */
	function retryAll() {
		if (titleDirty) void saveTitle();
		if (editor?.dirty()) void editor.retry();
	}
	/** #588: warn before discarding unsaved/failed page edits on client-side navigation */
	beforeNavigate((nav) => {
		if (leaving || nav.willUnload) return;
		const hasUnsaved = saveState === 'failed' || saveState === 'conflict' || titleDirty || editor?.dirty();
		if (!hasUnsaved) return;
		nav.cancel();
		const dest = nav.to?.url;
		const popDelta = nav.type === 'popstate' ? (nav.delta ?? -1) : null;
		const proceed = async () => {
			leaving = true;
			if (popDelta !== null) {
				// Let the confirm dialog's backCloses teardown pop its own layer history entry and settle first
				await new Promise((r) => setTimeout(r, 20));
				history.go(popDelta);
			} else if (dest) {
				leave();
				await goto(dest.pathname + dest.search + dest.hash);
			} else {
				// Let the confirm dialog's backCloses teardown pop its own layer history entry and settle first
				await new Promise((r) => setTimeout(r, 20));
				history.back();
			}
		};
		void (async () => {
			if (saveState !== 'failed' && saveState !== 'conflict' && (await saveAll()))
				return void (await proceed());
			const ok = await askConfirm("Unsaved changes couldn't be saved. Leave and discard them?", {
				ok: 'Leave',
				cancel: 'Stay',
				danger: true,
			});
			if (!ok) return;
			dropUnsaved();
			await proceed();
		})();
	});
	/** card 17 fix: a title still inside the 500 ms window (or being saved now) is saved before a duplicate copies it */
	function flushTitle(): Promise<boolean> {
		return tt || titleState === 'failed' ? saveTitle() : titleSave;
	}
	/** save what is on screen before something is done with the page; false = something is still unsaved */
	async function saveAll(): Promise<boolean> {
		const to = line;
		for (;;) {
			// idle(): an icon or cover on its way must land first; a failed one has shown its own toast
			const seen = picks;
			const idle = seen.then(() => to.idle()); // a pick still behind the text is not queued yet
			const [text, name] = await Promise.all([editor?.flush() ?? true, flushTitle(), idle]);
			if (!text || !name) return false;
			// else something was typed or picked while that save ran
			if (seen === picks && !titleDirty && !editor?.dirty()) return true;
		}
	}
	function dropUnsaved() {
		if (tt) clearTimeout(tt);
		tt = null;
		titleDirty = false;
		editor?.discard();
		dropShown(pg.id);
	}
	const askWithout = (action: string) =>
		askConfirm(`Unsaved changes couldn't be saved. ${action} without them?`, {
			ok: action,
			cancel: 'Stay',
			danger: true,
		});

	/** card 28 (D-V4-44): build the file server-side (nothing is written) then download it, or show it on the phone.
	 *  The whole body arrives before the download starts, so an error is a toast and never a partial file. */
	async function exportMarkdown() {
		if (exporting || !online) return;
		exporting = true;
		menu = false;
		// #800: the menu closes at once; a slow export says it is still working (a quick one leaves any Undo toast)
		let busyToast: number | undefined;
		const slow = setTimeout(() => {
			showToast('Exporting…', { ms: 60_000 });
			busyToast = toast.current?.id;
		}, 300);
		const done = () => {
			clearTimeout(slow);
			if (busyToast !== undefined && toast.current?.id === busyToast) closeToast();
		};
		try {
			const res = await apiRaw(`/api/pages/${pg.id}/export${hasChildren ? '?tree=1' : ''}`, {
				credentials: 'same-origin',
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as {
					error?: { code?: string; message?: string };
				};
				throw new ApiError(
					res.status,
					data.error?.code ?? 'error',
					data.error?.message ?? failedText(res.status),
				);
			}
			const hasCols = res.headers?.get?.('x-export-columns') === '1';
			const body = await res.text();
			done();
			if (phone) {
				mdExportCols = hasCols;
				mdExport = body; // the phone shows it in a BottomSheet with Copy
				return;
			}
			const disp = res.headers.get('content-disposition') ?? '';
			const star = /filename\*=UTF-8''([^;]+)/i.exec(disp);
			const plain = /filename="([^"]+)"/i.exec(disp);
			const name = star ? decodeURIComponent(star[1] ?? '') : (plain?.[1] ?? `${pg.title || 'Untitled'}.md`);
			showToast(
				hasCols
					? `Exported "${name}" — columns exported in reading order (import cannot rebuild them)`
					: `Exported "${name}"`,
			);
			const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }));
			const a = document.createElement('a');
			a.href = url;
			a.download = name;
			document.body.append(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch (e) {
			done();
			// fetch throws a TypeError when no answer (or only part of one) arrives
			if (!navigator.onLine) showError(new ApiError(0, 'offline', "You're offline. Could not export."));
			else if (e instanceof TypeError)
				showError(new ApiError(0, 'no_reply', 'No reply from the server. Could not export. Try again.'));
			else showError(e);
		} finally {
			exporting = false;
		}
	}

	// card 16 (D-V4-22): the icon is its own journaled mutation; the editor keeps its text and revision
	function closeIcon() {
		iconOpen = false;
		menu = false; // opened from the phone ⋯ row: both layers close together
		iconBtn?.focus();
	}
	let picks: Promise<unknown> = Promise.resolve(); // icon and cover saves not finished yet
	/** text and title that are waiting go first: saved after an icon or cover, they would block its Undo */
	function afterText(to: SaveLine, fields: Parameters<SaveLine['save']>[0]) {
		// unsaved text or title: send nothing, the save bar says why and Retry still works
		const saved = Promise.all([editor?.flush() ?? true, flushTitle()]).then(([text, name]) =>
			text && name ? to.save(fields) : null,
		);
		picks = Promise.allSettled([picks, saved]);
		return saved;
	}
	/** show what the server has after a failed change. Not with no answer (offline, a refresh is a real page load),
	 *  nor over unsaved text or title (a page that is gone would take the editor with it) */
	async function showServer(e: unknown) {
		const noAnswer = e instanceof TypeError || (e instanceof ApiError && e.status === 0);
		if (!noAnswer && !titleDirty && !editor?.dirty()) await invalidateAll().catch(() => {});
	}
	function focusFree(...allowed: (HTMLElement | null | undefined)[]): boolean {
		if (document.querySelector('[aria-modal="true"]')) return false;
		const a = document.activeElement;
		if (!a || a === document.body || !document.contains(a)) return true;
		return allowed.some((el) => !!el && (a === el || el.contains(a)));
	}
	async function pickIcon(icon: string | null) {
		closeIcon();
		try {
			const r = await afterText(line, { icon });
			if (!r) return;
			await invalidateAll();
			await tick();
			if (!destroyed && focusFree(iconBtn)) iconBtn?.focus(); // #583: invalidateAll replaces the empty "Add icon" button with the icon button
			const u = r.undo;
			showToast(icon ? 'Icon set' : 'Icon removed', {
				undo: u && (async () => void ((await undoLast(u.id)) && (await invalidateAll()))),
			});
		} catch (e) {
			showError(e);
			await showServer(e); // C9: show what the server really has
		}
	}

	// card 31 (D-V4-47): the cover is one journaled pages mutation; a failed upload/PATCH keeps the old cover
	function focusCover(pageId: string, id: string | null) {
		if (coverRaf !== null) cancelAnimationFrame(coverRaf);
		if (!focusFree(coverArea, coverBtn)) return;
		coverRaf = requestAnimationFrame(() => {
			coverRaf = null;
			if (!destroyed && pg.id === pageId && focusFree(coverArea, coverBtn))
				(id ? coverArea : coverBtn)?.focus();
		});
	}
	function pickCover() {
		if (!canEdit || !online || coverBusy) return;
		coverInput?.click();
	}
	async function saveCover(pageId: string, id: string | null) {
		// the upload may outlive the page on screen: never touch another page's line or focus
		const open = () => !destroyed && pg.id === pageId;
		let away: SaveLine | null = null;
		if (!open()) {
			const { page } = await get<{ page: PageDTO }>(`/api/pages/${pageId}`);
			if (!open()) away = saveLine(page); // it may have been reopened meanwhile
		}
		const fields = { coverAttachmentId: id };
		const r = await (away ? away.save(fields) : afterText(line, fields));
		if (!r) return;
		await invalidateAll().catch(() => {});
		const u = r.undo;
		if (u)
			showToast(u.label, {
				undo: async () => void ((await undoLast(u.id)) && (await invalidateAll())),
			});
		if (open()) focusCover(pageId, id);
	}
	async function uploadCover(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const f = input.files?.[0];
		input.value = '';
		if (!f || !canEdit) return;
		if (!online) return showToast("You're offline. Not saved.", { kind: 'error' });
		const pageId = pg.id;
		coverBusyOn.add(pageId);
		try {
			// the cap can change on a deploy: never read it from the HTTP cache
			const limRes = await apiRaw('/api/attachments', { cache: 'no-store', credentials: 'same-origin' });
			if (!limRes.ok) throw new Error('Could not read the upload limits');
			const lim = (await limRes.json()) as { maxBytes: number; inlineTypes: string[] };
			const ext = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? '').toLowerCase();
			if (!lim.inlineTypes.includes(ext))
				return showToast(`This file type isn't allowed. Allowed: ${lim.inlineTypes.join(', ')}.`, {
					kind: 'error',
				});
			if (f.size > lim.maxBytes)
				return showToast(`Files can be up to ${Math.round(lim.maxBytes / 1048576)} MB.`, {
					kind: 'error',
				});
			const r = await apiRaw(`/api/attachments?name=${encodeURIComponent(f.name)}`, {
				method: 'POST',
				headers: { 'content-type': f.type || 'application/octet-stream' },
				body: f,
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error((j as { error?: { message?: string } }).error?.message ?? 'Upload failed');
			await saveCover(pageId, (j as { attachment: { id: string } }).attachment.id);
		} catch (err) {
			showError(err);
			await showServer(err);
		} finally {
			coverBusyOn.delete(pageId);
		}
	}
	async function removeCover() {
		if (!canEdit || !pg.coverAttachmentId || coverBusy) return;
		if (!online) return showToast("You're offline. Not saved.", { kind: 'error' });
		const pageId = pg.id;
		coverBusyOn.add(pageId);
		try {
			await saveCover(pageId, null);
		} catch (e) {
			showError(e);
			await showServer(e);
		} finally {
			coverBusyOn.delete(pageId);
		}
	}

	// card 21 (D-V4-33): read-only; Back closes it before the page and focus returns to the ⋯ button
	function closeLocal() {
		localOpen = false;
		menu = false;
	}

	async function pin() {
		try {
			const cur = (await get<{ pins: { id: string }[] }>('/api/page-shortcuts')).pins.map((p) => p.id);
			const was = pg.pinned; // read before invalidateAll swaps pg
			const next = was ? cur.filter((x) => x !== pg.id) : [...cur, pg.id];
			await apiFetch('PUT', '/api/page-shortcuts', { ids: next });
			await invalidateAll();
			showToast(was ? 'Unpinned from header' : 'Pinned to header');
		} catch (e) {
			showError(e); // 4th pin: "You can pin 3 pages. Unpin one first."
		}
		menu = false;
	}
	let removing = false;
	/** Trash and Archive: a second click while the first is still saving does nothing */
	async function once(run: () => Promise<void>) {
		menu = false;
		if (removing) return;
		removing = true;
		await run().finally(() => (removing = false));
	}
	async function archive() {
		menu = false;
		const id = pg.id; // the page asked about, whatever is on screen after the await
		if (!(await saveAll()) && !(await askWithout('Archive'))) return;
		try {
			const r = await post<{ count: number; unpinned: number; undo: UndoRef }>(`/api/pages/${id}/archive`);
			await invalidateAll();
			showToast(
				`Archived${r.count > 1 ? ` with ${r.count - 1} subpages` : ''}${r.unpinned ? ' · removed from header pins' : ''}. Find it under Pages › Archive.`,
				{
					undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())),
				},
			);
		} catch (e) {
			showError(e);
		}
	}
	async function restore() {
		try {
			const r = await post<{ undo?: UndoRef }>(`/api/pages/${pg.id}/restore`);
			const u = r.undo;
			await invalidateAll();
			showToast('Restored', {
				undo: u && (async () => void ((await undoLast(u.id)) && (await invalidateAll()))),
			});
		} catch (e) {
			showError(e);
		}
	}
	// card 17 (D-V4-23): no journal row; the toast Undo trashes the copy through the normal DELETE, so it
	// stays restorable from Trash and Ctrl+Z never touches it.
	async function duplicatePage() {
		if (duping) return; // C11: a double tap makes one copy
		duping = true;
		const id = pg.id;
		try {
			// copy what is on screen, never the last autosave
			if (!(await saveAll())) return; // the status bar shows why
			const r = await post<{ page: PageDTO }>(`/api/pages/${id}/duplicate`);
			menu = false;
			const copy = r.page.id;
			showToast('Duplicated', {
				undo: async () => {
					try {
						await apiFetch('DELETE', `/api/pages/${copy}`, undefined, NO_UNDO);
						await forgetStoredPage(copy);
						if (location.pathname === `/pages/${copy}`) await goto('/pages');
						await invalidateAll();
					} catch (e) {
						showError(e);
					}
				},
			});
			// the toast/Undo must exist even when the refresh fails: the copy is already on the server
			try {
				await invalidateAll();
			} catch {
				/* a reload shows the copy; the server write is done */
			}
		} catch (e) {
			menu = false;
			showError(e);
		} finally {
			duping = false;
		}
	}
	// card 22 (D-V4-34): owner-only flag; one journal entry, Undo restores the flag. A failed flip keeps what the
	// server has and shows the usual error toast; offline is the usual toast with nothing queued.
	async function flipTemplate(on: boolean) {
		if (templating) return; // C11: a double tap makes one change
		templating = true;
		try {
			const r = await post<{ unpinned: number; undo: UndoRef }>(`/api/pages/${pg.id}/template`, { on });
			menu = false;
			showToast(
				`${on ? 'Saved as template. Find it under New page › My templates.' : 'Turned back into a page'}${r.unpinned ? ' · removed from header pins' : ''}`,
				{ undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())) },
			);
			await invalidateAll().catch(() => {}); // the server write is done; the toast must stay
		} catch (e) {
			menu = false;
			showError(e);
			await showServer(e);
		} finally {
			templating = false;
		}
	}
	async function trash() {
		menu = false;
		const id = pg.id;
		if (!(await saveAll()) && !(await askWithout('Move to Trash'))) return;
		leaving = pg.id === id; // asked (or saved) already: the leave guard stays quiet
		try {
			const r = await del<{ undo: UndoRef }>(`/api/pages/${id}`);
			if (pg.id === id) dropUnsaved();
			// its stored copy goes, and no refresh here: the deleted page answering 404 would drop every stored page
			await forgetStoredPage(id);
			await goto('/pages', { invalidateAll: true });
			showToast('Moved to Trash', {
				// the journal entry, not the Trash restore: pins and to-do reminders come back too
				undo: async () => {
					if (await undoLast(r.undo.id)) await goto(`/pages/${id}`, { invalidateAll: true });
				},
			});
		} catch (e) {
			leaving = false;
			showError(e);
		}
	}
	/** pages it may move under: not itself, not its own subpages */
	const targets = $derived.by(() => {
		const bad = [pg.id];
		for (let i = 0; i < bad.length; i++) for (const n of tree) if (n.parentId === bad[i]) bad.push(n.id);
		return tree.filter((n) => !bad.includes(n.id));
	});
	async function moveTo(parentId: string | null) {
		moving = false;
		try {
			const r = await post<{ ok: true; undo: UndoRef }>(`/api/pages/${pg.id}/move`, { parentId });
			await invalidateAll();
			const dest = tree.find((n) => n.id === parentId)?.title;
			showToast(parentId ? `Moved to "${dest || 'Untitled'}"` : 'Moved to top level', {
				undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())),
			});
		} catch (e) {
			showError(e);
		}
	}
	async function reorder(dir: -1 | 1) {
		menu = false;
		const sibs = tree.filter((n) => n.parentId === pg.parentId);
		const i = sibs.findIndex((n) => n.id === pg.id);
		if (dir === -1 && i <= 0) return;
		if (dir === 1 && (i < 0 || i >= sibs.length - 1)) return;
		const before = dir === -1 ? sibs[i - 1]?.id : sibs[i + 2]?.id;
		try {
			const r = await post<{ ok: true; undo: UndoRef }>(`/api/pages/${pg.id}/move`, {
				parentId: pg.parentId,
				before: before ?? null,
			});
			await invalidateAll();
			showToast(dir === -1 ? 'Moved up' : 'Moved down', {
				undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())),
			});
		} catch (e) {
			showError(e);
		}
	}
	/** C3/D-V4-32: the server sends the block's plain text; bold the target title wherever it appears */
	function snipParts(snippet: string, target: string): { t: string; b: boolean }[] {
		const needle = target.trim();
		if (!needle) return [{ t: snippet, b: false }];
		const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return snippet
			.split(new RegExp(`(${esc})`))
			.map((t, i) => ({ t, b: i % 2 === 1 }))
			.filter((p) => p.t);
	}
</script>

<svelte:head><title>{pg.title || 'Untitled'} · Pages · DudiAri</title></svelte:head>

{#if pg.archived && mine}
	<div class="arch" role="status">
		<button class="btn sm" type="button" onclick={restore}>Restore</button>
		Archived. Hidden from the page list and search. Links to it still work.
	</div>
{/if}

<article class="card pagev">
	<div class="bar">
		<nav class="crumbs" aria-label="Breadcrumbs">
			<a href="/pages">Pages</a>
			{#each pg.crumbs as c (c.id)}<span aria-hidden="true">/</span><a href="/pages/{c.id}"
					>{c.title || 'Untitled'}</a
				>{/each}
			<span aria-hidden="true">/</span><span class="here">{title || 'Untitled'}</span>
		</nav>
		<span class="state" role="status">
			{#if saveState === 'saving'}Saving…{:else if saveState === 'saved'}Saved{:else if saveState === 'failed'}<button
					class="btn sm"
					type="button"
					onclick={() => void retryAll()}>Save failed · Retry</button
				>{:else if saveState === 'conflict'}Changed elsewhere: copy your text, then <a
					href="/pages/{pg.id}"
					data-sveltekit-reload
					onclick={() => dropShown(pg.id)}>reload</a
				>{/if}
		</span>
		{#if mine && !pg.archived}
			<button
				class="btn sm wide"
				type="button"
				aria-pressed={pg.pinned}
				title="Pin to the top bar (up to 3)"
				onclick={pin}
				><svg
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill={pg.pinned ? 'currentColor' : 'none'}
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"><path d="M12 17v5M9 10.8V4h6v6.8l3 3.2H6z" /></svg
				>Pin</button
			>
		{/if}
		{#if mine}<button class="btn sm wide" type="button" onclick={() => (sharing = true)}>Share</button>{/if}
		<div class="menu-wrap">
			<button
				class="btn sm"
				type="button"
				aria-haspopup="menu"
				aria-expanded={menu}
				aria-label="Page menu"
				onclick={() => (menu = !menu)}>⋯</button
			>
			{#snippet pageActions(mobile: boolean)}
				{#if !online}<p class="menuhint" role="status">You're offline</p>{/if}
				{#if mobile && canEdit}
					<button role="menuitem" type="button" onclick={() => ((menu = false), (iconOpen = true))}
						>Add icon</button
					>
					<button
						role="menuitem"
						type="button"
						disabled={!online || coverBusy}
						onclick={() => ((menu = false), pickCover())}
						>{pg.coverAttachmentId ? 'Change cover' : 'Add cover'}</button
					>
					{#if pg.coverAttachmentId}
						<button
							role="menuitem"
							type="button"
							disabled={!online || coverBusy}
							onclick={() => ((menu = false), removeCover())}>Remove</button
						>
					{/if}
				{/if}
				{#if mine}
					{#if mobile}
						<!-- phone (#98): Pin + Share live here, the bar only has room for ⋯ -->
						{#if !pg.archived}<button role="menuitem" type="button" onclick={pin}
								>{pg.pinned ? 'Unpin from header' : 'Pin to header'}</button
							>{/if}
						<button role="menuitem" type="button" onclick={() => ((sharing = true), (menu = false))}
							>Share…</button
						>
					{/if}
					<button role="menuitem" type="button" onclick={() => ((moving = true), (menu = false))}
						>Move to…</button
					>
					{#if !pg.isTemplate}
						<!-- a template is out of the tree: reorder has no siblings to compare (card 22 review) -->
						<button role="menuitem" type="button" onclick={() => reorder(-1)}>Move up</button>
						<button role="menuitem" type="button" onclick={() => reorder(1)}>Move down</button>
					{/if}
					<div class="rule" role="separator"></div>
				{/if}
				{#if !pg.archived && !rec}
					<button role="menuitem" type="button" disabled={duping} onclick={duplicatePage}>Duplicate</button>
				{/if}
				{#if mine && !pg.archived && !rec}
					<button
						role="menuitem"
						type="button"
						disabled={templating}
						onclick={() => flipTemplate(!pg.isTemplate)}
						>{pg.isTemplate ? 'Turn back into a page' : 'Save as template'}</button
					>
				{/if}
				{#if resolveFeatures(data.user?.features).graph}
					<button role="menuitem" type="button" onclick={() => ((localOpen = true), (menu = false))}
						>Show links around this page</button
					>
				{/if}
				<button
					role="menuitem"
					type="button"
					onclick={async () => {
						menu = false;
						if (await copyText(location.href)) {
							showToast('Link copied');
						} else {
							// #638: never claim a copy that did not happen
							showToast(
								isApp() ? "Couldn't copy the link." : "Couldn't copy the link. Copy it from the address bar.",
								{ kind: 'error' },
							);
						}
					}}>Copy link</button
				>
				<!-- card 28 (DESIGN §2.6 line 100): its own group, offered on a view-only share and archived pages -->
				<div class="rule" role="separator"></div>
				<button role="menuitem" type="button" disabled={exporting || !online} onclick={() => exportMarkdown()}
					>{hasChildren ? 'Export with sub-pages (.md)' : 'Export Markdown'}</button
				>
				<button role="menuitem" type="button" onclick={() => ((pdfOpen = true), (menu = false))}
					>Save as PDF</button
				>
				{#if mine && !rec}
					<!-- card 27 (DESIGN §2.6 line 109): its own last group, before the archive/trash rows -->
					<div class="rule" role="separator"></div>
					<button role="menuitem" type="button" onclick={() => ((importing = true), (menu = false))}
						>Import Markdown…</button
					>
				{/if}
				{#if mine}
					{#if !pg.archived}<button
							role="menuitem"
							type="button"
							title="Hide, but keep"
							onclick={() => once(archive)}>Archive</button
						>{/if}
					<button
						role="menuitem"
						type="button"
						class="danger"
						title="Deleted after 30 days"
						onclick={() => once(trash)}>Move to Trash</button
					>
				{/if}
			{/snippet}
			{#if menu}
				{#if phone}
					<BottomSheet label="Page actions" onclose={() => (menu = false)}>
						<div class="sheetmenu" role="menu" aria-label="Page actions">
							{@render pageActions(true)}
						</div>
					</BottomSheet>
				{:else}
					<div use:menuLayer={() => (menu = false)} class="menu card" role="menu">
						{@render pageActions(false)}
					</div>
				{/if}
			{/if}
		</div>
	</div>
	<div class="body" class:has-cover={!!pg.coverAttachmentId}>
		{#if canEdit}
			<input
				class="sr-only"
				type="file"
				tabindex="-1"
				aria-label="Cover image"
				bind:this={coverInput}
				accept=".png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp"
				disabled={!online || coverBusy}
				onchange={uploadCover}
			/>
		{/if}
		{#if starterHint}
			<p class="starterhint lt-enter" role="status">
				New page from a template. Give it a title, then edit freely.
			</p>
		{/if}
		{#if pg.isTemplate}
			<p class="tplpill">This is a template. Changing it won't change pages already made from it.</p>
		{/if}
		{#if pg.coverAttachmentId || coverBusy}
			<!-- card 31 (D-V4-47): decorative banner, previous cover / --ground placeholder while uploading -->
			<div class="cover" class:loading={coverBusy} bind:this={coverArea} tabindex="-1">
				{#if pg.coverAttachmentId && coverUrl}<img src={coverUrl} alt="" />{/if}
				{#if coverBusy && !pg.coverAttachmentId}<span class="coverph">Uploading…</span>{/if}
				{#if phone && canEdit}
					<button
						class="coverhit"
						type="button"
						aria-label="Page cover"
						disabled={!online}
						onclick={(e) => (e.stopPropagation(), (menu = true))}
					></button>
				{/if}
				{#if canEdit && !phone}
					<div class="coverctl" role="group" aria-label="Page cover">
						<button
							type="button"
							disabled={!online || coverBusy}
							title={!online ? "You're offline" : undefined}
							onclick={pickCover}>Change cover</button
						>
						<button
							type="button"
							disabled={!online || coverBusy}
							title={!online ? "You're offline" : undefined}
							onclick={removeCover}>Remove</button
						>
					</div>
				{/if}
			</div>
		{/if}
		{#if pg.icon}<span class="picon" role="img" aria-label="Page icon">{pg.icon}</span>{/if}
		<!-- owner review: icon, then a faint "Add icon · Add cover" row, then the title, all on the body's left edge -->
		<div class="head">
			{#if pg.icon}
				<div class="iconwrap">
					{#if canEdit}
						<button
							class="iconbtn"
							type="button"
							bind:this={iconBtn}
							aria-label={`Page icon ${pg.icon}`}
							aria-expanded={iconOpen}
							onclick={() => (iconOpen = !iconOpen)}>{pg.icon}</button
						>
					{:else}
						<span class="iconbtn shown" role="img" aria-label="Page icon">{pg.icon}</span>
					{/if}
				</div>
			{/if}
			{#if canEdit && !phone && (!pg.icon || !pg.coverAttachmentId)}
				<div class="addrow">
					{#if !pg.icon}
						<button
							class="iconbtn empty"
							type="button"
							bind:this={iconBtn}
							aria-label="Add icon"
							aria-expanded={iconOpen}
							onclick={() => (iconOpen = !iconOpen)}>Add icon</button
						>
					{/if}
					{#if !pg.coverAttachmentId}
						<button
							class="coveradd"
							type="button"
							bind:this={coverBtn}
							disabled={!online || coverBusy}
							title={!online ? "You're offline" : undefined}
							onclick={pickCover}>Add cover</button
						>
					{/if}
				</div>
			{/if}
			<input
				class="title"
				autocomplete="off"
				placeholder="Untitled"
				aria-label="Page title"
				readonly={pg.access === 'view'}
				bind:this={titleEl}
				bind:value={title}
				onfocus={() => (titleEditId = uid())}
				onblur={() => (titleEditId = null)}
				oninput={onTitle}
				oncompositionend={onTitle}
				onkeydown={(e) => {
					// #545: Enter / Down from the title goes into the editor
					if (e.key === 'Enter' || e.key === 'ArrowDown') {
						e.preventDefault();
						editor?.focus();
					}
				}}
			/>
			{#if iconOpen && canEdit}<IconPicker value={pg.icon} onpick={pickIcon} onclose={closeIcon} />{/if}
		</div>
		{#if !mine}<p class="shared" role="status">
				Shared with you · {pg.access === 'edit' ? 'you can edit' : 'view only'}
			</p>{/if}
		{#if sharing}<ShareDialog kind="page" id={pg.id} name={pg.title} onclose={() => (sharing = false)} />{/if}
		{#if localOpen}
			<LocalGraph id={pg.id} {title} icon={pg.icon} onclose={closeLocal} />
		{/if}
		{#if importing}
			<MarkdownImport {tree} currentId={pg.id} onclose={() => (importing = false)} />
		{/if}
		{#if pdfOpen}
			<PagePdfDialog pageId={pg.id} onclose={() => (pdfOpen = false)} />
		{/if}
		{#if mdExport !== null}
			<!-- card 28 C9 (D-V4-44): the phone shows the Markdown with Copy; Back closes the sheet first -->
			<BottomSheet label="Markdown" onclose={() => (mdExport = null)}>
				<div class="mdsheet">
					{#if mdExportCols}
						<p class="hint">Columns exported in reading order (import cannot rebuild them).</p>
					{/if}
					<pre class="mdtext">{mdExport}</pre>
					<button
						class="btn primary"
						type="button"
						onclick={async () => {
							if (await copyText(mdExport ?? '')) {
								copied = true;
								setTimeout(() => (copied = false), 1500);
							} else {
								showToast("Couldn't copy the Markdown.", { kind: 'error' });
							}
						}}>{copied ? 'Copied' : 'Copy'}</button
					>
				</div>
			</BottomSheet>
		{/if}
		{#if moving}
			<div class="moveto">
				<b class="mvh">Move this page</b>
				<label
					>Move "{pg.title || 'Untitled'}" inside
					<select onchange={(e) => moveTo(e.currentTarget.value || null)}>
						<option value="" selected={!pg.parentId}>— top level —</option>
						{#each targets as t (t.id)}<option value={t.id} selected={pg.parentId === t.id}
								>{t.title || 'Untitled'}</option
							>{/each}
					</select></label
				>
				<button class="btn sm" type="button" onclick={() => (moving = false)}>Cancel</button>
			</div>
		{/if}
		{#if rec}
			<div class="rec" data-db={rec.databaseId ?? ''}>
				{#if rec.dbPageId}
					<p class="rowin">Row in {rec.dbTitle || 'database'}</p>
					<a href="/pages/{rec.dbPageId}">← Back to {rec.dbTitle || 'database'}</a>
				{/if}
				<h2 class="detl">Details</h2>
				<!-- keyed by record: a reused cell would carry one record's pending picks and errors to the next -->
				{#key rec.recordId}
					<dl>
						{#each rec.props.filter((p) => p.type !== 'title') as p (p.id)}
							<dt>{p.name}</dt>
							<dd>
								<DbCell
									prop={p}
									value={rec.row.values[p.id] ?? null}
									invalid={rec.row.invalid?.includes(p.id)}
									readonly={pg.access === 'view'}
									label={p.name}
									onedit={() => (typedOver[`${rec.recordId} ${p.id}`] = { was: cellNow(p.id) })}
									onsave={(v) => setValue(p.id, v)}
								/>
							</dd>
						{/each}
					</dl>
				{/key}
			</div>
		{/if}
		{#key editorKey}
			<PageEditor
				bind:this={editor}
				page={pg}
				{line}
				todoReminders={data.todoReminders}
				tz={data.user?.timezone ?? DEFAULT_TZ}
				onstate={(s) => {
					bodyState = s;
					// after the save has left the editor's queue
					if (s === 'saved') setTimeout(follow);
				}}
				onsaved={() => void refresh()}
			/>
		{/key}
		{#if backlinks.length}
			<!-- card 20 (DESIGN §2.5): read-only, inline, nothing journaled -->
			<section class="backl" aria-labelledby="bl-h">
				<h2 id="bl-h">
					<button
						class="bl-toggle"
						type="button"
						title="Other pages that link here"
						aria-expanded={blOpen}
						onclick={() => (blOpen = !blOpen)}
					>
						Linked from ({backlinks.length})
						<span class="chev" aria-hidden="true">{blOpen ? '▾' : '▸'}</span>
					</button>
				</h2>
				{#if blOpen}
					<ul>
						{#each backlinks as b (b.id)}
							<li class:bl-archived={b.archived}>
								<a class="bl-a" href="/pages/{b.id}">
									{#if b.icon}<span class="bl-ic" aria-hidden="true">{b.icon}</span>{/if}
									<b>{b.title || 'Untitled'}</b>{#if b.archived}<span class="bl-arch"> · archived</span>{/if}
								</a>
								{#if b.snippet}<span class="bl-s"
										>{#each snipParts(b.snippet, pg.title) as s, i (i)}{#if s.b}<b>{s.t}</b
												>{:else}{s.t}{/if}{/each}</span
									>{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{:else if !rec}
			<p class="nolinks">Nothing links here yet. Type [[ in another page to link to this one.</p>
		{/if}
	</div>
</article>
<svelte:window
	onbeforeunload={(e) =>
		(editor?.dirty() || titleDirty || saveState === 'failed' || saveState === 'conflict') &&
		e.preventDefault()}
/>

<style>
	.shared {
		margin: 0 0 6px;
		font-size: 12px;
		color: var(--quiet);
	}
	/* card 22 (DESIGN §2.6, board D-P5b): a template says so above its title */
	.tplpill {
		display: inline-block;
		margin: 0 0 10px;
		padding: 3px 10px;
		border-radius: 999px;
		background: var(--ground);
		color: var(--quiet);
		font-size: 12px;
		font-weight: 600;
	}
	/* card 26 C7 (DESIGN line 153): the one-time hint at the top of a just-created starter page, never saved */
	.starterhint {
		margin: 0 0 12px;
		padding: 8px 12px;
		border-radius: 10px;
		background: var(--ground);
		color: var(--quiet);
		font-size: 13px;
	}
	.rec {
		margin: 8px 0 12px;
		padding-bottom: 12px;
		border-bottom: 1px solid var(--rule);
		font-size: 13.5px;
	}
	.rec dl {
		display: grid;
		grid-template-columns: minmax(90px, 160px) 1fr;
		gap: 4px 12px;
		margin: 8px 0 0;
		align-items: center;
	}
	.rec dt {
		color: var(--quiet);
	}
	.rec dd {
		margin: 0;
		min-width: 0;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.rec dl {
			grid-template-columns: fit-content(45%) minmax(0, 1fr);
		}
		.rec dt {
			overflow-wrap: anywhere; /* a property name is the user's text */
		}
		.rec > a {
			display: inline-flex;
			align-items: center;
			min-height: 48px;
		}
	}
	.arch {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 8px 14px;
		margin-bottom: 10px;
		border-radius: 10px;
		background: var(--accent);
		color: #00003d;
		font-size: 13px;
	}
	.pagev {
		min-height: 70vh;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		padding: 12px;
		border-bottom: 1px solid var(--rule);
	}
	.crumbs {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		font-size: 13px;
		color: var(--quiet);
	}
	.crumbs a {
		display: inline-flex;
		align-items: center;
		min-height: 24px;
		color: var(--quiet);
	}
	.crumbs .here {
		color: var(--ink);
	}
	.bar .btn {
		gap: 6px;
	}
	.bar .btn[aria-pressed='true'] {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	/* wide column on big screens (owner 2026-11-16: was a narrow strip in the middle) */
	.body {
		max-width: 1400px;
		margin: 0 auto;
		padding: 32px 56px 48px;
	}
	/* card 31 (DESIGN §2.1): 180 px cover, the icon overlaps its bottom edge by 28 px; controls on hover */
	.cover {
		position: relative;
		z-index: 1;
		height: 180px;
		margin: 0 0 0;
		overflow: hidden;
		border-radius: 10px;
		background: var(--card);
	}
	.cover img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.cover.loading {
		opacity: 0.75;
	}
	.coverph {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--ground);
		color: var(--quiet);
		font-size: 13px;
	}
	.coverctl {
		position: absolute;
		right: 12px;
		bottom: 10px;
		display: flex;
		gap: 8px;
		opacity: 0;
		transition: opacity 100ms;
	}
	.cover:hover .coverctl,
	.cover:focus-within .coverctl {
		opacity: 1;
	}
	.coverctl button {
		min-height: 24px;
		padding: 0 10px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 12.5px;
		cursor: pointer;
	}
	.coverctl button:hover {
		background: var(--hover);
	}
	.coverctl button:disabled,
	.coveradd:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.coverhit {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		border: 0;
		background: transparent;
		cursor: pointer;
	}
	.coveradd {
		min-height: 24px;
		padding: 0 6px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--faint);
		font: inherit;
		font-size: 13px;
		white-space: nowrap;
		cursor: pointer;
	}
	.coveradd:hover {
		color: var(--ink);
		background: var(--hover);
	}
	/* the icon overlaps the cover's bottom edge; the row below it closes the gap the lift leaves */
	.body.has-cover .iconwrap {
		position: relative;
		margin-top: -28px;
		z-index: 2;
	}
	.body.has-cover .head:not(:has(.iconwrap)) {
		margin-top: 12px;
	}
	/* database pages need the room for columns (wireframe Database) */
	.body:has(:global(section[data-db])) {
		max-width: none;
		padding: 28px 40px 40px;
	}
	.head {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
		margin: 0 0 12px;
	}
	.addrow {
		display: flex;
		gap: 4px;
		margin-left: -6px; /* the buttons' own padding: text lines up with the title */
	}
	.title {
		align-self: stretch;
	}
	.iconwrap {
		flex: none;
	}
	/* card 16 (DESIGN §2.1): 56 px emoji button left of the title, faint "Add icon" when empty */
	.iconbtn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 56px;
		height: 56px;
		min-width: 24px;
		min-height: 24px;
		padding: 0;
		border: 0;
		border-radius: 10px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 56px;
		line-height: 1;
		cursor: pointer;
	}
	.iconbtn:hover {
		background: var(--hover);
	}
	.iconbtn.empty {
		width: auto;
		height: auto;
		padding: 0 4px;
		font-size: 13px;
		color: var(--faint);
		white-space: nowrap;
	}
	.iconbtn.shown {
		cursor: default;
	}
	.iconbtn.shown:hover {
		background: none;
	}
	.picon {
		display: none;
	}
	.title {
		display: block;
		flex: 1;
		min-width: 0;
		margin: 0;
		padding: 0;
		font: inherit;
		font-size: 32px;
		font-weight: 700;
		line-height: 1.25;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--ink);
	}
	.rowin,
	.mvh {
		margin: 0 0 4px;
		font-size: 12px;
		font-weight: 700;
		color: var(--quiet);
	}
	.detl {
		margin: 8px 0 0;
		font-size: 12px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--quiet);
	}
	.nolinks {
		margin: 16px 0 0;
		font-size: 12.5px;
		color: var(--quiet);
	}
	.state {
		font-size: 12px;
		color: var(--quiet);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.bar .wide {
			display: none;
		}
		/* card 16 (DESIGN §2.1 line 66): the icon shows at 44 px above the title, the entry is the ⋯ sheet row */
		.iconwrap {
			display: none;
		}
		.picon {
			display: block;
			margin: 0 0 4px;
			font-size: 44px;
			line-height: 1;
		}
		.cover {
			height: 120px;
		}
		.body.has-cover .picon {
			position: relative;
			top: -28px;
			z-index: 2;
		}
		.crumbs a {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			min-height: 48px;
			min-width: 48px;
		}
		.bar {
			padding: 10px 12px;
		}
		.body {
			padding: 20px 16px 32px;
		}
		.title {
			font-size: 26px;
		}
	}
	.menu-wrap {
		position: relative;
	}
	.menu {
		position: absolute;
		right: 0;
		top: 34px;
		z-index: 20;
		min-width: 190px;
		padding: 4px;
		display: flex;
		flex-direction: column;
	}
	.menu button {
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
	.menu button:hover {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.menu .danger {
		color: var(--exam-edge);
	}
	.menu .rule {
		height: 1px;
		margin: 4px 6px;
		background: var(--rule);
	}
	/* card 28: the offline helper inside the page menu / sheet, and the phone Markdown preview */
	.menuhint {
		margin: 2px 10px;
		font-size: 12px;
		color: var(--quiet);
	}
	.mdsheet {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.mdtext {
		margin: 0;
		padding: 10px;
		max-height: 60dvh;
		overflow: auto;
		white-space: pre-wrap;
		word-break: break-word;
		background: var(--ground);
		border-radius: 8px;
		font-size: 12.5px;
		color: var(--ink);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.mdsheet .btn {
			min-height: 48px;
		}
		.mdtext {
			font-size: 13px;
		}
	}
	.menu button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.sheetmenu {
		display: flex;
		flex-direction: column;
	}
	.sheetmenu button {
		text-align: left;
		min-height: 48px;
		padding: 0 10px;
		background: none;
		border: 0;
		border-radius: 8px;
		color: var(--ink);
		font: inherit;
		font-size: 15px;
		cursor: pointer;
	}
	.sheetmenu button:hover {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.sheetmenu .danger {
		color: var(--exam-edge);
	}
	.sheetmenu .rule {
		height: 1px;
		margin: 4px 6px;
		background: var(--rule);
	}
	.sheetmenu button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.moveto {
		flex-wrap: wrap;
		padding: 10px 12px;
		border: 1.5px solid var(--border);
		border-radius: 10px;
		display: flex;
		gap: 8px;
		align-items: center;
		margin-bottom: 8px;
		font-size: 13px;
	}
	/* card 20 (DESIGN §2.5): after the last block, under a --rule line; one row per source page */
	.backl {
		margin-top: 28px;
		padding-top: 14px;
		border-top: 1px solid var(--rule);
	}
	.backl h2 {
		margin: 0 0 4px;
		font-size: 13px;
	}
	.bl-toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		padding: 0;
		border: 0;
		background: none;
		color: var(--quiet);
		font: inherit;
		font-weight: 700;
		cursor: pointer;
	}
	.bl-toggle:hover {
		color: var(--ink);
	}
	.backl ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.backl li {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		font-size: 13px;
	}
	.backl li.bl-archived {
		opacity: 0.55;
	}
	.bl-a {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: 0 1 auto;
		min-width: 0;
		max-width: 100%;
		min-height: 24px;
		color: var(--ink);
		text-decoration: none;
		white-space: nowrap;
	}
	/* a 300-character title clips inside the row instead of widening the page (phone too) */
	.bl-a b {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.bl-a .bl-ic {
		flex: none;
	}
	.bl-a:hover b {
		text-decoration: underline;
	}
	.bl-arch {
		color: var(--quiet);
		font-weight: 400;
	}
	.bl-s {
		flex: 1;
		min-width: 60px;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--quiet);
	}
	/* card 20 C8: rows and the chevron are 48 dp on phone; the snippet gets its own line */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.bl-toggle {
			min-height: 48px;
			font-size: 15px;
		}
		.backl li {
			flex-direction: column;
			align-items: flex-start;
			gap: 0;
			font-size: 14px;
		}
		.bl-a {
			min-width: 48px;
			min-height: 48px;
		}
		.bl-s {
			width: 100%;
		}
	}
	/* a long title takes one line of the breadcrumb; the title field below shows all of it */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.crumbs a,
		.crumbs .here {
			display: block;
			max-width: 100%;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
			line-height: 48px;
		}
	}
	@media (max-width: 399px) {
		.body:has(:global(section[data-db])) {
			padding-left: 8px;
			padding-right: 8px;
		}
	}
</style>
