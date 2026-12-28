// Tiptap pieces for Pages (ADR-002): internal page link node, "/" menu, block operations.
import { Extension, Node, type Editor } from '@tiptap/core';
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history';
import type { Fragment, Node as PMNode, Schema } from '@tiptap/pm/model';
import {
	NodeSelection,
	Plugin,
	PluginKey,
	TextSelection,
	type EditorState,
	type Transaction,
} from '@tiptap/pm/state';
import { ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { Suggestion, exitSuggestion } from '@tiptap/suggestion';
import { mount, unmount } from 'svelte';
import SlashMenu from './SlashMenu.svelte';
import LinkMenu from './LinkMenu.svelte';
import { chipLabel, newNodeId, NODE_ID } from '$lib/block-ids';
import { linkOk, SAFE_HREF } from '$lib/page-rules';
import type { ReminderDTO } from '$lib/types';
import {
	duplicatePlan,
	deletePlan,
	dragPlan,
	isCalloutTone,
	movePlan,
	turnPlan,
	type TurnKind,
} from './block-select';
import DatabaseView from '$lib/database/DatabaseView.svelte';
import IconPicker from '$lib/components/IconPicker.svelte';

// card 29 keeps the tones beside the pure block rules; the editor still exports them for its tools
export { CALLOUT_TONES } from './block-select';

/** internal link by page id (PG-10): shows the page's CURRENT title + icon, or "unavailable". Titles come from storage. */
export const PageLink = Node.create<{
	titles: Record<string, { title: string; icon: string | null; archived: boolean } | null>;
}>({
	name: 'pageLink',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: true,
	addAttributes: () => ({
		pageId: { default: null, parseHTML: (el) => el.getAttribute('data-page-link') },
	}),
	addOptions: () => ({ titles: {} }),
	// titles must be there before the first render, so they come in as an option (configure) and live in storage
	addStorage() {
		return { titles: { ...this.options.titles } };
	},
	// a code block holds text only: a link whose line became code or joined into one leaves its name there
	addProseMirrorPlugins() {
		const titles = () => this.storage.titles as Record<string, { title: string } | null>;
		return [
			new Plugin({
				key: new PluginKey('pageLinkInCode'),
				appendTransaction: (trs, old, state) => {
					if (!trs.some((t) => t.docChanged) || trs.some(isHistoryTransaction)) return null;
					const names: [number, string][] = [];
					const steps = trs.flatMap((t) => t.steps);
					const docs = trs.flatMap((t) => t.docs);
					old.doc.descendants((node, pos) => {
						if (node.type.name !== 'pageLink') return;
						const at = old.doc.resolve(pos);
						if (at.parent.type.spec.code) return;
						let to = pos;
						let block = at.before();
						let turned = false;
						let joined = false;
						let deleted = false;
						// only a step that turns this very line into code or joins it into a preceding code block counts:
						// a moved or deleted line may map next to one without becoming code
						for (let i = 0; i < steps.length; i++) {
							const step = steps[i];
							if (!step) continue;
							const beforeStep = docs[i] ?? old.doc;
							if (step instanceof ReplaceAroundStep && step.from === block) {
								turned = !!step.slice.content.firstChild?.type.spec.code;
							} else if (step instanceof ReplaceStep) {
								if (step.from <= to && step.to > to && step.slice.size === 0) deleted = true;
								else if (
									step.toJSON().structure &&
									step.slice.size === 0 &&
									step.from < block &&
									step.to > block &&
									beforeStep.resolve(Math.min(step.from, beforeStep.content.size)).parent.type.spec.code
								) {
									joined = true;
								}
							}
							to = step.getMap().map(to);
							block = step.getMap().map(block, -1);
						}
						if (!turned && !(joined && deleted)) return;
						const t = titles()[node.attrs.pageId];
						names.push([to, t ? t.title || 'Untitled' : 'Unavailable page']);
					});
					if (!names.length) return null;
					const tr = state.tr;
					for (const [to, name] of names.reverse()) tr.insertText(name, to);
					return tr;
				},
			}),
		];
	},
	// before the Link mark's a[href] (50), or a copied page link pastes as the word "page"
	parseHTML: () => [
		{
			tag: 'a[data-page-link]',
			priority: 60,
			getAttrs: (el) => (/^pg_[0-9a-z]+$/.test((el as HTMLElement).dataset.pageLink ?? '') ? null : false),
		},
	],
	renderHTML: ({ node }) => [
		'a',
		{ 'data-page-link': node.attrs.pageId, href: `/pages/${node.attrs.pageId}` },
		'page',
	],
	addNodeView() {
		return ({ node }) => {
			const a = document.createElement('a');
			const t = (
				this.storage.titles as Record<
					string,
					{ title: string; icon: string | null; archived: boolean } | null
				>
			)[node.attrs.pageId];
			a.className = 'pl' + (!t ? ' gone' : '') + (t?.archived ? ' arch' : '');
			a.dataset.pageLink = node.attrs.pageId;
			if (t) a.href = `/pages/${node.attrs.pageId}`;
			// card 19 (DESIGN §2.4): icon + title; a page without one keeps the old ↗ glyph
			a.textContent = !t ? 'Unavailable page' : `${t.icon ? t.icon + ' ' : '↗ '}${t.title || 'Untitled'}`;
			if (t?.archived) a.title = 'Archived page';
			a.contentEditable = 'false';
			return { dom: a };
		};
	},
});

/** database block (PG-DB): the doc holds only the id; rows live in their own tables (DESIGN §7).
 *  `access` is the page's level (D-V4-35): a database block knows more than "editable" — only the page owner
 *  may change its schema, properties or views; an edit share may write records; a view share writes nothing. */
/** a transaction carrying this meta may remove a database block (block menu Delete, multi-select Delete) */
export const DB_DELETE = 'dbDelete';
function dbIds(doc: PMNode): string[] {
	const out: string[] = [];
	doc.descendants((n) => {
		if (n.type.name === 'database') out.push(String(n.attrs.databaseId));
		return n.isBlock; // inline content holds no database
	});
	return out;
}
export const DatabaseBlock = Node.create<{ access: 'owner' | 'edit' | 'view'; onBlocked: () => void }>({
	name: 'database',
	group: 'block',
	atom: true,
	// owner bug: a click inside the table node-selected the block and the next key (Backspace, a letter) replaced it
	selectable: false,
	draggable: false,
	addOptions: () => ({ access: 'view', onBlocked: () => {} }),
	addProseMirrorPlugins() {
		const onBlocked = this.options.onBlocked;
		return [
			new Plugin({
				key: new PluginKey('dbGuard'),
				// a database leaves the doc only on purpose: block menu / selection Delete, or undo/redo
				filterTransaction: (tr, state) => {
					if (!tr.docChanged || tr.getMeta(DB_DELETE) || isHistoryTransaction(tr)) return true;
					const before = dbIds(state.doc);
					if (!before.length) return true;
					const after = dbIds(tr.doc);
					if (before.every((id) => after.includes(id))) return true;
					onBlocked();
					return false;
				},
			}),
		];
	},
	addAttributes: () => ({
		databaseId: { default: null, parseHTML: (el) => el.getAttribute('data-database') },
	}),
	parseHTML: () => [
		{
			tag: 'div[data-database]',
			getAttrs: (el) => (/^pdb_[0-9a-z]+$/.test((el as HTMLElement).dataset.database ?? '') ? null : false),
		},
	],
	renderHTML: ({ node }) => ['div', { 'data-database': node.attrs.databaseId }],
	addNodeView() {
		const access = this.options.access; // the editor is keyed by page id, so this is the open page's level
		return ({ node }) => {
			const dom = document.createElement('div');
			dom.contentEditable = 'false';
			const curId = node.attrs.databaseId as string;
			const comp = mount(DatabaseView, {
				target: dom,
				// D-V4-35: the page's access, so a shared page hides the controls its routes refuse
				props: { databaseId: curId, access },
			});
			// the table is its own world: ProseMirror must not eat its keys, clicks or DOM changes;
			// keep the mounted view when BlockIds fills in attrs.id right after mount (avoids double fetch)
			return {
				dom,
				update: (updated: PMNode) => updated.type.name === 'database' && updated.attrs.databaseId === curId,
				stopEvent: () => true,
				ignoreMutation: () => true,
				destroy: () => void unmount(comp),
			};
		};
	},
});

/** card 18 (D-V4-24): the four callout tones now live in block-select.ts (card 29); the values are the only ones the UI writes */

/** set one node's attrs from a node view or command; one dispatch, so it lands in the editor history */
function setNodeAttrs(editor: Editor, pos: number, attrs: Record<string, unknown>) {
	const node = editor.state.doc.nodeAt(pos);
	if (!node) return;
	editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
}
/** a block put inside a closed toggle would go where nobody sees it: open it first. A toggle's title line
 *  can hold no block, so a block command picked there (empty or populated) moves into the body. */
function openToggles(editor: Editor, range: { from: number; to: number }, inline?: boolean) {
	const at = editor.state.doc.resolve(range.from);
	let title = false;
	for (let d = at.depth - 1; d > 0; d--) {
		const n = at.node(d);
		if (n.type.name !== 'toggle') continue;
		if (d === at.depth - 1 && at.index(d) === 0) {
			// inline picks (e.g. page links) stay on the title line and never flip a closed toggle
			if (inline) continue;
			title = true;
		}
		if (!n.attrs.open) setNodeAttrs(editor, at.before(d), { open: true });
	}
	if (!title) return range;
	const tr = editor.state.tr.delete(range.from, range.to);
	const body = tr.mapping.map(at.after());
	const first = tr.doc.nodeAt(body);
	const para = editor.state.schema.nodes.paragraph;
	if (para && !(first?.type === para && !first.content.size)) tr.insert(body, para.create());
	editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, body + 1)));
	return { from: body + 1, to: body + 1 };
}
/** the DOM Node type; `Node` here is Tiptap's extension class */
type DomNode = Parameters<Element['contains']>[0];

