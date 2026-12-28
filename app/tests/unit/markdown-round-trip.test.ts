// Export a page, import the file: the same document comes back.
import { getSchema, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import { describe, expect, it } from 'vitest';
import {
	Callout,
	DatabaseBlock,
	PageLink,
	TableOfContents,
	Toggle,
} from '../../src/lib/editor/extensions.svelte';
import { exportSubtree, pageToMarkdown, trimLine } from '../../src/lib/server/markdown-export';
import { parseMarkdown } from '../../src/lib/server/markdown-import';
import * as pages from '../../src/lib/server/repo/pages';
import * as users from '../../src/lib/server/repo/users';
import { freshDb } from './helpers';
import type { DatabaseDTO, PageDTO } from '../../src/lib/types';

type M = { type: string; attrs?: Record<string, unknown> };
type N = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: M[]; content?: N[] };

// the editor's own schema (PageEditor.svelte)
const schema = getSchema([
	StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
	TableKit.configure({ table: { resizable: false } }),
	TaskList,
	TaskItem.configure({ nested: true }),
	Image.configure({ inline: false }),
	PageLink,
	DatabaseBlock,
	Callout,
	Toggle,
	TableOfContents,
] as AnyExtension[]);

const TITLES = [
	'Plain',
	'D42 *Star* Plan',
	'D42 Alpha [Beta]',
	'a ] b',
	'x]] y',
	'snake_case_name',
	'a | b',
	'https://x.test page',
	'<b>tag</b> & more',
	'**Bold Child**',
	'`Code Child`',
	'Child [link](https://x.com)',
	'# 1 #',
	'🎬 Watch',
];
const links = Object.fromEntries(
	TITLES.map((title, i) => [`pg_t${i}`, { title, icon: null, archived: false }]),
);
const idOf = new Map(TITLES.map((t, i) => [t, `pg_t${i}`]));

const fakeDb = {
	title: 'DB *one* #',
	props: [
		{ id: 'title', name: 'Name', type: 'title', config: {} },
		{ id: 'n', name: 'No|te', type: 'text', config: {} },
	],
	rows: [{ id: 'r1', values: { title: 'a\\|b', n: 'x\\' } }],
	total: 1,
} as unknown as DatabaseDTO;

const md = (content: unknown[]) =>
	pageToMarkdown({ title: 'T', links, doc: { type: 'doc', content } } as unknown as PageDTO, () => fakeDb);

/** the imported body, page links resolved as importMarkdown resolves them */
function back(source: string): N[] {
	const parsed = parseMarkdown('T.md', source);
	expect(parsed.pages).toHaveLength(1);
	const resolve = (n: N): N => {
		if (n.type === 'mdLink') {
			const title = String(n.attrs?.title);
			const id = idOf.get(title);
			const marks = n.marks ? { marks: n.marks } : {};
			return id
				? { type: 'pageLink', attrs: { pageId: id }, ...marks }
				: { type: 'text', text: `[[${title}]]`, ...marks };
		}
		return n.content ? { ...n, content: n.content.map(resolve) } : n;
	};
	const content = (parsed.pages[0].doc.content as N[]).map(resolve);
	if (content.length) pages.checkDoc({ type: 'doc', content });
	return content;
}

/** what the editor would hold. The only differences allowed are listed here:
 *  a toggle is closed, underline is dropped (D-V4-44), a line break carries no marks, a link keeps only
 *  address and title, an image keeps no pixel size. (Databases become a table and are tested apart; a link to a
 *  page the viewer cannot open becomes words; of two pages with one title the first is linked.)
 *  Spaces and breaks nobody sees at the ends of a line go, and a mark lets go of the spaces at its ends (`trimLine`). */
