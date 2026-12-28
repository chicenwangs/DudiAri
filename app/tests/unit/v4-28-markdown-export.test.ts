// Card 28 (D-V4-44, D-V4-49, DESIGN §2.6): page -> Markdown — every block type once, marks, callout/toggle keywords,
// page links only for pages the viewer can open, the DB snapshot through the first view, subtree order and the
// export -> import round trip. Export writes nothing.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import { exportName, exportPage, exportSubtree, pageToMarkdown } from '../../src/lib/server/markdown-export';
import { importMarkdown } from '../../src/lib/server/markdown-import';
import type { DatabaseDTO, PageDTO } from '../../src/lib/types';

type N = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
	content?: N[];
};
const content = (doc: { content: unknown[] }) => doc.content as N[];
const types = (page: PageDTO) => content(page.doc).map((n) => n.type);
const doc = (...nodes: unknown[]) => ({ type: 'doc' as const, content: nodes });
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const item = (text: string, extra: unknown[] = []) => ({
	type: 'listItem',
	content: [p(text), ...extra],
});

let me: string;
let other: string;
beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
const page = (title: string, parentId: string | null = null) => pages.create(me, { parentId, title });
const count = (table: string) =>
	(handle().sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('card 28 · Markdown export', () => {
	it('C2/C3 one page downloads <title>.md with the block mapping and no # title line', () => {
		const pg = page('My: page?');
		pages.update(me, pg.id, {
			doc: doc(
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'Hello ' },
						{ type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' and ' },
						{ type: 'text', text: 'code', marks: [{ type: 'code' }] },
					],
				},
				{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'One' }] },
				{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Two' }] },
				{ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Three' }] },
				{
					type: 'bulletList',
					content: [item('a', [{ type: 'bulletList', content: [item('nested')] }]), item('b')],
				},
				{ type: 'orderedList', content: [item('first')] },
				{
					type: 'taskList',
					content: [
						{ type: 'taskItem', attrs: { checked: false }, content: [p('todo')] },
						{ type: 'taskItem', attrs: { checked: true }, content: [p('done')] },
					],
				},
				{ type: 'blockquote', content: [p('quote')] },
				{ type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const x = 1;' }] },
				{ type: 'horizontalRule' },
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
								{ type: 'tableCell', content: [p('1')] },
								{ type: 'tableCell', content: [p('2')] },
							],
						},
					],
				},
			),
		});
		const file = exportPage(me, pg.id, me);
		expect(file.name).toBe('My- page-.md');
		const out = file.body;
		expect(out).not.toMatch(/^# My: page\?/); // no title line: the file name carries it
		expect(out).toContain('Hello **bold** and `code`');
		expect(out).toMatch(/^# One$/m);
		expect(out).toMatch(/^## Two$/m);
		expect(out).toMatch(/^### Three$/m);
		expect(out).toContain('- a\n    - nested\n- b');
		expect(out).toContain('1. first');
		expect(out).toContain('- [ ] todo');
		expect(out).toContain('- [x] done');
		expect(out).toContain('> quote');
		expect(out).toContain('```ts\nconst x = 1;\n```');
		expect(out).toContain('\n---\n');
		expect(out).toContain('| A | B |');
		expect(out).toContain('| --- | --- |');
		expect(out).toContain('| 1 | 2 |');
	});

	it('C3 a pageLink is [[Title]] only when the viewer can open it; otherwise Unavailable page, never the title', () => {
		const visible = page('Visible target');
		const hidden = pages.create(other, { parentId: null, title: 'Hidden target' });
		const pg = page('Links');
		pages.update(me, pg.id, {
			doc: doc({
				type: 'paragraph',
				content: [
					{ type: 'pageLink', attrs: { pageId: visible.id } },
					{ type: 'text', text: ' and ' },
					{ type: 'pageLink', attrs: { pageId: hidden.id } },
				],
			}),
		});
		const out = exportPage(me, pg.id, me).body;
		expect(out).toContain('[[Visible target]]');
		expect(out).toContain('Unavailable page');
		expect(out).not.toContain('Hidden target');
		// a shared viewer gets their own link map: my page they cannot open is unavailable
		shares.put('page', me, pg.id, { username: 'neina', permission: 'view' });
		const theirs = exportPage(me, pg.id, other).body;
		expect(theirs).toContain('Unavailable page');
		expect(theirs).not.toContain('[[Visible target]]');
	});

	it('C3 images, callout keywords (D-V4-49) and a closed <details> toggle', () => {
		const pg = page('Extras');
		pages.update(me, pg.id, {
			doc: doc(
				{
					type: 'paragraph',
					content: [
						{
							type: 'image',
							attrs: { src: '/api/attachments/att_abc123', alt: 'A pic' },
						},
					],
				},
				{ type: 'callout', attrs: { tone: 'grey', emoji: '💡' }, content: [p('grey body')] },
				{ type: 'callout', attrs: { tone: 'blue', emoji: '💡' }, content: [p('blue body')] },
				{ type: 'callout', attrs: { tone: 'yellow', emoji: '💡' }, content: [p('yellow body')] },
				{ type: 'callout', attrs: { tone: 'red', emoji: '💡' }, content: [p('red body')] },
				{
					type: 'toggle',
					attrs: { open: true },
					content: [p('More'), p('hidden body')],
				},
			),
		});
		const out = exportPage(me, pg.id, me).body;
		expect(out).toContain('![A pic](/api/attachments/att_abc123)');
		expect(out).toContain('> [!note]\n> grey body');
		expect(out).toContain('> [!tip]\n> blue body');
		expect(out).toContain('> [!warning]\n> yellow body');
		expect(out).toContain('> [!danger]\n> red body');
		expect(out).toContain('<details>\n<summary>More</summary>\n\nhidden body\n</details>');
		expect(out).not.toContain('<details open>'); // a toggle always exports closed
	});

	it('C3 an unknown node degrades to its plain text, never JSON', () => {
		const fake = {
			title: 'Unknown',
			links: {},
			doc: doc({
				type: 'mystery',
				attrs: { secret: 'x' },
				content: [{ type: 'text', text: 'plain words' }],
			}),
		} as unknown as PageDTO;
		const out = pageToMarkdown(fake, () => null);
		expect(out).toBe('plain words');
		expect(out).not.toContain('mystery');
		expect(out).not.toContain('{');
	});

	it('C4 a database block becomes a heading + GFM table through the first view, title first, 500 cap line', () => {
		const host = page('DB host');
		const created = dbs.create(me, { pageId: host.id, title: 'Watchlist' });
		pages.update(me, host.id, {
			doc: doc({ type: 'database', attrs: { databaseId: created.id } }),
		});
		const status = dbs.addProp(
			me,
			created.id,
			dbs.propCreateSchema.parse({
				name: 'Status',
				type: 'select',
				config: {
					options: [
						{ id: 'o0', label: 'Watching', color: 'work' },
						{ id: 'o1', label: 'Done', color: 'hobby' },
					],
				},
			}),
		);
		const rating = dbs.addProp(me, created.id, dbs.propCreateSchema.parse({ name: 'Rating', type: 'number', config: {} })); // prettier-ignore
		const title = dbs.get(me, created.id).props[0]!.id;
		for (const [n, s, r] of [
			['Beta', 'o0', 5],
			['Alpha', 'o0', 4],
			['Hidden', 'o1', 1],
		] as const)
			dbs.addRecord(me, created.id, { [title]: n, [status.id]: s, [rating.id]: r });
		// the export uses the database's first view by position (no viewId), with its filter and sort
		dbs.patchView(me, dbs.get(me, created.id).viewId, {
			config: {
				filters: [{ prop: status.id, op: 'is', value: 'o0' }],
				sort: { prop: title, dir: 'asc' },
			},
		});
		const out = exportPage(me, host.id, me).body;
		expect(out).toContain('## Watchlist');
		expect(out).toContain('| Name | Status | Rating |');
		const rows = out.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Name') && !l.startsWith('| ---')); // prettier-ignore
		expect(rows).toEqual(['| Alpha | Watching | 4 |', '| Beta | Watching | 5 |']);
		expect(out).not.toContain('Hidden');
		// the 500-row window says Showing N of M (a fake DB keeps the test fast)
		const fakeDb = {
			title: 'Big',
			props: [
				{ id: 'title', name: 'Name', type: 'title', config: {} },
				{ id: 'n', name: 'N', type: 'number', config: {} },
			],
			rows: [
				{ id: 'r1', pageId: null, icon: null, coverId: null, values: { title: 'One', n: 1 } },
				{ id: 'r2', pageId: null, icon: null, coverId: null, values: { title: 'Two', n: 2 } },
			],
			total: 900,
		} as unknown as DatabaseDTO;
		const fakePage = { title: 'Big', links: {}, doc: doc({ type: 'database', attrs: { databaseId: 'pdb_fake' } }) } as unknown as PageDTO; // prettier-ignore
		const big = pageToMarkdown(fakePage, () => fakeDb);
		expect(big).toContain('Showing 2 of 900');
	});

	it('C5/C6 the subtree is one file, parent before child, and leaves out pages the viewer cannot open', () => {
		const root = page('Root');
		const child = page('Child', root.id);
		const grand = page('Grand', child.id);
		page('Sibling', root.id);
		pages.update(me, root.id, { doc: doc(p('root body')) });
		pages.update(me, child.id, { doc: doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Child bit' }] }) }); // prettier-ignore
		pages.update(me, grand.id, { doc: doc(p('grand body')) });
		const file = exportSubtree(me, root.id, me);
		expect(file.name).toBe('Root.md');
		// the source body comes before the first # (the file name carries its title); children are # sections
		expect(file.body.startsWith('root body')).toBe(true);
		expect(file.body).not.toContain('# Root');
		const order = ['# Child', '# Grand', '# Sibling'].map((h) => file.body.indexOf(h));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(file.body).toContain('## Child bit');
		expect(file.body).toContain('grand body');
		// someone shared only the root sees only the root body (children are not shared, D-01)
		shares.put('page', me, root.id, { username: 'neina', permission: 'view' });
		const theirs = exportSubtree(me, root.id, other).body;
		expect(theirs.trim()).toBe('root body');
		expect(theirs).not.toContain('# Child');
		expect(theirs).not.toContain('# Grand');
	});

	it('C7 nothing is written: no revision, journal, search or last_opened_at change', () => {
		const pg = page('Read only');
		pages.update(me, pg.id, { doc: doc(p('body')) });
		handle()
			.sqlite.prepare(`UPDATE pages SET last_opened_at = '2026-01-01T00:00:00Z' WHERE id = ?`)
			.run(pg.id);
		const before = pages.get(me, pg.id, false);
		const snapshot = {
			revision: before.revision,
			opened: (
				handle().sqlite.prepare(`SELECT last_opened_at AS o FROM pages WHERE id = ?`).get(pg.id) as {
					o: string;
				}
			).o,
			undo: count('undo_actions'),
			search: count('content_search'),
			blocks: count('page_blocks'),
		};
		exportPage(me, pg.id, me);
		exportSubtree(me, pg.id, me);
		expect({
			revision: pages.get(me, pg.id, false).revision,
			opened: (
				handle().sqlite.prepare(`SELECT last_opened_at AS o FROM pages WHERE id = ?`).get(pg.id) as {
					o: string;
				}
			).o,
			undo: count('undo_actions'),
			search: count('content_search'),
			blocks: count('page_blocks'),
		}).toEqual(snapshot);
	});

	it('C2 file names: illegal characters replaced, an empty title is Untitled.md', () => {
		expect(exportName('My: page?')).toBe('My- page-.md');
		expect(exportName('a/b\\c*d"e<f>g|h')).toBe('a-b-c-d-e-f-g-h.md');
		expect(exportName('   ')).toBe('Untitled.md');
		expect(exportName('')).toBe('Untitled.md');
		expect(exportName('🎬 Watch list')).toBe('🎬 Watch list.md');
	});

	it('the export -> import round trip keeps root + children for two levels (deeper # sections flatten to siblings)', () => {
		const root = page('Plan');
		const child = page('Week 1', root.id);
		const grand = page('Deep', child.id); // a third level: card 27 makes every # a sibling
		pages.update(me, root.id, {
			doc: doc(
				p('Intro text with **bold** and a [link](https://example.test).'),
				{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
				{ type: 'bulletList', content: [item('one'), item('two')] },
				{
					type: 'taskList',
					content: [
						{ type: 'taskItem', attrs: { checked: false }, content: [p('todo')] },
						{ type: 'taskItem', attrs: { checked: true }, content: [p('done')] },
					],
				},
				{ type: 'callout', attrs: { tone: 'grey', emoji: '💡' }, content: [p('callout body')] },
				{ type: 'toggle', attrs: { open: false }, content: [p('More'), p('inside')] },
				{ type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'let x = 1;' }] },
			),
		});
		pages.update(me, child.id, {
			doc: doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] }, p('child body')), // prettier-ignore
		});
		pages.update(me, grand.id, { doc: doc(p('deep body')) });
		const file = exportSubtree(me, root.id, me);
		const imported = importMarkdown(me, file.name, file.body, null);
		// the source body comes before the first #, so the file-name root IS the source page
		const rootPage = pages.get(me, imported.pageIds[0]!, false);
		const week = pages.get(me, imported.pageIds[1]!, false);
		const deep = pages.get(me, imported.pageIds[2]!, false);
		expect(imported.pageIds).toHaveLength(3); // the file-name root + # Week 1 + # Deep
		expect(rootPage.title).toBe('Plan'); // the file name carries the source title
		expect(types(rootPage)).toEqual(types(pages.get(me, root.id, false)));
		expect(week.title).toBe('Week 1');
		expect(week.parentId).toBe(rootPage.id);
		expect(types(week)).toEqual(types(pages.get(me, child.id, false)));
		// deeper than one level: import makes every # a sibling, so Deep is a child of the file-name root
		expect(deep.title).toBe('Deep');
		expect(deep.parentId).toBe(rootPage.id);
		const allText = (nodes: N[]): string =>
			nodes.map((n) => (n.type === 'text' ? (n.text ?? '') : allText(n.content ?? []))).join(' ');
		expect(allText(content(rootPage.doc))).toContain('callout body'); // prettier-ignore
	});
});

