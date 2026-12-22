// 4.1.1 page content (#775 #712 #713 #807 #839 #851): only what can be saved gets in, old pages still open.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { duplicate } from '../../src/lib/server/repo/duplicate';
import { parseMarkdown } from '../../src/lib/server/markdown-import';
import { cleanName } from '../../src/lib/server/attachments';
import { apiFetch } from '../../src/lib/client/api';
import * as md from '../../src/lib/server/markdown-import';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import { BlockIds, Callout, DatabaseBlock, PageLink, TableOfContents, Toggle } from '../../src/lib/editor/extensions.svelte'; // prettier-ignore

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id; // prettier-ignore
});
afterEach(() => vi.unstubAllGlobals());

const page = () => pages.create(me, pages.createSchema.parse({ title: 'P' }));
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });
const text = (t: string) => ({ type: 'text', text: t });
/** rows as an older version stored them */
const store = (pageId: string, ...nodes: { type: string }[]) =>
	nodes.forEach((n, i) =>
		handle()
			.sqlite.prepare(
				`INSERT INTO page_blocks (id, page_id, block_type, position, content_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, '2026-01-01', '2026-01-01', ?)`,
			) // prettier-ignore
			.run(`pbl_old${i}`, pageId, n.type, i, JSON.stringify(n), me),
	);
const file = (id: string, name: string) =>
	handle()
		.sqlite.prepare(
			`INSERT INTO attachments (id, owner_id, storage_key, original_name, mime_type, byte_size, status, created_at) VALUES (?, ?, ?, ?, 'x/x', 1, 'ready', '2026-01-01')`,
		) // prettier-ignore
		.run(id, me, id, name);
const image = (id: string) => ({ type: 'image', attrs: { src: `/api/attachments/${id}`, alt: 'a' } });
const ref = (pageId: string, att: string) =>
	handle()
		.sqlite.prepare(
			`INSERT INTO attachment_refs (id, attachment_id, owner_id, source_type, source_id, created_at) VALUES (?, ?, ?, 'page_block', ?, '2026-01-01')`,
		) // prettier-ignore
		.run(`ref_${pageId}_${att}`, att, me, pageId);

describe('#775 import and old pages', () => {
	it('an imported toggle without a title and an empty code fence hold no empty text', () => {
		const p = parseMarkdown('t.md', '<details>\nbody\n</details>\n\n<details><summary></summary>\n\nx\n\n</details>\n\n```\n\n```\n'); // prettier-ignore
		expect(JSON.stringify(p.pages[0].doc)).not.toContain('"text":""');
	});

	it('a stored page with an empty text and a level 5 heading is healed when read, and saves', () => {
		const a = page();
		store(
			a.id,
			{ type: 'toggle', attrs: { open: false }, content: [{ type: 'paragraph', content: [text('')] }, { type: 'paragraph', content: [text('body')] }] } as never, // prettier-ignore
			{ type: 'heading', attrs: { level: 5 }, content: [text('five')] } as never,
		);
		const got = pages.get(me, a.id).doc;
		expect(JSON.stringify(got)).not.toContain('"text":""');
		expect((got.content[1] as { attrs: { level: number } }).attrs.level).toBe(3);
		expect(() => pages.update(me, a.id, { doc: got })).not.toThrow();
	});
});

describe('#839 heading levels', () => {
	it('the server takes levels 1 to 3 only', () => {
		const a = page();
		for (const level of [0, 4, 6, '2'])
			expect(() => pages.update(me, a.id, { doc: doc({ type: 'heading', attrs: { level } }) })).toThrow();
		for (const level of [1, 2, 3])
			pages.update(me, a.id, { doc: doc({ type: 'heading', attrs: { level } }) });
	});
});

describe('#712 size', () => {
	const blocks = (len: number) =>
		Array.from({ length: 5000 }, (_, i) => ({
			type: 'paragraph',
			attrs: { id: i.toString(36).padStart(8, '0') },
			content: [{ ...text('a'.repeat(len)) }],
		}));

	it('block ids do not count against the 1 MB of a page', () => {
		const a = page();
		const d = doc(...blocks(140));
		expect(JSON.stringify(d).length).toBeGreaterThan(pages.MAX_DOC_BYTES);
		expect(() => pages.update(me, a.id, { doc: d })).not.toThrow();
	});

	it('a page over 1 MB without the ids is still refused', () => {
		const a = page();
		expect(() => pages.update(me, a.id, { doc: doc(...blocks(200)) })).toThrow(/too big/);
		const stuffed = doc({ type: 'paragraph', id: 'x'.repeat(pages.MAX_DOC_BYTES), content: [text('a')] });
		expect(() => pages.update(me, a.id, { doc: stuffed })).toThrow(/too big/);
	});
});