function norm(content: N[]): unknown {
	const tidy = (n: N): N => {
		const out: N = { ...n };
		if (n.type === 'toggle') out.attrs = { ...n.attrs, open: false };
		if (n.type === 'image') out.attrs = { ...n.attrs, width: null, height: null };
		if (n.marks)
			out.marks = n.marks
				.filter((m) => m.type !== 'underline')
				.map((m) =>
					m.type === 'link'
						? { type: 'link', attrs: { href: m.attrs?.href, title: m.attrs?.title || null } }
						: { type: m.type },
				)
				.sort((a, b) => a.type.localeCompare(b.type));
		if (n.type === 'hardBreak') delete out.marks;
		const line = n.type === 'paragraph' || n.type === 'heading';
		if (n.content) out.content = (line ? (trimLine(n.content) as N[]) : n.content).map(tidy);
		if (line && !out.content?.length) delete out.content;
		if (out.marks && !out.marks.length) delete out.marks;
		return out;
	};
	const doc = content.length ? content : [{ type: 'paragraph' }];
	const node = schema.nodeFromJSON({ type: 'doc', content: doc.map(tidy) });
	return node.toJSON();
}
const same = (content: unknown[], note = '') => {
	const source = md(content);
	expect(norm(back(source)), `${note}\n--- markdown ---\n${source}`).toEqual(norm(content as N[]));
	return source;
};

const t = (text: string, ...marks: (string | M)[]): N => ({
	type: 'text',
	text,
	...(marks.length ? { marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) } : {}),
});
const br: N = { type: 'hardBreak' };
const p = (...c: (string | N)[]): N => {
	const content = c.map((x) => (typeof x === 'string' ? t(x) : x));
	return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
};
const b = (type: string, content?: N[], attrs?: Record<string, unknown>): N => ({
	type,
	...(attrs ? { attrs } : {}),
	...(content ? { content } : {}),
});
const li = (...c: N[]) => b('listItem', c);
const ul = (...c: N[]) => b('bulletList', c);
const ol = (...c: N[]) => b('orderedList', c);
const todo = (checked: boolean, ...c: N[]) => b('taskItem', c, { checked });
const tl = (...c: N[]) => b('taskList', c);
const th = (...c: N[]) => b('tableHeader', c);
const td = (...c: N[]) => b('tableCell', c);
const tr = (...c: N[]) => b('tableRow', c);
const callout = (...c: N[]) => b('callout', c, { tone: 'blue', emoji: '💡' });
const toggle = (...c: N[]) => b('toggle', c, { open: false });
const code = (text: string) => b('codeBlock', text ? [t(text)] : [], { language: null });
const link = (href: string) => ({ type: 'link', attrs: { href } });
const pl = (id: number, ...marks: string[]): N => ({
	type: 'pageLink',
	attrs: { pageId: `pg_t${id}` },
	...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
});

const MARKDOWNISH = [
	'- dash',
	'+ plus',
	'* star',
	'> quote',
	'1. one',
	'2) two',
	'```',
	'~~~ x',
	'<details>',
	'</details>',
	'---',
	'===',
	'| a | b |',
	'# hash',
	'[!warning] quoted syntax',
	'[ ] not a task',
	'[a]: http://x.test',
	'    four spaces',
	'\ttab',
	' lead and trail ',
	'see [[Plain]] in text',
	'a**b** _c_ ~~d~~',
	'back\\slash \\| \\',
	'http://x.test www.x.test a@b.co',
	'&amp; &#65; &nbsp;',
	'<b>raw</b> <!-- c -->',
	'![img](/api/attachments/att_a1)',
	'`tick`',
	'end #',
];

