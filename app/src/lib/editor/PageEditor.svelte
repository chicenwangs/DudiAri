<!-- Pages editor (FEATURES §6 PG-EDIT/BLOCKS/SLASH/MOVE/INLINE/TABLE/LINK). Tiptap is created in onMount and
     destroyed on teardown; only its reference is raw state, so the template can read it and Tiptap never sees a proxy (ADR-002).
     Autosave ~600 ms after the last change; failed save keeps the text. -->
<script lang="ts">
	import { askConfirm, askText } from '$lib/client/dialog.svelte';
	import { invalidateAll } from '$lib/client/refresh';
	import { finePointer, PHONE_MQ } from '$lib/client/phone';
	import { buzz } from '$lib/client/haptics';
	import { undoLast } from '$lib/client/undo.svelte';
	import { onMount, untrack } from 'svelte';
	import { Editor, Extension, type Content } from '@tiptap/core';
	import { editGuard } from './edit-guard';
	import StarterKit from '@tiptap/starter-kit';
	import { TableKit } from '@tiptap/extension-table';
	import { TaskItem, TaskList } from '@tiptap/extension-list';
	import Image from '@tiptap/extension-image';
	import { patch, get, post, apiFetch, NO_UNDO, database, dbSteps, apiRaw } from '$lib/client/api';
	import { closeToast, showError, showToast, toast } from '$lib/client/toast.svelte';
	import { closeHistory } from '@tiptap/pm/history';
	import {
		BlockIds,
		BlockKeys,
		BlockSelection,
		blockSelection,
		setBlockSel,
		Callout,
		DatabaseBlock,
		PageLink,
		PageMention,
		Slash,
		TableOfContents,
		SafeLinks,
		Toggle,
		TodoChips,
		blockOps,
		type BlockSel,
		type MentionItem,
	} from './extensions.svelte';
	import { extendSelection, selectRange, toggleBlock, type TurnKind } from './block-select';
	import { page as appPage } from '$app/state';
	import { HEADING_LEVELS, ownImageSrc } from '$lib/page-rules';
	import type { SaveLine } from '$lib/client/page-saves';
	import type { PageDTO, ReminderDTO, UndoRef } from '$lib/types';
	import EditorToolbar from './EditorToolbar.svelte';
	import BlockGutter from './BlockGutter.svelte';
	import BlockHandleMenu from './BlockHandleMenu.svelte';
	import EditorSheets from './EditorSheets.svelte';
	import {
		blockIndexAt,
		buildSlashItems,
		clampPopoverPos,
		dropGapAt,
		filterSlashItems,
		isAllowedLinkHref,
		measureBlocks,
		stripLinks,
		todoAtBlock,
		todoTextById,
		validateUploadFile,
		type BlockMenuState,
		type MeasuredBlock,
		type PickerState,
		type TodoRef,
		type UploadLimits,
	} from './pageEditorHelpers';

	let {
		page,
		line,
		onsaved,
		onstate,
		todoReminders = {},
		tz = 'Asia/Kuala_Lumpur',
	}: {
		page: PageDTO;
		/** the page's save line: every PATCH of this page goes through it */
		line: SaveLine;
		onsaved?: (p: PageDTO) => void;
		onstate?: (s: 'saving' | 'saved' | 'failed' | 'conflict') => void;
		/** card 30: open page_todo reminders keyed by to-do node id, from the page load (owner only) */
		todoReminders?: Record<string, ReminderDTO[]>;
		tz?: string;
	} = $props();

	let el: HTMLDivElement | undefined = $state();
	let editor: Editor | null = $state.raw(null);
	// this editor's page only: during teardown the prop may already belong to the next page
	// svelte-ignore state_referenced_locally
	const saves = line;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let pending = false;
	let inTable = $state(false);
	let marks = $state<Record<string, boolean>>({});
	// card 18: the current block is a callout (its Colour control shows only then), and its tone
	let inCallout = $state(false);
	// read once: the page remounts the editor on another access, and keeps this one while it holds unsaved text
	const canEdit = untrack(() => page.access !== 'view');

	// ---------- card 29 (D-V4-45): gutter handles, block selection, drag, menu ----------
	let wrap: HTMLDivElement | undefined = $state();
	let menuEl: HTMLDivElement | undefined = $state();
	let blocks = $state<MeasuredBlock[]>([]);
	let hover = $state<number | null>(null);
	let menu = $state<BlockMenuState | null>(null);
	let sel = $state<BlockSel | null>(null);
	let drag = $state<number | null>(null);
	let drop = $state<number | null>(null);
	let phoneEnv = $state(false);
	let press: ReturnType<typeof setTimeout> | null = null;
	let swallowClick = false;
	let x0 = 0;
	let y0 = 0;

	// ---------- card 30 (D-V4-46): reminders on page to-dos ----------
	// svelte-ignore state_referenced_locally
	let todos = $state<Record<string, ReminderDTO[]>>({ ...todoReminders });
	let picker = $state<PickerState | null>(null);
	let sheetTodo = $state<TodoRef | null>(null);

	function measure() {
		if (!editor || !wrap) return;
		blocks = measureBlocks(editor, wrap);
	}
	function hoverAt(e: MouseEvent) {
		if (!editor || !editor.isEditable) return;
		const i = blockIndexAt(editor, e.clientX, e.clientY);
		if (i !== null && blocks.some((b) => b.i === i)) hover = i;
	}
	/** leaving the text keeps the handle while the pointer is on the gutter, and vice versa */
	function leaveDoc(e: MouseEvent) {
		if (!(e.relatedTarget as Element | null)?.closest?.('.gutter')) hover = null;
	}
	function leaveGutter(e: MouseEvent) {
		if (!(e.relatedTarget as Element | null)?.closest?.('.doc')) hover = null;
	}
	function clearSel() {
		if (editor) setBlockSel(editor.view, null);
		sel = null;
	}
	function openMenu(i: number, ev: Event) {
		const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
		menu = {
			i,
			x: Math.max(8, Math.min(r.left, innerWidth - 230)),
			y: r.bottom + 4,
			sub: null,
			todo: page.access === 'owner' && editor ? todoAtBlock(editor.state, i) : null,
		};
	}
	function closeMenu(focusHandle = true) {
		const i = menu?.i;
		menu = null;
		if (focusHandle && i !== undefined) wrap?.querySelector<HTMLElement>(`.bh[data-i="${i}"]`)?.focus();
	}
	function afterOp() {
		closeMenu(false);
		editor?.commands.focus();
		requestAnimationFrame(measure);
	}
	async function deleteBlock(i: number) {
		if (!editor) return;
		// the records stay on the server, but the page loses its only way in: ask first
		if (
			editor.state.doc.child(i)?.type.name === 'database' &&
			!(await askConfirm(
				phoneEnv
					? 'Remove this database from the page? Its records are kept.'
					: 'Remove this database from the page? Ctrl+Z puts it back while the page is open.',
				{
					ok: 'Remove',
					danger: true,
				},
			))
		)
			return afterOp();
		deletedWithUndo((view) => blockOps.deleteSelection(view, [i]));
		afterOp();
	}
	/** a message with Undo for one block delete; it goes away as soon as the page changes again */
	function deletedWithUndo(del: (view: Editor['view']) => unknown) {
		const ed = editor;
		if (!ed) return;
		ed.view.dispatch(closeHistory(ed.state.tr)); // its own undo step, apart from typing just before
		const before = ed.state.doc;
		del(ed.view);
		const after = ed.state.doc;
		if (after.eq(before)) return; // refused: nothing to undo
		showToast('Block deleted', {
			undo: () => void (!ed.isDestroyed && ed.state.doc.eq(after) && ed.commands.undo()),
		});
		const mine = toast.current;
		ed.once('update', () => toast.current === mine && closeToast());
	}
	function moveBlock(i: number, dir: -1 | 1) {
		if (editor) blockOps.moveSelection(editor.view, [i], dir);
		afterOp();
	}
	function duplicateBlock(i: number) {
		if (editor) blockOps.duplicateSelection(editor.view, [i]);
		afterOp();
	}
	function turn(i: number, kind: TurnKind) {
		if (editor) blockOps.turnInto(editor.view, i, kind);
		afterOp();
	}
	function colour(i: number, tone: string) {
		if (editor) blockOps.setToneAt(editor.view, i, tone);
		afterOp();
	}
	function deleteSelection() {
		if (!editor || !sel) return;
		blockOps.deleteSelection(editor.view, sel.indices);
		sel = null;
		editor.commands.focus();
		requestAnimationFrame(measure);
	}
	function duplicateSelection() {
		if (!editor || !sel) return;
		blockOps.duplicateSelection(editor.view, sel.indices);
		sel = null;
		editor.commands.focus();
		requestAnimationFrame(measure);
	}
	function setSub(sub: 'turn' | 'colour' | null) {
		if (menu) menu.sub = sub;
	}
	const menuCallout = $derived.by(() => {
		const e = editor;
		const m = menu;
		return !!e && !!m && e.state.doc.child(m.i)?.type.name === 'callout';
	});
	// Turn into would throw the records link away: a database block keeps Delete · Duplicate only
	const menuDatabase = $derived.by(() => {
		const e = editor;
		const m = menu;
		return !!e && !!m && e.state.doc.child(m.i)?.type.name === 'database';
	});

	async function openTodoPicker(nodeId: string, rect?: { left: number; bottom: number }) {
		if (page.access !== 'owner' || !editor) return;
		const text = todoTextById(editor.state.doc, nodeId);
		if (!text) return;
		// the id must be on the server before the reminder API can resolve the to-do (a lazy id or a new block);
		// an id already in the loaded doc is saved, so only then is no write needed
		if (!JSON.stringify(page.doc).includes(`"id":"${nodeId}"`)) {
			pending = true;
			if (!(await flush())) return;
		}
		const { x, y } = clampPopoverPos(
			rect?.left ?? 120,
			rect?.bottom ?? 120,
			340,
			360,
			innerWidth,
			innerHeight,
		);
		closeMenu(false);
		picker = { nodeId, text, x, y };
	}
	function openTodoFromMenu(i: number) {
		const t = menu?.todo ?? (editor ? todoAtBlock(editor.state, i) : null);
		if (!t) return;
		const m = menu;
		void openTodoPicker(t.id, m ? { left: m.x + 20, bottom: m.y + 20 } : undefined);
	}
	function refreshChips() {
		if (editor) editor.view.dispatch(editor.view.state.tr.setMeta('todoChips', true));
	}
	function setTodoList(nodeId: string, list: ReminderDTO[]) {
		todos = { ...todos, [nodeId]: list };
		refreshChips();
	}
	/** card 30 C4: the save cancelled reminders on ticked to-dos; strike their chips and offer Undo */
	function settleTodos(nodes: string[], undo?: UndoRef) {
		const open: Record<string, true> = {};
		for (const id of nodes)
			for (const r of todos[id] ?? [])
				if (r.status === 'scheduled' || r.status === 'processing') open[r.id] = true;
		const apply = (status: ReminderDTO['status']) => {
			const next = { ...todos };
			for (const id of nodes) next[id] = (next[id] ?? []).map((r) => (open[r.id] ? { ...r, status } : r));
			todos = next;
			refreshChips();
		};
		apply('cancelled');
		if (undo)
			showToast('Reminder cancelled', {
				undo: async () => {
					if (await undoLast(undo.id)) apply('scheduled');
				},
			});
	}
	const menuTodo = $derived(page.access === 'owner' ? (menu?.todo ?? null) : null);
	function onDocMouseDown(e: MouseEvent) {
		if (!editor || !editor.isEditable || !e.shiftKey) return;
		const t = e.target as HTMLElement;
		if (t.closest('button, input, select, textarea, a[href]')) return;
		const i = blockIndexAt(editor, e.clientX, e.clientY);
		if (i === null) return;
		e.preventDefault();
		e.stopPropagation();
		const prev = blockSelection(editor.state);
		// the first Shift+click anchors on the block holding the caret; later ones extend from that anchor
		const anchor = prev ? prev.anchor : editor.state.selection.$from.index(0);
		setBlockSel(editor.view, { anchor, indices: selectRange(anchor, i) });
	}
	function dragStart(e: DragEvent, i: number) {
		if (!editor || !editor.isEditable) return;
		drag = i;
		e.dataTransfer?.setData('text/plain', String(i));
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}
	function dragEnd() {
		drag = null;
		drop = null;
	}
	function dragOver(e: DragEvent) {
		if (drag === null || !editor || !wrap) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		drop = dropGapAt(blocks, e.clientY - wrap.getBoundingClientRect().top);
	}
	function dragDrop(e: DragEvent) {
		// only a gutter block drag is ours: every other drop (e.g. a board card) must reach its own handler
		if (drag === null || drop === null || !editor) return;
		e.preventDefault();
		e.stopPropagation();
		blockOps.moveTo(editor.view, drag, drop);
		dragEnd();
		requestAnimationFrame(measure);
	}
	function pressDown(e: PointerEvent) {
		if (!editor || !editor.isEditable || e.pointerType === 'mouse') return;
		// #592: long-pressing a database board card must not also start page block-selection (keep database block header long-press working)
		if ((e.target as HTMLElement | null)?.closest('.board .card')) return;
		const i = blockIndexAt(editor, e.clientX, e.clientY);
		if (i === null) return;
		const ed = editor;
		x0 = e.clientX;
		y0 = e.clientY;
		swallowClick = false;
		if (press) clearTimeout(press);
		press = setTimeout(() => {
			press = null;
			if (ed.isDestroyed) return;
			buzz('pickup');
			setBlockSel(ed.view, { anchor: i, indices: [i] });
			swallowClick = true;
		}, 500);
	}
	function pressUp(e: PointerEvent) {
		if (e.pointerType === 'mouse') return;
		if (press) clearTimeout(press);
		press = null;
		if (Math.abs(e.clientX - x0) > 10 || Math.abs(e.clientY - y0) > 10) swallowClick = true;
	}
	function phoneTap(e: MouseEvent) {
		// touch-originated selections (phone, coarse tablet) take tap add/remove; a mouse keeps the caret
		if ($finePointer || !editor || !editor.isEditable) return;
		const s = blockSelection(editor.state);
		if (!s) return;
		const t = e.target as HTMLElement;
		if (t.closest('button, input, select, textarea, a[href]')) return;
		const i = blockIndexAt(editor, e.clientX, e.clientY);
		if (i === null) return;
		e.preventDefault();
		e.stopPropagation();
		if (swallowClick) {
			swallowClick = false; // the tap that ends a long press never toggles it off
			return;
		}
		const next = toggleBlock(s.indices, i);
		setBlockSel(editor.view, next.length ? { anchor: next[0] as number, indices: next } : null);
	}
	function blockKeys(e: KeyboardEvent) {
		if (!editor || !editor.isEditable) return;
		const t = e.target as HTMLElement;
		if (t.closest?.('input, textarea, select')) return;
		if (document.querySelector('[aria-modal="true"]')) return;
		// a native block drag owns Esc: clear our state and let the browser cancel it, before any selection branch
		if (e.key === 'Escape' && drag !== null) {
			dragEnd();
			return;
		}
		if (menuEl?.contains(t)) return; // the menu owns its own keys
		if (e.key === 'Escape') {
			if (menu) {
				e.preventDefault();
				e.stopPropagation();
				closeMenu();
				return;
			}
			if (sel) {
				e.preventDefault();
				e.stopPropagation();
				clearSel();
			}
			return;
		}
		const s = blockSelection(editor.state);
		if (!s) return;
		const up = e.key === 'ArrowUp';
		const down = e.key === 'ArrowDown';
		if ((up || down) && e.altKey) {
			e.preventDefault();
			e.stopPropagation();
			blockOps.moveSelection(editor.view, s.indices, up ? -1 : 1);
			return;
		}
		// Shift+↑/↓ extends only when a block selection already exists
		if ((up || down) && e.shiftKey && !e.ctrlKey && !e.metaKey) {
			e.preventDefault();
			e.stopPropagation();
			setBlockSel(editor.view, {
				anchor: s.anchor,
				indices: extendSelection(s.indices, up ? -1 : 1, editor.state.doc.childCount),
			});
		}
	}
	function outside(e: MouseEvent) {
		const t = e.target as HTMLElement;
		if (menu && !menuEl?.contains(t)) closeMenu(false);
		if (sel && !wrap?.contains(t) && !t.closest?.('.bhbar, .bhmenu')) clearSel();
	}

	// ---------- "/" menu ----------
	const ITEMS = buildSlashItems({ addDatabase: () => void addDatabase(), pickFile });
	const items = (q: string) => filterSlashItems(ITEMS, q);

	async function addDatabase() {
		try {
			const r = await post<{ database: { id: string } }>('/api/databases', { pageId: page.id });
			editor
				?.chain()
				.focus()
				.insertContent({ type: 'database', attrs: { databaseId: r.database.id } })
				.run();
		} catch (e) {
			showError(e);
		}
	}
	// ---------- "[[" page picker (PG-LINK, DESIGN §2.4) ----------
	/** rows of the last good query: a failed one keeps what is on screen (DESIGN §3) */
	let mentionLast: MentionItem[] = [];
	let mentionBusy = false;
	function insertMention(
		e: Editor,
		range: { from: number; to: number },
		h: { id: string; title: string; icon?: string | null; archived?: boolean },
	) {
		(e.storage as unknown as { pageLink: { titles: PageDTO['links'] } }).pageLink.titles[h.id] = {
			title: h.title,
			icon: h.icon ?? null,
			archived: !!h.archived,
		};
		e.chain()
			.focus()
			.deleteRange(range)
			.insertContent([
				{ type: 'pageLink', attrs: { pageId: h.id } },
				{ type: 'text', text: ' ' },
			])
			.run();
	}
	/** D-V4-31: undo trashes the new page and drops the link node this run inserted */
	function dropMention(e: Editor, id: string) {
		const hit: { from: number; to: number }[] = [];
		e.state.doc.descendants((n, pos) => {
			if (n.type.name === 'pageLink' && n.attrs.pageId === id) hit.push({ from: pos, to: pos + n.nodeSize });
		});
		if (hit[0]) e.chain().focus().deleteRange(hit[0]).run();
	}
	/** the editor is gone (the user navigated away): drop this target's link nodes from the saved source page,
	 * so Undo never leaves a chip that later reads "Unavailable page" (D-V4-31). One retry on a 409. */
	async function unlinkOnServer(sourceId: string, targetId: string) {
		for (let attempt = 0; attempt < 2; attempt++) {
			const r = await get<{ page: PageDTO }>(`/api/pages/${sourceId}`);
			const { content, changed } = stripLinks(r.page.doc.content, targetId);
			if (!changed) return;
			try {
				await patch(`/api/pages/${sourceId}`, {
					doc: { type: 'doc', content },
					revision: r.page.revision,
				});
				return;
			} catch (err) {
				if ((err as { status?: number }).status !== 409 || attempt) throw err;
			}
		}
	}
	/** the create row: a child of the page being edited (D-V4-31) */
	async function createMention(e: Editor, range: { from: number; to: number }, title: string) {
		if (mentionBusy || page.access !== 'owner') return;
		mentionBusy = true;
		const source = page.id; // captured: the editor may be gone by the time the POST lands
		try {
			const r = await post<{ page: PageDTO }>('/api/pages', {
				parentId: source,
				title: title.slice(0, 300),
			});
			const shown = r.page.title || 'Untitled';
			// navigated away mid-POST: there is no caret to insert at, so say the link was not added
			const linked = editor === e;
			if (linked) insertMention(e, range, r.page);
			showToast(linked ? `Created "${shown}"` : `Created "${shown}" · no link (you left the page)`, {
				undo: async () => {
					try {
						await apiFetch('DELETE', `/api/pages/${r.page.id}`, undefined, NO_UNDO);
					} catch (err) {
						showError(err);
					}
					if (linked && editor === e) dropMention(e, r.page.id);
					else await unlinkOnServer(source, r.page.id).catch(showError); // no stray "Unavailable page"
					await invalidateAll().catch(() => {});
				},
			});
			await invalidateAll().catch(() => {}); // the sidebar shows the new child
		} catch (err) {
			showError(err); // the "[[text" stays, ready to retry
		} finally {
			mentionBusy = false;
		}
	}
	async function mentionItems(q: string): Promise<MentionItem[]> {
		const t = q.trim();
		if (!navigator.onLine) return (mentionLast = []); // the menu shows one line; nothing is sent
		type Row = { id: string; title: string; icon: string | null; parent?: string | null; archived?: boolean };
		try {
			const rows: Row[] = t
				? (
						await get<{ hits: { id: string; title: string; icon: string | null; archived: number }[] }>(
							`/api/pages/find?q=${encodeURIComponent(t)}`,
						)
					).hits
						.filter((h) => h.id !== page.id)
						.map((h) => ({ id: h.id, title: h.title, icon: h.icon, archived: !!h.archived }))
				: (
						await get<{ pages: { id: string; title: string; icon: string | null; parent: string | null }[] }>(
							`/api/pages/recent?n=10&exclude=${encodeURIComponent(page.id)}`, // never a link to itself (D-V4-56)
						)
					).pages;
			const items: MentionItem[] = rows.map((h) => ({ ...h, run: (e, r) => insertMention(e, r, h) }));
			if (t && page.access === 'owner') {
				const title = t.slice(0, 300);
				items.push({ title, create: true, run: (e, r) => void createMention(e, r, title) });
			}
			return (mentionLast = items);
		} catch (err) {
			showError(err);
			// the last good rows stay on screen; if they had a create row it keeps matching the visible
			// "[[text, never the previous query's title (a click would create the wrong page)
			const hadCreate = mentionLast.some((i) => i.create);
			const kept = mentionLast.filter((i) => !i.create);
			if (hadCreate && t && page.access === 'owner') {
				const title = t.slice(0, 300);
				kept.push({ title, create: true, run: (e2, r) => void createMention(e2, r, title) });
			}
			return (mentionLast = kept);
		}
	}

	// ---------- uploads ----------
	let fileInput: HTMLInputElement | undefined = $state();
	let fileKind: 'image' | 'file' = 'image';
	function pickFile(k: 'image' | 'file') {
		fileKind = k;
		if (fileInput) {
			fileInput.accept = k === 'image' ? 'image/png,image/jpeg,image/gif,image/webp' : '';
			fileInput.click();
		}
	}
	async function upload(f: File) {
		const lim: UploadLimits = await apiRaw('/api/attachments').then((r) => r.json());
		const err = validateUploadFile(f, fileKind, lim);
		if (err) return showToast(err, { kind: 'error' });
		const r = await apiRaw(`/api/attachments?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream' }, body: f });
		const j = await r.json();
		if (!r.ok) throw new Error(j?.error?.message ?? 'Upload failed');
		if (!editor) return;
		if (fileKind === 'image') {
			const alt = await askText('Describe the image (alt text, required)', { value: f.name.replace(/\.[^.]+$/, ''), ok: 'Add image' }); // prettier-ignore
			if (!alt) return showToast('Image not added: it needs a description.', { kind: 'error' });
			editor.chain().focus().setImage({ src: j.attachment.url, alt }).run();
		} else {
			editor.chain().focus().insertContent({ type: 'paragraph', content: [{ type: 'text', text: `📎 ${f.name}`, marks: [{ type: 'link', attrs: { href: j.attachment.url } }] }] }).run();
		}
	} // prettier-ignore

	// pasted pictures: uploaded files only (others are left out), always with a description
	const PageImage = Image.extend({
		addAttributes() {
			return {
				...this.parent?.(),
				src: { default: null, parseHTML: (el: HTMLElement) => ownImageSrc(el.getAttribute('src'), location.origin) },
				alt: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('alt')?.trim() || 'Pasted image' },
			};
		},
		parseHTML: () => [{ tag: 'img[src]', getAttrs: (el) => (ownImageSrc(el.getAttribute('src'), location.origin) ? null : false) }],
		addInputRules: () => [], // typing ![alt](address) would make a picture from another site
	}); // prettier-ignore

	// ---------- save ----------
	function changed() {
		pending = true;
		onstate?.('saving');
		if (timer) clearTimeout(timer);
		timer = setTimeout(flush, 600);
	}
	let inflight: Promise<void> | null = null;
	/** true = nothing was pending or the save went through; false = the text is still here and unsaved */
	export async function flush(): Promise<boolean> {
		if (timer) clearTimeout(timer);
		timer = null;
		while (inflight) await inflight; // another waiter may have started a newer save
		if (!pending || !editor) return true;
		pending = false;
		const doc = editor.getJSON() as PageDTO['doc'];
		let ok = true;
		inflight = (async () => {
			ok = await write(doc);
			inflight = null;
		})();
		await inflight;
		return ok;
	}
	async function write(doc: PageDTO['doc']): Promise<boolean> {
		// a destroyed editor must not mark the next page
		const report = (s: 'saving' | 'saved' | 'failed' | 'conflict') => editor && onstate?.(s);
		try {
			const r = await saves.save({ doc });
			if (r.todoCancelled?.length) settleTodos(r.todoCancelled, r.undo);
			if (r.todoReminders) {
				todos = r.todoReminders;
				refreshChips();
			}
			report(pending ? 'saving' : 'saved');
			onsaved?.(r.page);
			return true;
		} catch (e) {
			pending = true; // text stays here; next change or Retry tries again
			report((e as { status?: number }).status === 409 ? 'conflict' : 'failed');
			showError(e);
			return false;
		}
	}
	/** trashed, or left on purpose: do not send what could not be saved */
	export const discard = () => (pending = false);
	export const retry = () => ((pending = true), flush());
	export const dirty = () => pending || !!inflight;
	/** the text the server may not have yet */
	export const unsaved = () => (dirty() && editor ? (editor.getJSON() as PageDTO['doc']) : null);
	/** put kept text back as an edit like any other */
	export const restore = (doc: PageDTO['doc']) => void editor?.commands.setContent(doc as Content);
	/** #545: the title's Enter / Down moves into the editor */
	export const focus = () => editor?.commands.focus('start');

	/** #611: keep table-layout:fixed while giving wide tables a readable per-column minimum inside .tableWrapper */
	function syncTables() {
		if (!el) return;
		for (const t of el.querySelectorAll<HTMLTableElement>('table')) {
			const cols = t.querySelector('tr')?.children.length ?? 0;
			t.style.minWidth = cols > 1 ? `${cols * 80}px` : '';
		}
	}
	onMount(() => {
		const ed = new Editor({
			element: el,
			extensions: [
				StarterKit.configure({ heading: { levels: HEADING_LEVELS as (1 | 2 | 3)[] }, link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'], HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } } }),
				TableKit.configure({ table: { resizable: false } }),
				TaskList,
				TaskItem.configure({ nested: true }),
				Extension.create({ name: 'editGuard', addProseMirrorPlugins: () => [editGuard(() => canEdit)] }),
				BlockIds,
				SafeLinks,
				TodoChips.configure({ get: () => todos, tz: () => tz, h12: () => appPage.data.user?.region === 'us', open: openTodoPicker }),
				PageImage.configure({ inline: false }),
				PageLink.configure({ titles: page.links }),
				DatabaseBlock.configure({
					access: page.access,
					// a key or cut that would remove a database is refused; say how to delete it on purpose
					onBlocked: () => showToast(phoneEnv ? 'To remove a database, long-press it, then Delete.' : 'To remove a database, use ⋮⋮ › Delete on its block.'),
				}),
				Callout,
				Toggle,
				TableOfContents,
				BlockSelection,
				BlockKeys,
				Slash.configure({ items }),
				PageMention.configure({ items: mentionItems }),
			],
			content: (page.doc.content.length ? page.doc : { type: 'doc', content: [{ type: 'paragraph' }] }) as Content,
			editable: canEdit,
			editorProps: {
				attributes: { 'aria-label': 'Page content', class: 'pm' },
				// #839: pasted small headings become H3, not plain text
				transformPastedHTML: (html) => html.replace(/<(\/?)h[456](?=[\s>/])/gi, '<$1h3'),
			},
			onCreate: () => requestAnimationFrame(syncTables),
			onUpdate: ({ transaction }) => {
				// the user's change, not the editor's own normalising: the text is now the newest thing
				if (transaction.docChanged && transaction.getMeta('addToHistory') !== false) dbSteps.clear();
				syncTables();
				changed();
			},
			onTransaction: ({ editor: e }) => {
				inTable = e.isActive('table');
				inCallout = e.isActive('callout');
				marks = { bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'), code: e.isActive('code'), link: e.isActive('link') };
				// card 29: the bar follows the plugin's selection; the gutter follows the rendered block heights
				sel = blockSelection(e.state);
				// card 30: the phone Block sheet's reminder row follows the caret (a derived would cache the selection)
				sheetTodo =
					page.access === 'owner' ? todoAtBlock(e.state, e.state.selection.$from.index(0)) : null;
				if (e.isEditable) requestAnimationFrame(measure);
			},
		}); // prettier-ignore
		// internal links open in the app
		ed.view.dom.addEventListener('click', (ev) => {
			const a = (ev.target as HTMLElement).closest('a.pl[href]') as HTMLAnchorElement | null;
			if (a) {
				ev.preventDefault();
				location.href = a.href;
			}
		});
		editor = ed;
		// card 29: the app's phone rule (width < 700 OR coarse + ≤ 500 tall), live, so a resize moves the
		// gutter / long-press paths with the layout and a coarse desktop-width tablet still gets handles
		const phoneMq = matchMedia(PHONE_MQ);
		phoneEnv = phoneMq.matches;
		const onPhoneMq = (e: MediaQueryListEvent) => {
			phoneEnv = e.matches;
			if (e.matches) {
				hover = null;
				clearSel();
				closeMenu(false);
			}
		};
		phoneMq.addEventListener('change', onPhoneMq);
		requestAnimationFrame(measure);
		// card 29: Shift+click selects whole blocks; capture so ProseMirror does not also extend the text selection
		ed.view.dom.addEventListener('mousedown', onDocMouseDown, true);
		// card 29: block drags belong to the gutter (capture: ProseMirror must not insert the dragged text)
		const dragLeave = (e: DragEvent) => {
			if (!wrap?.contains(e.relatedTarget as Node | null)) drop = null;
		};
		wrap?.addEventListener('dragover', dragOver, true);
		wrap?.addEventListener('drop', dragDrop, true);
		wrap?.addEventListener('dragleave', dragLeave);
		// Ctrl+Z / Ctrl+Y on a page = this page's undo, even after a toolbar click took focus out of the text
		// (the app-wide undo would otherwise undo the last planner action instead)
		// except when a database change is newer than the text's: that is on the server journal, so the app's
		dbSteps.clear();
		database.changed = false;
		const keys = (e: KeyboardEvent) => {
			const k = e.key.toLowerCase();
			if (!(e.ctrlKey || e.metaKey) || e.altKey || (k !== 'z' && k !== 'y') || !ed.isEditable) return;
			const t = e.target as HTMLElement;
			// a field keeps its own undo; a database's tick box has none
			if (t.closest?.('input:not([data-undo]), textarea, select')) return;
			const inDb = !!t.closest?.('[data-db]');
			if (!inDb && ed.view.dom.contains(t)) return;
			// nothing typed to take back, after or inside a database: the app's undo still works
			if (k === 'z' && !e.shiftKey && (dbSteps.size || ((inDb || database.changed) && !ed.can().undo())))
				return;
			if (!inDb && t.closest?.('[contenteditable]')) return;
			if (document.querySelector('[aria-modal="true"]')) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			const c = ed.chain().focus();
			(k === 'y' || e.shiftKey ? c.redo() : c.undo()).run();
		};
		addEventListener('keydown', keys, true);
		// card 29: the block keys (selection, Alt/Shift arrows, Esc) and a click outside
		addEventListener('keydown', blockKeys, true);
		addEventListener('mousedown', outside, true);
		const onScroll = () => measure();
		const onResize = () => measure();
		addEventListener('scroll', onScroll, true);
		addEventListener('resize', onResize);
		return () => {
			removeEventListener('keydown', keys, true);
			removeEventListener('keydown', blockKeys, true);
			removeEventListener('mousedown', outside, true);
			removeEventListener('scroll', onScroll, true);
			removeEventListener('resize', onResize);
			ed.view.dom.removeEventListener('mousedown', onDocMouseDown, true);
			wrap?.removeEventListener('dragover', dragOver, true);
			wrap?.removeEventListener('drop', dragDrop, true);
			wrap?.removeEventListener('dragleave', dragLeave);
			phoneMq.removeEventListener('change', onPhoneMq);
			// queues behind a save that is still running
			if (pending) void write(ed.getJSON() as PageDTO['doc']);
			ed.destroy();
			editor = null;
		};
	});

	const cmd = (f: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
		editor && f(editor.chain().focus()).run();
	async function setLink() {
		if (!editor) return;
		if (editor.isActive('link')) return cmd((c) => c.unsetLink());
		const href = await askText('Link address (https://…)', { ok: 'Add link' });
		if (!href) return;
		if (!isAllowedLinkHref(href))
			return showToast('Links must start with https://, http:// or mailto:', { kind: 'error' });
		cmd((c) => c.extendMarkRange('link').setLink({ href }));
	}
	const op = (f: 'duplicate' | 'remove') => editor && blockOps[f](editor.view);
	// card 18 (D-V4-24): tone lives in today's block actions until card 29 moves it into the ⋮⋮ menu
	const setTone = (v: string) => {
		if (!editor || !editor.isEditable) return;
		editor.chain().focus().updateAttributes('callout', { tone: v }).run();
	};
	// phone (#98): toolbar docks above the keyboard only while typing; block actions in one sheet
	let typing = $state(false);
	let blockMenu = $state(false);
	let colourMenu = $state(false);
	onMount(() => {
		const dom = el?.querySelector('.pm');
		const on = () => (typing = true);
		const off = (e: Event) => {
			const to = (e as FocusEvent).relatedTarget as HTMLElement | null;
			// microtask: removing the focused editor fires focusout inside Svelte's teardown, where state writes throw (#297)
			if (!to?.closest('.tools')) queueMicrotask(() => (typing = false));
		};
		dom?.addEventListener('focusin', on);
		dom?.addEventListener('focusout', off);
		return () => {
			dom?.removeEventListener('focusin', on);
			dom?.removeEventListener('focusout', off);
		};
	});
</script>

{#if canEdit}
	<EditorToolbar
		{marks}
		{inTable}
		{typing}
		oncmd={cmd}
		onsetlink={setLink}
		onblockmenu={() => (blockMenu = true)}
	/>
{/if}
<div class="docwrap" bind:this={wrap}>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div
		class="doc"
		bind:this={el}
		onmousemove={hoverAt}
		onmouseleave={leaveDoc}
		onclick={phoneTap}
		onpointerdown={pressDown}
		onpointerup={pressUp}
		onpointercancel={pressUp}
	></div>
	<BlockGutter
		{canEdit}
		{phoneEnv}
		{blocks}
		{hover}
		{drop}
		{sel}
		onhover={(i) => (hover = i)}
		onleavegutter={leaveGutter}
		ondragstart={dragStart}
		ondragend={dragEnd}
		onopenmenu={openMenu}
		ondeletesel={deleteSelection}
		onduplicatesel={duplicateSelection}
		onclearsel={clearSel}
	/>
</div>
<input
	class="sr-only"
	type="file"
	tabindex="-1"
	aria-label="Insert image or file"
	bind:this={fileInput}
	onchange={async (e) => {
		const f = e.currentTarget.files?.[0];
		e.currentTarget.value = '';
		if (f) await upload(f).catch(showError);
	}}
/>

{#if menu && editor}
	<BlockHandleMenu
		{menu}
		bind:menuEl
		childCount={editor.state.doc.childCount}
		{menuTodo}
		{menuDatabase}
		{menuCallout}
		onclose={closeMenu}
		onmove={moveBlock}
		onduplicate={duplicateBlock}
		onopentodo={openTodoFromMenu}
		onsetsub={setSub}
		onturn={turn}
		oncolour={colour}
		ondelete={deleteBlock}
	/>
{/if}

<EditorSheets
	pageId={page.id}
	isOwner={page.access === 'owner'}
	{tz}
	{picker}
	blockMenuOpen={blockMenu && !!editor}
	colourMenuOpen={colourMenu}
	isEditable={!!editor?.isEditable}
	{inCallout}
	{sheetTodo}
	onclosepicker={() => (picker = null)}
	oncloseblockmenu={() => (blockMenu = false)}
	onclosecolourmenu={() => (colourMenu = false)}
	onopencolourmenu={() => (colourMenu = true)}
	onopentodo={(id, rect) => void openTodoPicker(id, rect)}
	ontodolist={setTodoList}
	onmoveblock={(dir) => editor && blockOps.move(editor.view, dir)}
	onduplicateblock={() => op('duplicate')}
	ondeleteblock={() => deletedWithUndo(() => op('remove'))}
	onsettone={setTone}
	onfocuseditor={() => editor?.commands.focus()}
/>

<style>
	.docwrap {
		position: relative;
	}
	.doc :global(.pm > .bhsel) {
		background: var(--pill-card);
		border-radius: 4px;
	}
	/* card 30 (DESIGN §2.9): the 🔔 chip after a to-do's text, and the desktop reminder picker */
	.doc :global(.todo-chip) {
		display: inline-flex;
		align-items: center;
		min-height: 24px;
		margin-left: 6px;
		padding: 0 8px;
		border: 1px solid var(--rule);
		border-radius: 999px;
		background: var(--ground);
		color: var(--ink);
		font: inherit;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
		vertical-align: middle;
	}
	.doc :global(.todo-chip.done) {
		text-decoration: line-through;
		color: var(--quiet);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.doc :global(.todo-chip) {
			min-height: 48px;
			padding: 0 12px;
		}
		.doc {
			padding-bottom: 64px; /* last line clears the docked toolbar */
		}
		/* 22 px box, 48 dp to tap */
		.doc :global(ul[data-type='taskList'] li > label) {
			position: relative;
		}
		.doc :global(ul[data-type='taskList'] li > label::after) {
			content: '';
			position: absolute;
			inset: -12px;
		}
		.doc :global(ul[data-type='taskList'] input) {
			width: 22px;
			height: 22px;
		}
	}
	.doc :global(.pm) {
		outline: none;
		min-height: 50vh;
		font-size: 15px;
		line-height: 1.6;
		color: var(--ink);
	}
	/* desktop: bigger text (owner 2026-11-16: had to squint) */
	@media (min-width: 1024px) {
		.doc :global(.pm) {
			font-size: 17px;
		}
	}
	.doc :global(.pm > *) {
		margin: 3px 0;
	}
	.doc :global(.pm p) {
		margin: 3px 0;
	}
	.doc :global(.pm h1) {
		font-size: 26px;
		margin: 18px 0 6px;
	}
	.doc :global(.pm h2) {
		font-size: 21px;
		margin: 14px 0 4px;
	}
	.doc :global(.pm h3) {
		font-size: 17px;
		margin: 12px 0 4px;
	}
	.doc :global(.pm > :first-child) {
		margin-top: 0;
	}
	.doc :global(.pm ul),
	.doc :global(.pm ol) {
		margin: 6px 0;
		padding-left: 22px;
	}
	.doc :global(.pm li p) {
		margin: 0;
	}
	.doc :global(.pm hr) {
		border: 0;
		border-top: 1.5px solid var(--rule);
		margin: 14px 0;
	}
	/* card 29 C11: the empty page prompt also matched the trailing-break <br> ProseMirror puts in an empty block */
	.doc :global(.pm > p:only-child:is(:empty, :has(> br.ProseMirror-trailingBreak:only-child))::before) {
		content: 'Write something, or type / for blocks';
		color: var(--quiet);
		pointer-events: none;
		float: left;
		height: 0;
	}
	.doc :global(.tableWrapper) {
		overflow-x: auto;
		max-width: 100%;
		-webkit-overflow-scrolling: touch;
	}
	.doc :global(table) {
		border-collapse: collapse;
		table-layout: fixed;
		width: 100%;
		margin: 8px 0;
		font-size: 14px;
	}
	.doc :global(td),
	.doc :global(th) {
		border: 1px solid var(--rule);
		padding: 6px 10px;
		min-width: 60px;
		vertical-align: top;
		text-align: left;
		overflow-wrap: anywhere;
	}
	.doc :global(th) {
		background: var(--ground);
	}
	.doc :global(ul[data-type='taskList']) {
		list-style: none;
		padding-left: 0;
	}
	.doc :global(ul[data-type='taskList'] li) {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin: 4px 0;
	}
	.doc :global(ul[data-type='taskList'] li > label) {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		height: max(1.6em, 24px);
	}
	.doc :global(ul[data-type='taskList'] input) {
		width: 16px;
		height: 16px;
		margin: 0;
	}
	.doc :global(ul[data-type='taskList'] li > div) {
		flex: 1;
		min-width: 0;
	}
	.doc :global(ul[data-type='taskList'] li[data-checked='true'] > div) {
		text-decoration: line-through;
		color: var(--quiet);
	}
	.doc :global(img) {
		max-width: 100%;
		border-radius: 8px;
	}
	/* external links: underline = not colour alone; padding lifts the hit area to 24 px (#284) */
	.doc :global(.pm a:not(.pl)) {
		text-decoration: underline;
		padding: 3px 0;
	}
	.doc :global(a.pl) {
		padding: 0 4px;
		border-radius: 4px;
		background: var(--pill);
		color: var(--pill-ink);
		text-decoration: none;
	}
	.doc :global(a.pl.arch) {
		font-style: italic;
	}
	.doc :global(a.pl.gone) {
		opacity: 0.6;
		text-decoration: line-through;
	}
	.doc :global(blockquote) {
		border-left: 3px solid var(--rule);
		margin-left: 0;
		padding-left: 12px;
	}
	/* card 18 (DESIGN §2.3): callout tones come from the token pairs in app.css / THEME.md */
	.doc :global(.callout) {
		position: relative;
		border-left: 3px solid var(--cal-bar);
		border-radius: 10px;
		background: var(--cal-bg);
		padding: 6px 12px;
		margin: 6px 0;
	}
	.doc :global(.callout[data-tone='grey']) {
		--cal-bg: var(--callout-grey-bg);
		--cal-bar: var(--callout-grey-bar);
	}
	.doc :global(.callout[data-tone='blue']) {
		--cal-bg: var(--callout-blue-bg);
		--cal-bar: var(--callout-blue-bar);
	}
	.doc :global(.callout[data-tone='yellow']) {
		--cal-bg: var(--callout-yellow-bg);
		--cal-bar: var(--callout-yellow-bar);
	}
	.doc :global(.callout[data-tone='red']) {
		--cal-bg: var(--callout-red-bg);
		--cal-bar: var(--callout-red-bar);
	}
	.doc :global(.callout .cal-emoji) {
		display: block;
		min-width: 24px;
		min-height: 24px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 20px;
		line-height: 1.2;
		text-align: left;
		cursor: pointer;
	}
	.doc :global(.callout .cal-emoji[hidden]) {
		display: none;
	}
	.doc :global(.callout .cal-c > :first-child) {
		margin-top: 0;
	}
	.doc :global(.tog) {
		position: relative;
		margin: 6px 0;
	}
	.doc :global(.tog-chev) {
		position: absolute;
		left: 0;
		top: 2px;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--quiet);
		font: inherit;
		font-size: 13px;
		line-height: 1;
		cursor: pointer;
	}
	.doc :global(.tog-chev:hover) {
		background: var(--pill);
		color: var(--pill-ink);
	}
	.doc :global(.tog-c > :first-child) {
		padding-left: 28px;
	}
	.doc :global(.tog-c > :not(:first-child)) {
		margin-left: 24px;
	}
	.doc :global(.tog[data-open='false'] .tog-c > :not(:first-child)) {
		display: none;
	}
	.doc :global(.tog-empty) {
		color: var(--quiet);
		pointer-events: none;
	}
	.doc :global(.toc) {
		background: var(--ground);
		border-radius: 10px;
		padding: 8px 12px;
		margin: 8px 0;
	}
	.doc :global(.toc-title) {
		margin-bottom: 4px;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--quiet);
	}
	.doc :global(.toc-row) {
		display: block;
		width: 100%;
		min-height: 24px;
		padding: 2px 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.doc :global(.toc-row[data-level='2']) {
		padding-left: 16px;
	}
	.doc :global(.toc-row[data-level='3']) {
		padding-left: 32px;
	}
	.doc :global(.toc-row:hover) {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.doc :global(.toc-empty) {
		padding: 2px 0;
		font-size: 13px;
		color: var(--faint);
	}
	/* card 18 (DESIGN §0 line 11): chevron, callout emoji and every TOC row are 48 dp on phone */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.doc :global(.callout .cal-emoji),
		.doc :global(.tog-chev) {
			min-width: 48px;
			min-height: 48px;
		}
		.doc :global(.tog-chev) {
			top: 0;
			font-size: 20px;
		}
		.doc :global(.tog-c > :first-child) {
			padding-left: 52px;
		}
		.doc :global(.toc-row) {
			min-height: 48px;
			font-size: 15px;
		}
	}
	.doc :global(pre) {
		background: var(--pill);
		color: var(--pill-ink);
		padding: 8px 12px;
		border-radius: 8px;
		overflow-x: auto;
	}
</style>
