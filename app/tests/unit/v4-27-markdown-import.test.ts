// Card 27 (D-V4-43, D-V4-49, O-1 item 7, DESIGN §2.11): the Markdown importer — one root + one child per `#`,
// the block/link mapping, preview counts, exact-title `[[links]]`, the 1 MB / zero-content refusals, and the
// one-transaction import with a one-batch Undo.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as md from '../../src/lib/server/markdown-import';

type N = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
	content?: N[];
};
const content = (doc: { content: unknown[] }) => doc.content as N[];
const ofType = (doc: { content: unknown[] }, type: string) => content(doc).filter((n) => n.type === type);
const page = (title: string) => pages.create(me, { parentId: null, title });

let me: string;
let other: string;
beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
const count = (table: string) =>
	(handle().sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('card 27 · Markdown import', () => {
	it('C3 one root + one child page per #; ## stays a heading; text before the first # is the root body', () => {
		const src = `Intro before.\n\n# Week 1 - Basics\n## Heading two\nBody of week one.\n\n# Week 2\nBody two.\n`;
		const parsed = md.parseMarkdown('Study plan.md', src);
		expect(parsed.count).toBe(3); // root + two # pages, not the heading count
		expect(parsed.pages.map((p) => [p.title, p.depth])).toEqual([
			['Study plan', 0],
			['Week 1 - Basics', 1],
			['Week 2', 1],
		]);
		expect(content(parsed.pages[0]!.doc).map((n) => n.type)).toEqual(['paragraph']);
		expect(content(parsed.pages[0]!.doc)[0]?.content?.[0]?.text).toBe('Intro before.');
		const week1 = parsed.pages[1]!.doc;
		expect(ofType(week1, 'heading')).toEqual([
			{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading two' }] },
		]);
		expect(content(week1)[1]?.content?.[0]?.text).toBe('Body of week one.');
	});

	it('C3 a file with no # is one root page with the whole file; the root title comes from the file name', () => {
		const parsed = md.parseMarkdown('notes.md', 'Just a paragraph.\n\n- a\n- b\n');
		expect(parsed.count).toBe(1);
		expect(parsed.pages[0]!.title).toBe('notes');
		expect(content(parsed.pages[0]!.doc).map((n) => n.type)).toEqual(['paragraph', 'bulletList']);
		// name rules: .md removed, trimmed, 300 characters, Imported page when empty
		expect(md.rootTitle('Deep Work.md')).toBe('Deep Work');
		expect(md.rootTitle('.md')).toBe('Imported page');
		expect(md.rootTitle('x'.repeat(400) + '.md')).toHaveLength(300);
	});

	it('C4 inline mapping: lists, nesting, task state, quotes, callouts (D-V4-49), details, code, hr, tables', () => {
		const src = [
			'# One',
			'- one',
			'- two',
			'  - nested',
			'- [ ] todo open',
			'- [x] todo done',
			'',
			'1. first',
			'2. second',
			'',
			'> plain quote',
			'',
			'> [!note] Note title',
			'> grey body',
			'',
			'> [!tip]',
			'> blue body',
			'',
			'> [!info]',
			'> also blue',
			'',
			'> [!warning]',
			'> yellow',
			'',
			'> [!caution]',
			'> yellow too',
			'',
			'> [!danger]',
			'> red',
			'',
			'<details>',
			'<summary>More **info**</summary>',
			'',
			'hidden text',
			'</details>',
			'',
			'```ts',
			'const x = 1;',
			'```',
			'',
			'---',
			'',
			'| a | b |',
			'| - | - |',
			'| 1 | 2 |',
		].join('\n');
		const doc = md.parseMarkdown('inline.md', src).pages[1]!.doc;
		const types = content(doc).map((n) => n.type);
		expect(types).toContain('bulletList');
		expect(types).toContain('taskList');
		expect(types).toContain('orderedList');
		expect(types).toContain('blockquote');
		expect(types).toContain('toggle');
		expect(types).toContain('codeBlock');
		expect(types).toContain('horizontalRule');
		expect(types).toContain('table');
		// task state is kept
		const task = ofType(doc, 'taskList')[0]!;
		expect(task.content?.map((i) => i.attrs?.checked)).toEqual([false, true]);
		// nested list lives inside its parent item
		const bullet = ofType(doc, 'bulletList')[0]!;
		expect(bullet.content?.[1]?.content?.some((n) => n.type === 'bulletList')).toBe(true);
		// callout tones, exact D-V4-49 map; the [!marker] line is gone
		const callouts = ofType(doc, 'callout');
		expect(callouts.map((c) => c.attrs?.tone)).toEqual(['grey', 'blue', 'blue', 'yellow', 'yellow', 'red']);
		expect(callouts.every((c) => typeof c.attrs?.emoji === 'string')).toBe(true);
		expect(JSON.stringify(callouts)).not.toContain('[!note]');
		expect(JSON.stringify(callouts)).toContain('Note title');
		// <details> -> a closed toggle whose summary keeps its markdown
		const toggle = ofType(doc, 'toggle')[0]!;
		expect(toggle.attrs).toEqual({ open: false });
		expect(toggle.content?.[0]?.content?.map((n) => n.type)).toEqual(['text', 'text']);
		expect(toggle.content?.[0]?.content?.[1]?.marks?.[0]?.type).toBe('bold');
		expect(JSON.stringify(toggle)).toContain('hidden text');
		// fenced code keeps its language and text
		const code = ofType(doc, 'codeBlock')[0]!;
		expect(code.attrs).toEqual({ language: 'ts' });
		expect(code.content?.[0]?.text).toBe('const x = 1;');
		// a pipe table has a header row and one body row
		const table = ofType(doc, 'table')[0]!;
		expect(table.content?.map((r) => r.content?.map((c) => c.type))).toEqual([
			['tableHeader', 'tableHeader'],
			['tableCell', 'tableCell'],
		]);
	});

	it('C4/C6 links: a safe href stays a link, an unsafe one and an image become text, raw HTML keeps its text', () => {
		const doc = md.parseMarkdown(
			'links.md',
			'Safe [site](https://example.com), bad [x](javascript:alert(1)) and ![alt](https://e.com/i.png).\n\n<div>hello <b>world</b></div>\n',
		).pages[0]!.doc;
		const para = ofType(doc, 'paragraph')[0]!;
		const text = JSON.stringify(para);
		expect(text).toContain('https://example.com');
		expect(text).not.toContain('javascript:');
		expect(text).toContain('alt');
		expect(content(doc).map((n) => n.type)).toEqual(['paragraph', 'paragraph']); // no image/html nodes
		expect(JSON.stringify(content(doc)[1])).toContain('hello world');
		expect(() => pages.checkDoc(doc)).not.toThrow();
		// an image never becomes an image node (a page image must be an uploaded attachment)
		expect(JSON.stringify(doc)).not.toContain('"type":"image"');
	});

	it('C5 [[Title]] resolves to my live page first, then to a page created by this import; the rest stay text', () => {
		const existing = page('Existing');
		const root = page('Put under');
		const src = `# Page A\nSee [[Existing]], [[Page B]], [[Missing]], [[Put under]] and [[u n t r i m m e d]].\n\n# Page B\nBack to [[Page A]].\n`;
		const preview = md.previewMarkdown(me, 'Links.md', src);
		expect(preview.count).toBe(3);
		expect(preview.links).toEqual({ connect: 4, text: 2 });
		const r = md.importMarkdown(me, 'Links.md', src, root.id);
		expect(r.count).toBe(3);
		const created = r.pageIds.map((id) => pages.get(me, id, false));
		const a = created.find((p) => p.title === 'Page A')!;
		const b = created.find((p) => p.title === 'Page B')!;
		const linkIds = (doc: { content: unknown[] }) =>
			content(doc)
				.flatMap((n) => n.content ?? [])
				.map((n) => n.type === 'pageLink' && n.attrs?.pageId)
				.filter(Boolean);
		expect(linkIds(a.doc)).toEqual([existing.id, b.id, root.id]);
		expect(linkIds(b.doc)).toEqual([a.id]);
		// unresolved titles stay literal text
		expect(JSON.stringify(a.doc)).toContain('[[Missing]]');
		expect(JSON.stringify(a.doc)).toContain('[[u n t r i m m e d]]');
	});

	it('C5 duplicate titles: an existing page wins, else the first page this import created', () => {
		const existing = page('Same');
		const src = `# Same\nfirst\n\n# Same\nsecond\n\n# Other\n[[Same]]\n`;
		const r = md.importMarkdown(me, 'Dup.md', src, null);
		const child = pages.get(me, r.pageIds[1]!, false);
		expect(child.parentId).toBe(r.rootId);
		const other = pages.get(me, r.pageIds[3]!, false);
		expect(JSON.stringify(other.doc)).toContain(existing.id);
		// with no existing page, the first page this import created with the title wins
		const src2 = `# Solo\nfirst\n\n# Solo\nsecond\n\n# Other2\n[[Solo]]\n`;
		const r2 = md.importMarkdown(me, 'Dup2.md', src2, null);
		const other2 = pages.get(me, r2.pageIds[3]!, false);
		expect(JSON.stringify(other2.doc)).toContain(r2.pageIds[1]!);
		expect(JSON.stringify(other2.doc)).not.toContain(r2.pageIds[2]!);
	});

	it('C2/C8 preview counts and Put under: my pages only, the import lands under it and leaves its body alone', () => {
		const parent = page('Uni');
		const mine = md.previewMarkdown(me, 'Study plan.md', '# Week 1\n\n# Week 2\n');
		expect(mine).toMatchObject({ count: 3, empty: false });
		expect(mine.pages.map((p) => p.depth)).toEqual([0, 1, 1]);
		const theirs = pages.create(other, { parentId: null, title: 'Theirs' });
		expect(() => md.importMarkdown(me, 'x.md', 'body', theirs.id)).toThrow(/Not found/);
		const before = pages.get(me, parent.id, false);
		const r = md.importMarkdown(me, 'Study plan.md', '# Week 1\n\n# Week 2\n', parent.id);
		expect(r.count).toBe(3);
		const rootPage = pages.get(me, r.rootId, false);
		expect(rootPage.parentId).toBe(parent.id);
		for (const id of r.pageIds.slice(1)) expect(pages.get(me, id, false).parentId).toBe(r.rootId);
		// the Put under page is untouched
		expect(pages.get(me, parent.id, false).doc).toEqual(before.doc);
		expect(pages.get(me, parent.id, false).revision).toBe(before.revision);
	});

	it('C7 one transaction: a failure at any point leaves no page behind', () => {
		const theirs = pages.create(other, { parentId: null, title: 'Theirs' });
		const before = { pages: count('pages'), blocks: count('page_blocks'), dbs: count('page_databases') };
		// a parent that is not mine is refused by pages.create before any row is written
		expect(() => md.importMarkdown(me, 'x.md', '# A\n\n# B\n', theirs.id)).toThrow(/Not found/);
		expect({ pages: count('pages'), blocks: count('page_blocks'), dbs: count('page_databases') }).toEqual(
			before,
		);
	});

	it('C7 a page over 1 MB is refused in the preview, before anything is written', () => {
		const big = 'x'.repeat(1_000_100);
		expect(() => md.previewMarkdown(me, 'big.md', big)).toThrow(/too big to import/);
		expect(() => md.importMarkdown(me, 'big.md', big, null)).toThrow(/too big to import/);
		expect(count('pages')).toBe(0);
	});

	it('C7 a page that only overflows once its [[links]] become pageLink nodes is refused in the preview', () => {
		page('A'); // so every [[A]] would resolve to a real pageLink on import
		const src = '[[A]]'.repeat(20_000);
		// the source and the marker document are under the cap; the stored pageLink document is not
		const parsed = md.parseMarkdown('Many links.md', src);
		expect(JSON.stringify(parsed.pages[0]!.doc).length).toBeLessThan(1_000_000);
		const fail = (() => {
			try {
				md.previewMarkdown(me, 'Many links.md', src);
			} catch (e) {
				return e as Error & { code?: string };
			}
		})();
		expect(fail?.message).toMatch(/too big to import/);
		expect(fail?.message).toMatch(/1 MB/);
		expect(fail?.code).toBe('too_large');
		// the import refuses the same file up front and writes nothing
		expect(() => md.importMarkdown(me, 'Many links.md', src, null)).toThrow(/too big to import/);
		expect(count('pages')).toBe(1); // only the existing 'A'
		expect(count('page_blocks')).toBe(0);
		expect(count('page_links')).toBe(0);
	});

	it('C12 a zero-content file is refused; a file with only # headings is not empty', () => {
		const empty = md.previewMarkdown(me, 'empty.md', '   \n\n   \n');
		expect(empty).toMatchObject({ count: 0, empty: true, pages: [] });
		expect(() => md.importMarkdown(me, 'empty.md', '  \n', null)).toThrow(/No pages found/);
		expect(count('pages')).toBe(0);
		expect(md.previewMarkdown(me, 'just-heading.md', '# Only a title\n')).toMatchObject({
			count: 2,
			empty: false,
		});
	});

	it('C9 Undo: every created page is trashed in one batch and the Put under page survives', () => {
		const parent = page('Parent');
		const r = md.importMarkdown(me, 'Tree.md', '# A\n\n# B\n', parent.id);
		expect(r.pageIds).toHaveLength(3);
		const t = pages.trash(me, r.pageIds);
		expect(t.count).toBe(3);
		for (const id of r.pageIds) expect(() => pages.get(me, id)).toThrow(/Not found/);
		expect(pages.get(me, parent.id).title).toBe('Parent'); // untouched
		expect(pages.restoreTrashed(me, t.batch)).toBe(3);
	});

	it('C6 every produced doc passes pages.check; the page_links projection is written', () => {
		const src = `# Alpha\n[[Beta]]\n\n# Beta\n[[Alpha]]\n`;
		const r = md.importMarkdown(me, 'Graph.md', src, null);
		for (const id of r.pageIds) {
			const p = pages.get(me, id, false);
			expect(() => pages.checkDoc(p.doc)).not.toThrow();
		}
		const links = handle()
			.sqlite.prepare(
				`SELECT count(*) AS n FROM page_links WHERE source_page_id IN (${r.pageIds.map(() => '?').join(',')})`,
			)
			.get(...r.pageIds) as { n: number };
		expect(links.n).toBe(2);
	});

	it('C4 a contiguous <details> keeps its body (no blank line after the summary)', () => {
		const src = [
			'<details><summary>Sum</summary>',
			'body text',
			'# heading inside',
			'</details>',
			'after text',
		].join('\n');
		const doc = md.parseMarkdown('details.md', src).pages[0]!.doc;
		const toggle = ofType(doc, 'toggle')[0]!;
		expect(toggle.attrs).toEqual({ open: false });
		const types = (toggle.content ?? []).map((n) => n.type);
		expect(types).toContain('paragraph');
		expect(JSON.stringify(toggle)).toContain('body text');
		expect(ofType({ content: toggle.content ?? [] }, 'heading')).toHaveLength(1); // the # inside is a heading, not lost
		// text after </details> stays outside the toggle
		expect(JSON.stringify(toggle)).not.toContain('after text');
		expect(JSON.stringify(content(doc))).toContain('after text');
	});

	it('C4 a [[title]] inside a code span stays code text, never a page link', () => {
		const doc = md.parseMarkdown('code.md', 'Run `[[Code]]` now.\n').pages[0]!.doc;
		expect(JSON.stringify(doc)).not.toContain('mdLink');
		const inline = (content(doc)[0]?.content ?? []) as N[];
		const codeText = inline.find((n) => n.type === 'text' && n.text === '[[Code]]');
		expect(codeText?.marks?.[0]?.type).toBe('code');
	});

	it('SHOULD BOM: a leading UTF-8 BOM is ignored, so the first # still starts a page', () => {
		const parsed = md.parseMarkdown('bom.md', '\uFEFF# First\nbody');
		expect(parsed.count).toBe(2);
		expect(parsed.pages[1]!.title).toBe('First');
	});

	it('SHOULD heading titles are plain text, not raw Markdown', () => {
		const parsed = md.parseMarkdown('x.md', '# **Bold** & [[Link]]\n');
		expect(parsed.pages[1]!.title).toBe('Bold & [[Link]]');
	});

	it('C5 prototype names stay unresolved text (no Object.prototype leak)', () => {
		const src = '[[constructor]] [[toString]] [[__proto__]]';
		const preview = md.previewMarkdown(me, 'Proto.md', src);
		expect(preview.links.connect).toBe(0); // never a connection to Object.prototype
		// marked reads __proto__ as emphasis, so only two wikis reach the marker; the three titles are still safe
		expect(preview.links.text).toBe(2);
		expect(pages.idsByTitle(me, ['__proto__', 'constructor', 'toString']).size).toBe(0);
		const r = md.importMarkdown(me, 'Proto.md', src, null);
		const doc = pages.get(me, r.pageIds[0]!, false).doc;
		expect(JSON.stringify(doc)).toContain('[[constructor]]');
		expect(JSON.stringify(doc)).toContain('[[toString]]');
		expect(JSON.stringify(doc)).toContain('proto'); // __proto__ renders as bold "proto", never a link
		expect(JSON.stringify(doc)).not.toContain('"type":"pageLink"');
	});

	it('C7/Undo the page count is capped at the Undo batch limit (500) with a plain message', () => {
		expect(md.MAX_PAGES).toBe(500);
		const atLimit = Array.from({ length: 499 }, (_, i) => `# P${i}`).join('\n');
		expect(md.previewMarkdown(me, 'ok.md', atLimit).count).toBe(500); // root + 499
		const over = Array.from({ length: 500 }, (_, i) => `# P${i}`).join('\n');
		const fail = (() => {
			try {
				md.previewMarkdown(me, 'over.md', over);
			} catch (e) {
				return e as Error & { code?: string };
			}
		})();
		expect(fail?.code).toBe('too_many_pages');
		expect(fail?.message).toBe('This file would create 501 pages. The most you can import at once is 500.');
		expect(() => md.importMarkdown(me, 'over.md', over, null)).toThrow(/most you can import/);
		expect(count('pages')).toBe(0);
		// exactly at the limit the import runs and one Undo batch trashes every created page
		const r = md.importMarkdown(me, 'ok.md', atLimit, null);
		expect(r.pageIds).toHaveLength(500);
		expect(pages.trash(me, r.pageIds).count).toBe(500);
		expect(() => pages.get(me, r.rootId)).toThrow(/Not found/);
	});

	it('C7 a page with more than 5000 top-level blocks (the save cap) is refused in the preview', () => {
		const many = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`).join('\n\n');
		// exactly the cap is fine (5000 paragraphs = 5000 top-level blocks)
		expect(md.previewMarkdown(me, 'ok.md', many(5000)).count).toBe(1);
		const fail = (() => {
			try {
				md.previewMarkdown(me, 'blocks.md', many(5001));
			} catch (e) {
				return e as Error & { code?: string };
			}
		})();
		expect(fail?.code).toBe('too_many_blocks');
		expect(fail?.message).toMatch(/has 5001 blocks/);
		expect(fail?.message).toMatch(/most one page can hold is 5000/);
		// the import re-checks and writes nothing
		expect(() => md.importMarkdown(me, 'blocks.md', many(5001), null)).toThrow(/5000/);
		expect(count('pages')).toBe(0);
	});

	it('C6 an out-of-range or surrogate HTML entity keeps its literal text and never fails the import', () => {
		const src = '<div>&#1114112; and &#xD800;</div>';
		const r = md.importMarkdown(me, 'Entities.md', src, null);
		const doc = pages.get(me, r.pageIds[0]!, false).doc;
		const text = JSON.stringify(doc);
		expect(text).toContain('&#1114112;');
		expect(text).toContain('&#xD800;');
		expect(() => pages.checkDoc(doc)).not.toThrow();
	});

	it('C7 a write failure inside pages.update after the root row exists leaves no page, block or link', () => {
		const marks = {
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		};
		handle().sqlite.exec(
			`CREATE TRIGGER b27_block BEFORE INSERT ON page_blocks BEGIN SELECT RAISE(ABORT, 'block boom'); END;`,
		);
		try {
			expect(() => md.importMarkdown(me, 'Txn.md', '# A\n\ntext', null)).toThrow(/block boom/);
		} finally {
			handle().sqlite.exec('DROP TRIGGER b27_block');
		}
		expect({
			pages: count('pages'),
			blocks: count('page_blocks'),
			links: count('page_links'),
			search: count('content_search'),
		}).toEqual(marks);
	});

	it('#808 preview reports rootExists for live, archived and template pages, not trashed ones', () => {
		const live = page('Exists Live');
		const arch = page('Exists Archived');
		pages.archive(me, arch.id);
		const tpl = page('Exists Template');
		pages.setTemplate(me, tpl.id, true);
		const gone = page('Exists Trashed');
		pages.trash(me, gone.id);

		const flag = (name: string) =>
			(md.previewMarkdown(me, `${name}.md`, 'hello\n') as md.Preview & { rootExists?: boolean }).rootExists;

		expect(live.id).toBeTruthy();
		expect(flag('Exists Live')).toBe(true);
		expect(flag('Exists Archived')).toBe(true);
		expect(flag('Exists Template')).toBe(true);
		expect(flag('Exists Trashed')).toBe(false);
		expect(flag('Never Existed')).toBe(false);
	});
});
