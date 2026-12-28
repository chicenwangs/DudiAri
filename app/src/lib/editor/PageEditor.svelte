<!-- Pages editor (FEATURES §6 PG-EDIT/BLOCKS/SLASH/MOVE/INLINE/TABLE/LINK). Tiptap is created in onMount and
     destroyed on teardown; only its reference is raw state, so the template can read it and Tiptap never sees a proxy (ADR-002).
     Autosave ~600 ms after the last change; failed save keeps the text. -->
<script lang="ts">
	import { askConfirm, askText } from '$lib/client/dialog.svelte';
	import { invalidateAll } from '$lib/client/refresh';
	import { finePointer, PHONE_MQ } from '$lib/client/phone';
	import { backCloses } from '$lib/client/layers';
	import { buzz } from '$lib/client/haptics';
	import ActionSheet from '$lib/components/ActionSheet.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import Reminders from '$lib/components/Reminders.svelte';
	import ImageLightbox from '$lib/components/ImageLightbox.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import { onMount, untrack } from 'svelte';
	import { Editor, Extension, type Content } from '@tiptap/core';
	import { editGuard } from './edit-guard';
	import type { Node as PMNode } from '@tiptap/pm/model';
	import type { EditorState } from '@tiptap/pm/state';
	import StarterKit from '@tiptap/starter-kit';
	import { TableKit } from '@tiptap/extension-table';
	import { TaskItem, TaskList } from '@tiptap/extension-list';
	import Image from '@tiptap/extension-image';
	import {
		patch,
		get,
		post,
		apiFetch,
		NO_UNDO,
		clearDbSteps,
		database,
		dbSteps,
		apiRaw,
	} from '$lib/client/api';
	import { closeToast, showError, showToast, toast } from '$lib/client/toast.svelte';
	import { closeHistory } from '@tiptap/pm/history';
	import {
		BlockIds,
		BlockKeys,
		BlockSelection,
		blockSelection,
		setBlockSel,
		Callout,
		Column,
		Columns,
		columnContext,
		DatabaseBlock,
		PageDoc,
		PageLink,
		PageMention,
		Slash,
		TableOfContents,
		SafeLinks,
		Toggle,
		TodoChips,
		CALLOUT_TONES,
		blockOps,
		type BlockSel,
		type MentionItem,
		type SlashItem,
	} from './extensions.svelte';
	import { TURN_KINDS, extendSelection, selectRange, toggleBlock, type TurnKind } from './block-select';
	import { page as appPage } from '$app/state';
	import { todoSourceId } from '$lib/block-ids';
	import { HEADING_LEVELS, ownImageSrc } from '$lib/page-rules';
	import type { SaveLine } from '$lib/client/page-saves';
	import type { PageDTO, ReminderDTO, UndoRef } from '$lib/types';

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
	// 4.3: column context when the caret sits inside a top-level `columns` block
	let colInfo = $state<{ topIndex: number; colIdx: number; colCount: number } | null>(null);
	// read once: the page remounts the editor on another access, and keeps this one while it holds unsaved text
	const canEdit = untrack(() => page.access !== 'view');

	// ---------- card 29 (D-V4-45): gutter handles, block selection, drag, menu ----------
	let wrap: HTMLDivElement | undefined = $state();
	let menuEl: HTMLDivElement | undefined = $state();
	let blocks = $state<{ i: number; top: number; h: number; label: string }[]>([]);
	let hover = $state<number | null>(null);
	let menu = $state<{
		i: number;
		x: number;
		y: number;
		sub: null | 'turn' | 'colour' | 'columns';
		todo: { id: string; text: string } | null;
	} | null>(null);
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
	let picker = $state<{ nodeId: string; text: string; x: number; y: number } | null>(null);
	let pickerEl: HTMLDivElement | undefined = $state();

	/** the measured top-level blocks: gutter button top/height and its accessible label */
	function measure() {
		if (!editor || !wrap) return;
		const doc = editor.state.doc;
		const blank =
			doc.childCount === 1 && doc.child(0).type.name === 'paragraph' && doc.child(0).content.size === 0;
		if (!editor.isEditable || blank) {
			blocks = [];
			return;
		}
		const base = wrap.getBoundingClientRect();
		const out: { i: number; top: number; h: number; label: string }[] = [];
		let pos = 0;
		for (let i = 0; i < doc.childCount; i++) {
			const n = doc.child(i);
			const dom = editor.view.nodeDOM(pos);
			pos += n.nodeSize;
			// TrailingNode appends a blank paragraph after a non-paragraph last block: not a movable block
			if (i === doc.childCount - 1 && n.type.name === 'paragraph' && n.content.size === 0) continue;
			if (!(dom instanceof HTMLElement)) continue;
			const r = dom.getBoundingClientRect();
			const text = (n.textContent || '').trim().replace(/\s+/g, ' ');
			out.push({ i, top: r.top - base.top, h: r.height, label: text.slice(0, 40) || 'block' });
		}
		blocks = out;
	}
	const blockIndexAt = (x: number, y: number): number | null => {
		if (!editor) return null;
		const c = editor.view.posAtCoords({ left: x, top: y });
		if (!c) return null;
		return editor.state.doc.resolve(c.pos).index(0);
	};
	function hoverAt(e: MouseEvent) {
		if (!editor || !editor.isEditable) return;
		const i = blockIndexAt(e.clientX, e.clientY);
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
			todo: page.access === 'owner' ? todoAt(i) : null,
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
	/** a message with Undo for one block change; it goes away as soon as the page changes again */
	function deletedWithUndo(del: (view: Editor['view']) => unknown, said = 'Block deleted') {
		const ed = editor;
		if (!ed) return;
		ed.view.dispatch(closeHistory(ed.state.tr)); // its own undo step, apart from typing just before
		const before = ed.state.doc;
		del(ed.view);
		const after = ed.state.doc;
		if (after.eq(before)) return; // refused: nothing to undo
		showToast(said, {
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
	function splitCols(i: number, count: 2 | 3) {
		if (editor) blockOps.splitIntoColumns(editor.view, i, count);
		afterOp();
	}
	function removeCols(i: number) {
		if (editor) blockOps.removeColumns(editor.view, i);
		afterOp();
	}
	function moveCol(dir: -1 | 1) {
		if (editor) blockOps.moveBetweenColumns(editor.view, dir);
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
	$effect(() => {
		if (menu && menuEl)
			menuEl.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus({ preventScroll: true });
	});
	$effect(() => {
		if (picker && pickerEl) pickerEl.focus({ preventScroll: true });
	});
	function setSub(sub: 'turn' | 'colour' | 'columns' | null) {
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
	const menuColumns = $derived.by(() => {
		const e = editor;
		const m = menu;
		const node = e && m ? e.state.doc.child(m.i) : null;
		return node?.type.name === 'columns' ? node.childCount : 0;
	});

	/** card 30: the to-do a block menu / phone sheet acts on — the caret's item, else the first unchecked one */
	function todoAt(
		i: number,
		state: EditorState | undefined = editor?.state,
	): { id: string; text: string } | null {
		if (!state || i < 0 || i >= state.doc.childCount) return null;
		const block = state.doc.child(i);
		if (!block || block.type.name !== 'taskList') return null;
		let hit: { id: string; text: string } | null = null;
		const take = (n: PMNode) => {
			if (hit || n.type.name !== 'taskItem' || n.attrs.checked) return;
			const id = typeof n.attrs.id === 'string' ? n.attrs.id : '';
			if (id) hit = { id, text: (n.textContent || '').trim().slice(0, 120) || 'To-do' };
		};
		const sel = state.selection.$from;
		if (sel.index(0) === i) {
			for (let d = sel.depth; d > 0; d--) {
				const n = sel.node(d);
				if (n.type.name === 'taskItem') {
					take(n);
					break;
				}
			}
		}
		if (!hit) block.descendants((n) => take(n));
		return hit;
	}
	/** the chip only knows its node id: find the live to-do (a ticked one has no picker) */
	function todoText(nodeId: string): string | null {
		const e = editor;
		if (!e) return null;
		let out: string | null = null;
		e.state.doc.descendants((n) => {
			if (out || n.type.name !== 'taskItem' || n.attrs.id !== nodeId) return;
			out = (n.textContent || '').trim().slice(0, 120) || 'To-do';
		});
		return out;
	}
	async function openTodoPicker(nodeId: string, rect?: { left: number; bottom: number }) {
		if (page.access !== 'owner') return;
		const text = todoText(nodeId);
		if (!text) return;
		// the id must be on the server before the reminder API can resolve the to-do (a lazy id or a new block);
		// an id already in the loaded doc is saved, so only then is no write needed
		if (!JSON.stringify(page.doc).includes(`"id":"${nodeId}"`)) {
			pending = true;
			if (!(await flush())) return;
		}
		const x = Math.max(8, Math.min(rect?.left ?? 120, innerWidth - 340));
		const y = Math.max(8, Math.min((rect?.bottom ?? 120) + 6, innerHeight - 360));
		closeMenu(false);
		picker = { nodeId, text, x, y };
	}
	function openTodoFromMenu(i: number) {
		const t = menu?.todo ?? todoAt(i);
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
	let sheetTodo = $state<{ id: string; text: string } | null>(null);
	function onDocMouseDown(e: MouseEvent) {
		if (!editor || !editor.isEditable || !e.shiftKey) return;
		const t = e.target as HTMLElement;
		if (t.closest('button, input, select, textarea, a[href]')) return;
		const i = blockIndexAt(e.clientX, e.clientY);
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
		const y = e.clientY - wrap.getBoundingClientRect().top;
		let gap = blocks.length;
		for (const b of blocks) {
			if (y < b.top + b.h / 2) {
				gap = b.i;
				break;
			}
		}
		drop = gap;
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
	const dropTop = (gap: number) => {
		const b = blocks.find((x) => x.i === gap);
		if (b) return Math.max(0, b.top - 1);
		const last = blocks[blocks.length - 1];
		return last ? last.top + last.h - 1 : 0;
	};
	function pressDown(e: PointerEvent) {
		if (!editor || !editor.isEditable || e.pointerType === 'mouse') return;
		// #592: long-pressing a database board card must not also start page block-selection (keep database block header long-press working)
		if ((e.target as HTMLElement | null)?.closest('.board .card')) return;
		const i = blockIndexAt(e.clientX, e.clientY);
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
		const i = blockIndexAt(e.clientX, e.clientY);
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
	function menuKeys(e: KeyboardEvent) {
		if (!menuEl) return;
		const items = [...menuEl.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			closeMenu();
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		e.stopPropagation();
		const at = items.indexOf(document.activeElement as HTMLButtonElement);
		const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
		items[next]?.focus();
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
		if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && s.indices.length) {
			e.preventDefault();
			e.stopPropagation();
			deletedWithUndo((view) => blockOps.deleteSelection(view, s.indices));
			clearSel();
			editor.commands.focus();
			requestAnimationFrame(measure);
			return;
		}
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
	const ITEMS: SlashItem[] = [
		{ title: 'Text', run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
		{ title: 'Heading 1', hint: 'Big heading', keys: 'h1', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 1 }).run() },
		{ title: 'Heading 2', hint: 'Medium heading', keys: 'h2', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 2 }).run() },
		{ title: 'Heading 3', hint: 'Small heading', keys: 'h3', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 3 }).run() },
		{ title: 'Bullet list', hint: 'Simple list', run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
		{ title: 'Numbered list', hint: 'Steps in order', run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
		{ title: 'To-do list', hint: 'Checkboxes', keys: 'todo', run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
		{ title: 'Divider', hint: 'A line between parts', run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
		{ title: 'Table', run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
		{ title: 'Quote', run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
		{ title: 'Callout', hint: 'Highlight a note', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [{ type: 'paragraph' }] }).run() },
		{ title: 'Toggle', hint: 'Hide details under a line', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'toggle', attrs: { open: false }, content: [{ type: 'paragraph' }, { type: 'paragraph' }] }).run() },
		{ title: 'Columns', hint: '2 side-by-side columns', keys: 'col split', topLevelOnly: true, run: (e, r) => blockOps.insertColumns(e, r, 2) },
		{ title: 'Table of contents', hint: "List this page's headings", keys: 'toc', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'toc' }).run() },
		{ title: 'Code', run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
		{ title: 'Database', hint: 'A table you can filter, or view as board or calendar', run: (e, r) => { e.chain().focus().deleteRange(r).run(); void addDatabase(); } },
		{ title: 'Link to page', hint: 'Link another page', inline: true, run: (e, r) => e.chain().focus().deleteRange(r).insertContent('[[').run() },
		{ title: 'Image', hint: 'Upload a picture', keys: 'img', run: (e, r) => { e.chain().focus().deleteRange(r).run(); pickFile('image'); } },
		{ title: 'File', hint: 'Upload a file', run: (e, r) => { e.chain().focus().deleteRange(r).run(); pickFile('file'); } },
	]; // prettier-ignore
	const items = (q: string, state?: EditorState) =>
		ITEMS.filter(
			(i) =>
				(!i.topLevelOnly || !state || state.selection.$from.depth <= 1) &&
				`${i.title} ${i.keys ?? ''}`.toLowerCase().includes(q.toLowerCase()),
		).slice(0, ITEMS.length);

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
	/** this target's link nodes removed from a doc, or `changed: false` */
	function stripLinks(nodes: unknown[], id: string): { content: unknown[]; changed: boolean } {
		let changed = false;
		const content = nodes.flatMap((n) => {
			const o = n as { type?: string; attrs?: { pageId?: string }; content?: unknown[] };
			if (o.type === 'pageLink' && o.attrs?.pageId === id) {
				changed = true;
				return [];
			}
			const inner = Array.isArray(o.content) ? stripLinks(o.content, id) : null;
			if (!inner?.changed) return [n];
			changed = true;
			return [{ ...o, content: inner.content }];
		});
		return { content, changed };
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
					columns: true, // read just now and kept as it is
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
	let mentionSeq = 0;
	async function mentionItems(q: string): Promise<MentionItem[]> {
		const seq = ++mentionSeq;
		const pid = page.id;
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
						.filter((h) => h.id !== pid)
						.map((h) => ({ id: h.id, title: h.title, icon: h.icon, archived: !!h.archived }))
				: (
						await get<{ pages: { id: string; title: string; icon: string | null; parent: string | null }[] }>(
							`/api/pages/recent?n=10&exclude=${encodeURIComponent(pid)}`, // never a link to itself (D-V4-56)
						)
					).pages;
			if (seq !== mentionSeq || page.id !== pid) return mentionLast;
			const items: MentionItem[] = rows.map((h) => ({ ...h, run: (e, r) => insertMention(e, r, h) }));
			if (t && page.access === 'owner') {
				const title = t.slice(0, 300);
				items.push({ title, create: true, run: (e, r) => void createMention(e, r, title) });
			}
			return (mentionLast = items);
		} catch (err) {
			if (seq !== mentionSeq || page.id !== pid) return mentionLast;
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
	// #686: a picture opens over the page, any other file downloads; a refusal is said, not shown as a raw page
	let viewing = $state<{ src: string; alt: string }>();
	async function openAttachment(url: string, alt: string) {
		try {
			const r = await apiRaw(url, { method: 'HEAD' });
			if (!r.ok) return showToast("Couldn't open file.", { kind: 'error' });
			if (r.headers.get('content-disposition')?.startsWith('inline')) viewing = { src: url, alt };
			else {
				// a download, not a page change: text still being saved must not raise "Leave site?"
				const a = document.createElement('a');
				a.href = url;
				a.download = '';
				a.click();
			}
		} catch (e) {
			if (e instanceof TypeError) showToast("Couldn't open file: no connection.", { kind: 'error' });
			else showError(e);
		}
	}
	function pickFile(k: 'image' | 'file') {
		fileKind = k;
		if (fileInput) {
			fileInput.accept = k === 'image' ? 'image/png,image/jpeg,image/gif,image/webp' : '';
			fileInput.click();
		}
	}
	async function upload(f: File) {
		const lim = await apiRaw('/api/attachments').then((r) => r.json());
		if (f.size > lim.maxBytes) return showToast(`${f.name} is too big (max ${Math.round(lim.maxBytes / 1048576)} MB).`, { kind: 'error' });
		const ext = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? '').toLowerCase();
		// #851: the file dialog's filter can be switched off
		if (fileKind === 'image' && !lim.inlineTypes.includes(ext)) return showToast(`${f.name}: pictures only (PNG, JPG, GIF or WebP).`, { kind: 'error' });
		if (!lim.types.includes(ext)) return showToast(`${f.name}: this file type isn't allowed.`, { kind: 'error' });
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
				PageDoc,
				StarterKit.configure({ document: false, heading: { levels: HEADING_LEVELS as (1 | 2 | 3)[] }, link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'], HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } } }),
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
				Columns,
				Column,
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
				if (transaction.docChanged && transaction.getMeta('addToHistory') !== false) clearDbSteps();
				syncTables();
				changed();
			},
			onTransaction: ({ editor: e }) => {
				inTable = e.isActive('table');
				inCallout = e.isActive('callout');
				const ctx = columnContext(e.state);
				colInfo = ctx ? { topIndex: ctx.topIndex, colIdx: ctx.colIdx, colCount: ctx.colCount } : null;
				marks = { bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'), code: e.isActive('code'), link: e.isActive('link') };
				// card 29: the bar follows the plugin's selection; the gutter follows the rendered block heights
				sel = blockSelection(e.state);
				// card 30: the phone Block sheet's reminder row follows the caret (a derived would cache the selection)
				sheetTodo =
					page.access === 'owner' ? todoAt(e.state.selection.$from.index(0), e.state) : null;
				if (e.isEditable) requestAnimationFrame(measure);
			},
		}); // prettier-ignore
		// internal page links and files open in the app
		ed.view.dom.addEventListener('click', (ev) => {
			const a = (ev.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
			if (!a) return;
			if (a.classList.contains('pl')) {
				ev.preventDefault();
				location.href = a.href;
			} else if (
				a.origin === location.origin &&
				a.pathname.startsWith('/api/attachments/') &&
				!(ev.ctrlKey || ev.metaKey || ev.shiftKey)
			) {
				ev.preventDefault();
				void openAttachment(a.pathname, a.textContent?.replace('📎', '').trim() || 'Image');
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
		if (!/^(https?:\/\/|mailto:)/i.test(href))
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
	/** the block the phone's "Turn into" sheet acts on */
	let turnAt = $state<number | null>(null);
	// closures over a plain number: the sheet closes (turnAt = null) before run() fires (#324)
	const turnActions = (i: number) =>
		TURN_KINDS.map((k) => ({
			label: k.label,
			run: () => {
				deletedWithUndo(() => turn(i, k.kind), 'Block changed');
				editor?.commands.focus();
			},
		}));
	let toolsEl: HTMLDivElement | undefined = $state();
	let toolsLeft = $state(false);
	let toolsRight = $state(false);
	function syncToolsScroll() {
		if (!toolsEl) return;
		toolsLeft = toolsEl.scrollLeft > 2;
		toolsRight = toolsEl.scrollLeft + toolsEl.clientWidth < toolsEl.scrollWidth - 2;
	}
	$effect(() => {
		if (!typing || !toolsEl) {
			toolsLeft = false;
			toolsRight = false;
			return;
		}
		syncToolsScroll();
		const ro = new ResizeObserver(syncToolsScroll);
		ro.observe(toolsEl);
		return () => ro.disconnect();
	});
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

<!-- mousedown kept off the buttons so the text keeps focus + selection (Ctrl+Z still undoes in the page) -->
{#if canEdit}
	<div
		class="tools"
		class:typing
		class:fade-l={toolsLeft}
		class:fade-r={toolsRight}
		bind:this={toolsEl}
		onscroll={syncToolsScroll}
		role="toolbar"
		tabindex="-1"
		aria-label="Formatting and block tools"
		onmousedown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()}
	>
		<button
			type="button"
			class="t"
			aria-pressed={marks.bold}
			aria-label="Bold"
			title={$finePointer ? 'Bold (Ctrl+B)' : undefined}
			onclick={() => cmd((c) => c.toggleBold())}><b>B</b></button
		>
		<button
			type="button"
			class="t"
			aria-pressed={marks.italic}
			aria-label="Italic"
			title={$finePointer ? 'Italic (Ctrl+I)' : undefined}
			onclick={() => cmd((c) => c.toggleItalic())}><i>I</i></button
		>
		<button
			type="button"
			class="t"
			aria-pressed={marks.underline}
			aria-label="Underline"
			title={$finePointer ? 'Underline (Ctrl+U)' : undefined}
			onclick={() => cmd((c) => c.toggleUnderline())}><u>U</u></button
		>
		<button
			type="button"
			class="t"
			aria-pressed={marks.strike}
			title="Strikethrough"
			aria-label="Strikethrough"
			onclick={() => cmd((c) => c.toggleStrike())}><s>S</s></button
		>
		<button
			type="button"
			class="t"
			aria-pressed={marks.code}
			title="Inline code"
			aria-label="Inline code"
			onclick={() => cmd((c) => c.toggleCode())}>&lt;/&gt;</button
		>
		<button type="button" class="t" aria-pressed={marks.link} title="Link" aria-label="Link" onclick={setLink}
			>Link</button
		>
		<span class="sep"></span>
		<!-- card 29: desktop block actions live on the ⋮⋮ handle; the phone keeps its ⋯ sheet -->
		<button type="button" class="t ph" aria-label="Block actions" onclick={() => (blockMenu = true)}>⋯</button
		>
		{#if inTable}
			<span class="sep"></span>
			<button type="button" class="t" onclick={() => cmd((c) => c.addRowAfter())}>+ Row</button>
			<button type="button" class="t" onclick={() => cmd((c) => c.addColumnAfter())}>+ Col</button>
			<button type="button" class="t" onclick={() => cmd((c) => c.deleteRow())}>− Row</button>
			<button type="button" class="t" onclick={() => cmd((c) => c.deleteColumn())}>− Col</button>
		{:else}
			<span class="hint desk">Type / for blocks · [[ to link a page</span>
		{/if}
	</div>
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
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	{#if canEdit && !phoneEnv && blocks.length}
		<div class="gutter" onmouseleave={leaveGutter}>
			{#each blocks as b (b.i)}
				<button
					type="button"
					class="bh"
					class:on={hover === b.i}
					data-i={b.i}
					style:top="{b.top}px"
					aria-label="Move or edit {b.label}"
					title="Drag to move · click for options"
					draggable={true}
					ondragstart={(e) => dragStart(e, b.i)}
					ondragend={dragEnd}
					onmouseenter={() => (hover = b.i)}
					onclick={(e) => openMenu(b.i, e)}>⋮⋮</button
				>
			{/each}
		</div>
	{/if}
	{#if drop !== null}
		<div class="bhdrop" style:top="{dropTop(drop)}px"></div>
	{/if}
	{#if sel && sel.indices.length && canEdit}
		{@const n = sel.indices.length}
		<div
			class="bhbar card"
			role="toolbar"
			aria-label="{n} {n === 1 ? 'block' : 'blocks'} selected"
			use:backCloses={clearSel}
		>
			<b>{n} {n === 1 ? 'block' : 'blocks'}</b>
			<button type="button" class="btn sm" onclick={deleteSelection}>Delete</button>
			<button type="button" class="btn sm" onclick={duplicateSelection}>Duplicate</button>
			{#if !$finePointer}
				<button type="button" class="btn sm" onclick={clearSel}>Done</button>
			{/if}
		</div>
	{/if}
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
	{@const m = menu}
	{@const i = m.i}
	<div
		class="bhmenu card"
		role="menu"
		aria-label="Block actions"
		tabindex="-1"
		bind:this={menuEl}
		style:left="{m.x}px"
		style:top="{m.y}px"
		onkeydown={menuKeys}
		use:backCloses={() => closeMenu()}
	>
		{#if i > 0}
			<button role="menuitem" type="button" onclick={() => moveBlock(i, -1)}
				>Move up <span class="hint">Alt+↑</span></button
			>
		{/if}
		{#if i < editor.state.doc.childCount - 1}
			<button role="menuitem" type="button" onclick={() => moveBlock(i, 1)}
				>Move down <span class="hint">Alt+↓</span></button
			>
		{/if}
		<button role="menuitem" type="button" onclick={() => duplicateBlock(i)}>Duplicate</button>
		{#if menuTodo}
			<button role="menuitem" type="button" onclick={() => openTodoFromMenu(i)}>Remind me…</button>
		{/if}
		{#if !menuDatabase && !menuColumns}
			<button
				role="menuitem"
				type="button"
				aria-haspopup="menu"
				aria-expanded={m.sub === 'turn'}
				onclick={() => setSub(m.sub === 'turn' ? null : 'turn')}>Turn into ▸</button
			>
			{#if m.sub === 'turn'}
				<div class="bhsub" role="menu" aria-label="Turn into">
					{#each TURN_KINDS as k (k.kind)}
						<button role="menuitem" type="button" onclick={() => turn(i, k.kind)}>{k.label}</button>
					{/each}
				</div>
			{/if}
		{/if}
		{#if !menuDatabase}
			<button
				role="menuitem"
				type="button"
				aria-haspopup="menu"
				aria-expanded={m.sub === 'columns'}
				onclick={() => setSub(m.sub === 'columns' ? null : 'columns')}>Columns ▸</button
			>
			{#if m.sub === 'columns'}
				<div class="bhsub" role="menu" aria-label="Columns">
					{#if menuColumns}
						{#if colInfo && colInfo.topIndex === i && colInfo.colIdx > 0}
							<button role="menuitem" type="button" onclick={() => moveCol(-1)}
								>Move to column on the left</button
							>
						{/if}
						{#if colInfo && colInfo.topIndex === i && colInfo.colIdx < colInfo.colCount - 1}
							<button role="menuitem" type="button" onclick={() => moveCol(1)}
								>Move to column on the right</button
							>
						{/if}
						{#if menuColumns === 2}
							<button role="menuitem" type="button" onclick={() => splitCols(i, 3)}
								>Split into 3 columns</button
							>
						{:else if menuColumns === 3}
							<button role="menuitem" type="button" onclick={() => splitCols(i, 2)}
								>Split into 2 columns</button
							>
						{/if}
						<button role="menuitem" type="button" onclick={() => removeCols(i)}>Remove columns (stack)</button
						>
					{:else}
						<button role="menuitem" type="button" onclick={() => splitCols(i, 2)}>Split into 2 columns</button
						>
						<button role="menuitem" type="button" onclick={() => splitCols(i, 3)}>Split into 3 columns</button
						>
					{/if}
				</div>
			{/if}
		{/if}
		{#if menuCallout}
			<button
				role="menuitem"
				type="button"
				aria-haspopup="menu"
				aria-expanded={m.sub === 'colour'}
				onclick={() => setSub(m.sub === 'colour' ? null : 'colour')}>Colour ▸</button
			>
			{#if m.sub === 'colour'}
				<div class="bhsub" role="menu" aria-label="Colour">
					{#each CALLOUT_TONES as t (t.value)}
						<button role="menuitem" type="button" onclick={() => colour(i, t.value)}>{t.label}</button>
					{/each}
				</div>
			{/if}
		{/if}
		<button role="menuitem" type="button" onclick={() => deleteBlock(i)}>Delete</button>
	</div>
{/if}

{#if picker && page.access === 'owner'}
	{@const p = picker}
	{#if $finePointer}
		<div
			class="rempop card"
			role="dialog"
			aria-label="Reminders"
			tabindex="-1"
			bind:this={pickerEl}
			style:left="{p.x}px"
			style:top="{p.y}px"
			use:backCloses={() => (picker = null)}
			onkeydown={(e) => {
				if (e.key !== 'Escape') return;
				e.preventDefault();
				e.stopPropagation();
				picker = null;
			}}
		>
			<button class="remclose" type="button" aria-label="Close reminders" onclick={() => (picker = null)}
				>×</button
			>
			<Reminders
				source="page_todo"
				sourceId={todoSourceId(page.id, p.nodeId)}
				{tz}
				relative={false}
				onchange={(list) => setTodoList(p.nodeId, list)}
			/>
		</div>
	{:else}
		<BottomSheet label="Reminders" onclose={() => (picker = null)}>
			<Reminders
				source="page_todo"
				sourceId={todoSourceId(page.id, p.nodeId)}
				{tz}
				relative={false}
				onchange={(list) => setTodoList(p.nodeId, list)}
			/>
		</BottomSheet>
	{/if}
{/if}

{#if blockMenu && editor}
	{@const run = (f: () => unknown) => () => (f(), editor?.commands.focus())}
	{@const blockAt = editor.state.doc.maybeChild(editor.state.selection.$from.index(0))}
	<ActionSheet
		title="Block"
		actions={[
			// card 30: reminders are owner-only, on a to-do block with the caret in one of its items
			...(sheetTodo
				? [
						{
							label: 'Remind me…',
							run: () => {
								const t = sheetTodo;
								if (t) void openTodoPicker(t.id, { left: innerWidth / 2, bottom: innerHeight / 2 });
							},
						},
					]
				: []),
			// card 18: the phone path for a callout's tone, only while it can be written
			...(inCallout && editor.isEditable ? [{ label: 'Colour', run: () => (colourMenu = true) }] : []),
			// Turn into would throw a database block's records link away, as on desktop
			...(editor.isEditable && blockAt?.type.name !== 'database' && blockAt?.type.name !== 'columns'
				? [{ label: 'Turn into…', run: () => (turnAt = editor?.state.selection.$from.index(0) ?? null) }]
				: []),
			// 4.3: column actions on phone
			...(editor.isEditable
				? colInfo
					? [
							...(colInfo.colIdx > 0
								? [{ label: 'Move to column on the left', run: run(() => moveCol(-1)) }]
								: []),
							...(colInfo.colIdx < colInfo.colCount - 1
								? [{ label: 'Move to column on the right', run: run(() => moveCol(1)) }]
								: []),
							{
								label: 'Remove columns (stack)',
								run: run(() => colInfo && removeCols(colInfo.topIndex)),
							},
						]
					: editor.state.selection.$from.depth === 1 &&
						  editor.state.doc.child(editor.state.selection.$from.index(0))?.type.name !== 'database'
						? [
								{
									label: 'Split into 2 columns',
									run: run(() => editor && splitCols(editor.state.selection.$from.index(0), 2)),
								},
								{
									label: 'Split into 3 columns',
									run: run(() => editor && splitCols(editor.state.selection.$from.index(0), 3)),
								},
							]
						: []
				: []),
			{ label: 'Move up', run: run(() => editor && blockOps.move(editor.view, -1)) },
			{ label: 'Move down', run: run(() => editor && blockOps.move(editor.view, 1)) },
			{ label: colInfo ? 'Duplicate columns' : 'Duplicate', run: run(() => op('duplicate')) },
			{
				label: colInfo ? 'Delete columns' : 'Delete block',
				danger: true,
				run: run(() => deletedWithUndo(() => op('remove'))),
			},
		]}
		onclose={() => (blockMenu = false)}
	/>
{/if}
{#if turnAt !== null}
	<ActionSheet title="Turn into" actions={turnActions(turnAt)} onclose={() => (turnAt = null)} />
{/if}
{#if colourMenu}
	{@const run = (f: () => unknown) => () => (f(), editor?.commands.focus())}
	<ActionSheet
		title="Colour"
		actions={CALLOUT_TONES.map((t) => ({ label: t.label, run: run(() => setTone(t.value)) }))}
		onclose={() => (colourMenu = false)}
	/>
{/if}
{#if viewing}
	<ImageLightbox src={viewing.src} alt={viewing.alt} onclose={() => (viewing = undefined)} />
{/if}

<style>
	.tools {
		position: sticky;
		top: 64px;
		z-index: 5;
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		align-items: center;
		margin: 0 -8px 12px;
		padding: 4px;
		border-radius: 10px;
		background: var(--ground);
	}
	/* card 29 (DESIGN §2.8): the left gutter, the 2 px drop line, the block menu and the floating bar */
	.docwrap {
		position: relative;
	}
	.gutter {
		position: absolute;
		top: 0;
		left: -30px;
		width: 24px;
		z-index: 4;
	}
	.bh {
		position: absolute;
		left: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--faint);
		font: inherit;
		font-size: 13px;
		line-height: 1;
		letter-spacing: -1px;
		cursor: grab;
		opacity: 0;
		transition: opacity 80ms;
	}
	.bh.on,
	.bh:focus {
		opacity: 1;
	}
	.bh:hover,
	.bh:focus {
		color: var(--ink);
	}
	.bh:hover {
		background: var(--ground);
	}
	.bhdrop {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
		z-index: 6;
		background: var(--accent);
		border-radius: 1px;
		pointer-events: none;
	}
	.doc :global(.pm > .bhsel) {
		background: var(--pill-card);
		border-radius: 4px;
	}
	.bhmenu {
		position: fixed;
		z-index: 90;
		width: 210px;
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.bhmenu button {
		font: inherit;
		font-size: 13px;
		text-align: left;
		min-height: 24px;
		padding: 2px 8px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		cursor: pointer;
	}
	.bhmenu button:hover,
	.bhmenu button:focus-visible {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.bhmenu .hint {
		float: right;
	}
	.bhsub {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-left: 10px;
		padding-left: 6px;
		border-left: 1.5px solid var(--rule);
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
	.rempop {
		position: fixed;
		z-index: 95;
		width: 320px;
		max-width: calc(100vw - 16px);
		max-height: calc(100vh - 16px);
		overflow: auto;
		padding: 10px 12px 12px;
	}
	.remclose {
		position: absolute;
		top: 4px;
		right: 4px;
		min-width: 24px;
		min-height: 24px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 18px;
		line-height: 1;
		cursor: pointer;
	}
	.bhbar {
		/* card 29: sits at the editor's bottom (sticky in the page column), never floating over a short page */
		position: sticky;
		z-index: 85;
		bottom: 24px;
		width: max-content;
		max-width: 100%;
		margin: 8px auto 0;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 10px;
		border: 1.5px solid var(--ink);
		box-shadow: -4px 4px 0 var(--accent);
	}
	.bhbar b {
		font-size: 13px;
		color: var(--ink);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.gutter,
		.bhdrop,
		.bhmenu {
			display: none !important; /* never on phone: no handle, no drag, no menu */
		}
		.bhbar {
			position: fixed;
			left: 8px;
			right: 8px;
			bottom: calc(64px + env(safe-area-inset-bottom));
			width: auto;
			max-width: none;
			margin: 0;
			translate: none;
			justify-content: space-between;
			padding: 6px 8px;
		}
		.bhbar .btn {
			min-height: 48px;
		}
		.doc :global(.todo-chip) {
			min-height: 48px;
			padding: 0 12px;
		}
	}
	.t {
		min-width: 28px;
		min-height: 28px;
		padding: 0 8px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-size: 12.5px;
		cursor: pointer;
	}
	.ph {
		display: none;
	}
	/* phone (#98): 48 dp, one scrolling row docked to the bottom of the (keyboard-shrunk, #118) screen while
	   typing, over the tab bar; gone otherwise */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.t {
			min-width: 48px;
			min-height: 48px;
			padding: 0 6px;
			flex: none;
		}
		.desk {
			display: none !important;
		}
		.ph {
			display: inline-block;
		}
		.tools {
			display: none;
		}
		.tools.typing {
			display: flex;
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			top: auto;
			z-index: 60;
			margin: 0;
			padding: 0 calc(16px + env(safe-area-inset-right)) env(safe-area-inset-bottom)
				calc(4px + env(safe-area-inset-left));
			border-radius: 0;
			flex-wrap: nowrap;
			overflow-x: auto;
			scrollbar-width: none;
			background: var(--card);
			border-top: 1.5px solid var(--rule);
		}
		/* #634: dynamic edge shadows show only when more toolbar buttons exist in that scroll direction */
		.tools.typing.fade-l {
			box-shadow: inset 16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing.fade-r {
			box-shadow: inset -16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing.fade-l.fade-r {
			box-shadow:
				inset 16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent),
				inset -16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing::-webkit-scrollbar {
			display: none;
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
	.t:hover {
		background: var(--card);
	}
	.t[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
	}
	.sep {
		width: 1px;
		height: 18px;
		background: var(--rule);
		margin: 0 4px;
	}
	.tools .hint {
		margin-left: auto;
		padding-right: 6px;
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
	/* 4.3: side-by-side columns (max 3), stacked vertically under 700 px */
	.doc :global([data-columns]) {
		display: grid;
		grid-template-columns: repeat(var(--cols, 2), minmax(0, 1fr));
		gap: 14px;
		margin: 8px 0;
		min-width: 0;
	}
	.doc :global([data-columns][data-count='3']) {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.doc :global([data-column]) {
		min-width: 0;
		overflow-wrap: anywhere;
		border: 1.5px dashed var(--rule);
		border-radius: 8px;
		padding: 10px 12px;
	}
	.doc :global([data-column] > :first-child) {
		margin-top: 0;
	}
	.doc :global([data-column] > :last-child) {
		margin-bottom: 0;
	}
	@media (max-width: 699px) {
		.doc :global([data-columns]),
		.doc :global([data-columns][data-count='3']) {
			grid-template-columns: 1fr;
			gap: 10px;
		}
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
