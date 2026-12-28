// Blind tests for card 28 (Markdown export), from its Done-when lines only. In-memory DB, the real repo and the
// real export route. No builder test was opened.
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import { exportName, exportPage, exportSubtree, pageToMarkdown } from '../../src/lib/server/markdown-export';
import { importMarkdown } from '../../src/lib/server/markdown-import';
import { GET as exportGet } from '../../src/routes/api/pages/[id]/export/+server';
import { freshDb } from './helpers';
import type { PageDTO } from '../../src/lib/types';

type N = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
	content?: N[];
};

let me: string;
let partner: string;

beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'jeremy',
		passwordHash: 'x',
		role: 'member',
	}).id;
	partner = usersRepo.createWithCalendar({
		username: 'partner',
		displayName: 'Partner',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

const user = (id: string) =>
	({ id, username: id, displayName: id, role: 'member' }) as unknown as App.SafeUser;
const text = (t: string, marks?: N['marks']): N => ({
	type: 'text',
	text: t,
	...(marks?.length ? { marks } : {}),
});
const para = (...content: N[]): N => ({ type: 'paragraph', content });
const doc = (content: N[]) => ({ type: 'doc' as const, content });
const one = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.get(...a) as T;
const count = (table: string) => one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).n;
/** top-level paragraph text of a page (enough for the round-trip body check) */
const paragraphs = (p: PageDTO): string[] =>
	(p.doc.content as N[])
		.filter((n) => n.type === 'paragraph')
		.map((n) => (n.content ?? []).map((c) => c.text ?? '').join(''));

/** create a page and store a document on it (the same PATCH path the editor uses validates it) */
function pageWith(title: string, content: N[], parentId: string | null = null): PageDTO {
	const p = pages.create(me, { parentId, title });
	pages.update(me, p.id, { doc: doc(content) });
	return pages.get(me, p.id, false);
}

async function routeGet(id: string, viewer: string, tree = false): Promise<Response> {
	const url = `http://localhost/api/pages/${id}/export${tree ? '?tree=1' : ''}`;
	const ev = {
		locals: { user: user(viewer) },
		params: { id },
		url: new URL(url),
		request: new Request(url),
	} as unknown as RequestEvent;
	return exportGet(ev);
}

describe('card 28 Markdown export, blind', () => {
	it('C2 file names: illegal characters are replaced, an empty (or whitespace) title becomes Untitled.md', () => {
		expect(exportName('Plan')).toBe('Plan.md');
		expect(exportName('  Spaced  ')).toBe('Spaced.md');
		expect(exportName('')).toBe('Untitled.md');
		expect(exportName('   ')).toBe('Untitled.md');
		const bad = exportName('A/B\\C:D*E?F"G<H>I|J');
		expect(bad).toBe('A-B-C-D-E-F-G-H-I-J.md');
		// no character a common file system refuses survives
		expect(bad.slice(0, -3)).not.toMatch(/[\\/:*?"<>|]/);
		// the sanitised name is what the download carries
		expect(bad.endsWith('.md')).toBe(true);
	});

	it('C3 block mapping: paragraphs, H1–H3, lists (nesting), tasks, quote, code fence + language, rule, table, marks, callout keywords, toggle, image and page links', () => {
		const target = pages.create(me, { parentId: null, title: 'Wiki Target' });
		const page = pageWith(`Blind28 unit page`, [
			para(text('A plain paragraph.')),
			{ type: 'heading', attrs: { level: 1 }, content: [text('Top one')] },
			{ type: 'heading', attrs: { level: 2 }, content: [text('Second')] },
			{ type: 'heading', attrs: { level: 3 }, content: [text('Third')] },
			{
				type: 'bulletList',
				content: [
					{
						type: 'listItem',
						content: [
							para(text('one')),
							{ type: 'bulletList', content: [{ type: 'listItem', content: [para(text('nested'))] }] },
						],
					},
					{ type: 'listItem', content: [para(text('two'))] },
				],
			},
			{
				type: 'orderedList',
				content: [
					{ type: 'listItem', content: [para(text('first'))] },
					{ type: 'listItem', content: [para(text('second'))] },
				],
			},
			{
				type: 'taskList',
				content: [
					{ type: 'taskItem', attrs: { checked: false }, content: [para(text('todo'))] },
					{ type: 'taskItem', attrs: { checked: true }, content: [para(text('done'))] },
				],
			},
			{ type: 'blockquote', content: [para(text('quoted text'))] },
			{
				type: 'paragraph',
				content: [
					text('B', [{ type: 'bold' }]),
					text(' '),
					text('I', [{ type: 'italic' }]),
					text(' '),
					text('S', [{ type: 'strike' }]),
					text(' '),
					text('C', [{ type: 'code' }]),
					text(' '),
					text('U', [{ type: 'underline' }]),
				],
			},
			{ type: 'paragraph', content: [text('line one'), { type: 'hardBreak' }, text('line two')] },
			{ type: 'codeBlock', attrs: { language: 'js' }, content: [text('const x = 1;')] },
			{ type: 'horizontalRule' },
			{
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', content: [para(text('A'))] },
							{ type: 'tableHeader', content: [para(text('B'))] },
						],
					},
					{
						type: 'tableRow',
						content: [
							{ type: 'tableCell', content: [para(text('1'))] },
							{ type: 'tableCell', content: [para(text('2'))] },
						],
					},
				],
			},
			{ type: 'callout', attrs: { tone: 'grey', emoji: '💡' }, content: [para(text('grey body'))] },
			{ type: 'callout', attrs: { tone: 'blue', emoji: '💡' }, content: [para(text('blue body'))] },
			{ type: 'callout', attrs: { tone: 'yellow', emoji: '💡' }, content: [para(text('yellow body'))] },
			{ type: 'callout', attrs: { tone: 'red', emoji: '💡' }, content: [para(text('red body'))] },
			{
				type: 'toggle',
				attrs: { open: true },
				content: [para(text('More')), para(text('Hidden line'))],
			},
			{
				type: 'paragraph',
				content: [{ type: 'image', attrs: { src: '/api/attachments/att_0123456789abcdef', alt: 'Chart' } }],
			},
			{
				type: 'paragraph',
				content: [
					{ type: 'pageLink', attrs: { pageId: target.id } },
					text(' and '),
					{ type: 'pageLink', attrs: { pageId: 'pg_0123456789abcdef' } },
				],
			},
			{ type: 'toc' },
		]);

		const body = pageToMarkdown(page, () => null);
		expect(body).toContain('A plain paragraph.');
		expect(body).toContain('# Top one');
		expect(body).toContain('## Second');
		expect(body).toContain('### Third');
		expect(body).toContain('- one\n    - nested\n- two');
		expect(body).toContain('1. first\n2. second');
		expect(body).toContain('- [ ] todo\n- [x] done');
		expect(body).toContain('> quoted text');
		expect(body).toContain('**B** *I* ~~S~~ `C` U'); // underline -> plain text
		expect(body).toContain('line one  \nline two');
		expect(body).toContain('```js\nconst x = 1;\n```');
		expect(body).toContain('---');
		expect(body).toContain('| A | B |\n| --- | --- |\n| 1 | 2 |');
		// the four keywords of card 27's tone map, same direction here (D-V4-49)
		expect(body).toContain('> [!note]\n> grey body');
		expect(body).toContain('> [!tip]\n> blue body');
		expect(body).toContain('> [!warning]\n> yellow body');
		expect(body).toContain('> [!danger]\n> red body');
		expect(body).toContain('<details>\n<summary>More</summary>\n\nHidden line\n</details>');
		expect(body).toContain('![Chart](/api/attachments/att_0123456789abcdef)');
		expect(body).toContain('[[Wiki Target]] and Unavailable page');
		expect(body).not.toContain('pg_0123456789abcdef');
		// no title line: the file name carries it (D-V4-44)
		expect(body).not.toContain(`# Blind28 unit page`);
		expect(body.startsWith('#')).toBe(false);

		// a toggle's open state is not represented: open and closed export the same
		const same = (open: boolean) => {
			const fake = {
				id: 'pg_fake',
				title: 'T',
				links: {},
				doc: doc([
					{ type: 'toggle', attrs: { open }, content: [para(text('More')), para(text('Hidden line'))] },
				]),
			} as unknown as PageDTO;
			return pageToMarkdown(fake, () => null);
		};
		expect(same(true)).toBe(same(false));
	});

	it('C3 unknown nodes: an unknown block becomes its plain text, never raw JSON', () => {
		const fake = {
			id: 'pg_fake',
			title: 'Fake',
			links: {},
			doc: doc([
				{ type: 'futureBlock', content: [text('future words')] },
				{ type: 'emptyFuture', attrs: { some: 'json' } },
			]),
		} as unknown as PageDTO;
		const body = pageToMarkdown(fake, () => null);
		expect(body).toBe('future words');
		expect(body).not.toContain('{');
		expect(body).not.toContain('futureBlock');
	});

	it('C4 database snapshot: a heading, every property in position order title first, the first view by position (its filters + sort), asText cells', () => {
		const host = pages.create(me, { parentId: null, title: 'Blind28 db host' });
		const made = dbs.create(me, { pageId: host.id, title: 'Blind28 Db' });
		const dbId = made.id;
		const titleProp = dbs.get(me, dbId).props.find((p) => p.type === 'title')!.id;
		const status = dbs.addProp(me, dbId, {
			name: 'Status',
			type: 'select',
			config: {
				options: [
					{ id: 'todo', label: 'To do', color: 'work' },
					{ id: 'done', label: 'Done', color: 'hobby' },
				],
			},
		});
		const flag = dbs.addProp(me, dbId, { name: 'Done?', type: 'checkbox', config: {} });
		for (const [title, state, yes] of [
			['Alpha', 'todo', false],
			['Beta', 'done', true],
			['Gamma', 'done', true],
		] as const)
			dbs.addRecord(me, dbId, { [titleProp]: title, [status.id]: state, [flag.id]: yes });

		// the first view by position filters to Done and sorts by title; a later view must be ignored
		const views = dbs.get(me, dbId).views;
		dbs.patchView(me, views[0]!.id, {
			config: {
				filters: [{ prop: status.id, op: 'is', value: 'done' }],
				sort: { prop: titleProp, dir: 'asc' },
			},
		});
		dbs.addView(me, dbId, 'Other', 'table');

		pages.update(me, host.id, { doc: doc([{ type: 'database', attrs: { databaseId: dbId } }]) });
		const body = exportPage(me, host.id, me).body;

		expect(body).toContain('## Blind28 Db');
		expect(body).toContain('| Name | Status | Done? |');
		expect(body).toContain('| Beta | Done | Yes |');
		expect(body).toContain('| Gamma | Done | Yes |');
		expect(body).not.toContain('| Alpha |'); // filtered out by the first view
		expect(body.indexOf('| Beta |')).toBeLessThan(body.indexOf('| Gamma |')); // that view's sort
		expect(body).not.toContain('Showing'); // 2 of 2

		// asText: a multi-select joins its labels, a checkbox says Yes / No
		const host2 = pages.create(me, { parentId: null, title: 'Blind28 tags host' });
		const made2 = dbs.create(me, { pageId: host2.id, title: 'Blind28 Tags' });
		const title2 = dbs.get(me, made2.id).props.find((p) => p.type === 'title')!.id;
		const tags = dbs.addProp(me, made2.id, {
			name: 'Tags',
			type: 'multi_select',
			config: {
				options: [
					{ id: 'r', label: 'Red', color: 'work' },
					{ id: 'b', label: 'Blue', color: 'hobby' },
				],
			},
		});
		const flag2 = dbs.addProp(me, made2.id, { name: 'Flag', type: 'checkbox', config: {} });
		dbs.addRecord(me, made2.id, { [title2]: 'One', [tags.id]: ['r', 'b'], [flag2.id]: false });
		dbs.addRecord(me, made2.id, { [title2]: 'Two', [flag2.id]: true });
		pages.update(me, host2.id, { doc: doc([{ type: 'database', attrs: { databaseId: made2.id } }]) });
		const body2 = exportPage(me, host2.id, me).body;
		expect(body2).toContain('| Name | Tags | Flag |');
		expect(body2).toContain('| One | Red, Blue | No |');
		expect(body2).toContain('| Two |  | Yes |');
	});

	it('C4 database snapshot: the 500-record cap ends the table with Showing N of M', () => {
		const host = pages.create(me, { parentId: null, title: 'Blind28 cap host' });
		const dbId = dbs.create(me, { pageId: host.id, title: 'Blind28 Cap' }).id;
		const titleProp = dbs.get(me, dbId).props.find((p) => p.type === 'title')!.id;
		for (let i = 1; i <= 501; i++) dbs.addRecord(me, dbId, { [titleProp]: `R${String(i).padStart(4, '0')}` });
		pages.update(me, host.id, { doc: doc([{ type: 'database', attrs: { databaseId: dbId } }]) });

		const body = exportPage(me, host.id, me).body;
		expect(body).toContain('Showing 500 of 501');
		expect(body).not.toContain('Showing 501 of 501');
		const rows = body.split('\n').filter((l) => /^\| R\d{4} \|$/.test(l));
		expect(rows).toHaveLength(500);
	});

	it('C5 subtree: one file; the source body comes before the first #, then every accessible descendant as its own # section in parent-before-child (depth-first) order', () => {
		const root = pageWith('Root Page', [para(text('root body'))]);
		const one_ = pageWith('Child One', [para(text('child one body'))], root.id);
		const grand = pageWith('Grand Child', [], one_.id);
		const two = pageWith('Child Two', [para(text('child two body'))], root.id);

		const file = exportSubtree(me, root.id, me);
		expect(file.name).toBe('Root Page.md');
		// the file name carries the source title: its body comes before the first #, with no # source section
		expect(file.body.startsWith('root body')).toBe(true);
		expect(file.body).not.toContain('# Root Page');
		const firstHash = file.body.indexOf('#');
		expect(firstHash).toBeGreaterThan(file.body.indexOf('root body'));
		const at = (t: string) => file.body.indexOf(`# ${t}`);
		expect(at('Child One')).toBe(firstHash); // the first # opens the first child's section
		expect(at('Grand Child')).toBeGreaterThan(at('Child One'));
		expect(at('Child Two')).toBeGreaterThan(at('Grand Child'));
		// each child section carries its own body; an empty child is just its heading
		expect(file.body).toContain('# Child One\n\nchild one body');
		expect(file.body).toContain('# Grand Child\n\n# Child Two');
		expect(file.body).toContain('# Child Two\n\nchild two body');
		expect(grand.archived).toBe(false);
		expect(two.parentId).toBe(root.id);
	});

	it('C5 export → import (a body without H1 headings): the file imports back as the file-name root with every # section under it', () => {
		// card 27 turns every # into a page, so this round trip holds only while the source body has no H1;
		// the H1 case is the next test.
		const root = pageWith('Root Page', [para(text('root body'))]);
		const one_ = pageWith('Child One', [para(text('child one body'))], root.id);
		pageWith('Grand Child', [], one_.id);
		pageWith('Child Two', [para(text('child two body'))], root.id);
		const file = exportSubtree(me, root.id, me);

		const r = importMarkdown(me, file.name, file.body, null);
		expect(r.count).toBe(4);
		const [rootId, ...kidIds] = r.pageIds;
		const importedRoot = pages.get(me, rootId!);
		expect(importedRoot.title).toBe('Root Page'); // the file name, not a # line
		expect(importedRoot.parentId).toBe(null);
		expect(paragraphs(importedRoot)).toEqual(['root body']);

		const kids = kidIds.map((id) => pages.get(me, id));
		expect(kids.map((p) => p.title)).toEqual(['Child One', 'Grand Child', 'Child Two']);
		expect(kids.every((p) => p.parentId === importedRoot.id)).toBe(true);
		expect(paragraphs(kids[0]!)).toEqual(['child one body']);
		expect(paragraphs(kids[1]!)).toEqual([]);
		expect(paragraphs(kids[2]!)).toEqual(['child two body']);
	});

	it('C5 an H1 in the source body stays a heading; only the marked child titles start a page', () => {
		const root = pageWith('Root Page', [
			para(text('intro text')),
			{ type: 'heading', attrs: { level: 1 }, content: [text('Source Heading')] },
			para(text('after heading')),
		]);
		pageWith('Child One', [para(text('child one body'))], root.id);
		const file = exportSubtree(me, root.id, me);

		expect(file.body).toBe(
			`<!--md:h1-->\n\nintro text\n\n# Source Heading\n\nafter heading\n\n# Child One <!--md:page-->\n\nchild one body\n`,
		);

		const r = importMarkdown(me, file.name, file.body, null);
		expect(r.count).toBe(2);
		const [rootId, kidId] = r.pageIds;
		expect(pages.get(me, rootId!).doc.content).toEqual(pages.get(me, root.id).doc.content);
		expect(pages.get(me, kidId!).title).toBe('Child One');
	});

	it('C5/C6 subtree access: a viewer only gets the pages they can open — an inaccessible descendant is left out', () => {
		const root = pageWith('Shared Root', [para(text('root body'))]);
		const kid = pageWith('Shared Kid', [para(text('kid body'))], root.id);
		const grand = pageWith('Hidden Grand', [para(text('grand body'))], kid.id);
		const other = pageWith('Hidden Sibling', [para(text('sibling body'))], root.id);
		shares.put('page', me, root.id, { username: 'partner', permission: 'view' });

		// only the source is open: its body is the whole file, with no # section at all
		let body = exportSubtree(me, root.id, partner).body;
		expect(body).toContain('root body');
		expect(body).not.toContain('#');
		expect(body).not.toContain('# Shared Root');
		expect(body).not.toContain('Shared Kid');
		expect(body).not.toContain('Hidden Grand');
		expect(body).not.toContain('Hidden Sibling');

		// independently shared child: a # section after the source body; its own unshared child still out
		shares.put('page', me, kid.id, { username: 'partner', permission: 'view' });
		body = exportSubtree(me, root.id, partner).body;
		expect(body.indexOf('root body')).toBeLessThan(body.indexOf('#'));
		expect(body).toContain('# Shared Kid\n\nkid body');
		expect(body).not.toContain('Hidden Grand');
		expect(body).not.toContain('Hidden Sibling');
		expect(grand.parentId).toBe(kid.id);
		expect(other.parentId).toBe(root.id);
	});

	it('C6 access: the route runs as the signed-in user (404 without access) and exports never touch last_opened_at', async () => {
		const shared = pageWith('Owned By Jeremy', [para(text('visible body'))]);
		const hidden = pageWith('Private Page', [para(text('secret body'))]);
		shares.put('page', me, shared.id, { username: 'partner', permission: 'view' });

		const before = one<{ last_opened_at: string }>(
			`SELECT last_opened_at FROM pages WHERE id = ?`,
			shared.id,
		).last_opened_at;
		const hiddenBefore = one<{ last_opened_at: string }>(
			`SELECT last_opened_at FROM pages WHERE id = ?`,
			hidden.id,
		).last_opened_at;

		const ok = await routeGet(shared.id, partner);
		expect(ok.status).toBe(200);
		expect((await ok.text()).length).toBeGreaterThan(0);

		const denied = await routeGet(hidden.id, partner);
		expect(denied.status).toBe(404);
		const err = (await denied.json()) as { error?: { code?: string } };
		expect(err.error?.code).toBe('not_found');

		expect(
			one<{ last_opened_at: string }>(`SELECT last_opened_at FROM pages WHERE id = ?`, shared.id)
				.last_opened_at,
		).toBe(before);
		expect(
			one<{ last_opened_at: string }>(`SELECT last_opened_at FROM pages WHERE id = ?`, hidden.id)
				.last_opened_at,
		).toBe(hiddenBefore);
	});

	it('C6 linked titles: a page link the viewer can open is [[Title]]; one they cannot is Unavailable page with the hidden title absent', async () => {
		const visibleTarget = pages.create(me, { parentId: null, title: 'Visible Target' });
		const hiddenTarget = pages.create(me, { parentId: null, title: 'Hidden Target' });
		const source = pageWith('Link Source', [
			para(text('See '), { type: 'pageLink', attrs: { pageId: visibleTarget.id } }, text(' and '), {
				type: 'pageLink',
				attrs: { pageId: hiddenTarget.id },
			}),
		]);
		shares.put('page', me, source.id, { username: 'partner', permission: 'view' });
		shares.put('page', me, visibleTarget.id, { username: 'partner', permission: 'view' });

		const res = await routeGet(source.id, partner);
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain('[[Visible Target]]');
		expect(body).toContain('Unavailable page');
		expect(body).not.toContain('Hidden Target');
		// the owner sees both titles
		const mine = exportPage(me, source.id, me).body;
		expect(mine).toContain('[[Visible Target]] and [[Hidden Target]]');
	});

	it('C7 nothing is written: no undo entry, no revision, no re-index, no last_opened_at, no extra block row', () => {
		const root = pageWith('Write Free', [para(text('body'))]);
		pageWith('Write Free Kid', [para(text('kid'))], root.id);
		shares.put('page', me, root.id, { username: 'partner', permission: 'view' });
		const before = {
			undo: count('undo_actions'),
			search: count('content_search'),
			blocks: count('page_blocks'),
			revision: one<{ revision: number }>(`SELECT revision FROM pages WHERE id = ?`, root.id).revision,
			opened: one<{ last_opened_at: string }>(`SELECT last_opened_at FROM pages WHERE id = ?`, root.id)
				.last_opened_at,
			updated: one<{ updated_at: string }>(`SELECT updated_at FROM pages WHERE id = ?`, root.id).updated_at,
		};

		exportPage(me, root.id, me);
		exportSubtree(me, root.id, me);
		exportPage(me, root.id, partner);

		expect({
			undo: count('undo_actions'),
			search: count('content_search'),
			blocks: count('page_blocks'),
			revision: one<{ revision: number }>(`SELECT revision FROM pages WHERE id = ?`, root.id).revision,
			opened: one<{ last_opened_at: string }>(`SELECT last_opened_at FROM pages WHERE id = ?`, root.id)
				.last_opened_at,
			updated: one<{ updated_at: string }>(`SELECT updated_at FROM pages WHERE id = ?`, root.id).updated_at,
		}).toEqual(before);
	});
});