/** callout (DESIGN §2.3): tone box + emoji, holds paragraphs and lists */
export const Callout = Node.create({
	name: 'callout',
	group: 'block',
	content: 'block+',
	defining: true,
	draggable: false,
	// pasted HTML: only what the server takes (a plain `tone=` attribute would otherwise win)
	addAttributes: () => ({
		emoji: { default: '💡', parseHTML: (el) => el.getAttribute('data-emoji') || '💡' },
		tone: {
			default: 'yellow',
			parseHTML: (el) => {
				const tone = el.getAttribute('data-tone') ?? '';
				return isCalloutTone(tone) ? tone : 'yellow';
			},
		},
	}),
	parseHTML: () => [{ tag: 'div[data-callout]' }],
	renderHTML: ({ node, HTMLAttributes }) => [
		'div',
		{ ...HTMLAttributes, 'data-callout': '', 'data-tone': node.attrs.tone, 'data-emoji': node.attrs.emoji },
		0,
	],
	addNodeView() {
		return ({ node, editor, getPos }) => {
			const dom = document.createElement('div');
			dom.className = 'callout';
			const emoji = document.createElement('span');
			emoji.className = 'cal-emoji';
			emoji.setAttribute('role', 'img');
			emoji.setAttribute('aria-label', 'Callout emoji');
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'cal-emoji';
			btn.setAttribute('aria-label', 'Callout emoji');
			btn.contentEditable = 'false';
			const content = document.createElement('div');
			content.className = 'cal-c';
			const host = document.createElement('div');
			host.className = 'cal-pick';
			// the picker's own keys never reach the editor keymaps underneath (Enter picks, it must not split or toggle)
			host.addEventListener('keydown', (e) => e.stopPropagation());
			dom.append(emoji, btn, content);
			let cur = node;
			let picker: ReturnType<typeof mount> | undefined;
			const close = (refocus = true) => {
				if (picker) void unmount(picker);
				picker = undefined;
				host.remove();
				// IconPicker leaves focus return to its caller (DESIGN §2.2)
				if (refocus && !btn.hidden) btn.focus();
			};
			const paint = (n: PMNode) => {
				cur = n;
				dom.dataset.tone = String(n.attrs.tone ?? 'yellow');
				const e = String(n.attrs.emoji ?? '💡');
				emoji.textContent = e;
				btn.textContent = e;
				emoji.hidden = editor.isEditable;
				btn.hidden = !editor.isEditable;
			};
			btn.addEventListener('mousedown', (e) => e.preventDefault());
			btn.addEventListener('click', () => {
				if (picker) return close();
				// focus the trigger before mounting so use:menu records btn instead of the prior focus (e.g. title or editor.view.dom)
				btn.focus();
				dom.append(host);
				picker = mount(IconPicker, {
					target: host,
					props: {
						value: String(cur.attrs.emoji ?? '💡'),
						onpick: (e: string | null) => {
							close();
							const pos = getPos();
							if (typeof pos === 'number') setNodeAttrs(editor, pos, { emoji: e ?? '💡' });
						},
						onclose: close,
					},
				});
			});
			paint(node);
			return {
				dom,
				contentDOM: content,
				update(updated: PMNode) {
					paint(updated);
					return true;
				},
				// the chevron/emoji/picker chrome is ours; typing and selection inside the box go to ProseMirror
				stopEvent: (e) => !content.contains(e.target as DomNode),
				ignoreMutation: (m) => !content.contains(m.target as DomNode),
				destroy: () => close(false),
			};
		};
	},
});

