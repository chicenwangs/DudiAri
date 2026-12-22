// 4.1.1 page blocks: Turn into keeps what the block holds (#745), a moved selection stays selected (#761).
import { getSchema } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { history, undo } from '@tiptap/pm/history';
import { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, type Plugin, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';
import { TURN_KINDS } from '../../src/lib/editor/block-select';
import {
	blockOps,
	BlockSelection,
	blockSelection,
	blockSelKey,
	Callout,
	PageLink,
	TableOfContents,
	Toggle,
} from '../../src/lib/editor/extensions.svelte';
import { checkDoc } from '../../src/lib/server/repo/pages';

const schema = getSchema([StarterKit, TableKit, TaskList, TaskItem.configure({ nested: true }), PageLink, Callout, Toggle, TableOfContents]); // prettier-ignore
type J = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: J[] }; // prettier-ignore

const rich = (word: string): J[] => [
	{ type: 'text', text: word, marks: [{ type: 'bold' }] },
	{ type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] },
	{ type: 'pageLink', attrs: { pageId: 'pg_abc' } },
	{ type: 'hardBreak' },
	{ type: 'text', text: 'end' },
];
const p = (word: string): J => ({ type: 'paragraph', content: rich(word) });
const li = (type: string, ...content: J[]): J => ({ type, content });
const SOURCES: Record<string, J> = {
	paragraph: p('one'),
	heading: { type: 'heading', attrs: { level: 2 }, content: rich('one') },
	bulletList: { type: 'bulletList', content: [li('listItem', p('one')), li('listItem', p('two'))] },
	orderedList: { type: 'orderedList', content: [li('listItem', p('one'), { type: 'bulletList', content: [li('listItem', p('two'))] })] }, // prettier-ignore
	taskList: { type: 'taskList', content: [li('taskItem', p('one')), li('taskItem', p('two'))] },
	blockquote: { type: 'blockquote', content: [p('one'), p('two')] },
	callout: { type: 'callout', content: [p('one'), { type: 'bulletList', content: [li('listItem', p('two'))] }] }, // prettier-ignore
	toggle: { type: 'toggle', content: [p('one'), p('two')] },
};

function viewOf(blocks: J[], plugins: Plugin[] = []) {
	const doc = PMNode.fromJSON(schema, { type: 'doc', content: blocks });
	const view = {
		state: EditorState.create({ doc, plugins: [history(), ...plugins] }),
		dispatch(tr: Transaction) {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}
const asView = (v: ReturnType<typeof viewOf>) => v as unknown as EditorView;

/** every inline piece of the doc in order, marks included */
function pieces(doc: PMNode): string[] {
	const out: string[] = [];
	doc.descendants((n) => {
		if (n.isInline) out.push(`${n.type.name}:${n.text ?? n.attrs.pageId ?? ''}:${n.marks.map((m) => m.type.name)}`); // prettier-ignore
	});
	return out;
}

describe('#745 Turn into keeps the inline content', () => {
	for (const [from, block] of Object.entries(SOURCES))
		for (const { kind } of TURN_KINDS)
			it(`${from} to ${kind}`, () => {
				const view = viewOf([block]);
				const before = view.state.doc;
				blockOps.turnInto(asView(view), 0, kind);
				const after = view.state.doc;
				after.check();
				checkDoc(after.toJSON());
				expect(pieces(after)).toEqual(pieces(before));
				if (!after.eq(before)) {
					undo(view.state, view.dispatch);
					expect(view.state.doc.toJSON()).toEqual(before.toJSON());
				}
			});

	it('a list made a quote, callout, toggle and text again keeps its first line first', () => {
		const view = viewOf([{ type: 'taskList', content: [li('taskItem', p('one'))] }]);
		const line = pieces(view.state.doc);
		for (const kind of ['quote', 'callout', 'toggle', 'text'] as const)
			blockOps.turnInto(asView(view), 0, kind);
		expect(view.state.doc.childCount).toBe(1);
		expect(pieces(view.state.doc)).toEqual(line);
	});

	it('a code block turns into text with its lines', () => {
		const view = viewOf([{ type: 'codeBlock', content: [{ type: 'text', text: 'a\nb' }] }]);
		blockOps.turnInto(asView(view), 0, 'bullet');
		view.state.doc.check();
		expect(pieces(view.state.doc)).toEqual(['text:a:', 'hardBreak::', 'text:b:']);
	});

	it('a picture and a table inside a callout stay', () => {
		const table: J = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('cell')] }] }] }; // prettier-ignore
		for (const { kind } of TURN_KINDS) {
			const view = viewOf([{ type: 'callout', content: [p('one'), table, { type: 'toc' }] }]);
			blockOps.turnInto(asView(view), 0, kind);
			view.state.doc.check();
			const found: string[] = [];
			view.state.doc.descendants((n) => void found.push(n.type.name));
			expect(found, kind).toContain('table');
			expect(found, kind).toContain('toc');
		}
	});

	it('a to-do keeps its id and tick between list kinds', () => {
		const view = viewOf([{ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('one')] }] }]); // prettier-ignore
		blockOps.turnInto(asView(view), 0, 'todo');
		expect(view.state.doc.child(0).child(0).attrs.checked).toBe(true);
	});
});

