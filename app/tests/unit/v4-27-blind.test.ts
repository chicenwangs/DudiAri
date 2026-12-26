// Blind tests for card 27 (Markdown import), from its Done-when lines only. In-memory DB, the real import route
// for the server side, the parser directly where C3/C4 describe the tree and the block mapping. No builder test
// was opened.
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { handle } from '../../src/lib/server/db';
import { ApiFail } from '../../src/lib/server/http';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import {
	MAX_BYTES,
	importMarkdown,
	parseMarkdown,
	previewMarkdown,
	rootTitle,
} from '../../src/lib/server/markdown-import';
import { POST as importPost, DELETE as importDelete } from '../../src/routes/api/pages/import/+server';
import { POST as restorePost } from '../../src/routes/api/pages/trash/[batch]/restore/+server';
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

beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'jeremy',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

const user = (id: string) =>
	({ id, username: id, displayName: id, role: 'member' }) as unknown as App.SafeUser;
const nodes = (p: PageDTO): N[] => p.doc.content as N[];
const walk = (list: N[], type: string): N[] =>
	list.flatMap((n) => [...(n.type === type ? [n] : []), ...walk(n.content ?? [], type)]);
const plain = (list: N[]): string =>
	walk(list, 'text')
		.map((n) => n.text ?? '')
		.join('');
const paras = (list: N[]) => walk(list, 'paragraph').map((p) => plain(p.content ?? []));
const one = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.get(...a) as T;
const count = (table: string) => one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).n;
const marksOf = (list: N[], text: string) =>
	walk(list, 'text')
		.find((n) => n.text === text)
		?.marks?.map((m) => ({ ...m }));
const linkHref = (list: N[], text: string) =>
	marksOf(list, text)?.find((m) => m.type === 'link')?.attrs?.href as string | undefined;