describe('round trip, one case per problem', () => {
	it('#687 a paragraph that looks like a block stays a paragraph', () => {
		for (const s of MARKDOWNISH) {
			same([p(s)], s);
			same([p('a', br, s)], s);
			same([ul(li(p(s)))], s);
			same([tl(todo(false, p(s)))], s);
			same([b('blockquote', [p(s)])], s);
			same([callout(p(s))], s);
			same([toggle(p(s), p(s))], s);
			same([b('heading', [t(s)], { level: 2 })], s);
			same([b('table', [tr(th(p(s))), tr(td(p(s)))])], s);
		}
	});
	it('#711 an image block stays an image block', () => {
		const img = b('image', undefined, { src: '/api/attachments/att_abc1', alt: 'a ] *cat*', title: null });
		same([p('before'), img, ul(li(p('x'), img)), b('table', [tr(th(p('h'))), tr(td(img))])]);
	});
	it('#723 a database inside a list or a table is exported', () => {
		const db = b('database', undefined, { databaseId: 'pdb_a' });
		const out = md([ul(li(p('item'), db)), b('table', [tr(th(p('h'))), tr(td(p('cell'), db))])]);
		const flat = JSON.stringify(back(out));
		expect(flat.match(/No\|te/g)).toHaveLength(2);
		expect(flat.match(/DB \*one\* #/g)).toHaveLength(2);
	});
	it('#782 a callout in a list item is written once', () => {
		const doc = [ul(li(p(), callout(p('UNIQ'))))];
		expect(same(doc).match(/UNIQ/g)).toHaveLength(1);
	});
	it('#783 bold or italic with inline code', () => {
		same([p(t('bc1', 'bold', 'code')), p(t('ic1', 'italic', 'code')), p(t('bc2', 'code', 'bold'))]);
	});
	it('#784 two lists stay two lists, numbering restarts', () => {
		same([
			ul(li(p('a'))),
			ul(li(p('b'))),
			ol(li(p('c'))),
			ol(li(p('d'))),
			tl(todo(false, p('e'))),
			tl(todo(true, p('f'))),
		]);
		same([ul(li(p('x'), ol(li(p('1'))), ol(li(p('1 again')))))]);
	});
	it('#785 text after a nested toggle stays in the outer toggle', () => {
		same([toggle(p('outer'), toggle(p('inner'), p('body')), p('tail')), p('after')]);
		const one =
			'<details><summary>a</summary>\n<details><summary>b</summary>\nx\n</details>\ntail\n</details>';
		const [first, ...rest] = back(one);
		expect(rest).toHaveLength(0);
		expect(JSON.stringify(first)).toContain('tail');
	});
	it('#786 lists, callouts and toggles in table cells', () => {
		same([
			b('table', [
				tr(th(p('a')), th(p('b')), th(p('c'))),
				tr(
					td(ul(li(p('item1')), li(p('item2')))),
					td(callout(p('note | pipe'))),
					td(toggle(p('sum'), p('body'))),
				),
			]),
		]);
		same([
			b('table', [
				tr(td(p('no header')), td(p('one'), p('two'))),
				tr(th(p('side')), td(code('a|b\\|\n<br>\n'))),
			]),
		]);
		same([
			b('table', [tr(th(p('a')), th(p('b'))), tr(b('tableCell', [p('wide')], { colspan: 2, rowspan: 1 }))]),
		]);
	});
	it('#787 child page titles keep their characters', () => {
		freshDb();
		const me = users.createWithCalendar({
			username: 'u',
			displayName: 'u',
			passwordHash: 'x',
			role: 'member',
		}).id;
		const root = pages.create(me, { parentId: null, title: 'Root' });
		const titles = [...TITLES, 'ends #', 'a <md-x> b'];
		for (const title of titles) pages.create(me, { parentId: root.id, title });
		pages.update(me, root.id, {
			doc: { type: 'doc', content: [b('heading', [t('body h1')], { level: 1 })] },
		});
		const parsed = parseMarkdown('Root.md', exportSubtree(me, root.id, me).body);
		expect(parsed.pages.slice(1).map((x) => x.title)).toEqual(titles);
	});
	it('#809 hardening', () => {
		const hand = parseMarkdown('T.md', '# <b>Hi</b> <script>x</script>\n# [<i>l</i>](https://e.test)\n');
		expect(hand.pages.slice(1).map((x) => x.title)).toEqual(['Hi x', 'l']);
	});
	it('a file cannot set a huge table or unsafe address through the private tags', () => {
		const cell = (a: object) => `<md-cell a="${encodeURIComponent(JSON.stringify(a))}"></md-cell>x`;
		const source = `| ${cell({ colspan: 1e9, rowspan: -1, colwidth: ['a'], align: 'x' })} |\n| --- |\n\n<md-x><a href="javascript&#58;alert&#40;1&#41;">bad</a></md-x>\n\n${'<md-x>' + '<strong>'.repeat(5000) + 'w</md-x>'}`;
		const [table, text, deep] = back(source);
		expect(table?.content?.[0]?.content?.[0]).not.toHaveProperty('attrs');
		expect(JSON.stringify(text)).not.toContain('javascript');
		expect(deep?.content?.[0]?.marks?.length).toBeLessThanOrEqual(8);
	});
	it('#789 a quote that starts with [!warning] stays a quote', () => {
		same([b('blockquote', [p('[!warning] quoted syntax'), p('second line')])]);
	});
	it('#790 empty lines at the end of a code block', () => {
		for (const s of ['alpha\nbeta\n\n', 'x\n', '\n', '\n\n', '', '  \n\t', '\tindented\n    four'])
			same(
				[code(s), ul(li(p('i'), code(s))), b('blockquote', [code(s)]), toggle(p('s'), code(s))],
				JSON.stringify(s),
			);
	});
	it('#812 a backslash before a pipe stays in its cell', () => {
		same([b('table', [tr(th(p('a\\|b')), th(p('x'))), tr(td(p('\\')), td(p(t('a\\|b', 'code'))))])]);
		const cells = JSON.stringify(back(md([b('database', undefined, { databaseId: 'pdb_a' })])));
		expect(cells).toContain('"a\\\\|b"');
	});
	it('#813 inline code with backticks', () => {
		for (const s of ['`tick`', 'a`b', '``', '`', ' x ', ' `` ` '])
			same(
				[p(t(s, 'code')), p('a ', t(s, 'code'), ' b'), b('table', [tr(th(p(t(s, 'code'))))])],
				JSON.stringify(s),
			);
	});
	it('#814 page links whose titles hold Markdown characters', () => {
		same([p(...TITLES.flatMap((_, i) => [pl(i), t(' ')]).slice(0, -1))]);
		same([b('table', [tr(th(p(pl(3), ' ', pl(6))))])]);
	});
	it('#816 marks on a page link', () => {
		same([p(pl(0, 'bold'), ' x ', pl(1, 'italic', 'strike'))]);
	});
	it('#817 an empty toggle summary stays empty', () => {
		same([toggle(p()), toggle(p(), p('body'))]);
		expect(md([toggle(p())])).not.toContain('Details');
	});
	it('#831 a link whose text holds brackets', () => {
		for (const s of ['a]b', '[a', '[[Plain]]', 'x](y)'])
			same([p(t(s, link('https://example.com/path_(x)')))], s);
		same([
			p(t('u', link('https://e.test/a b)(<c>"'))),
			p(t('https://e.test/x_y', link('https://e.test/x_y'))),
		]);
	});
	it('#832 an empty to-do stays a to-do', () => {
		same([tl(todo(false, p('Keep me')), todo(false, p()), todo(true, p()))]);
		same([ul(li(p('[ ]')), li(p('[x]')))]);
	});
	it('spaces at the end of a line, a bold run or before a break need no tags', () => {
		expect(same([p('A sentence with a trailing space. ')])).toBe('A sentence with a trailing space.');
		expect(same([p(t('Note: ', 'bold'), "don't forget the ", t('config_file.json', 'code'), ' ')])).toBe(
			"**Note:** don't forget the `config_file.json`",
		);
		expect(same([p('Thanks, ', br, 'Jeremy ', br)])).toBe('Thanks,  \nJeremy');
		expect(same([ul(li(p('Passport & visa ')))])).toBe('- Passport & visa');
		expect(same([p(t('a ', 'bold'), t('b', 'bold', 'italic'), t(' c', 'bold'))])).toBe('**a *b* c**');
		expect(trimLine([t(' ', 'bold') as never])).toEqual([]);
	});

	it('a file of a million characters of toggles is read in seconds', () => {
		for (const one of [
			'<details><summary>a</summary>b</details>\n',
			'<details></details>',
			'<details><!--</details>',
			'<details><summary>a',
			'<details><summary>a</details>\n',
		]) {
			const at = performance.now();
			parseMarkdown('T.md', one.repeat(1_000_000 / one.length));
			expect(performance.now() - at, one).toBeLessThan(5000);
		}
	}, 120_000);

	it('a toggle title may talk about a toggle', () => {
		for (const title of [
			'About the `<details>` tag',
			'About the <details> tag',
			'End with `</details>` here',
		]) {
			const doc = parseMarkdown('T.md', `<details><summary>${title}</summary>\n\nbody\n\n</details>`).pages[0]
				?.doc;
			const [toggle, ...more] = doc?.content as N[];
			expect(more, title).toEqual([]);
			expect(toggle?.type).toBe('toggle');
			expect(JSON.stringify(toggle?.content?.[0]), title).toContain(title.split(' ')[0]);
			expect(toggle?.content?.length, title).toBe(2);
		}
	});

	it('a toggle whose title never ends does not take the title of the next one', () => {
		const titles = (source: string) => {
			const out: string[] = [];
			const walk = (n: N) => {
				if (n.type === 'toggle')
					out.push((n.content?.[0]?.content ?? []).map((c: N) => c.text ?? '').join(''));
				n.content?.forEach(walk);
			};
			(parseMarkdown('T.md', source).pages[0]?.doc.content as N[]).forEach(walk);
			return out;
		};
		expect(titles('<details><summary>bad</details>\n<details><summary>good</summary>x</details>')).toEqual([
			'',
			'good',
		]);
		expect(
			titles('<details><summary>outer\n<details><summary>inner</summary>x</details>\n</details>'),
		).toEqual(['', 'inner']);
		// a big file before it changes nothing
		const many = '<details><summary>a</summary>b</details>t\n'.repeat(20_000);
		expect(titles(`${many}\n<details><summary>LATE</summary>z</details>`).at(-1)).toBe('LATE');
	}, 60_000);

	it('a line break next to a mark stays, in text and in a toggle title', () => {
		const text = (source: string) => {
			const all = (n: N): string =>
				n.type === 'hardBreak' ? '|' : (n.text ?? (n.content ?? []).map(all).join(''));
			return (parseMarkdown('T.md', source).pages[0]?.doc.content as N[]).map(all);
		};
		expect(text('**a**\n**b**')).toEqual(['a|b']);
		expect(text('one\n**b**\ntwo')).toEqual(['one|b|two']);
		expect(text('<details><summary>**a**\n**b**</summary>\n\nx\n\n</details>')).toEqual(['a|bx']);
		expect(text('- **a**\n  **b**')).toEqual(['a|b']);
	});

	it('#833 a heading with a line break is one heading', () => {
		same([b('heading', [t('Before'), br, t('After')], { level: 2 })]);
	});
	it('#834 a heading that ends in #', () => {
		for (const s of ['Issue #', '#', 'a ##', 'C#'])
			for (const level of [1, 2, 3]) same([b('heading', [t(s)], { level })], s);
	});
	it('#846 typed [[Title]] is text, not a link', () => {
		same([p('see [[Plain]] in text'), p(t('[[Plain]]', 'bold'))]);
	});
	it('line breaks: at the ends, doubled, inside marks', () => {
		same([p(br), p('a', br), p(br, 'a'), p('a', br, br, 'b'), p(t('a', 'bold'), br, t('b', 'bold'))]);
		same([
			p(t('a ', 'bold'), 'b'),
			p(t('a', 'bold'), t('b', 'bold', 'italic'), t('c', 'bold')),
			p(t('(x)', 'italic'), 'y'),
		]);
		same([p(t('under', 'underline'), ' line')]);
	});
	it('empty blocks, H1 and the small block settings', () => {
		same([
			p(),
			p(),
			b('heading', undefined, { level: 2 }),
			ul(li(p())),
			ol(li(p())),
			b('blockquote', [p()]),
			callout(p()),
		]);
		same([b('toc'), b('horizontalRule'), b('heading', [t('one')], { level: 1 }), p('after')]);
		same([
			b('callout', [ul(li(p('a')))], { tone: 'red', emoji: '🔥' }),
			b('orderedList', [li(p('z'))], { start: 7, type: null }),
		]);
		same([
			ul(
				li(p(), b('blockquote', [p('q')])),
				li(p('a'), ul(li(p()))),
				li(p('b'), b('orderedList', [li(p('c'))], { start: 3 })),
			),
		]);
	});
});

// --- random documents ---------------------------------------------------------------------------
let seed = 1;
const rnd = (n: number) => {
	seed = (seed * 48271) % 2147483647;
	return seed % n;
};
const pick = <T>(a: T[]): T => a[rnd(a.length)] as T;
const WORDS = [
	'a',
	'b',
	'word',
	' ',
	' ',
	'*',
	'**',
	'_',
	'`',
	'[',
	']',
	'[[',
	']]',
	'(',
	')',
	'<',
	'>',
	'#',
	'-',
	'+',
	'.',
	'1.',
	'|',
	'\\',
	'&',
	'!',
	'~~',
	':',
	'/',
	'@',
	'=',
	'"',
	'http://x.test',
	'www.',
	'<br>',
	'</details>',
	'<!--',
	'-->',
	'&#10;',
	'é',
	'中。',
	'😀',
	'\t',
	' ',
];
const text = () =>
	Array.from({ length: 1 + rnd(5) }, () => (rnd(2) ? pick(['a', 'b', 'word', ' ']) : pick(WORDS))).join('');
const many = <T>(max: number, f: () => T, min = 1) => Array.from({ length: min + rnd(max - min + 1) }, f);
function inline(noBreak = false): N[] {
	return many(
		5,
		() => {
			const marks: M[] = [];
			if (!rnd(3)) {
				if (!rnd(6)) marks.push({ type: 'code' });
				else
					for (const type of ['bold', 'italic', 'strike', 'underline', 'link'])
						if (!rnd(4))
							marks.push(
								type === 'link'
									? link(pick(['https://e.test/a', 'mailto:a@b.co', 'https://e.test/(x) y|z']))
									: { type },
							);
			}
			const m = marks.length ? { marks } : {};
			if (!noBreak && !rnd(10)) return br;
			if (!rnd(12)) return { type: 'pageLink', attrs: { pageId: `pg_t${rnd(TITLES.length)}` }, ...m };
			return { type: 'text', text: text(), ...m };
		},
		0,
	);
}
const para = () => p(...inline());
function block(depth: number): N {
	const deep = depth < 3;
	const inner = () => many(3, () => block(depth + 1));
	const item = () => [para(), ...(deep && !rnd(3) ? inner() : [])];
	switch (rnd(deep ? 14 : 6)) {
		case 1:
			return b('heading', inline(), { level: 1 + rnd(3) });
		case 2:
			return b(
				'codeBlock',
				rnd(5) ? [t(many(4, () => pick([text(), '\n', '\n', '```', '    ', '\t'])).join(''))] : [],
				{ language: pick([null, 'ts', 'c++']) },
			);
		case 3:
			return pick([
				b('horizontalRule'),
				b('toc'),
				b('image', undefined, {
					src: '/api/attachments/att_x1',
					alt: text().trim() || 'alt',
					title: pick([null, 'T "q"']),
				}),
			]);
		case 6:
			return ul(...many(3, () => li(...item())));
		case 7:
			return b(
				'orderedList',
				many(3, () => li(...item())),
				{ start: pick([1, 1, 1, 0, 3, 10]), type: null },
			);
		case 8:
			return tl(...many(3, () => todo(!rnd(2), ...item())));
		case 9:
			return b('blockquote', inner());
		case 10:
			return b('callout', inner(), {
				tone: pick(['grey', 'blue', 'yellow', 'red']),
				emoji: pick(['💡', '🔥', ']-->']),
			});
		case 11:
			return toggle(para(), ...(rnd(4) ? inner() : []));
		case 12: {
			const w = 1 + rnd(3);
			const std = rnd(3) > 0;
			return b(
				'table',
				many(3, () => null, 1).map((_, r) =>
					tr(
						...Array.from({ length: w }, () => {
							const header = std ? r === 0 : !rnd(3);
							const content = rnd(3) ? [para()] : inner();
							return header ? th(...content) : td(...content);
						}),
					),
				),
			);
		}
		default:
			return para();
	}
}

describe('round trip, random documents from the editor schema', () => {
	it('600 documents come back the same', () => {
		for (let i = 0; i < 600; i++) {
			seed = i * 7919 + 1;
			const content = many(5, () => block(0));
			schema.nodeFromJSON({ type: 'doc', content }).check(); // a document the editor can hold
			same(content, `document ${i}`);
		}
	}, 120_000);
});