describe('#713 too big to send', () => {
	it('is refused before sending, with the real reason', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal('navigator', { onLine: true });
		const big = { doc: doc({ type: 'paragraph', content: [text('漢'.repeat(1_500_000))] }) };
		await expect(apiFetch('PATCH', '/api/pages/pg_abc', big)).rejects.toMatchObject({
			status: 413,
			code: 'too_large',
			message: expect.stringMatching(/too big/),
		});
		await expect(apiFetch('POST', '/api/keep', { body: 'a'.repeat(1_100_000) })).rejects.toMatchObject({
			status: 413,
		});
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe('#851 image blocks', () => {
	const PDF = 'att_00000000000pdf00';
	const PNG = 'att_00000000000png00';
	beforeEach(() => {
		file(PDF, 'a.pdf');
		file(PNG, 'a.png');
	});
	it('take pictures only', () => {
		const a = page();
		expect(() => pages.update(me, a.id, { doc: doc(image(PDF)) })).toThrow(/PNG, JPG, GIF or WebP/);
		pages.update(me, a.id, { doc: doc(image(PNG)) });
	});

	it('an old page with a wrong one can still be saved and duplicated, but gains no new one', () => {
		const a = page();
		store(a.id, image(PDF));
		ref(a.id, PDF); // every save of the older version referenced the page's files
		pages.update(me, a.id, { doc: doc(image(PDF), { type: 'paragraph', content: [text('more')] }) });
		expect(() => duplicate(me, a.id)).not.toThrow();
		file('att_0000000000pdf200', 'b.pdf');
		expect(() => pages.update(me, a.id, { doc: doc(image(PDF), image('att_0000000000pdf200')) })).toThrow();
	});
});

describe('#775 the title of an imported toggle', () => {
	it.each([
		['a heading', '<h3>Title</h3>'],
		['bold and a line under it', '<b>Title</b>\nmore'],
		['a list', '\n- Title\n- more\n'],
		['code', '\n```\nTitle\n```\n'],
		['a quote', '\n> Title\n'],
	])('keeps its text: %s', (_, inner) => {
		const p = parseMarkdown('t.md', `<details><summary>${inner}</summary>\n\nbody\n\n</details>\n`);
		const toggle = (p.pages[0].doc.content as { type: string; content: { type: string }[] }[])[0]!;
		expect(toggle.type).toBe('toggle');
		expect(toggle.content[0]!.type).toBe('paragraph');
		const text = JSON.stringify(toggle.content[0]);
		expect(text).toContain('Title');
		if (inner.includes('more')) expect(text).toContain('more');
		expect(JSON.stringify(toggle.content)).toContain('body');
	});
	it.each([
		'1. Install',
		'2024. A good year',
		'# 1 rule',
		'> 5 items',
		'- minus 5',
		'[Note]: important',
		'---',
		'a *b* `c`',
	])('a title that looks like Markdown stays whole: %s', (title) => {
		const p = parseMarkdown('t.md', `<details><summary>${title}</summary>\n\nbody\n\n</details>\n`);
		const toggle = (p.pages[0].doc.content as { content: { content: { text: string }[] }[] }[])[0]!;
		const text = (toggle.content[0]!.content ?? []).map((n) => n.text).join('');
		expect(text).toBe(title.replace(/[*`]/g, ''));
	});
	it('a blank line inside the title loses nothing', () => {
		const p = parseMarkdown(
			't.md',
			'<details><summary>\n\n- Title\n- more\n\n</summary>\n\nbody\n\n</details>\n',
		);
		const text = JSON.stringify(p.pages[0].doc);
		for (const w of ['Title', 'more', 'body']) expect(text).toContain(w);
	});
});

describe('long file names', () => {
	it('what is cut is the middle, the ending stays', () => {
		const out = cleanName('a'.repeat(197) + '.jpeg');
		expect([...out].length).toBeLessThanOrEqual(200);
		expect(out.startsWith('aaaa')).toBe(true);
		expect(out.endsWith('.jpeg')).toBe(true);
		const emoji = cleanName('😀'.repeat(300) + '.png');
		expect(emoji.endsWith('.png')).toBe(true);
		expect(emoji.isWellFormed()).toBe(true);
	});
});

// the node and mark types PageEditor.svelte builds its editor from
const schema = getSchema([StarterKit, TableKit, TaskList, TaskItem.configure({ nested: true }), BlockIds, Image, PageLink, DatabaseBlock, Callout, Toggle, TableOfContents]); // prettier-ignore
/** throws what the editor cannot hold; an empty page is fine */
const holds = (d: { content: unknown[] }) => d.content.forEach((n) => schema.nodeFromJSON(n).check());

const ODD: [string, string][] = [
	['empty quote', '>'],
	['nested empty quote', '> >'],
	['quote with only a link definition', '> [a]: https://example.org'],
	['empty quote in a list', '- >'],
	['quote in a list', '- > q'],
	['code in a list', '- ```\n  x\n  ```'],
	['heading in a list', '- # h'],
	['list in a list', '- - a'],
	['quote in a task', '- [ ] > q'],
	['list in a task', '- [x] - a'],
	['empty callout', '> [!note]'],
	['callout with only a quote', '> [!note]\n> >'],
	['empty list item', '-'],
	['empty ordered item', '1.'],
	['empty task', '- [ ]'],
	['empty table cells', '| |\n|-|\n| |'],
	['empty code', '```\n```'],
	['empty heading', '##'],
	['empty toggle', '<details></details>'],
	['toggle with only a quote', '<details>\n\n>\n\n</details>'],
	['only blank lines', 'a\n\n# b\n\n\n\n'],
	['empty html', '<div></div>'],
];

describe('an import holds only what the editor can', () => {
	it.each(ODD)('%s', (_name, src) => {
		// a second heading keeps the import from being "nothing to import"
		const r = md.importMarkdown(me, 'odd.md', `${src}\n\n# z\n`, null);
		for (const id of r.pageIds) holds(pages.get(me, id).doc);
	});

	it('an empty quote holds an empty paragraph', () => {
		expect(md.parseMarkdown('q.md', '>').pages[0].doc.content).toEqual([
			{ type: 'blockquote', content: [{ type: 'paragraph' }] },
		]);
	});

	it.each([
		['blockquote', { type: 'blockquote' }],
		['blockquote with an empty list', { type: 'blockquote', content: [] }],
		['nested blockquote', { type: 'blockquote', content: [{ type: 'blockquote', content: [] }] }],
		['callout', { type: 'callout', attrs: { tone: 'blue', emoji: 'x' }, content: [] }],
		['list item', { type: 'bulletList', content: [{ type: 'listItem', content: [] }] }],
		['list item starting with a quote', { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'blockquote' }] }] }], // prettier-ignore
		['task', { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false } }] }],
		['table cell', { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [] }] }] }], // prettier-ignore
		['toggle', { type: 'toggle', attrs: { open: true }, content: [] }],
	])('a stored empty %s is repaired when read', (_name, node) => {
		const a = page();
		store(a.id, node);
		const got = pages.get(me, a.id).doc;
		holds(got);
		expect(() => pages.update(me, a.id, { doc: got })).not.toThrow();
	});
});