function event(method: string, body?: unknown, params: Record<string, string> = {}): RequestEvent {
	const url = 'http://localhost/api/pages/import';
	return {
		locals: { user: user(me) },
		params,
		url: new URL(url),
		request: new Request(url, {
			method,
			headers: body === undefined ? undefined : { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
}

function fileForm(name: string, source: string, mode = 'preview', parentId?: string): RequestEvent {
	const fd = new FormData();
	fd.set('file', new File([source], name, { type: 'text/markdown' }));
	fd.set('mode', mode);
	if (parentId) fd.set('parentId', parentId);
	const url = 'http://localhost/api/pages/import';
	return {
		locals: { user: user(me) },
		params: {},
		url: new URL(url),
		request: new Request(url, { method: 'POST', body: fd }),
	} as unknown as RequestEvent;
}

async function posted(form: RequestEvent) {
	const res = await importPost(form);
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** the thrown ApiFail of a call, or undefined (so a test can report why it should have failed) */
function failure(fn: () => unknown): ApiFail | undefined {
	try {
		fn();
		return undefined;
	} catch (e) {
		return e instanceof ApiFail ? e : (e as ApiFail);
	}
}

describe('card 27 Markdown import, blind', () => {
	it('C3 root title: the file name without .md, trimmed, at most 300 characters, Imported page when empty', () => {
		expect(rootTitle('My import.md')).toBe('My import');
		expect(rootTitle('  spaced.md')).toBe('spaced');
		expect(rootTitle('spaced .md')).toBe('spaced');
		expect(rootTitle('UPPER.MD')).toBe('UPPER');
		expect(rootTitle(`${'x'.repeat(350)}.md`)).toHaveLength(300);
		expect(rootTitle('.md')).toBe('Imported page');
		expect(rootTitle('   ')).toBe('Imported page');
	});

	it('C3 tree: one root always, every # is a sibling child, ## and ### stay headings inside it, text before the first # is the root body', () => {
		const source = [
			'Intro paragraph.',
			'',
			'# First',
			'',
			'## Plan',
			'',
			'### Steps',
			'',
			'Body of first.',
			'',
			'# Second',
			'',
			'- a',
			'',
			'# Third',
		].join('\n');
		const parsed = parseMarkdown('Blind outline.md', source);
		expect(parsed.empty).toBe(false);
		expect(parsed.count).toBe(4);
		expect(parsed.pages.map((p) => [p.title, p.depth])).toEqual([
			['Blind outline', 0],
			['First', 1],
			['Second', 1],
			['Third', 1],
		]);
		// the tree never nests deeper than one level
		expect(parsed.pages.every((p) => p.depth === 0 || p.depth === 1)).toBe(true);

		const root = parsed.pages[0].doc.content as N[];
		expect(paras(root)).toEqual(['Intro paragraph.']);
		expect(plain(root)).not.toContain('Body of first.');

		const first = parsed.pages[1]!.doc.content as N[];
		const headings = walk(first, 'heading').map((h) => [h.attrs?.level, plain(h.content ?? [])]);
		expect(headings).toEqual([
			[2, 'Plan'],
			[3, 'Steps'],
		]);
		expect(paras(first)).toContain('Body of first.');

		const second = parsed.pages[2]!.doc.content as N[];
		expect(walk(second, 'bulletList')).toHaveLength(1);
	});

	it('C3 no #: the file becomes that single root page with the whole file as its body', () => {
		const parsed = parseMarkdown('Note.md', ['Whole file line.', '', '- a', '- b'].join('\n'));
		expect(parsed.count).toBe(1);
		expect(parsed.pages).toHaveLength(1);
		expect(parsed.pages[0].title).toBe('Note');
		expect(parsed.pages[0].depth).toBe(0);
		expect(paras(parsed.pages[0].doc.content as N[])[0]).toBe('Whole file line.');
		expect(plain(parsed.pages[0].doc.content as N[])).toContain('a');
		expect(walk(parsed.pages[0].doc.content as N[], 'bulletList')).toHaveLength(1);
	});

	it('C4 inline mapping: paragraphs, headings, nested lists, to-do state, quotes, all callout tones, a details toggle, a fenced language, a rule, a pipe table, and links/images kept as links', () => {
		const existing = pages.create(me, { parentId: null, title: 'Wiki One' });
		const source = [
			'# Blocks',
			'',
			'A plain paragraph.',
			'',
			'## Second level',
			'',
			'### Third level',
			'',
			'- one',
			'  - nested',
			'- two',
			'',
			'1. first',
			'2. second',
			'',
			'- [ ] todo',
			'- [x] done',
			'',
			'> quoted text',
			'',
			'> [!note]',
			'> grey body',
			'',
			'> [!tip] Tip title',
			'> blue body',
			'',
			'> [!info]',
			'> info body',
			'',
			'> [!warning]',
			'> yellow body',
			'',
			'> [!caution]',
			'> caution body',
			'',
			'> [!danger]',
			'> red body',
			'',
			'<details>',
			'<summary>More</summary>',
			'',
			'Hidden line',
			'',
			'</details>',
			'',
			'```js',
			'const x = 1;',
			'```',
			'',
			'---',
			'',
			'| A | B |',
			'| --- | --- |',
			'| 1 | 2 |',
			'',
			'[site](https://example.test/page) and ![alt](https://example.test/i.png)',
			'',
			'[[Wiki One]]',
		].join('\n');
		const r = importMarkdown(me, 'Blocks.md', source, null);
		const child = nodes(pages.get(me, r.pageIds[1]!));

		expect(paras(child)).toContain('A plain paragraph.');
		expect(walk(child, 'heading').map((h) => h.attrs?.level)).toEqual([2, 3]);

		const bullets = walk(child, 'bulletList');
		expect(bullets).toHaveLength(2);
		expect(walk(bullets[0]!.content ?? [], 'bulletList')).toHaveLength(1); // the nested one
		expect(walk(child, 'orderedList')).toHaveLength(1);
		expect(walk(child, 'listItem')).toHaveLength(5);

		const tasks = walk(child, 'taskItem');
		expect(tasks.map((t) => t.attrs?.checked)).toEqual([false, true]);

		expect(plain(walk(child, 'blockquote'))).toContain('quoted text');

		// D-V4-49: note -> Grey, tip/info -> Blue, warning/caution -> Yellow, danger -> Red
		expect(walk(child, 'callout').map((c) => c.attrs?.tone)).toEqual([
			'grey',
			'blue',
			'blue',
			'yellow',
			'yellow',
			'red',
		]);
		expect(plain(walk(child, 'callout'))).toContain('grey body');
		expect(plain(walk(child, 'callout'))).toContain('Tip title');

		const toggles = walk(child, 'toggle');
		expect(toggles).toHaveLength(1);
		expect(toggles[0]!.attrs?.open).toBe(false);
		expect(paras(toggles[0]!.content ?? [])[0]).toBe('More');
		expect(plain(toggles[0]!.content ?? [])).toContain('Hidden line');

		const code = walk(child, 'codeBlock');
		expect(code).toHaveLength(1);
		expect(code[0]!.attrs?.language).toBe('js');
		expect(plain(code[0]!.content ?? [])).toBe('const x = 1;');

		expect(walk(child, 'horizontalRule')).toHaveLength(1);

		const table = walk(child, 'table');
		expect(table).toHaveLength(1);
		expect(walk(table[0]!.content ?? [], 'tableRow')).toHaveLength(2);
		expect(walk(table[0]!.content ?? [], 'tableHeader')).toHaveLength(2);
		expect(walk(table[0]!.content ?? [], 'tableCell')).toHaveLength(2);
		expect(walk(child, 'tableCell').map((c) => plain(c.content ?? []))).toEqual(['1', '2']);

		// links and images from the file stay links; the importer never makes an image node
		expect(linkHref(child, 'site')).toBe('https://example.test/page');
		expect(linkHref(child, 'alt')).toBe('https://example.test/i.png');
		expect(walk(child, 'image')).toHaveLength(0);

		// a resolvable [[Title]] is the page link node
		expect(walk(child, 'pageLink').map((n) => n.attrs?.pageId)).toEqual([existing.id]);
	});

	it('C5 link resolution: an existing page wins a duplicate title, else the first page this import created with it; exact and trimmed', () => {
		const existing = pages.create(me, { parentId: null, title: 'Dup page' });
		const source = [
			'# Dup page',
			'',
			'[[Dup page]] and [[ Dup page ]] and [[dup page]]',
			'',
			'# Twice',
			'',
			'[[Twice]]',
			'',
			'# Twice',
			'',
			'[[Twice]] and [[Missing]]',
		].join('\n');
		const r = importMarkdown(me, 'Links.md', source, null);
		expect(r.pageIds).toHaveLength(4);
		const firstDup = pages.get(me, r.pageIds[1]!);
		const secondTwice = pages.get(me, r.pageIds[2]!);
		const thirdTwice = pages.get(me, r.pageIds[3]!);

		const links = (p: PageDTO) => walk(nodes(p), 'pageLink').map((n) => n.attrs?.pageId);
		// existing first even though this import also made a page with that title; trimmed
		expect(links(firstDup)).toEqual([existing.id, existing.id]);
		expect(plain(nodes(firstDup))).toContain('[[dup page]]'); // case-sensitive: stays text
		// the first page this import created with the title
		expect(links(secondTwice)).toEqual([r.pageIds[2]!]);
		expect(links(thirdTwice)).toEqual([r.pageIds[2]!]);
		// unresolved stays the literal text
		expect(plain(nodes(thirdTwice))).toContain('[[Missing]]');

		// page_links / backlinks pick the resolved links up unchanged
		expect(count('page_links')).toBeGreaterThan(0);
		expect(pages.backlinks(me, existing.id).map((b) => b.id)).toContain(r.pageIds[1]!);
		expect(pages.get(me, existing.id).links === undefined).toBe(false);
	});

	it('C6 schema safety: an unsafe href and raw HTML import as plain text, no image node, and every produced document passes pages.check', async () => {
		const source = [
			'# Safe',
			'',
			'[bad](javascript:alert(1)) and [rel](/etc/passwd) and [mail](mailto:a@b.test)',
			'',
			'<div>Raw <b>html</b> text</div>',
			'',
			'inline <span>html</span> line',
			'',
			'![alt](https://example.test/i.png)',
		].join('\n');
		const r = await posted(fileForm('Safe.md', source, 'import'));

		expect(r.status).toBe(200);
		expect(r.json.count).toBe(2);
		const child = pages.get(me, (r.json.pageIds as string[])[1]!);
		expect(() => pages.checkDoc(child.doc)).not.toThrow();
		// a bad link never fails the whole import: the label stays as text
		expect(linkHref(nodes(child), 'bad')).toBeUndefined();
		expect(linkHref(nodes(child), 'rel')).toBeUndefined();
		expect(linkHref(nodes(child), 'mail')).toBe('mailto:a@b.test');
		// raw HTML is dropped as markup, its text kept; there is no HTML node in the schema
		expect(paras(nodes(child))).toContain('Raw html text');
		expect(paras(nodes(child))).toContain('inline html line');
		expect(walk(nodes(child), 'html')).toHaveLength(0);
		expect(walk(nodes(child), 'image')).toHaveLength(0);
	});

	it('C7 one transaction: a failure after the root page was written leaves no page, block, link or search row behind', () => {
		const before = {
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		};
		handle().sqlite.exec(
			`CREATE TRIGGER blind27_boom BEFORE INSERT ON pages WHEN NEW.title = 'Boom' BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
		);
		const source = ['Intro', '', '# One', '', 'ok', '', '# Boom', '', 'no'].join('\n');
		const fail = failure(() => importMarkdown(me, 'Txn.md', source, null));
		expect(fail?.message, 'the failing import should throw').toBeTruthy();
		expect(one<{ n: number }>(`SELECT count(*) AS n FROM pages WHERE title IN ('Txn','One','Boom')`).n).toBe(
			0,
		);
		expect({
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		}).toEqual(before);

		// the same file imports once the failure is gone (the tree itself was fine)
		handle().sqlite.exec('DROP TRIGGER blind27_boom');
		const ok = importMarkdown(me, 'Txn.md', source, null);
		expect(ok.count).toBe(3);
	});

	it('C7 1 MB cap: a page whose document exceeds MAX_DOC_BYTES is refused in the preview with plain words and nothing is written', () => {
		const big = 'a'.repeat(1_000_010);
		const fail = failure(() => previewMarkdown(me, 'Big.md', big));
		expect(fail, 'the preview should refuse the too-big page').toBeInstanceOf(ApiFail);
		expect(fail?.code).toBe('too_large');
		expect(fail?.message).toMatch(/too big to import/i);
		expect(fail?.message).toMatch(/1 MB/);

		const before = count('pages');
		expect(failure(() => importMarkdown(me, 'Big.md', big, null))).toBeInstanceOf(ApiFail);
		expect(count('pages')).toBe(before);
	});

	it('C7 1 MB cap: a page that only overflows once its [[links]] become pageLink nodes is refused in the preview, not after Import', () => {
		// the source is well under the 1 MB file cap; its stored doc (pageLink nodes) is over MAX_DOC_BYTES
		pages.create(me, { parentId: null, title: 'A' });
		const source = '[[A]]'.repeat(20_000);
		const parsed = parseMarkdown('Many links.md', source);
		expect(JSON.stringify(parsed.pages[0].doc).length).toBeLessThan(MAX_BYTES);

		const fail = failure(() => previewMarkdown(me, 'Many links.md', source));
		expect(fail, 'the preview must refuse a page whose stored document would exceed the cap').toBeInstanceOf(
			ApiFail,
		);
		expect(fail?.code).toBe('too_large');
	});

	it('C7 nothing half-imported: when the stored document overflows during the write, the whole tree is rolled back', () => {
		pages.create(me, { parentId: null, title: 'A' });
		const before = {
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		};
		const source = '[[A]]'.repeat(20_000);
		expect(failure(() => importMarkdown(me, 'Many links.md', source, null))).toBeInstanceOf(ApiFail);
		expect({
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		}).toEqual(before);
	});

	it('C9 Undo: every created page goes to Trash in one batch, restores, and the Put under page is not rewritten', async () => {
		const host = pages.create(me, { parentId: null, title: 'Host' });
		const hostDoc = {
			type: 'doc' as const,
			content: [{ type: 'paragraph', content: [{ type: 'text', text: 'host body' }] }],
		};
		pages.update(me, host.id, { doc: hostDoc });
		const revision = pages.get(me, host.id).revision;

		const r = importMarkdown(me, 'Undo.md', ['# A', '', 'a', '', '# B', '', 'b'].join('\n'), host.id);
		expect(r.pageIds).toHaveLength(3);

		const undoTargets = (await importDelete(event('DELETE', { ids: r.pageIds })).then((res) =>
			res.json(),
		)) as unknown as { batch: string; count: number };
		expect(undoTargets.count).toBe(3);

		const trashed = pages.trashed(me);
		expect(trashed).toHaveLength(1);
		expect(trashed[0]!.count).toBe(3);
		expect(trashed[0]!.batch).toBe(undoTargets.batch);

		const restored = (await restorePost(event('POST', undefined, { batch: undoTargets.batch })).then((res) =>
			res.json(),
		)) as unknown as { restored: number };
		expect(restored.restored).toBe(3);
		for (const id of r.pageIds) expect(pages.get(me, id).title).toBeTruthy();

		// nothing else altered: the Put under page keeps its body, blocks and revision
		const after = pages.get(me, host.id);
		expect(after.revision).toBe(revision);
		expect(after.doc).toEqual(hostDoc);
	});

	it('C12 zero content: a whitespace-only file is refused with No pages found and nothing is written', async () => {
		expect(previewMarkdown(me, 'Empty.md', '  \n\n\t \n')).toEqual({
			count: 0,
			empty: true,
			pages: [],
			links: { connect: 0, text: 0 },
			rootExists: false,
		});

		const r = await posted(fileForm('Empty.md', '  \n\n\t ', 'import'));
		expect(r.status).toBe(400);
		expect((r.json.error as { code?: string; message?: string }).code).toBe('empty');
		expect((r.json.error as { message?: string }).message).toBe('No pages found — nothing to import');
		expect(count('pages')).toBe(0);

		// "nothing the parser can turn into a page" counts too
		const comment = await posted(fileForm('Empty.md', '<!-- just a comment -->', 'import'));
		expect(comment.status).toBe(400);
		expect(count('pages')).toBe(0);
	});

	it('rejects non-string FormData parentId/mode and unknown mode values with 400', async () => {
		const mkReq = (mutate: (fd: FormData) => void) => {
			const fd = new FormData();
			fd.set('file', new File(['# Hello\n\nBody'], 'Hello.md', { type: 'text/markdown' }));
			mutate(fd);
			const url = 'http://localhost/api/pages/import';
			return {
				locals: { user: user(me) },
				params: {},
				url: new URL(url),
				request: new Request(url, { method: 'POST', body: fd }),
			} as unknown as RequestEvent;
		};

		const badParent = await posted(
			mkReq((fd) => fd.set('parentId', new File(['x'], 'p.txt', { type: 'text/plain' }))),
		);
		expect(badParent.status).toBe(400);

		const badModeFile = await posted(
			mkReq((fd) => fd.set('mode', new File(['import'], 'm.txt', { type: 'text/plain' }))),
		);
		expect(badModeFile.status).toBe(400);

		const badModeStr = await posted(mkReq((fd) => fd.set('mode', 'bogus')));
		expect(badModeStr.status).toBe(400);

		const defaultPreview = await posted(mkReq(() => {}));
		expect(defaultPreview.status).toBe(200);
		expect(defaultPreview.json.preview).toBeDefined();
	});
});