describe('v4.1.0 export fixes', () => {
	const mdOf = (nodes: unknown[]) =>
		pageToMarkdown(
			{ title: 'T', links: {}, doc: doc(...(nodes as never[])) } as unknown as PageDTO,
			() => null,
		);

	it('#574 a code block containing a fence is fenced with a longer run', () => {
		const code = 'before\n```\ninner\n```\nafter';
		const out = mdOf([{ type: 'codeBlock', content: [{ type: 'text', text: code }] }]);
		expect(out.startsWith('````')).toBe(true);
		expect(out).toContain(code);
		const imported = importMarkdown(me, 'Fence.md', out, null);
		const back = pages.get(me, imported.pageIds[0]!, false);
		expect(content(back.doc)).toHaveLength(1);
		expect(content(back.doc)[0]!.type).toBe('codeBlock');
		expect(content(back.doc)[0]!.content?.[0]?.text).toBe(code);
	});

	it('#603 two paragraphs in one table cell stay two paragraphs', () => {
		const out = mdOf([
			{
				type: 'table',
				content: [
					{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p('H')] }] },
					{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('one'), p('two')] }] },
				],
			},
		]);
		expect(out).toContain('one<br><br>two');
		const imported = importMarkdown(me, 'Table.md', out, null);
		const back = pages.get(me, imported.pageIds[0]!, false);
		const cell = content(back.doc).find((n) => n.type === 'table')?.content?.[1]?.content?.[0];
		expect(cell?.content).toEqual([p('one'), p('two')]);
	});

	it('#637 a paragraph starting with # stays a paragraph on re-import', () => {
		const out = mdOf([p('# looks like a heading')]);
		expect(out).toContain('\\# looks like a heading');
		const imported = importMarkdown(me, 'Hash.md', out, null);
		expect(imported.pageIds).toHaveLength(1);
		const back = pages.get(me, imported.pageIds[0]!, false);
		expect(content(back.doc)).toHaveLength(1);
		expect(content(back.doc)[0]!.type).toBe('paragraph');
	});

	it('#637 a # after a line break is escaped too', () => {
		const out = mdOf([
			{
				type: 'paragraph',
				content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: '# b' }],
			},
		]);
		expect(out).toContain('a  \n\\# b');
		const imported = importMarkdown(me, 'Break.md', out, null);
		expect(imported.pageIds).toHaveLength(1);
	});
});