/** toggle (DESIGN §2.3): summary paragraph + collapsible body; `open` lives in the node attrs (PLAN §2 item 5) */
export const Toggle = Node.create({
	name: 'toggle',
	group: 'block',
	content: 'paragraph block*',
	defining: true,
	draggable: false,
	// Enter on the summary toggles instead of splitting: run before StarterKit's splitBlock
	priority: 1000,
	addAttributes: () => ({
		open: { default: false, parseHTML: (el) => el.getAttribute('data-open') === 'true' },
	}),
	parseHTML: () => [{ tag: 'div[data-toggle]' }],
	renderHTML: ({ node, HTMLAttributes }) => [
		'div',
		{ ...HTMLAttributes, 'data-toggle': '', 'data-open': node.attrs.open ? 'true' : 'false' },
		0,
	],
	addKeyboardShortcuts() {
		return {
			Enter: () => {
				// the "/" menu (or the callout emoji picker) owns Enter while it is open
				if (document.querySelector('[data-slash]')) return false;
				const active = document.activeElement;
				if (active instanceof Element && active.closest('button, input, select, textarea, [role="dialog"]'))
					return false;
				const { editor } = this;
				const sel = editor.state.selection.$from;
				if (!sel.parent.isTextblock) return false;
				for (let d = 1; d < sel.depth; d++) {
					const at = sel.node(d);
					if (at.type.name !== 'toggle' || sel.index(d) !== 0) continue;
					const pos = sel.before(d);
					const n = editor.state.doc.nodeAt(pos);
					if (!n) return false;
					setNodeAttrs(editor, pos, { open: !n.attrs.open });
					return true;
				}
				return false;
			},
		};
	},
	/** an open toggle with a blank first body paragraph shows the empty-body line (a widget: real DOM text, not saved) */
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('toggleEmpty'),
				props: {
					decorations(state) {
						const out: Decoration[] = [];
						state.doc.descendants((node, pos) => {
							if (node.type.name !== 'toggle' || !node.attrs.open || node.childCount < 2) return;
							const body = node.child(1);
							if (!body.isTextblock || body.content.size > 0) return;
							const at = pos + 1 + (node.firstChild?.nodeSize ?? 0) + 1;
							const span = document.createElement('span');
							span.className = 'tog-empty';
							span.contentEditable = 'false';
							span.textContent = 'Empty toggle. Type or drop blocks inside.';
							out.push(Decoration.widget(at, span, { side: -1 }));
						});
						return DecorationSet.create(state.doc, out);
					},
				},
			}),
		];
	},
	addNodeView() {
		return ({ node, editor, getPos }) => {
			const dom = document.createElement('div');
			dom.className = 'tog';
			const chev = document.createElement('button');
			chev.type = 'button';
			chev.className = 'tog-chev';
			chev.contentEditable = 'false';
			const content = document.createElement('div');
			content.className = 'tog-c';
			dom.append(chev, content);
			let cur = node;
			let localOpen = !!node.attrs.open; // view-only pages expand without editing the doc
			const paint = () => {
				const open = editor.isEditable ? !!cur.attrs.open : localOpen;
				dom.dataset.open = open ? 'true' : 'false';
				chev.textContent = open ? '▾' : '▸';
				chev.setAttribute('aria-expanded', open ? 'true' : 'false');
				const summary = (cur.firstChild?.textContent ?? '').trim() || 'toggle';
				chev.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${summary}`);
			};
			chev.addEventListener('mousedown', (e) => e.preventDefault());
			chev.addEventListener('click', () => {
				const pos = getPos();
				if (typeof pos === 'number' && editor.isEditable)
					setNodeAttrs(editor, pos, { open: !cur.attrs.open });
				else {
					localOpen = !localOpen;
					paint();
				}
			});
			paint();
			return {
				dom,
				contentDOM: content,
				update(updated: PMNode) {
					cur = updated;
					paint();
					return true;
				},
				stopEvent: (e) => !content.contains(e.target as DomNode),
				ignoreMutation: (m) => !content.contains(m.target as DomNode),
			};
		};
	},
});

/** top-level doc allowing normal blocks OR top-level `columns` (keeps columns out of toggles/quotes/lists/columns) */
export const PageDoc = Node.create({
	name: 'doc',
	topNode: true,
	content: '(block | columns)+',
});

/** the caret is at the edge of a line with columns right next to it: deleting there would eat into them */
function besideColumns(editor: Editor, back: boolean): boolean {
	// a caret that moved a moment ago: read it from the page first, or the browser joins the lines by itself
	(editor.view as unknown as { domObserver: { flush(): void } }).domObserver.flush();
	const { empty, $from: at } = editor.state.selection;
	if (!empty || !at.parent.isTextblock || at.depth < 1) return false;
	if (at.pos !== (back ? at.start() : at.end())) return false;
	for (let d = at.depth - 1; d > 0; d--)
		if (at.index(d) !== (back ? 0 : at.node(d).childCount - 1)) return false;
	return at.node(0).maybeChild(at.index(0) + (back ? -1 : 1))?.type.name === 'columns';
}

/** side-by-side columns container (4.3, max 3): top-level only, 2–3 `column` children */
export const Columns = Node.create({
	name: 'columns',
	content: 'column{2,3}',
	defining: true,
	isolating: true,
	// like a database: Delete or Backspace next to it must not select it, or the next press takes every column
	selectable: false,
	draggable: false,
	priority: 10, // asked last: joining lines and removing an empty line stay as they are
	addKeyboardShortcuts() {
		// at the edge of columns the keys do nothing; left alone, the browser would merge the text itself
		const stop = (back: boolean) => () => besideColumns(this.editor, back);
		return {
			Backspace: stop(true),
			'Mod-Backspace': stop(true),
			'Alt-Backspace': stop(true),
			Delete: stop(false),
			'Mod-Delete': stop(false),
			'Alt-Delete': stop(false),
		};
	},
	// on-screen keyboards name no key and the browser would delete by itself: do what the key does
	addProseMirrorPlugins() {
		return [
			new Plugin({
				props: {
					handleDOMEvents: {
						beforeinput: (view, e) => {
							const way = /^delete.*(Backward|Forward)$/.exec(e.inputType)?.[1];
							if (!way) return false;
							const back = way === 'Backward';
							if (!besideColumns(this.editor, back)) {
								const { empty, $from: at } = view.state.selection;
								const edge = empty && at.pos === (back ? at.start() : at.end());
								if (!edge || at.depth < 2 || at.node(1).type.name !== 'columns') return false;
							}
							const key = new KeyboardEvent('keydown', { key: back ? 'Backspace' : 'Delete' });
							view.someProp('handleKeyDown', (f) => f(view, key)); // an empty line still goes
							e.preventDefault();
							return true;
						},
					},
				},
			}),
		];
	},
	parseHTML: () => [{ tag: 'div[data-columns]' }],
	renderHTML: ({ node, HTMLAttributes }) => [
		'div',
		{
			...HTMLAttributes,
			'data-columns': '',
			'data-count': String(node.childCount),
			class: 'cols',
			style: `--cols: ${node.childCount}`,
		},
		0,
	],
});

/** single column inside `columns` (4.3): holds any standard block content, never nested `columns` */
export const Column = Node.create({
	name: 'column',
	content: 'block+',
	defining: true,
	isolating: true,
	draggable: false,
	parseHTML: () => [{ tag: 'div[data-column]' }],
	renderHTML: ({ HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-column': '', class: 'col' }, 0],
});

/** position/index info when the caret sits inside a block within a top-level `columns` node */
export function columnContext(state: EditorState): {
	topIndex: number;
	colsPos: number;
	colsNode: PMNode;
	colIdx: number;
	colCount: number;
	blockIdx: number;
	blockNode: PMNode;
} | null {
	const from = state.selection.$from;
	if (from.depth < 3 || from.node(1).type.name !== 'columns' || from.node(2).type.name !== 'column')
		return null;
	const colsNode = from.node(1);
	const colNode = from.node(2);
	const colIdx = from.index(1);
	const blockIdx = from.index(2);
	return {
		topIndex: from.index(0),
		colsPos: from.before(1),
		colsNode,
		colIdx,
		colCount: colsNode.childCount,
		blockIdx,
		blockNode: colNode.child(blockIdx),
	};
}

/** table of contents (DESIGN §2.3): read-only live list of the page's H1–H3, click scrolls */
export const TableOfContents = Node.create({
	name: 'toc',
	group: 'block',
	atom: true,
	selectable: true,
	draggable: false,
	// ours is empty: another site's block with this name keeps its text
	parseHTML: () => [{ tag: 'div[data-toc]', getAttrs: (el) => (el.textContent?.trim() ? false : null) }],
	renderHTML: () => ['div', { 'data-toc': '' }],
	addNodeView() {
		return ({ editor }) => {
			const dom = document.createElement('div');
			dom.className = 'toc';
			dom.contentEditable = 'false';
			const title = document.createElement('div');
			title.className = 'toc-title';
			title.textContent = 'On this page';
			const rows = document.createElement('div');
			rows.className = 'toc-rows';
			dom.append(title, rows);
			const draw = () => {
				rows.replaceChildren();
				const hs: { level: number; text: string; pos: number }[] = [];
				editor.state.doc.descendants((n, pos) => {
					if (n.type.name === 'heading' && n.attrs.level >= 1 && n.attrs.level <= 3)
						hs.push({ level: n.attrs.level, text: n.textContent, pos });
				});
				if (!hs.length) {
					const none = document.createElement('div');
					none.className = 'toc-empty';
					none.textContent = 'Add headings to fill this';
					rows.append(none);
					return;
				}
				for (const h of hs) {
					const b = document.createElement('button');
					b.type = 'button';
					b.className = 'toc-row';
					b.dataset.level = String(h.level);
					b.textContent = h.text || 'Untitled heading';
					b.addEventListener('click', () => {
						const at = editor.view.nodeDOM(h.pos);
						if (at instanceof HTMLElement) at.scrollIntoView({ block: 'center' });
					});
					rows.append(b);
				}
			};
			draw();
			editor.on('transaction', draw);
			return {
				dom,
				stopEvent: () => true,
				ignoreMutation: () => true,
				destroy: () => editor.off('transaction', draw),
			};
		};
	},
});

/** keep undo groups apart: a block op right after typing must undo on its own (ADR-002 finding) */
const send = (view: EditorView, tr: Transaction) => view.dispatch(closeHistory(tr));
function current(state: EditorState) {
	const rf = state.selection.$from;
	const index = rf.index(0);
	return { index, pos: rf.posAtIndex(index, 0), node: state.doc.child(index) };
}
const selectAt = (tr: Transaction, pos: number) =>
	tr.setSelection(
		tr.doc.nodeAt(pos)?.type.name === 'columns' // the caret goes inside: a key must not replace them all
			? TextSelection.near(tr.doc.resolve(pos + 1))
			: NodeSelection.create(tr.doc, pos),
	);

/** the top-level blocks, in order */
const topNodes = (doc: PMNode): PMNode[] => Array.from({ length: doc.childCount }, (_, i) => doc.child(i));
const topStart = (doc: PMNode, index: number): number => {
	let pos = 0;
	for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
	return pos;
};

/** card 29 (D-V4-45): which blocks are selected, as top-level indices; one transaction sets or clears it */
export type BlockSel = { anchor: number; indices: number[] };
export const blockSelKey = new PluginKey<BlockSel | null>('blockSel');
export const blockSelection = (state: EditorState): BlockSel | null => blockSelKey.getState(state) ?? null;
export const setBlockSel = (view: EditorView, sel: BlockSel | null) =>
	view.dispatch(view.state.tr.setMeta(blockSelKey, sel));

/** card 29: the selected top-level blocks get the --pill-card background; a doc edit clears the selection */
export const BlockSelection = Extension.create({
	name: 'blockSelection',
	addProseMirrorPlugins() {
		return [
			new Plugin<BlockSel | null>({
				key: blockSelKey,
				state: {
					init: () => null,
					apply(tr, prev) {
						const meta = tr.getMeta(blockSelKey) as BlockSel | null | undefined;
						if (meta !== undefined) return meta;
						// a plugin's own tidy-up (ids, the trailing line) is not an edit
						return tr.docChanged && !tr.getMeta('appendedTransaction') ? null : prev;
					},
				},
				props: {
					decorations(state) {
						const sel = blockSelKey.getState(state);
						if (!sel?.indices.length) return null;
						const out: Decoration[] = [];
						for (const i of sel.indices) {
							if (i < 0 || i >= state.doc.childCount) continue;
							const pos = topStart(state.doc, i);
							out.push(Decoration.node(pos, pos + state.doc.child(i).nodeSize, { class: 'bhsel' }));
						}
						return DecorationSet.create(state.doc, out);
					},
				},
			}),
		];
	},
});

// ---------- card 30 (D-V4-46): block ids and to-do reminder chips ----------

const ID_TYPES = [
	'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
	'horizontalRule', 'blockquote', 'codeBlock', 'image', 'pageLink', 'database', 'callout',
	'toggle', 'columns', 'toc', 'table', 'tableRow', 'tableCell', 'tableHeader',
]; // prettier-ignore

/** a cheap pre-check: only pay for the full fill when a top-level block or the caret's to-do lacks/duplicates an id */
function hasIdProblem(state: EditorState, focus: number): boolean {
	if (!state.doc.childCount) return true;
	const seen: Record<string, true> = {};
	for (let i = 0; i < state.doc.childCount; i++) {
		const n = state.doc.child(i);
		const id = typeof n.attrs.id === 'string' ? n.attrs.id : '';
		if (!NODE_ID.test(id) || seen[id]) return true;
		seen[id] = true;
	}
	const block = state.doc.child(Math.max(0, Math.min(focus, state.doc.childCount - 1)));
	let bad = false;
	block.descendants((n) => {
		if (bad || n.type.name !== 'taskItem') return;
		const id = typeof n.attrs.id === 'string' ? n.attrs.id : '';
		if (!NODE_ID.test(id) || seen[id]) bad = true;
		else seen[id] = true;
	});
	return bad;
}

/** assign a missing/duplicate id to every top-level block and every to-do; never in the undo history */
function fillBlockIds(state: EditorState): Transaction | null {
	const seen: Record<string, true> = {};
	let tr: Transaction | null = null;
	const assign = (pos: number) => {
		const node = state.doc.nodeAt(pos);
		if (!node) return;
		const cur = typeof node.attrs.id === 'string' ? node.attrs.id : '';
		if (cur && NODE_ID.test(cur) && !seen[cur]) {
			seen[cur] = true;
			return;
		}
		const id = newNodeId();
		seen[id] = true;
		tr = (tr ?? state.tr).setNodeMarkup(pos, undefined, { ...node.attrs, id });
	};
	let pos = 0;
	for (let i = 0; i < state.doc.childCount; i++) {
		const n = state.doc.child(i);
		assign(pos);
		pos += n.nodeSize;
	}
	state.doc.descendants((node, p) => {
		if (node.type.name === 'taskItem') assign(p);
	});
	return tr === null ? null : (tr as Transaction).setMeta('addToHistory', false);
} // prettier-ignore

/** A link the server refuses never stays in the page, however it got in (paste, drop, autolink).
 *  The text stays; a good address with another app's target/rel/class gets ours. */
export const SafeLinks = Extension.create({
	name: 'safeLinks',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('safeLinks'),
				appendTransaction: (trs, _old, state) => {
					const link = state.schema.marks.link;
					if (!link || !trs.some((tr) => tr.docChanged)) return null;
					const tr = state.tr;
					state.doc.descendants((node, pos) => {
						const mark = node.marks.find((m) => m.type === link);
						if (!mark || linkOk(mark.attrs)) return;
						const { href, title } = mark.attrs;
						tr.removeMark(pos, pos + node.nodeSize, mark);
						if (SAFE_HREF.test(String(href)))
							tr.addMark(pos, pos + node.nodeSize, link.create({ href, title }));
					});
					// or autolink answers the change and puts the link back
					return tr.steps.length ? tr.setMeta('preventAutolink', true) : null;
				},
			}),
		];
	},
});

/** page to-do identity (card 30): top-level blocks and task items carry a compact `id` in the saved JSON */
export const BlockIds = Extension.create({
	name: 'blockIds',
	addGlobalAttributes() {
		return [
			{
				types: ID_TYPES,
				attributes: {
					id: {
						default: null,
						// web pages have data-id too: only our own shape is taken (the server refuses others)
						parseHTML: (el) => {
							const id = (el as HTMLElement).getAttribute('data-id');
							return id && NODE_ID.test(id) ? id : null;
						},
						renderHTML: (attrs) =>
							typeof attrs.id === 'string' && NODE_ID.test(attrs.id) ? { 'data-id': attrs.id } : {},
					},
				},
			},
		];
	},
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('blockIds'),
				appendTransaction: (trs, _old, newState) =>
					trs.some((tr) => tr.docChanged) && hasIdProblem(newState, newState.selection.$from.index(0))
						? fillBlockIds(newState)
						: null,
				view: (view) => {
					// also ids in a doc saved before this card: a transaction the mount does not save (no surprise write)
					if (view.editable)
						queueMicrotask(() => {
							const tr = fillBlockIds(view.state);
							if (tr && !view.isDestroyed) view.dispatch(tr.setMeta('preventUpdate', true));
						});
					return {};
				},
			}),
		];
	},
});

/** the one 🔔 chip after a to-do's text; the map updates without a page reload (add/remove/tick) */
export const TodoChips = Extension.create<{
	get: () => Record<string, ReminderDTO[]>;
	tz: () => string;
	h12: () => boolean;
	open: (nodeId: string, rect: DOMRect) => void;
}>({
	name: 'todoChips',
	addProseMirrorPlugins() {
		const opts = this.options;
		return [
			new Plugin({
				key: new PluginKey('todoChips'),
				props: {
					decorations(state) {
						const map = opts.get();
						if (!map) return null;
						const out: Decoration[] = [];
						state.doc.descendants((node, pos) => {
							if (node.type.name !== 'taskItem') return;
							const id = typeof node.attrs.id === 'string' ? node.attrs.id : '';
							const list = id ? map[id] : undefined;
							if (!list?.length) return;
							const pick =
								list
									.filter((r) => r.status === 'scheduled' || r.status === 'processing')
									.sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))[0] ??
								list.find((r) => r.status === 'cancelled');
							if (!pick?.dueAt) return;
							const para = node.firstChild;
							if (!para) return;
							const at = pos + 2 + para.content.size; // inside the first paragraph, after its text
							const done = pick.status === 'cancelled';
							out.push(
								Decoration.widget(at, () => todoChip(pick.dueAt as string, done, id, opts), {
									side: 1,
									key: `todo-${id}-${pick.id}-${done ? 'x' : 'o'}`,
								}),
							);
						});
						return DecorationSet.create(state.doc, out);
					},
				},
			}),
		];
	},
});

function todoChip(
	dueAt: string,
	done: boolean,
	nodeId: string,
	opts: { tz: () => string; h12: () => boolean; open: (nodeId: string, rect: DOMRect) => void },
): HTMLElement {
	const b = document.createElement('button');
	b.type = 'button';
	b.className = done ? 'todo-chip done' : 'todo-chip';
	b.contentEditable = 'false';
	b.draggable = false;
	b.textContent = chipLabel(dueAt, opts.tz(), opts.h12());
	b.setAttribute('aria-label', `Reminder ${b.textContent.replace('🔔 ', '')}`);
	b.onmousedown = (e) => {
		e.preventDefault(); // don't move the text caret
		e.stopPropagation();
	};
	b.onclick = (e) => {
		e.preventDefault();
		e.stopPropagation();
		opts.open(nodeId, b.getBoundingClientRect());
	};
	return b;
}

/** replace the whole top-level content with the given source order (one history step) */
function reorder(view: EditorView, order: number[], select?: number, deleting = false) {
	const old = topNodes(view.state.doc);
	const nodes = order.map((i) => old[i]).filter((n): n is PMNode => !!n);
	if (!nodes.length) return;
	const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nodes);
	if (deleting) tr.setMeta(DB_DELETE, true);
	// blocks that only changed places stay selected
	const sel = blockSelection(view.state);
	if (sel && order.length === old.length && new Set(order).size === old.length)
		tr.setMeta(blockSelKey, {
			anchor: order.indexOf(sel.anchor),
			indices: sel.indices.map((i) => order.indexOf(i)).sort((a, b) => a - b),
		});
	if (select !== undefined && tr.doc.childCount) {
		const at = topStart(tr.doc, Math.max(0, Math.min(select, tr.doc.childCount - 1)));
		tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
	}
	send(view, tr);
}

const paragraphOf = (doc: PMNode): PMNode => {
	const para = doc.type.schema.nodes.paragraph;
	if (!para) throw new Error('the editor has no paragraph node');
	return para.create();
};

const LISTS = ['bulletList', 'orderedList', 'taskList'];
const WRAPPERS = [...LISTS, 'listItem', 'taskItem', 'blockquote', 'callout', 'toggle'];
const children = (n: PMNode): PMNode[] => Array.from({ length: n.childCount }, (_, i) => n.child(i));
/** what a box holds, without a toggle's untouched body line */
const held = (n: PMNode): PMNode[] => {
	const [title, body, more] = children(n);
	const blank = body?.type.name === 'paragraph' && !body.content.size && !more;
	return n.type.name === 'toggle' && title && blank ? [title] : children(n);
};
/** the lines of a block, out of their lists and boxes; a table, picture etc. stays whole */
const unwrap = (n: PMNode): PMNode[] => (WRAPPERS.includes(n.type.name) ? held(n).flatMap(unwrap) : [n]);

/** what `Turn into` puts in the block's place: marks, links and line breaks come along */
function turned(schema: Schema, node: PMNode, plan: ReturnType<typeof turnPlan>): PMNode | PMNode[] {
	const make = (name: string, attrs: Record<string, unknown> | null, content?: PMNode[] | Fragment) => {
		const type = schema.nodes[name];
		if (!type) throw new Error(`the editor has no ${name} node`);
		return type.create(attrs, content);
	};
	/** a code block's line ends are characters; elsewhere they are break nodes */
	const inline = (block: PMNode): Fragment | PMNode[] =>
		block.type.spec.code
			? block.textContent
					.split('\n')
					.flatMap((line, i) => [
						...(i ? [make('hardBreak', null)] : []),
						...(line ? [schema.text(line)] : []),
					])
			: block.content;
	const para = (block?: PMNode) => make('paragraph', null, block && inline(block));

	if (plan.node === 'paragraph' || plan.node === 'heading') {
		const attrs = plan.level ? { level: plan.level } : null;
		return unwrap(node).map((b) => (b.isTextblock ? make(plan.node, attrs, inline(b)) : b));
	}
	if (LISTS.includes(plan.node)) {
		const item = plan.node === 'taskList' ? 'taskItem' : 'listItem';
		// list to list keeps items as they are: nesting, ids (reminders hang on them) and ticks
		if (LISTS.includes(node.type.name))
			return make(
				plan.node,
				null,
				children(node).map((li) => make(item, { ...li.attrs }, li.content)),
			);
		const items: PMNode[][] = [];
		for (const b of unwrap(node)) {
			if (b.isTextblock) items.push([para(b)]);
			else if (items.length) items[items.length - 1]?.push(b);
			else items.push([para(), b]);
		}
		return make(
			plan.node,
			null,
			items.map((content) => make(item, null, content)),
		);
	}
	// a quote or callout can hold a list as it is; a toggle needs a first line of text as its title
	const inner = node.isTextblock
		? [para(node)]
		: !LISTS.includes(node.type.name) && WRAPPERS.includes(node.type.name)
			? held(node)
			: [node];
	if (plan.node === 'blockquote') return make('blockquote', null, inner);
	if (plan.node === 'callout') return make('callout', { tone: 'yellow', emoji: '💡' }, inner);
	const lines = inner[0]?.isTextblock ? inner : unwrap(node);
	const [first, ...rest] = lines;
	const body = first?.isTextblock ? rest : lines;
	const title = first?.isTextblock ? para(first) : para();
	return make('toggle', { open: false }, [title, ...(body.length ? body : [para()])]);
}

/** block select / move / duplicate / delete on top-level nodes (spike S-1 blocks.js) */
export const blockOps = {
	duplicate(view: EditorView) {
		const { pos, node } = current(view.state);
		send(view, selectAt(view.state.tr.insert(pos + node.nodeSize, node), pos + node.nodeSize));
	},
	remove(view: EditorView) {
		const { pos, node } = current(view.state);
		const para = view.state.schema.nodes.paragraph;
		// last block: leave an empty paragraph, never an empty doc
		if (view.state.doc.childCount === 1 && para)
			return send(
				view,
				view.state.tr.replaceWith(pos, pos + node.nodeSize, para.create()).setMeta(DB_DELETE, true),
			);
		send(view, view.state.tr.delete(pos, pos + node.nodeSize).setMeta(DB_DELETE, true));
	},
	/** -1 up, +1 down; no-op at the edges */
	move(view: EditorView, dir: -1 | 1) {
		const { index, pos, node } = current(view.state);
		const doc = view.state.doc;
		const to = index + dir;
		if (to < 0 || to >= doc.childCount) return;
		const tr = view.state.tr.delete(pos, pos + node.nodeSize);
		const at = dir < 0 ? pos - doc.child(to).nodeSize : pos + doc.child(to).nodeSize;
		send(view, selectAt(tr.insert(at, node), at));
	},
	/** card 29: copy every selected block, in document order, immediately after the selection */
	duplicateSelection(view: EditorView, sel: number[]) {
		const order = duplicatePlan(sel, view.state.doc.childCount);
		reorder(view, order, Math.max(...sel) + 1);
	},
	/** card 29: delete every selected block; when all go, the doc keeps one empty paragraph */
	deleteSelection(view: EditorView, sel: number[]) {
		const plan = deletePlan(sel, view.state.doc.childCount);
		if (plan.empty)
			return send(
				view,
				view.state.tr
					.replaceWith(0, view.state.doc.content.size, paragraphOf(view.state.doc))
					.setMeta(DB_DELETE, true),
			);
		const min = Math.min(...sel);
		const order = plan.remaining;
		reorder(view, order, Math.min(min, order.length - 1), true);
	},
	/** card 29 / D-V4-45: move the whole selection one place as one group (null plan = no-op at the edge) */
	moveSelection(view: EditorView, sel: number[], dir: -1 | 1): boolean {
		const order = movePlan(sel, view.state.doc.childCount, dir);
		if (!order) return false;
		reorder(view, order, order.indexOf(Math.min(...sel)));
		return true;
	},
	/** card 29: drag one block to a gap (0..count); null = dropped where it already was */
	moveTo(view: EditorView, from: number, gap: number) {
		const order = dragPlan(from, gap, view.state.doc.childCount);
		if (!order) return;
		reorder(view, order, order.indexOf(from));
	},
	/** card 29: `Turn into ▸` rebuilds the block around its own inline content (D-V4-24 tones) */
	turnInto(view: EditorView, index: number, kind: TurnKind) {
		const doc = view.state.doc;
		const node = doc.child(index);
		if (!node || node.type.name === 'columns') return;
		const plan = turnPlan(kind, '');
		if (node.type.name === plan.node && node.attrs.level === plan.level) return;
		const from = topStart(doc, index);
		const tr = view.state.tr.replaceWith(from, from + node.nodeSize, turned(view.state.schema, node, plan));
		tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)));
		send(view, tr);
	},
	/** card 29 / D-V4-24: a callout's tone is one of card 18's four values */
	setToneAt(view: EditorView, index: number, tone: string) {
		if (!isCalloutTone(tone)) return;
		const doc = view.state.doc;
		const node = doc.child(index);
		if (!node || node.type.name !== 'callout') return;
		const tr = view.state.tr.setNodeMarkup(topStart(doc, index), undefined, { ...node.attrs, tone });
		send(view, tr);
	},
	/** 4.3: insert 2–3 empty columns at top level only (no-op when nested inside a column/toggle/box) */
	insertColumns(editor: Editor, range: { from: number; to: number }, count: 2 | 3 = 2) {
		const from = editor.state.selection.$from;
		if (from.depth !== 1) return;
		const { columns, column, paragraph } = editor.state.schema.nodes;
		if (!columns || !column || !paragraph) return;
		const colsNode = columns.create(
			null,
			Array.from({ length: count }, () => column.create(null, [paragraph.create()])),
		);
		const tr = editor.state.tr.delete(range.from, range.to);
		const topIndex = from.index(0);
		const blockStart = topStart(tr.doc, topIndex);
		const curNode = tr.doc.child(topIndex);
		if (curNode.isTextblock && curNode.content.size === 0) {
			tr.replaceWith(blockStart, blockStart + curNode.nodeSize, colsNode);
			tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + 3)));
		} else {
			const at = blockStart + curNode.nodeSize;
			tr.insert(at, colsNode);
			tr.setSelection(TextSelection.near(tr.doc.resolve(at + 3)));
		}
		send(editor.view, tr);
		editor.commands.focus();
	},
	/** 4.3: split a top-level block into 2 or 3 columns, or resize an existing columns node between 2 and 3 */
	splitIntoColumns(view: EditorView, index: number, count: 2 | 3) {
		const { doc, schema } = view.state;
		const { columns, column, paragraph } = schema.nodes;
		if (!columns || !column || !paragraph) return;
		const node = doc.child(index);
		if (!node) return;
		const from = topStart(doc, index);
		let next: PMNode;
		if (node.type.name === 'columns') {
			const existing = children(node);
			if (existing.length === count) return;
			if (count === 3 && existing.length === 2) {
				next = columns.create(node.attrs, [...existing, column.create(null, [paragraph.create()])]);
			} else if (count === 2 && existing.length === 3) {
				const [col0, col1, col2] = existing;
				if (!col0 || !col1 || !col2) return;
				const c1 = children(col1);
				const c2 = children(col2);
				const c1Empty = c1.length === 1 && c1[0]?.type.name === 'paragraph' && c1[0].content.size === 0;
				const merged = c1Empty ? c2 : [...c1, ...c2];
				next = columns.create(node.attrs, [col0, column.create(null, merged)]);
			} else {
				return;
			}
		} else {
			next = columns.create(null, [
				column.create(null, [node]),
				...Array.from({ length: count - 1 }, () => column.create(null, [paragraph.create()])),
			]);
		}
		const tr = view.state.tr.replaceWith(from, from + node.nodeSize, next);
		tr.setSelection(TextSelection.near(tr.doc.resolve(from + 3)));
		send(view, tr);
	},
	/** 4.3: flatten a `columns` node back to top-level blocks in reading order (col 1, then 2, then 3) */
	removeColumns(view: EditorView, index: number) {
		const doc = view.state.doc;
		const node = doc.child(index);
		if (!node || node.type.name !== 'columns') return;
		const flat = children(node).flatMap((col) => children(col));
		if (!flat.length) return;
		const from = topStart(doc, index);
		const tr = view.state.tr.replaceWith(from, from + node.nodeSize, flat);
		tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from + 1, tr.doc.content.size))));
		send(view, tr);
	},
	/** 4.3: move the current block inside a column to the adjacent left (-1) or right (+1) column */
	moveBetweenColumns(view: EditorView, dir: -1 | 1): boolean {
		const ctx = columnContext(view.state);
		if (!ctx) return false;
		const targetIdx = ctx.colIdx + dir;
		if (targetIdx < 0 || targetIdx >= ctx.colCount) return true; // boundary: safe no-op
		const { columns, column, paragraph } = view.state.schema.nodes;
		if (!columns || !column || !paragraph) return false;
		const cols = children(ctx.colsNode);
		let targetBlockIdx = 0;
		const newCols = cols.map((col, ci) => {
			const items = children(col);
			if (ci === ctx.colIdx) {
				const rest = items.filter((_, bi) => bi !== ctx.blockIdx);
				return column.create(col.attrs, rest.length ? rest : [paragraph.create()]);
			}
			if (ci === targetIdx) {
				const onlyEmpty =
					items.length === 1 && items[0]?.type.name === 'paragraph' && items[0].content.size === 0;
				const nextItems = onlyEmpty ? [ctx.blockNode] : [...items, ctx.blockNode];
				targetBlockIdx = onlyEmpty ? 0 : items.length;
				return column.create(col.attrs, nextItems);
			}
			return col;
		});
		const nextCols = columns.create(ctx.colsNode.attrs, newCols);
		const tr = view.state.tr.replaceWith(ctx.colsPos, ctx.colsPos + ctx.colsNode.nodeSize, nextCols);
		let offset = 1;
		for (let i = 0; i < newCols.length; i++) {
			const c = newCols[i];
			if (!c) continue;
			if (i === targetIdx) {
				offset += 1;
				for (let j = 0; j < targetBlockIdx; j++) offset += c.child(j).nodeSize;
				break;
			}
			offset += c.nodeSize;
		}
		tr.setSelection(
			TextSelection.near(tr.doc.resolve(Math.min(ctx.colsPos + offset + 1, tr.doc.content.size))),
		);
		send(view, tr);
		return true;
	},
};

/** Alt+↑ / Alt+↓ move the current block (or the whole selection); Alt+Shift+← / → move between columns */
export const BlockKeys = Extension.create({
	name: 'blockKeys',
	addKeyboardShortcuts() {
		return {
			'Alt-ArrowUp': () => {
				const sel = blockSelection(this.editor.state);
				if (sel?.indices.length) blockOps.moveSelection(this.editor.view, sel.indices, -1);
				else blockOps.move(this.editor.view, -1);
				return true;
			},
			'Alt-ArrowDown': () => {
				const sel = blockSelection(this.editor.state);
				if (sel?.indices.length) blockOps.moveSelection(this.editor.view, sel.indices, 1);
				else blockOps.move(this.editor.view, 1);
				return true;
			},
			'Alt-Shift-ArrowLeft': () => blockOps.moveBetweenColumns(this.editor.view, -1),
			'Alt-Shift-ArrowRight': () => blockOps.moveBetweenColumns(this.editor.view, 1),
		};
	},
});

export interface SlashItem {
	title: string;
	hint?: string;
	/** extra search words: "/toc" must find "Table of contents" */
	keys?: string;
	/** text, not a block: it may stay on a toggle's title line */
	inline?: boolean;
	/** only offered when the caret is at the top level of the page (e.g. Columns) */
	topLevelOnly?: boolean;
	run: (editor: import('@tiptap/core').Editor, range: { from: number; to: number }) => void;
}

/** "/" menu (PG-SLASH). Esc / cancel leaves "/text" as plain text. Not inside code. */
export const SLASH_KEY = new PluginKey('slashMenu');
export const Slash = Extension.create<{ items: (q: string, state?: EditorState) => SlashItem[] }>({
	name: 'slash',
	// the menu owns Enter while it is open: run before the toggle's Enter keymap (priority 1000)
	priority: 2000,
	addOptions: () => ({ items: () => [] }),
	addProseMirrorPlugins() {
		const items = this.options.items;
		const ed = this.editor; // `this` inside render() is not the extension
		return [
			Suggestion<SlashItem>({
				editor: this.editor,
				char: '/',
				pluginKey: SLASH_KEY,
				allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
				items: ({ query, editor }) => items(query, editor.state),
				command: ({ editor, range, props }) => {
					props.run(editor, openToggles(editor, range, props.inline));
				},
				render: () => {
					const s = $state({ items: [] as SlashItem[], index: 0, x: 0, y: 0, top: 0 });
					let host: HTMLElement | undefined;
					let comp: ReturnType<typeof mount> | undefined;
					let pick: ((i: SlashItem) => void) | undefined;
					const sync = (p: { items: SlashItem[]; command: (i: SlashItem) => void; clientRect?: (() => DOMRect | null) | null }) => {
						const r = p.clientRect?.();
						Object.assign(s, { items: p.items, index: 0, x: r?.left ?? 0, y: r?.bottom ?? 0, top: r?.top ?? 0 });
						pick = p.command;
					};
					return {
						onStart(p) {
							host = document.body.appendChild(document.createElement('div'));
							host.dataset.slash = '';
							sync(p);
							// issue 578: Back on the phone closes the menu, not the page (same as the link menu)
							comp = mount(SlashMenu, {
								target: host,
								props: {
									s,
									onpick: (i: SlashItem) => pick?.(i),
									onclose: () => exitSuggestion(ed.view, SLASH_KEY),
								},
							});
						},
						onUpdate: sync,
						onKeyDown({ event }) {
							const n = Math.max(1, s.items.length);
							if (event.key === 'ArrowDown') s.index = (s.index + 1) % n;
							else if (event.key === 'ArrowUp') s.index = (s.index + n - 1) % n;
							else if (event.key === 'Enter' && s.items[s.index]) pick?.(s.items[s.index] as SlashItem);
							else return false;
							return true;
						},
						onExit() {
							if (comp) unmount(comp);
							host?.remove();
						},
					};
				},
			}),
		];
	},
}); // prettier-ignore

/** one row of the `[[` picker: a page to link, or the create row */
export interface MentionItem {
	title: string;
	/** target page; absent on the create row */
	id?: string;
	icon?: string | null;
	/** parent page title, shown faint in Recent rows */
	parent?: string | null;
	archived?: boolean;
	/** this row creates a page from the typed query instead of linking one */
	create?: boolean;
	run: (editor: Editor, range: { from: number; to: number }) => void;
}
export interface MentionState {
	items: MentionItem[];
	index: number;
	x: number;
	y: number;
	top: number;
	q: string;
	loading: boolean;
}
/** the `[[` picker's own key: the "/" menu already owns the Suggestion default */
const LINK_KEY = new PluginKey('pageMention');

/** "[[" page picker (PG-LINK, DESIGN §2.4). Esc / deleting the brackets leaves "[[text" as plain text. Not in code. */
export const PageMention = Extension.create<{
	items: (q: string) => MentionItem[] | Promise<MentionItem[]>;
}>({
	name: 'pageMention',
	// owns Enter and the arrows while open, like the "/" menu (before the toggle's Enter keymap)
	priority: 2000,
	addOptions: () => ({ items: () => [] }),
	addProseMirrorPlugins() {
		const items = this.options.items;
		const editor = this.editor;
		return [
			Suggestion<MentionItem>({
				editor,
				pluginKey: LINK_KEY,
				char: '[[',
				// titles and create queries contain spaces: "[[My page"
				allowSpaces: true,
				allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
				items: ({ query }) => items(query),
				command: ({ editor, range, props }) => props.run(editor, range),
				render: () => {
					const s = $state<MentionState>({ items: [], index: 0, x: 0, y: 0, top: 0, q: '', loading: false });
					let host: HTMLElement | undefined;
					let comp: ReturnType<typeof mount> | undefined;
					let pick: ((i: MentionItem) => void) | undefined;
					const sync = (p: { items: MentionItem[]; command: (i: MentionItem) => void; query?: string; loading?: boolean; clientRect?: (() => DOMRect | null) | null }) => {
						const r = p.clientRect?.();
						Object.assign(s, { items: p.items, q: p.query ?? '', loading: !!p.loading, index: 0, x: r?.left ?? 0, y: r?.bottom ?? 0, top: r?.top ?? 0 }); // prettier-ignore
						pick = p.command;
					};
					return {
						onStart(p) {
							host = document.body.appendChild(document.createElement('div'));
							host.dataset.pageMention = '';
							sync(p);
							comp = mount(LinkMenu, {
								target: host,
								props: {
									s,
									onpick: (i: MentionItem) => pick?.(i),
									// phone: Back closes the picker before the page (the surface registers like a sheet)
									onclose: () => exitSuggestion(editor.view, LINK_KEY),
								},
							});
						},
						onUpdate: sync,
						onKeyDown({ event }) {
							const n = s.items.length;
							// the picker owns the keys while open: Enter while a query is still loading must never
							// split the block (the create row is always there on a non-empty query)
							if (event.key === 'ArrowDown') s.index = n ? (s.index + 1) % n : 0;
							else if (event.key === 'ArrowUp') s.index = n ? (s.index + n - 1) % n : 0;
							else if (event.key === 'Enter') {
								if (s.items[s.index]) pick?.(s.items[s.index] as MentionItem);
							} else return false;
							return true;
						},
						onExit() {
							if (comp) unmount(comp);
							host?.remove();
						},
					};
				},
			}),
		];
	},
}); // prettier-ignore