describe('#851 an old Image block with a file that is not a picture is read as a File block', () => {
	const PDF = 'att_00000000000pdf00';
	const PNG = 'att_00000000000png00';
	/** what PageEditor inserts for an uploaded file */
	const link = (id: string, name: string, attrs?: object) => ({
		type: 'paragraph',
		...(attrs ? { attrs } : {}),
		content: [
			{
				type: 'text',
				text: `📎 ${name}`,
				marks: [{ type: 'link', attrs: { href: `/api/attachments/${id}`, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } }], // prettier-ignore
			},
		],
	});
	const old = () => {
		file(PDF, 'a.pdf');
		file(PNG, 'a.png');
		const a = page();
		const bad = { type: 'image', attrs: { ...image(PDF).attrs, id: 'abcd1234' } };
		store(a.id, bad, image(PNG), { type: 'callout', content: [image(PDF)] } as never);
		ref(a.id, PDF);
		ref(a.id, PNG);
		return a;
	};

	it('wherever it sits; pictures stay, and it saves and comes back after a delete', () => {
		const a = old();
		const got = pages.get(me, a.id).doc;
		expect(got.content).toEqual([
			link(PDF, 'a.pdf', { id: 'abcd1234' }),
			image(PNG),
			{ type: 'callout', content: [link(PDF, 'a.pdf')] },
		]);
		pages.update(me, a.id, { doc: doc({ type: 'paragraph' }) });
		expect(() => pages.update(me, a.id, { doc: got })).not.toThrow();
	});

	it('so a copy has the File block', () => {
		const a = old();
		expect(duplicate(me, a.id).doc.content[0]).toMatchObject(link(PDF, 'a.pdf'));
	});

	it('a missing file, or one the page may not show, stays as it is', () => {
		file(PDF, 'secret.pdf'); // no ref: nobody reads it through this page
		const a = page();
		store(a.id, image(PDF), image('att_000000000missing'));
		expect(pages.get(me, a.id).doc.content).toEqual([image(PDF), image('att_000000000missing')]);
	});
});

describe('#807 a copy title is cut by characters', () => {
	it('300 emoji are taken by the server and survive a copy', () => {
		const title = '😀'.repeat(300);
		expect(() => pages.patchSchema.parse({ title })).not.toThrow();
		const a = page();
		pages.update(me, a.id, { title });
		expect(duplicate(me, a.id).title).toBe('Copy of ' + '😀'.repeat(292));
	});
});
