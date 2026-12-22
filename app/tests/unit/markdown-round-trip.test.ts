// PR #889: Markdown export/import round-trip tests covering #687, #711, #723, #782, #783, #784, #785,
// #786, #787, #789, #790, #809 (hardening), #812, #813, #814, #816, #817, #831, #832, #833, #834, #846,
// plus a seeded random-page round-trip suite.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import { exportPage, exportSubtree, pageToMarkdown } from '../../src/lib/server/markdown-export';
import { importMarkdown, parseMarkdown, previewMarkdown } from '../../src/lib/server/markdown-import';
import type { PageDTO } from '../../src/lib/types';

type M = { type: string; attrs?: Record<string, unknown> };
type N = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: M[];
	content?: N[];
};

const doc = (...content: N[]) => ({ type: 'doc' as const, content });
const p = (text?: string, marks?: M[]): N =>
	text === undefined
		? { type: 'paragraph' }
		: { type: 'paragraph', content: [{ type: 'text', text, ...(marks?.length ? { marks } : {}) }] };
const txt = (text: string, marks?: M[]): N => ({
	type: 'text',
	text,
	...(marks?.length ? { marks } : {}),
});
const li = (...content: N[]): N => ({ type: 'listItem', content });
const ti = (checked: boolean, ...content: N[]): N => ({
	type: 'taskItem',
	attrs: { checked },
	content,
});

const nodes = (pg: PageDTO): N[] => pg.doc.content as N[];
const plainOf = (list: N[] | undefined): string =>
	(list ?? [])
		.map((n) => (n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : plainOf(n.content)))
		.join('');
const markTypes = (n: N | undefined): string[] => (n?.marks ?? []).map((m) => m.type).sort();

/** merge adjacent text nodes with identical marks so token splitting does not affect comparison */
function normalize(node: N): N {
	const out: N = { type: node.type };
	if (node.attrs && Object.keys(node.attrs).length) {
		const attrs: Record<string, unknown> = {};
		for (const k of Object.keys(node.attrs).sort()) {
			// toggle open state is not exported by design (D-V4-44); callout emoji normalizes to default
			if (node.type === 'toggle' && k === 'open') continue;
			if (node.type === 'callout' && k === 'emoji') continue;
			if (node.type === 'orderedList' && k === 'start' && node.attrs[k] === 1) continue;
			attrs[k] = node.attrs[k];
		}
		if (Object.keys(attrs).length) out.attrs = attrs;
	}
	if (node.marks?.length) {
		out.marks = [...node.marks]
			.map((m) => ({
				type: m.type,
				...(m.attrs && Object.keys(m.attrs).length ? { attrs: m.attrs } : {}),
			}))
			.sort((a, b) => a.type.localeCompare(b.type));
	}
	if (node.text !== undefined) out.text = node.text;
	if (node.content !== undefined) {
		const merged: N[] = [];
		for (const raw of node.content) {
			const c = normalize(raw);
			const prev = merged[merged.length - 1];
			if (
				prev &&
				prev.type === 'text' &&
				c.type === 'text' &&
				JSON.stringify(prev.marks ?? []) === JSON.stringify(c.marks ?? [])
			) {
				prev.text = (prev.text ?? '') + (c.text ?? '');
			} else {
				merged.push(c);
			}
		}
		if (merged.length) out.content = merged;
	}
	return out;
}

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'Jeremy',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

function roundTrip(content: N[], title = 'RoundTrip') {
	const src = pages.create(me, { parentId: null, title });
	pages.update(me, src.id, { doc: doc(...content) });
	const exported1 = exportPage(me, src.id, me);
	const imp = importMarkdown(me, exported1.name, exported1.body, null);
	expect(imp.count).toBe(1);
	const back = pages.get(me, imp.rootId, false);
	const exported2 = exportPage(me, back.id, me);
	return { src, back, md1: exported1.body, md2: exported2.body };
}

