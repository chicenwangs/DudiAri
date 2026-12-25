// Pure helpers and slash-item definitions extracted from PageEditor.svelte.
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { SlashItem } from './extensions.svelte';

export type MeasuredBlock = { i: number; top: number; h: number; label: string };
export type TodoRef = { id: string; text: string };
export type BlockMenuState = {
	i: number;
	x: number;
	y: number;
	sub: null | 'turn' | 'colour';
	todo: TodoRef | null;
};
export type PickerState = { nodeId: string; text: string; x: number; y: number };
export type UploadLimits = { maxBytes: number; inlineTypes: string[]; types: string[] };

/** the measured top-level blocks: gutter button top/height and its accessible label */
export function measureBlocks(editor: Editor, wrap: HTMLElement): MeasuredBlock[] {
	const doc = editor.state.doc;
	const blank =
		doc.childCount === 1 && doc.child(0).type.name === 'paragraph' && doc.child(0).content.size === 0;
	if (!editor.isEditable || blank) return [];
	const base = wrap.getBoundingClientRect();
	const out: MeasuredBlock[] = [];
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
	return out;
}

export function blockIndexAt(editor: Editor, x: number, y: number): number | null {
	const c = editor.view.posAtCoords({ left: x, top: y });
	if (!c) return null;
	return editor.state.doc.resolve(c.pos).index(0);
}

export function dropGapAt(blocks: MeasuredBlock[], y: number): number {
	let gap = blocks.length;
	for (const b of blocks) {
		if (y < b.top + b.h / 2) {
			gap = b.i;
			break;
		}
	}
	return gap;
}

export function dropLineTop(blocks: MeasuredBlock[], gap: number): number {
	const b = blocks.find((x) => x.i === gap);
	if (b) return Math.max(0, b.top - 1);
	const last = blocks[blocks.length - 1];
	return last ? last.top + last.h - 1 : 0;
}

export function clampPopoverPos(
	left: number,
	bottom: number,
	padRight: number,
	padBottom: number,
	vw: number,
	vh: number,
): { x: number; y: number } {
	return {
		x: Math.max(8, Math.min(left, vw - padRight)),
		y: Math.max(8, Math.min(bottom + 6, vh - padBottom)),
	};
}

/** card 30: the to-do a block menu / phone sheet acts on — the caret's item, else the first unchecked one */
export function todoAtBlock(state: EditorState, i: number): TodoRef | null {
	if (i < 0 || i >= state.doc.childCount) return null;
	const block = state.doc.child(i);
	if (!block || block.type.name !== 'taskList') return null;
	let hit: TodoRef | null = null;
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
export function todoTextById(doc: PMNode, nodeId: string): string | null {
	let out: string | null = null;
	doc.descendants((n) => {
		if (out || n.type.name !== 'taskItem' || n.attrs.id !== nodeId) return;
		out = (n.textContent || '').trim().slice(0, 120) || 'To-do';
	});
	return out;
}

/** this target's link nodes removed from a doc, or `changed: false` */
export function stripLinks(nodes: unknown[], id: string): { content: unknown[]; changed: boolean } {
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

export function isAllowedLinkHref(href: string): boolean {
	return /^(https?:\/\/|mailto:)/i.test(href);
}

export function fileExtension(name: string): string {
	return (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
}

export function validateUploadFile(
	f: { name: string; size: number },
	kind: 'image' | 'file',
	lim: UploadLimits,
): string | null {
	if (f.size > lim.maxBytes) return `${f.name} is too big (max ${Math.round(lim.maxBytes / 1048576)} MB).`;
	const ext = fileExtension(f.name);
	// #851: the file dialog's filter can be switched off
	if (kind === 'image' && !lim.inlineTypes.includes(ext))
		return `${f.name}: pictures only (PNG, JPG, GIF or WebP).`;
	if (!lim.types.includes(ext)) return `${f.name}: this file type isn't allowed.`;
	return null;
}

export function buildSlashItems(actions: {
	addDatabase: () => void;
	pickFile: (k: 'image' | 'file') => void;
}): SlashItem[] {
	return [
		{ title: 'Text', run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
		{ title: 'Heading 1', hint: 'Big heading', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 1 }).run() },
		{ title: 'Heading 2', hint: 'Medium heading', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 2 }).run() },
		{ title: 'Heading 3', hint: 'Small heading', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 3 }).run() },
		{ title: 'Bullet list', hint: 'Simple list', run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
		{ title: 'Numbered list', hint: 'Steps in order', run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
		{ title: 'To-do list', hint: 'Checkboxes', run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
		{ title: 'Divider', hint: 'A line between parts', run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
		{ title: 'Table', run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
		{ title: 'Quote', run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
		{ title: 'Callout', hint: 'Highlight a note', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [{ type: 'paragraph' }] }).run() },
		{ title: 'Toggle', hint: 'Hide details under a line', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'toggle', attrs: { open: false }, content: [{ type: 'paragraph' }, { type: 'paragraph' }] }).run() },
		{ title: 'Table of contents', hint: "List this page's headings", keys: 'toc', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'toc' }).run() },
		{ title: 'Code', run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
		{ title: 'Database', hint: 'A table you can filter, or view as board or calendar', run: (e, r) => { e.chain().focus().deleteRange(r).run(); actions.addDatabase(); } },
		{ title: 'Link to page', hint: 'Link another page', inline: true, run: (e, r) => e.chain().focus().deleteRange(r).insertContent('[[').run() },
		{ title: 'Image', hint: 'Upload a picture', run: (e, r) => { e.chain().focus().deleteRange(r).run(); actions.pickFile('image'); } },
		{ title: 'File', hint: 'Upload a file', run: (e, r) => { e.chain().focus().deleteRange(r).run(); actions.pickFile('file'); } },
	]; // prettier-ignore
}

export function filterSlashItems(items: SlashItem[], q: string): SlashItem[] {
	const needle = q.toLowerCase();
	return items
		.filter((i) => `${i.title} ${i.keys ?? ''}`.toLowerCase().includes(needle))
		.slice(0, items.length);
}