describe('#761 the selection follows a move', () => {
	const plugins = () =>
		(BlockSelection.config.addProseMirrorPlugins as () => Plugin[]).call({ name: 'blockSelection' });
	const five = () => ['a', 'b', 'c', 'd', 'e'].map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })); // prettier-ignore
	const order = (v: ReturnType<typeof viewOf>) => v.state.doc.textContent;

	it('stays selected over two moves down and one up', () => {
		const view = viewOf(five(), plugins());
		view.dispatch(view.state.tr.setMeta(blockSelKey, { anchor: 0, indices: [0, 1, 2] }));
		for (const [dir, want, sel] of [
			[1, 'dabce', [1, 2, 3]],
			[1, 'deabc', [2, 3, 4]],
			[-1, 'dabce', [1, 2, 3]],
		] as const) {
			const s = blockSelection(view.state);
			expect(s).not.toBeNull();
			blockOps.moveSelection(asView(view), s?.indices ?? [], dir);
			expect(order(view)).toBe(want);
			expect(blockSelection(view.state)?.indices).toEqual(sel);
		}
		expect(blockSelection(view.state)?.anchor).toBe(1);
	});

	it('still clears on a real edit', () => {
		const view = viewOf(five(), plugins());
		view.dispatch(view.state.tr.setMeta(blockSelKey, { anchor: 0, indices: [0] }));
		view.dispatch(view.state.tr.insertText('x', 1));
		expect(blockSelection(view.state)).toBeNull();
	});
});

describe('#745 a page link becomes its name only where its line became code', () => {
	const plugins = () =>
		(PageLink.config.addProseMirrorPlugins as () => Plugin[]).call({
			storage: { titles: { pg_abc: { title: 'NAME' } } },
		});
	const t = (text: string): J => ({ type: 'text', text });
	const link: J = { type: 'pageLink', attrs: { pageId: 'pg_abc' } };
	const para = (...content: J[]): J => ({ type: 'paragraph', content });
	const code: J = { type: 'codeBlock', content: [t('code')] };
	const open = (...blocks: J[]) => viewOf(blocks, plugins());
	/** each block's text, a link written as [] */
	const lines = (v: ReturnType<typeof viewOf>) =>
		Array.from({ length: v.state.doc.childCount }, (_, i) =>
			v.state.doc.child(i).textBetween(0, v.state.doc.child(i).content.size, '/', '[]'),
		);

	it.each([
		['link last', [t('see '), link], 'see NAME'],
		['link first', [link, t(' here')], 'NAME here'],
		['only a link', [link], 'NAME'],
		['two links', [link, t(' and '), link, t('.')], 'NAME and NAME.'],
	])('a line turned into code keeps the name: %s', (_name, content, want) => {
		const v = open(para(t('top')), para(...content), code);
		const at = v.state.doc.child(0).nodeSize + 1;
		v.dispatch(v.state.tr.setBlockType(at, at, schema.nodes.codeBlock!));
		expect(lines(v)).toEqual(['top', want, 'code']);
	});
	it('several lines at once, one inside a quote', () => {
		const v = open(para(link), { type: 'blockquote', content: [para(t('q '), link)] }, code);
		v.dispatch(v.state.tr.setBlockType(1, v.state.doc.content.size - 7, schema.nodes.codeBlock!));
		expect(lines(v)).toEqual(['NAME', 'q NAME', 'code']);
	});
	it('text removed by the ``` shortcut in the same step stays removed', () => {
		const v = open(para(t('```'), link), code);
		v.dispatch(v.state.tr.delete(1, 4).setBlockType(1, 1, schema.nodes.codeBlock!));
		expect(lines(v)).toEqual(['NAME', 'code']);
	});

	const selection = (v: ReturnType<typeof viewOf>, i: number) => blockOps.moveSelection(asView(v), [i], 1);
	it('moving a line past a code block writes nothing', () => {
		const v = open(para(t('has '), link), code, para(t('end')));
		selection(v, 0);
		expect(lines(v)).toEqual(['code', 'has []', 'end']);
	});
	it('moving a code block past a line writes nothing', () => {
		const v = open(code, para(t('has '), link), para(t('end')));
		selection(v, 0);
		expect(lines(v)).toEqual(['has []', 'code', 'end']);
	});
	it('replacing the whole page writes nothing', () => {
		const v = open(para(t('has '), link), code);
		const { doc, tr } = v.state;
		v.dispatch(tr.replaceWith(0, doc.content.size, [doc.child(1), doc.child(1), doc.child(0)]));
		expect(lines(v)).toEqual(['code', 'code', 'has []']);
	});
	it.each([
		['the whole line', 0, 0],
		['only its text', 1, -1],
	])('deleting %s above a code block writes nothing', (_name, a, b) => {
		const v = open(para(t('top')), para(t('has '), link), code);
		const from = v.state.doc.child(0).nodeSize;
		v.dispatch(v.state.tr.delete(from + a, from + v.state.doc.child(1).nodeSize + b));
		expect(lines(v).filter(Boolean)).toEqual(['top', 'code']);
	});
	it('joining a line into the code block above it writes nothing twice', () => {
		const v = open(code, para(t('has '), link));
		v.dispatch(v.state.tr.delete(5, v.state.doc.content.size - 1));
		expect(lines(v)).toEqual(['code']);
	});
});