describe('PR #889 · Markdown round trip fixes', () => {
	it('#687 paragraphs starting with Markdown block markers or 4 spaces stay paragraphs', () => {
		const samples = [
			'- dash text',
			'+ plus text',
			'* star text',
			'> quote text',
			'1. ordered text',
			'2) paren ordered',
			'```js',
			'~~~',
			'<details>',
			'---',
			'===',
			'| a | b |',
			'# heading-like',
			'    indented four spaces',
			'literal _under_ and *star*',
			'visit https://example.com or mailto:a@b.test or a@b.test or www.example.com',
		];
		const { back, md1, md2 } = roundTrip(samples.map((s) => p(s)));
		const out = nodes(back);
		expect(out).toHaveLength(samples.length);
		expect(out.every((n) => n.type === 'paragraph')).toBe(true);
		expect(out.map((n) => plainOf(n.content))).toEqual(samples);
		// no accidental link marks from bare URL/email/www
		expect(JSON.stringify(out)).not.toContain('"type":"link"');
		expect(md2).toBe(md1);
	});

	it('#711 block image nodes are exported as ![alt](/api/attachments/<id>) instead of dropped', () => {
		const src = pages.create(me, { parentId: null, title: 'Img' });
		pages.update(me, src.id, {
			doc: doc(
				p('before image'),
				{ type: 'image', attrs: { src: '/api/attachments/att_abc123', alt: 'a cat' } },
				{ type: 'image', attrs: { src: '/api/attachments/att_def456', alt: 'a|b ] pipe' } },
			),
		});
		const md = exportPage(me, src.id, me).body;
		expect(md).toContain('before image');
		expect(md).toContain('![a cat](/api/attachments/att_abc123)');
		expect(md).toContain('/api/attachments/att_def456');
		// import keeps images as safe links (card 27 contract: never an image node)
		const imp = importMarkdown(me, 'Img.md', md, null);
		const back = pages.get(me, imp.rootId, false);
		expect(JSON.stringify(back.doc)).toContain('/api/attachments/att_abc123');
		expect(JSON.stringify(back.doc)).toContain('a cat');
		expect(JSON.stringify(back.doc)).toContain('/api/attachments/att_def456');
		expect(JSON.stringify(back.doc)).toContain('a|b ] pipe');
		expect(JSON.stringify(back.doc)).not.toContain('"type":"image"');
	});

	it('#723 database blocks inside a list item or table cell are exported instead of dropped', () => {
		const host = pages.create(me, { parentId: null, title: 'Nested DB' });
		const db1 = dbs.create(me, { pageId: host.id, title: 'List DB' });
		const t1 = dbs.get(me, db1.id).props.find((pr) => pr.type === 'title')!.id;
		dbs.addRecord(me, db1.id, { [t1]: 'LIST-MARKER-1' });
		const db2 = dbs.create(me, { pageId: host.id, title: 'Cell DB' });
		const t2 = dbs.get(me, db2.id).props.find((pr) => pr.type === 'title')!.id;
		dbs.addRecord(me, db2.id, { [t2]: 'CELL-MARKER-2' });

		pages.update(me, host.id, {
			doc: doc(
				{
					type: 'bulletList',
					content: [li(p('list item text'), { type: 'database', attrs: { databaseId: db1.id } })],
				},
				{
					type: 'table',
					content: [
						{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p('Col')] }] },
						{
							type: 'tableRow',
							content: [
								{
									type: 'tableCell',
									content: [p('cell text'), { type: 'database', attrs: { databaseId: db2.id } }],
								},
							],
						},
					],
				},
			),
		});

		const md = exportPage(me, host.id, me).body;
		expect(md).toContain('## List DB');
		expect(md).toContain('LIST-MARKER-1');
		expect(md).toContain('## Cell DB');
		expect(md).toContain('CELL-MARKER-2');
	});

	it('#723 second paragraph in a list item keeps formatting and continuation indent', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'bulletList',
				content: [
					li(
						p('first para'),
						{ type: 'paragraph', content: [txt('second '), txt('bold', [{ type: 'bold' }])] },
						{ type: 'bulletList', content: [li(p('nested'))] },
					),
				],
			},
		]);
		const item = nodes(back)[0]?.content?.[0];
		expect(item?.content?.map((c) => c.type)).toEqual(['paragraph', 'paragraph', 'bulletList']);
		expect(plainOf(item?.content?.[1]?.content)).toBe('second bold');
		expect(item?.content?.[1]?.content?.[1]?.marks?.[0]?.type).toBe('bold');
		expect(md2).toBe(md1);
	});

	it('#782 callout as first child of a list item is exported once, not twice', () => {
		const marker = 'UNIQ-CALLOUT-XYZ';
		const { back, md1, md2 } = roundTrip([
			{
				type: 'bulletList',
				content: [li({ type: 'callout', attrs: { tone: 'yellow', emoji: '💡' }, content: [p(marker)] })],
			},
		]);
		expect(md1.split(marker).length - 1).toBe(1);
		const item = nodes(back)[0]?.content?.[0];
		expect(item?.content).toHaveLength(1);
		expect(item?.content?.[0]?.type).toBe('callout');
		expect(plainOf(item?.content?.[0]?.content)).toBe(marker);
		expect(md2).toBe(md1);
	});

	it('#783 bold/italic combined with inline code keeps text and marks with export2 === export1', () => {
		const { back, md1, md2 } = roundTrip([
			{ type: 'paragraph', content: [txt('bc1', [{ type: 'bold' }, { type: 'code' }])] },
			{ type: 'paragraph', content: [txt('ic1', [{ type: 'italic' }, { type: 'code' }])] },
			{ type: 'paragraph', content: [txt('bc2', [{ type: 'code' }, { type: 'bold' }])] },
			{
				type: 'paragraph',
				content: [txt('all', [{ type: 'strike' }, { type: 'bold' }, { type: 'italic' }, { type: 'code' }])],
			},
		]);
		const paras = nodes(back);
		expect(paras.map((x) => plainOf(x.content))).toEqual(['bc1', 'ic1', 'bc2', 'all']);
		expect(markTypes(paras[0]?.content?.[0])).toEqual(['bold', 'code']);
		expect(markTypes(paras[1]?.content?.[0])).toEqual(['code', 'italic']);
		expect(markTypes(paras[2]?.content?.[0])).toEqual(['bold', 'code']);
		expect(markTypes(paras[3]?.content?.[0])).toEqual(['bold', 'code', 'italic', 'strike']);
		expect(md2).toBe(md1);
	});

	it('#784 consecutive separate lists stay separate and keep ordered list start numbers', () => {
		const { back, md1, md2 } = roundTrip([
			{ type: 'bulletList', content: [li(p('b1'))] },
			{ type: 'bulletList', content: [li(p('b2'))] },
			{ type: 'orderedList', attrs: { start: 1 }, content: [li(p('o1'))] },
			{ type: 'orderedList', attrs: { start: 5 }, content: [li(p('o5')), li(p('o6'))] },
			{ type: 'taskList', content: [ti(false, p('t1'))] },
			{ type: 'taskList', content: [ti(true, p('t2'))] },
		]);
		expect(nodes(back).map((n) => n.type)).toEqual([
			'bulletList',
			'bulletList',
			'orderedList',
			'orderedList',
			'taskList',
			'taskList',
		]);
		expect(nodes(back)[3]?.attrs?.start).toBe(5);
		expect(md2).toBe(md1);
	});

	it('#785 content after a nested <details> toggle stays inside the outer toggle', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'toggle',
				attrs: { open: false },
				content: [
					p('outer summary'),
					{
						type: 'toggle',
						attrs: { open: false },
						content: [p('inner summary'), p('inner body')],
					},
					p('tail after inner'),
				],
			},
			p('after outer'),
		]);
		const top = nodes(back);
		expect(top.map((n) => n.type)).toEqual(['toggle', 'paragraph']);
		expect(plainOf(top[1]?.content)).toBe('after outer');
		const outer = top[0]!;
		expect(outer.content?.map((n) => n.type)).toEqual(['paragraph', 'toggle', 'paragraph']);
		expect(plainOf(outer.content?.[0]?.content)).toBe('outer summary');
		expect(plainOf(outer.content?.[1]?.content?.[0]?.content)).toBe('inner summary');
		expect(plainOf(outer.content?.[1]?.content?.[1]?.content)).toBe('inner body');
		expect(plainOf(outer.content?.[2]?.content)).toBe('tail after inner');
		expect(md2).toBe(md1);
	});

	it('#786 lists, callouts, and toggles inside table cells keep their structure', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', content: [p('H1')] },
							{ type: 'tableHeader', content: [p('H2')] },
							{ type: 'tableHeader', content: [p('H3')] },
						],
					},
					{
						type: 'tableRow',
						content: [
							{
								type: 'tableCell',
								content: [{ type: 'bulletList', content: [li(p('item1')), li(p('item2'))] }],
							},
							{
								type: 'tableCell',
								content: [
									{ type: 'callout', attrs: { tone: 'blue', emoji: '💡' }, content: [p('callout text')] },
								],
							},
							{
								type: 'tableCell',
								content: [{ type: 'toggle', attrs: { open: false }, content: [p('sum'), p('body')] }],
							},
						],
					},
				],
			},
		]);
		expect(md1).not.toContain('item1item2');
		expect(md1).not.toContain('sumbody');
		const cells = nodes(back)[0]?.content?.[1]?.content ?? [];
		expect(cells[0]?.content?.[0]?.type).toBe('bulletList');
		expect(cells[0]?.content?.[0]?.content?.map((x) => plainOf(x.content))).toEqual(['item1', 'item2']);
		expect(cells[1]?.content?.[0]?.type).toBe('callout');
		expect(cells[1]?.content?.[0]?.attrs?.tone).toBe('blue');
		expect(plainOf(cells[1]?.content?.[0]?.content)).toBe('callout text');
		expect(cells[2]?.content?.[0]?.type).toBe('toggle');
		expect(plainOf(cells[2]?.content?.[0]?.content?.[0]?.content)).toBe('sum');
		expect(plainOf(cells[2]?.content?.[0]?.content?.[1]?.content)).toBe('body');
		expect(md2).toBe(md1);
	});

	it('#787 subtree export -> import keeps Markdown characters in child page titles', () => {
		const root = pages.create(me, { parentId: null, title: 'TreeRoot' });
		const titles = ['**Bold Child**', '`Code Child`', 'Child [link](https://x.com)', 'Child #'];
		for (const t of titles) pages.create(me, { parentId: root.id, title: t });
		const exp1 = exportSubtree(me, root.id, me);
		const imp = importMarkdown(me, exp1.name, exp1.body, null);
		const kids = imp.pageIds.slice(1).map((id) => pages.get(me, id, false));
		expect(kids.map((k) => k.title)).toEqual(titles);
		const exp2 = exportSubtree(me, imp.rootId, me);
		expect(exp2.body).toBe(exp1.body);
	});

	it('#789 blockquote starting with [!warning] stays a blockquote on round trip', () => {
		const { back, md1, md2 } = roundTrip([
			{ type: 'blockquote', content: [p('[!warning] quoted syntax'), p('second line')] },
		]);
		const first = nodes(back)[0]!;
		expect(first.type).toBe('blockquote');
		expect(first.content?.map((c) => plainOf(c.content))).toEqual([
			'[!warning] quoted syntax',
			'second line',
		]);
		expect(md2).toBe(md1);
	});

	it('#790 fenced code block preserves trailing blank lines on every round trip', () => {
		const samples = ['alpha\nbeta\n\n', 'alpha\nbeta\n', 'alpha\nbeta', ''];
		const { back, md1, md2 } = roundTrip(
			samples.map((s) => ({
				type: 'codeBlock',
				attrs: { language: 'text' },
				...(s ? { content: [txt(s)] } : {}),
			})),
		);
		expect(nodes(back).map((n) => plainOf(n.content))).toEqual(samples);
		expect(md2).toBe(md1);
	});

	it('#809 hardening: imported H1 page titles strip raw HTML tags', () => {
		const src = '# <b>Hi</b> &amp; <script>x</script>\n\nbody\n\n# <i></i>\n\nempty html title\n';
		const preview = previewMarkdown(me, 'html-title.md', src);
		expect(preview.pages[1]?.title).not.toMatch(/<[^>]*>/);
		expect(preview.pages[1]?.title).toContain('Hi');
		expect(preview.pages[1]?.title).toContain('x');
		expect(preview.pages[2]?.title).not.toMatch(/<[^>]*>/);

		const parsed = parseMarkdown('html-title.md', src);
		expect(parsed.pages[1]?.title).not.toMatch(/<[^>]*>/);
		expect(parsed.pages[2]?.title).not.toMatch(/<[^>]*>/);
	});

	it('#812 table and database snapshot cells with backslash before pipe do not split the row', () => {
		const host = pages.create(me, { parentId: null, title: 'BS Pipe DB' });
		const made = dbs.create(me, { pageId: host.id, title: 'Backslash DB' });
		const titleProp = dbs.get(me, made.id).props.find((pr) => pr.type === 'title')!.id;
		const note = dbs.addProp(me, made.id, { name: 'Note', type: 'text', config: {} });
		dbs.addRecord(me, made.id, { [titleProp]: 'a\\|b', [note.id]: 'x' });
		pages.update(me, host.id, {
			doc: doc(
				{ type: 'database', attrs: { databaseId: made.id } },
				{
					type: 'table',
					content: [
						{
							type: 'tableRow',
							content: [
								{ type: 'tableHeader', content: [p('A')] },
								{ type: 'tableHeader', content: [p('B')] },
							],
						},
						{
							type: 'tableRow',
							content: [
								{ type: 'tableCell', content: [p('a\\|b')] },
								{ type: 'tableCell', content: [p('x')] },
							],
						},
					],
				},
			),
		});
		const md = exportPage(me, host.id, me).body;
		const imp = importMarkdown(me, 'BS Pipe DB.md', md, null);
		const back = pages.get(me, imp.rootId, false);
		const tables = nodes(back).filter((n) => n.type === 'table');
		expect(tables).toHaveLength(2);
		for (const tbl of tables) {
			const rowCells = (tbl.content?.[1]?.content ?? []).map((c) => plainOf(c.content));
			expect(rowCells).toEqual(['a\\|b', 'x']);
		}
	});

	it('#813 inline code containing backticks preserves inner backticks on round trip', () => {
		const samples = ['`tick`', '``double``', '`', 'a`b', ' padded ', '   '];
		const { back, md1, md2 } = roundTrip(
			samples.map((s) => ({ type: 'paragraph', content: [txt(s, [{ type: 'code' }])] })),
		);
		expect(nodes(back).map((n) => n.content?.[0]?.text)).toEqual(samples);
		expect(nodes(back).every((n) => markTypes(n.content?.[0]).includes('code'))).toBe(true);
		expect(md2).toBe(md1);
	});

	it('#814 page links to titles with *, [, or ] resolve back to the target page', () => {
		const star = pages.create(me, { parentId: null, title: 'D42 *Star* Plan' });
		const bracket = pages.create(me, { parentId: null, title: 'D42 Alpha [Beta]' });
		const under = pages.create(me, { parentId: null, title: 'D42 _Under_ Plan' });
		const { back, md1, md2 } = roundTrip([
			{
				type: 'paragraph',
				content: [
					txt('star '),
					{ type: 'pageLink', attrs: { pageId: star.id } },
					txt(' bracket '),
					{ type: 'pageLink', attrs: { pageId: bracket.id } },
					txt(' under '),
					{ type: 'pageLink', attrs: { pageId: under.id } },
				],
			},
		]);
		const links = (nodes(back)[0]?.content ?? []).filter((n) => n.type === 'pageLink');
		expect(links.map((l) => l.attrs?.pageId)).toEqual([star.id, bracket.id, under.id]);
		expect(md2).toBe(md1);
	});

	it('#816 bold/italic/strike marks on a pageLink survive export -> import', () => {
		const target = pages.create(me, { parentId: null, title: 'D42 Mark Target' });
		const { back, md1, md2 } = roundTrip([
			{
				type: 'paragraph',
				content: [
					{ type: 'pageLink', attrs: { pageId: target.id }, marks: [{ type: 'bold' }] },
					txt(' '),
					{
						type: 'pageLink',
						attrs: { pageId: target.id },
						marks: [{ type: 'italic' }, { type: 'strike' }],
					},
				],
			},
		]);
		const links = (nodes(back)[0]?.content ?? []).filter((n) => n.type === 'pageLink');
		expect(links).toHaveLength(2);
		expect(links[0]?.attrs?.pageId).toBe(target.id);
		expect(markTypes(links[0])).toEqual(['bold']);
		expect(markTypes(links[1])).toEqual(['italic', 'strike']);
		expect(md2).toBe(md1);
	});

	it('#817 empty toggle summary stays empty instead of becoming "Details"', () => {
		const { back, md1, md2 } = roundTrip([
			{ type: 'toggle', attrs: { open: false }, content: [p()] },
			{ type: 'toggle', attrs: { open: false }, content: [p(), p('inside body')] },
		]);
		const toggles = nodes(back);
		expect(toggles.map((n) => n.type)).toEqual(['toggle', 'toggle']);
		expect(plainOf(toggles[0]?.content?.[0]?.content)).toBe('');
		expect(plainOf(toggles[1]?.content?.[0]?.content)).toBe('');
		expect(plainOf(toggles[1]?.content?.[1]?.content)).toBe('inside body');
		expect(md1).not.toContain('Details');
		expect(md2).toBe(md1);
	});

	it('#831 link whose text contains ] preserves label and href on round trip', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'paragraph',
				content: [
					txt('a]b', [{ type: 'link', attrs: { href: 'https://example.com/path_(x)' } }]),
					txt(' and '),
					txt('[x]y', [{ type: 'link', attrs: { href: 'https://example.com/a b' } }]),
				],
			},
		]);
		const c = nodes(back)[0]?.content ?? [];
		expect(c[0]?.text).toBe('a]b');
		expect(c[0]?.marks?.[0]?.attrs?.href).toBe('https://example.com/path_(x)');
		expect(c[2]?.text).toBe('[x]y');
		expect(c[2]?.marks?.[0]?.attrs?.href).toBe('https://example.com/a b');
		expect(md2).toBe(md1);
	});

	it('#832 empty to-do items stay taskItems instead of turning into bullets with literal [ ]', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'taskList',
				content: [ti(false, p('Keep me')), ti(false, p()), ti(true, p())],
			},
			{
				type: 'bulletList',
				content: [li(p('[ ] literal bullet'))],
			},
		]);
		expect(nodes(back).map((n) => n.type)).toEqual(['taskList', 'bulletList']);
		const items = nodes(back)[0]?.content ?? [];
		expect(items).toHaveLength(3);
		expect(items.map((x) => x.attrs?.checked)).toEqual([false, false, true]);
		expect(plainOf(items[0]?.content)).toBe('Keep me');
		expect(plainOf(items[1]?.content)).toBe('');
		expect(plainOf(items[2]?.content)).toBe('');
		expect(plainOf(nodes(back)[1]?.content?.[0]?.content)).toBe('[ ] literal bullet');
		expect(md2).toBe(md1);
	});

	it('#833 heading with a hardBreak stays one heading on round trip', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'heading',
				attrs: { level: 2 },
				content: [txt('Before'), { type: 'hardBreak' }, txt('After')],
			},
		]);
		expect(nodes(back)).toHaveLength(1);
		expect(nodes(back)[0]?.type).toBe('heading');
		expect(nodes(back)[0]?.attrs?.level).toBe(2);
		expect(nodes(back)[0]?.content?.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text']);
		expect(plainOf(nodes(back)[0]?.content)).toBe('Before\nAfter');
		expect(md2).toBe(md1);
	});

	it('#834 heading ending in # keeps the trailing # on round trip', () => {
		const { back, md1, md2 } = roundTrip([
			{ type: 'heading', attrs: { level: 2 }, content: [txt('Issue #')] },
			{ type: 'heading', attrs: { level: 2 }, content: [txt('Multi ###')] },
			{ type: 'heading', attrs: { level: 3 }, content: [txt('##')] },
		]);
		expect(nodes(back).map((n) => plainOf(n.content))).toEqual(['Issue #', 'Multi ###', '##']);
		expect(md2).toBe(md1);
	});

	it('#846 literal [[Title]] text stays text instead of becoming a pageLink', () => {
		const target = pages.create(me, { parentId: null, title: 'Target Page' });
		const { back, md1, md2 } = roundTrip([
			p(`see [[${target.title}]] in text`),
			{
				type: 'paragraph',
				content: [txt('real '), { type: 'pageLink', attrs: { pageId: target.id } }],
			},
		]);
		const first = nodes(back)[0]?.content ?? [];
		expect(first.some((n) => n.type === 'pageLink')).toBe(false);
		expect(plainOf(first)).toBe(`see [[${target.title}]] in text`);
		const second = nodes(back)[1]?.content ?? [];
		expect(second.find((n) => n.type === 'pageLink')?.attrs?.pageId).toBe(target.id);
		expect(md2).toBe(md1);
	});

	it('#809 hardening: H1 titles strip HTML inside links/emphasis and nested split tags', () => {
		const src = [
			'# [<b>x</b>](https://a.com)',
			'',
			'body1',
			'',
			'# **<img src=x onerror=alert(1)>**',
			'',
			'body2',
			'',
			'# <scr<script>ipt>alert(1)</script>',
			'',
			'body3',
		].join('\n');
		const parsed = parseMarkdown('nested-html-title.md', src);
		for (const pg of parsed.pages.slice(1)) {
			expect(pg.title).not.toMatch(/<[^>]*>/);
			expect(pg.title).not.toContain('<script');
		}
		expect(parsed.pages[1]?.title).toBe('x');
	});

	it('#812/#813 inline code with backslash+pipe in a table cell stays lossless and idempotent', () => {
		const { back, md1, md2 } = roundTrip([
			{
				type: 'table',
				content: [
					{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p('Code')] }] },
					{
						type: 'tableRow',
						content: [
							{
								type: 'tableCell',
								content: [{ type: 'paragraph', content: [txt('a\\|b', [{ type: 'code' }])] }],
							},
						],
					},
				],
			},
		]);
		const cell = nodes(back)[0]?.content?.[1]?.content?.[0];
		expect(cell?.content?.[0]?.content?.[0]?.text).toBe('a\\|b');
		expect(md2).toBe(md1);
	});

	it('#723/#786/#812 nested database, codeBlock with ||, and link title with | inside table cells stay intact', () => {
		const host = pages.create(me, { parentId: null, title: 'Deep Table DB' });
		const made = dbs.create(me, { pageId: host.id, title: 'Inner DB' });
		const titleProp = dbs.get(me, made.id).props.find((pr) => pr.type === 'title')!.id;
		const note = dbs.addProp(me, made.id, { name: 'Note', type: 'text', config: {} });
		dbs.addRecord(me, made.id, { [titleProp]: 'a\\|b', [note.id]: 'line1\nline2' });

		pages.update(me, host.id, {
			doc: doc({
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', content: [p('DB in callout')] },
							{ type: 'tableHeader', content: [p('Code')] },
							{ type: 'tableHeader', content: [p('Link')] },
						],
					},
					{
						type: 'tableRow',
						content: [
							{
								type: 'tableCell',
								content: [
									{
										type: 'callout',
										attrs: { tone: 'blue', emoji: '💡' },
										content: [{ type: 'database', attrs: { databaseId: made.id } }],
									},
								],
							},
							{
								type: 'tableCell',
								content: [{ type: 'codeBlock', attrs: { language: 'js' }, content: [txt('a || b')] }],
							},
							{
								type: 'tableCell',
								content: [
									{
										type: 'paragraph',
										content: [
											txt('lbl', [{ type: 'link', attrs: { href: 'https://x.com', title: 'foo|bar' } }]),
										],
									},
								],
							},
						],
					},
				],
			}),
		});

		const md = exportPage(me, host.id, me).body;
		const imp = importMarkdown(me, 'Deep Table DB.md', md, null);
		const back = pages.get(me, imp.rootId, false);
		const row = nodes(back)[0]?.content?.[1]?.content ?? [];
		expect(row).toHaveLength(3);
		// DB in callout keeps a\|b (single backslash) and line1/line2 in the same inner row
		const innerCallout = row[0]?.content?.[0];
		expect(innerCallout?.type).toBe('callout');
		const innerTable = innerCallout?.content?.find((n) => n.type === 'table');
		expect(innerTable?.content).toHaveLength(2);
		expect(plainOf(innerTable?.content?.[1]?.content?.[0]?.content)).toBe('a\\|b');
		expect(plainOf(innerTable?.content?.[1]?.content?.[1]?.content)).toBe('line1\nline2');
		// codeBlock in cell keeps codeBlock type, language, and ||
		expect(row[1]?.content?.[0]?.type).toBe('codeBlock');
		expect(row[1]?.content?.[0]?.attrs?.language).toBe('js');
		expect(plainOf(row[1]?.content?.[0]?.content)).toBe('a || b');
		// link title with | stays intact
		expect(row[2]?.content?.[0]?.content?.[0]?.marks?.[0]?.attrs?.title).toBe('foo|bar');
	});

	it('#687/#786 single-paragraph table cells starting with block markers stay paragraphs', () => {
		const markers = ['- dash', '# heading', '> quote', '1. ord', '---'];
		const { back, md1, md2 } = roundTrip([
			{
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: markers.map((_, i) => ({ type: 'tableHeader', content: [p(`C${i}`)] })),
					},
					{ type: 'tableRow', content: markers.map((m) => ({ type: 'tableCell', content: [p(m)] })) },
				],
			},
		]);
		const cells = nodes(back)[0]?.content?.[1]?.content ?? [];
		expect(cells.map((c) => c.content?.[0]?.type)).toEqual(markers.map(() => 'paragraph'));
		expect(cells.map((c) => plainOf(c.content))).toEqual(markers);
		expect(md2).toBe(md1);
	});

	it('#785 HTML comments containing <details> or </details> do not confuse toggle or H1 splitting', () => {
		const src = [
			'<!-- <details> -->',
			'',
			'# Page 2',
			'',
			'<details>',
			'<summary>Outer</summary>',
			'',
			'<!-- </details> -->',
			'',
			'still inside',
			'</details>',
			'',
			'outside',
		].join('\n');
		const parsed = parseMarkdown('Comments.md', src);
		expect(parsed.count).toBe(2);
		expect(parsed.pages[1]?.title).toBe('Page 2');
		const body = parsed.pages[1]?.doc.content as N[];
		expect(body.map((n) => n.type)).toEqual(['toggle', 'paragraph']);
		expect(plainOf(body[0]?.content)).toContain('still inside');
		expect(plainOf(body[1]?.content)).toBe('outside');
	});

	it('seeded random pages round-trip identically (structure + export2 === export1)', () => {
		// Deterministic PRNG (mulberry32)
		let seed = 0x5eed889;
		const rand = () => {
			seed |= 0;
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]!;
		const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

		const targetA = pages.create(me, { parentId: null, title: 'Alpha *Star*' });
		const targetB = pages.create(me, { parentId: null, title: 'Beta [One]' });
		const targets = [targetA, targetB];

		const words = [
			'plain',
			'- dash',
			'> quote',
			'1. num',
			'---',
			'===',
			'```',
			'~~~',
			'<details>',
			'| cell |',
			'# hash',
			'a]b',
			'a\\|b',
			'*em*',
			'_under_',
			'`tick`',
			'[[Alpha *Star*]]',
			'[!warning]',
			'Issue #',
			'https://example.com',
			'x@y.test',
		];

		const genInline = (allowLink = true): N[] => {
			const out: N[] = [];
			const n = int(1, 3);
			for (let i = 0; i < n; i++) {
				if (i > 0 && rand() < 0.25) out.push({ type: 'hardBreak' });
				const roll = rand();
				if (roll < 0.15) {
					const t = pick(targets);
					const marks: M[] = [];
					if (rand() < 0.4) marks.push({ type: 'bold' });
					if (rand() < 0.3) marks.push({ type: 'italic' });
					if (rand() < 0.2) marks.push({ type: 'strike' });
					out.push({ type: 'pageLink', attrs: { pageId: t.id }, ...(marks.length ? { marks } : {}) });
				} else {
					const afterBreak = i === 0 || out[out.length - 1]?.type === 'hardBreak';
					const text = afterBreak ? pick(words) : ` ${pick(words)}`;
					const marks: M[] = [];
					const isCode = rand() < 0.2;
					if (isCode) marks.push({ type: 'code' });
					if (rand() < 0.25) marks.push({ type: 'bold' });
					if (rand() < 0.25) marks.push({ type: 'italic' });
					if (rand() < 0.15) marks.push({ type: 'strike' });
					if (allowLink && rand() < 0.2)
						marks.push({ type: 'link', attrs: { href: 'https://example.com/path_(1)' } });
					out.push(txt(text, marks));
				}
			}
			// trim leading/trailing spaces on un-marked? Keep plain to avoid CommonMark edge trimming noise
			return out;
		};

		const genPara = (allowEmpty = false): N => {
			if (allowEmpty && rand() < 0.25) return p();
			const raw = genInline();
			// normalize so paragraph text does not rely on trailing whitespace (which browsers/markdown trim)
			const first = raw[0];
			if (first?.type === 'text' && first.text) first.text = first.text.trimStart() || 'x';
			const last = raw[raw.length - 1];
			if (last?.type === 'text' && last.text) last.text = last.text.trimEnd() || 'x';
			return { type: 'paragraph', content: raw };
		};

		const genBlock = (depth: number): N => {
			const maxDepth = 2;
			const kind = pick([
				'paragraph',
				'heading',
				'bulletList',
				'orderedList',
				'taskList',
				'codeBlock',
				'horizontalRule',
				...(depth < maxDepth ? ['blockquote', 'callout', 'toggle', 'table'] : []),
			]);
			switch (kind) {
				case 'paragraph':
					return genPara();
				case 'heading': {
					const level = int(2, 3);
					return { type: 'heading', attrs: { level }, content: genInline(false) };
				}
				case 'bulletList':
					return {
						type: 'bulletList',
						content: Array.from({ length: int(1, 2) }, () =>
							li(genPara(), ...(depth < maxDepth && rand() < 0.35 ? [genBlock(depth + 1)] : [])),
						),
					};
				case 'orderedList':
					return {
						type: 'orderedList',
						attrs: { start: pick([1, 3, 7]) },
						content: Array.from({ length: int(1, 2) }, () => li(genPara())),
					};
				case 'taskList':
					return {
						type: 'taskList',
						content: Array.from({ length: int(1, 2) }, () => ti(rand() < 0.5, genPara(true))),
					};
				case 'codeBlock': {
					const body = pick(['', 'line1', 'line1\nline2\n', 'line1\n```\ninner\n```\n\n']);
					return {
						type: 'codeBlock',
						attrs: { language: pick(['text', 'js']) },
						...(body ? { content: [txt(body)] } : {}),
					};
				}
				case 'horizontalRule':
					return { type: 'horizontalRule' };
				case 'blockquote':
					return { type: 'blockquote', content: [genPara(), ...(rand() < 0.4 ? [genBlock(depth + 1)] : [])] };
				case 'callout':
					return {
						type: 'callout',
						attrs: { tone: pick(['grey', 'blue', 'yellow', 'red']), emoji: '💡' },
						content: [genPara()],
					};
				case 'toggle':
					return {
						type: 'toggle',
						attrs: { open: false },
						content: [
							genPara(true),
							...(rand() < 0.7 ? Array.from({ length: int(1, 2) }, () => genBlock(depth + 1)) : []),
						],
					};
				case 'table':
					return {
						type: 'table',
						content: [
							{
								type: 'tableRow',
								content: [
									{ type: 'tableHeader', content: [p('A')] },
									{ type: 'tableHeader', content: [p('B')] },
								],
							},
							{
								type: 'tableRow',
								content: [
									{
										type: 'tableCell',
										content: [
											pick([
												p('cell'),
												p('a\\|b'),
												{ type: 'bulletList', content: [li(p('x')), li(p('y'))] },
											]),
										],
									},
									{
										type: 'tableCell',
										content: [
											pick([
												p('val'),
												{ type: 'callout', attrs: { tone: 'blue', emoji: '💡' }, content: [p('note')] },
											]),
										],
									},
								],
							},
						],
					};
				default:
					return genPara();
			}
		};

		for (let i = 0; i < 40; i++) {
			const blocks = Array.from({ length: int(1, 5) }, () => genBlock(0));
			const md = pageToMarkdown(
				{
					title: `Fuzz ${i}`,
					links: {
						[targetA.id]: { title: targetA.title, icon: null, archived: false },
						[targetB.id]: { title: targetB.title, icon: null, archived: false },
					},
					doc: doc(...blocks),
				} as unknown as PageDTO,
				() => null,
			);
			const imp1 = importMarkdown(me, `Fuzz${i}.md`, md, null);
			expect(imp1.count).toBe(1);
			const p1 = pages.get(me, imp1.rootId, false);
			expect(() => pages.checkDoc(p1.doc)).not.toThrow();
			const md2 = exportPage(me, p1.id, me).body;
			const imp2 = importMarkdown(me, `Fuzz${i}.md`, md2, null);
			const p2 = pages.get(me, imp2.rootId, false);
			expect(md2, `fuzz #${i} md mismatch\n---md1---\n${md}\n---md2---\n${md2}`).toBe(md);
			expect(nodes(p2).map(normalize), `fuzz #${i} doc mismatch`).toEqual(nodes(p1).map(normalize));
		}
	});
});
