// Blind tests for card 27 (Markdown import) on desktop, from its Done-when lines only: C1 (the ⋯ menu row, the
// .md picker and the 1 000 000-byte refusal before upload + the server re-check), C2 (preview count, tree, Put
// under, link note, Cancel / Import), C3/C4/C5/C6 (the imported content, links and safe text), C7 (a server error
// leaves nothing behind; the 1 MB stored-doc cap), C8 (Put under lists only my pages; no client owner id), C9
// (toast Undo -> one Trash batch -> Restore), C10 (the Put under page shows the new tree; each page opens with its
// content), C12 (Reading file…, zero content, an inline error, offline). No builder test was opened.
import { expect, test, type Browser, type Locator, type Page, type Request } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const IMPORT_API = '**/api/pages/import';

let page: Page;
const made = new Set<string>();
const stamp = Date.now().toString(36);

type DocNode = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
	content?: DocNode[];
};
type Doc = { type: 'doc'; content: DocNode[] };
interface PageJson {
	id: string;
	title: string;
	parentId: string | null;
	doc: Doc;
	revision: number;
	links: Record<string, { title: string } | null>;
}
interface NodeInfo {
	id: string;
	title: string;
	parentId: string | null;
}

const walk = (list: DocNode[], type: string): DocNode[] =>
	list.flatMap((n) => [...(n.type === type ? [n] : []), ...walk(n.content ?? [], type)]);
const plain = (list: DocNode[]): string =>
	walk(list, 'text')
		.map((n) => n.text ?? '')
		.join('');
const paras = (list: DocNode[]) => walk(list, 'paragraph').map((p) => plain(p.content ?? []));
const linkHref = (list: DocNode[], text: string) =>
	walk(list, 'text')
		.find((n) => n.text === text)
		?.marks?.find((m) => m.type === 'link')?.attrs?.href as string | undefined;

interface Reply {
	status: number;
	json: unknown;
}
async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}
async function getJson<T>(p: Page, method: string, path: string, body?: unknown): Promise<T> {
	const r = await api(p, method, path, body);
	expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
	return r.json as T;
}
async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
		await p.fill('#u', 'jeremy');
		await p.fill('#dn', 'Jeremy');
		await p.fill('#p', PW);
		await p.fill('#cp', PW);
		await p.click('button[type=submit]');
	} else if (p.url().includes('/login')) {
		for (const pw of [PW, RESET_PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const tree = async () => (await getJson<{ tree: NodeInfo[] }>(page, 'GET', '/api/pages')).tree;
const docOf = async (id: string) => (await getJson<{ page: PageJson }>(page, 'GET', `/api/pages/${id}`)).page;
async function createPage(title: string, parentId: string | null = null): Promise<string> {
	const r = await getJson<{ page: { id: string } }>(page, 'POST', '/api/pages', { title, parentId });
	made.add(r.page.id);
	return r.page.id;
}
const fileOf = (name: string, source: string) => ({
	name,
	mimeType: 'text/markdown',
	buffer: Buffer.from(source),
});

async function openImport(from: string): Promise<Locator> {
	await page.goto(`/pages/${from}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menu').getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Import Markdown' });
	await expect(dialog).toBeVisible();
	return dialog;
}
async function chooseFile(dialog: Locator, name: string, source: string) {
	await dialog.getByLabel('Markdown file').setInputFiles(fileOf(name, source));
}
async function expectPreview(dialog: Locator, count: number) {
	await expect(dialog.getByText(`Will create ${count} pages`)).toBeVisible();
}
async function finishImport(dialog: Locator, count: number) {
	await dialog.getByRole('button', { name: `Import ${count} pages` }).click();
	await expect(dialog).toBeHidden();
	await expect(page.locator('.toast')).toContainText(`Imported ${count} pages`);
}
/** open, preview and import one file; returns the new root and its children from the server tree */
async function importFile(from: string, name: string, source: string, count: number) {
	const dialog = await openImport(from);
	await chooseFile(dialog, name, source);
	await expectPreview(dialog, count);
	await finishImport(dialog, count);
	const nodes = await tree();
	const title = name.replace(/\.md$/i, '');
	const root = nodes.find((n) => n.title === title);
	expect(root, `the root page "${title}" is in my tree`).toBeTruthy();
	const children = nodes.filter((n) => n.parentId === root!.id);
	for (const n of [root!, ...children]) made.add(n.id);
	return { root: root!, children };
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(() => page.context().close());

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

test('C1 desktop: page ⋯ has Import Markdown… as its own last group before Archive/Delete, opens a .md picker, and a 1 000 001-byte file is refused before upload while the server re-checks', async () => {
	const host = await createPage(`Blind27 menu ${stamp}`);
	await page.goto(`/pages/${host}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	const menu = page.getByRole('menu');
	const labels = await menu
		.getByRole('menuitem')
		.evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
	// card 27's contract: Import Markdown… is in the last group before Archive/Delete, and Export Markdown is
	// present too in its own group. That last group stays pinned; the positions of the rows above it are not,
	// so future menu changes around them must not break card 27 (Copy link's group/position is not checked).
	expect(labels.slice(-3)).toEqual(['Import Markdown…', 'Archive', 'Move to Trash']); // the last group stays pinned
	for (const name of ['Copy link', 'Export Markdown', 'Import Markdown…', 'Archive', 'Move to Trash'])
		expect(labels, `the menu has ${name}`).toContain(name);
	const at = (name: string) => labels.indexOf(name);
	expect(at('Export Markdown')).toBeLessThan(at('Archive'));
	expect(at('Import Markdown…')).toBeLessThan(at('Archive'));
	expect(at('Archive')).toBeLessThan(at('Move to Trash'));
	for (const name of ['Export Markdown', 'Import Markdown…']) {
		const r = menu.getByRole('menuitem', { name });
		expect(await r.evaluate((el) => el.previousElementSibling?.getAttribute('role'))).toBe('separator');
	}
	const row = menu.getByRole('menuitem', { name: 'Import Markdown…' });

	await row.click();
	const dialog = page.getByRole('dialog', { name: 'Import Markdown' });
	await expect(dialog).toBeVisible();
	const input = dialog.getByLabel('Markdown file');
	await expect(input).toHaveAttribute('accept', /\.md/);

	// the client refuses an over-limit file before any upload
	let posts = 0;
	const onRequest = (req: Request) => {
		if (req.url().endsWith('/api/pages/import')) posts++;
	};
	page.on('request', onRequest);
	await input.setInputFiles({
		name: 'Huge.md',
		mimeType: 'text/markdown',
		buffer: Buffer.alloc(1_000_001, 0x41),
	});
	await expect(dialog.locator('.alert')).toHaveText('The file is over 1 MB.');
	await page.waitForTimeout(250);
	page.off('request', onRequest);
	expect(posts, 'no preview request may leave the browser for an over-limit file').toBe(0);

	// the server re-checks the posted size itself
	const server = await page.evaluate(async () => {
		const fd = new FormData();
		fd.set('file', new File(['x'.repeat(1_000_001)], 'Huge.md', { type: 'text/markdown' }));
		fd.set('mode', 'preview');
		const r = await fetch('/api/pages/import', { method: 'POST', body: fd });
		return { status: r.status, json: (await r.json()) as { error?: { code?: string; message?: string } } };
	});
	expect(server.status).toBe(400);
	expect(server.json.error?.code).toBe('too_large');
	expect(server.json.error?.message).toBe('The file is over 1 MB.');

	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
});

test('C2 desktop: the preview shows Will create N pages, one 📄 line per page with the child indented, Put under defaulting to this page, the link note, Cancel and Import N pages; Cancel writes nothing', async () => {
	const host = await createPage(`Blind27 preview ${stamp}`);
	const existing = await createPage(`Blind27 existing ${stamp}`);
	const title = `Blind27 preview root ${stamp}`;
	const child = `Blind27 preview child ${stamp}`;
	const source = [
		'Text before the first heading.',
		'',
		`# ${child}`,
		'',
		`[[Blind27 existing ${stamp}]] and [[${child}]] and [[Blind27 nowhere ${stamp}]]`,
	].join('\n');

	const dialog = await openImport(host);
	await chooseFile(dialog, `${title}.md`, source);
	await expectPreview(dialog, 2);

	const rows = dialog.getByLabel('Pages to create').locator('.tline');
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toHaveText(`📄 ${title}`);
	await expect(rows.nth(1)).toHaveText(`📄 ${child}`);
	const textX = (row: Locator) =>
		row.evaluate((el) => {
			const range = document.createRange();
			range.selectNodeContents(el);
			return range.getBoundingClientRect().left;
		});
	const rootBox = await textX(rows.nth(0));
	const childBox = await textX(rows.nth(1));
	expect(rootBox).toBeGreaterThan(0);
	expect(childBox, 'the child page row is indented one level').toBeGreaterThan(rootBox);

	const select = dialog.getByLabel('Put under');
	await expect(select).toHaveValue(host);
	await expect(select.locator('option:checked')).toHaveText(`Blind27 preview ${stamp}`);
	await expect(select.locator('option[value=""]')).toHaveText('Top level');

	await expect(
		dialog.getByText('2 links will connect to existing pages · 1 stay as text', { exact: true }),
	).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Import 2 pages' })).toBeVisible();

	const before = (await tree()).map((n) => n.id).sort();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();
	expect((await tree()).map((n) => n.id).sort()).toEqual(before);
	expect(existing).toBeTruthy();
});

test('C3 desktop: the file name (no .md) titles one root under Put under, each # is a sibling child page, ## / ### stay headings inside it, and text before the first # is the root body', async () => {
	const host = await createPage(`Blind27 tree ${stamp}`);
	const title = `Blind27 tree root ${stamp}`;
	const source = [
		'Root intro paragraph.',
		'',
		'# Alpha',
		'',
		'## Plan',
		'',
		'### Steps',
		'',
		'alpha body',
		'',
		'# Beta',
		'',
		'beta body',
	].join('\n');
	const { root, children } = await importFile(host, `${title}.md`, source, 3);

	expect(root.title).toBe(title);
	expect(root.parentId, 'the root sits under Put under').toBe(host);
	expect(children.map((c) => c.title)).toEqual(['Alpha', 'Beta']);
	expect(children.every((c) => c.parentId === root.id)).toBe(true);

	const rootDoc = (await docOf(root.id)).doc.content;
	expect(paras(rootDoc)).toEqual(['Root intro paragraph.']);
	expect(plain(rootDoc)).not.toContain('alpha body');

	const alpha = (await docOf(children[0]!.id)).doc.content;
	const headings = walk(alpha, 'heading').map((h) => [h.attrs?.level, plain(h.content ?? [])]);
	expect(headings).toEqual([
		[2, 'Plan'],
		[3, 'Steps'],
	]);
	expect(paras(alpha)).toContain('alpha body');
	expect(paras((await docOf(children[1]!.id)).doc.content)).toContain('beta body');
});

test('C4 desktop: paragraphs, headings, nested lists, to-dos with their state, quotes, the four callout tones, a details toggle, a fenced language, a rule and a pipe table import and render', async () => {
	const host = await createPage(`Blind27 blocks host ${stamp}`);
	const source = [
		`# Blocks ${stamp}`,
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
	].join('\n');
	const { children } = await importFile(host, `Blind27 blocks ${stamp}.md`, source, 2);
	const child = (await docOf(children[0]!.id)).doc.content;

	expect(paras(child)).toContain('A plain paragraph.');
	expect(walk(child, 'heading').map((h) => h.attrs?.level)).toEqual([2, 3]);
	const bullets = walk(child, 'bulletList');
	expect(bullets).toHaveLength(2);
	expect(walk(bullets[0]!.content ?? [], 'bulletList')).toHaveLength(1); // nested
	expect(walk(child, 'orderedList')).toHaveLength(1);
	expect(walk(child, 'taskItem').map((t) => t.attrs?.checked)).toEqual([false, true]);
	expect(plain(walk(child, 'blockquote'))).toContain('quoted text');
	expect(walk(child, 'callout').map((c) => c.attrs?.tone)).toEqual([
		'grey',
		'blue',
		'blue',
		'yellow',
		'yellow',
		'red',
	]);
	const toggles = walk(child, 'toggle');
	expect(toggles).toHaveLength(1);
	expect(toggles[0]!.attrs?.open).toBe(false);
	expect(paras(toggles[0]!.content ?? [])[0]).toBe('More');
	expect(walk(child, 'codeBlock')[0]!.attrs?.language).toBe('js');
	expect(walk(child, 'horizontalRule')).toHaveLength(1);
	expect(walk(child, 'table')).toHaveLength(1);
	expect(walk(child, 'tableHeader').map((c) => plain(c.content ?? []))).toEqual(['A', 'B']);
	expect(walk(child, 'tableCell').map((c) => plain(c.content ?? []))).toEqual(['1', '2']);

	// and the user sees them on the page: tones as colours, a collapsed toggle, a table and a task row
	await page.goto(`/pages/${children[0]!.id}`);
	const doc = page.locator('.doc');
	await expect(doc.getByRole('heading', { name: 'Second level' })).toBeVisible();
	for (const tone of ['grey', 'blue', 'yellow', 'red'])
		await expect(doc.locator(`.callout[data-tone="${tone}"]`).first()).toBeVisible();
	await expect(doc.locator('.tog[data-open="false"]')).toContainText('More');
	await expect(doc.locator('table')).toBeVisible();
	await expect(doc.locator('pre')).toContainText('const x = 1;');
	await expect(doc.getByText('todo', { exact: true })).toBeVisible();
});

test('C5 desktop: [[Title]] becomes a page link when it resolves (existing page or one made by this import), page_links / graph see it, and an unresolved one stays literal text', async () => {
	const host = await createPage(`Blind27 links host ${stamp}`);
	const existing = await createPage(`Blind27 link target ${stamp}`);
	const source = [
		`# Links ${stamp}`,
		'',
		`[[Blind27 link target ${stamp}]] and [[Links ${stamp}]] and [[Blind27 missing ${stamp}]]`,
	].join('\n');
	const { children } = await importFile(host, `Blind27 links ${stamp}.md`, source, 2);
	const childPage = await docOf(children[0]!.id);
	const child = childPage.doc.content;

	expect(walk(child, 'pageLink').map((n) => n.attrs?.pageId)).toEqual([existing, children[0]!.id]);
	expect(plain(child)).toContain(`[[Blind27 missing ${stamp}]]`);
	expect(childPage.links?.[existing]?.title).toBe(`Blind27 link target ${stamp}`);

	const graph = await getJson<{ edges: { source: string; target: string; relation: string }[] }>(
		page,
		'GET',
		'/api/graph',
	);
	expect(
		graph.edges.some((e) => e.relation === 'link' && e.source === children[0]!.id && e.target === existing),
		'the graph picks up the imported link',
	).toBe(true);

	await page.goto(`/pages/${children[0]!.id}`);
	const link = page.locator(`.doc a.pl[data-page-link="${existing}"]`);
	await expect(link).toBeVisible();
	await expect(link).toContainText(`Blind27 link target ${stamp}`);
	await expect(page.locator('.doc')).toContainText(`[[Blind27 missing ${stamp}]]`);
});

test('C6 desktop: an unsafe href and raw HTML import as plain text, no image node is made, and the bad link never fails the import', async () => {
	const host = await createPage(`Blind27 safe host ${stamp}`);
	const source = [
		`# Safe ${stamp}`,
		'',
		'[bad](javascript:alert(1)) and [rel](/etc/passwd) and [good](https://example.test/page)',
		'',
		'<div>Raw <b>html</b> text</div>',
		'',
		`![alt](https://example.test/${stamp}.png)`,
	].join('\n');
	const { children } = await importFile(host, `Blind27 safe ${stamp}.md`, source, 2);
	const child = (await docOf(children[0]!.id)).doc.content;

	expect(linkHref(child, 'bad')).toBeUndefined();
	expect(linkHref(child, 'rel')).toBeUndefined();
	expect(linkHref(child, 'good')).toBe('https://example.test/page');
	expect(paras(child)).toContain('Raw html text');
	expect(walk(child, 'image')).toHaveLength(0);
	expect(walk(child, 'html')).toHaveLength(0);

	await page.goto(`/pages/${children[0]!.id}`);
	const doc = page.locator('.doc');
	await expect(doc).toContainText('bad');
	await expect(doc.locator('a[href^="javascript"]')).toHaveCount(0);
	await expect(doc.locator('a[href="/etc/passwd"]')).toHaveCount(0);
	await expect(doc.getByRole('link', { name: 'good' })).toBeVisible();
	await expect(doc).toContainText('Raw html text');
});

test('C7 desktop: a forced server error shows inline with Choose another file, never a toast, and leaves nothing behind', async () => {
	const host = await createPage(`Blind27 error ${stamp}`);
	const title = `Blind27 error root ${stamp}`;
	const dialog = await openImport(host);
	await chooseFile(dialog, `${title}.md`, `# Error child ${stamp}\n\nbody`);
	await expectPreview(dialog, 2);

	await page.route(IMPORT_API, (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind27 server says no' } }),
		}),
	);
	try {
		await dialog.getByRole('button', { name: 'Import 2 pages' }).click();
		await expect(dialog.locator('.alert')).toHaveText('Blind27 server says no');
		await expect(dialog.getByRole('button', { name: 'Choose another file' })).toBeVisible();
		await expect(page.locator('.toast', { hasText: 'Blind27 server says no' })).toHaveCount(0);
	} finally {
		await page.unroute(IMPORT_API);
	}
	const nodes = await tree();
	expect(nodes.find((n) => n.title === title)).toBeUndefined();
	expect(nodes.find((n) => n.title === `Error child ${stamp}`)).toBeUndefined();

	// a real server refusal after a good preview (the Put under page is gone): inline, nothing written
	const target = await createPage(`Blind27 gone ${stamp}`);
	const dlg2 = await openImport(target);
	await chooseFile(dlg2, `Blind27 gone ${stamp}.md`, `# Gone child ${stamp}\n\nbody`);
	await expectPreview(dlg2, 2);
	await getJson(page, 'DELETE', `/api/pages/${target}`);
	await dlg2.getByRole('button', { name: 'Import 2 pages' }).click();
	await expect(dlg2.locator('.alert')).toContainText('Not found');
	await expect(page.locator('.toast', { hasText: 'Blind27 gone' })).toHaveCount(0);
	const after = await tree();
	expect(after.find((n) => n.title === `Blind27 gone ${stamp}`)).toBeUndefined();
});

test('C7 desktop: a page whose stored document exceeds the 1 MB cap is refused in the preview with a plain-words reason', async () => {
	const host = await createPage(`Blind27 big host ${stamp}`);
	const title = `Blind27 big ${stamp}`;
	// 30 000 short lines: the source is under the file cap, the document (one hardBreak + text per line) is over it
	const source = Array.from({ length: 30_000 }, (_, i) => `line ${i}`).join('\n');
	const dialog = await openImport(host);
	await chooseFile(dialog, `${title}.md`, source);
	await expect(dialog.locator('.alert')).toContainText(/too big to import/i);
	await expect(dialog.locator('.alert')).toContainText(/1 MB/);
	const nodes = await tree();
	expect(nodes.find((n) => n.title === title)).toBeUndefined();
});

test('C7 desktop: a page that only overflows after its [[links]] become pageLink nodes is refused in the preview and leaves no root behind', async () => {
	const host = await createPage(`Blind27 rollback host ${stamp}`);
	const title = `Blind27 rollback ${stamp}`;
	await createPage('A', null); // so every [[A]] would resolve to a real pageLink
	const source = '[[A]]'.repeat(20_000);
	const dialog = await openImport(host);
	await chooseFile(dialog, `${title}.md`, source);
	// the preview measures the stored document (a pageLink per [[link]]) and refuses it before Import
	await expect(dialog.locator('.alert')).toContainText(/too big to import/i);
	await expect(dialog.locator('.alert')).toContainText(/1 MB/);
	await expect(dialog.getByRole('button', { name: /^Import / })).toHaveCount(0);
	const nodes = await tree();
	expect(
		nodes.find((n) => n.title === title),
		'the refused page was never created',
	).toBeUndefined();
	expect(nodes.filter((n) => n.parentId === host)).toHaveLength(0);
});

test('C8 desktop: Put under lists only pages I own (a page shared with me is not offered) and no client-supplied owner id is accepted', async ({
	browser,
}: {
	browser: Browser;
}) => {
	const shared = await createPage(`Blind27 shared source ${stamp}`);
	const username = `blind27p${stamp}`;
	const partnerPass = 'blind27 good pass';

	// an admin-made invite code, then a second account signs up (new installs are invite-only)
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const code = (await page.locator('.code code').innerText()).trim();
	expect(code).toMatch(/^INV-/);

	const ctx = await browser.newContext({ serviceWorkers: 'block' });
	const other = await ctx.newPage();
	try {
		await other.goto('/signup');
		await other.fill('#code', code);
		await other.fill('#nu', username);
		await other.fill('#dn', 'Blind 27 partner');
		await other.fill('#np', partnerPass);
		await other.fill('#cp', partnerPass);
		await other.click('button[type=submit]');
		await expect(other).not.toHaveURL(/\/signup/);
		const skip = other.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();

		// jeremy shares the source page with the partner
		await getJson(page, 'POST', `/api/shares/page/${shared}`, { username, permission: 'view' });
		const shares = await other.evaluate(async () => (await (await fetch('/api/shares')).json()) as unknown);
		expect(JSON.stringify(shares)).toContain(shared);

		// the partner's own page: Put under lists exactly the partner's tree, so the shared page is not a parent
		const own = await other.evaluate(async () => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Blind27 partner page' }),
			});
			return ((await r.json()) as { page: { id: string } }).page.id;
		});
		await other.goto(`/pages/${own}`);
		await other.getByRole('button', { name: 'Page menu' }).click();
		await other.getByRole('menu').getByRole('menuitem', { name: 'Import Markdown…' }).click();
		const dlg = other.getByRole('dialog', { name: 'Import Markdown' });
		await expect(dlg).toBeVisible();
		await dlg
			.getByLabel('Markdown file')
			.setInputFiles({ name: 'Partner.md', mimeType: 'text/markdown', buffer: Buffer.from('Hello') });
		await expect(dlg.getByText('Will create 1 pages')).toBeVisible();
		const values = await dlg
			.getByLabel('Put under')
			.locator('option')
			.evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
		const myTree = await other.evaluate(
			async () => ((await (await fetch('/api/pages')).json()) as { tree: { id: string }[] }).tree,
		);
		expect(values.filter(Boolean).sort()).toEqual(myTree.map((n) => n.id).sort());
		expect(values).not.toContain(shared);
		expect(myTree.find((n) => n.id === shared)).toBeUndefined();

		// no client-supplied owner id: the import writes the signed-in user's pages
		const imported = await other.evaluate(async () => {
			const fd = new FormData();
			fd.set('file', new File(['# Hi\n\nbody'], 'Partner import.md', { type: 'text/markdown' }));
			fd.set('mode', 'import');
			fd.set('ownerId', 'usr_someone_else');
			const r = await fetch('/api/pages/import', { method: 'POST', body: fd });
			return { status: r.status, json: (await r.json()) as { pageIds?: string[] } };
		});
		expect(imported.status).toBe(200);
		const ids = imported.json.pageIds ?? [];
		expect(ids.length).toBe(2);
		const partnerTree = await other.evaluate(
			async () => ((await (await fetch('/api/pages')).json()) as { tree: { id: string }[] }).tree,
		);
		expect(partnerTree.map((n) => n.id)).toEqual(expect.arrayContaining(ids));

		// the created pages are the partner's alone
		const asJeremy = await api(page, 'GET', `/api/pages/${ids[0]}`);
		expect(asJeremy.status).toBe(404);
	} finally {
		await ctx.close();
	}
});

test('C9 desktop: the toast reads Imported N pages · Undo, Undo moves every created page to Trash in one batch, Restore brings the tree back, and the Put under page is untouched', async () => {
	const host = await createPage(`Blind27 undo host ${stamp}`);
	const hostDoc = {
		type: 'doc' as const,
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'host body stays' }] }],
	};
	await getJson(page, 'PATCH', `/api/pages/${host}`, { revision: 1, doc: hostDoc });
	const before = await docOf(host);
	const title = `Blind27 undo root ${stamp}`;

	const dialog = await openImport(host);
	await chooseFile(dialog, `${title}.md`, ['# Undo A', '', 'a', '', '# Undo B', '', 'b'].join('\n'));
	await expectPreview(dialog, 3);
	await finishImport(dialog, 3);
	const nodes = await tree();
	const root = nodes.find((n) => n.title === title);
	expect(root).toBeTruthy();
	const kids = nodes.filter((n) => n.parentId === root!.id);
	expect(kids).toHaveLength(2);

	const toast = page.locator('.toast');
	await expect(toast).toContainText('Imported 3 pages');
	const undo = toast.getByRole('button', { name: 'Undo' });
	await expect(undo).toBeVisible();
	await undo.click();

	await expect
		.poll(async () => (await tree()).some((n) => n.id === root!.id || n.parentId === root!.id))
		.toBe(false);

	await page.goto('/pages/trash');
	const row = page.locator('.row', { hasText: title });
	await expect(row).toBeVisible();
	await expect(row).toContainText('+ 2 subpages'); // one batch, not three rows
	await row.getByRole('button', { name: 'Restore' }).click();
	await expect(page.locator('.toast')).toContainText('Restored');

	const restored = await tree();
	expect(restored.find((n) => n.id === root!.id)).toBeTruthy();
	expect(restored.filter((n) => n.parentId === root!.id)).toHaveLength(2);

	const after = await docOf(host);
	expect(after.doc).toEqual(hostDoc);
	expect(after.revision, 'the put-under page was not rewritten').toBe(before.revision);
	for (const n of restored.filter((x) => x.id === root!.id || kids.some((k) => k.id === x.id)))
		made.add(n.id);
});

test('C10 desktop: after the import the Put under page opens with the new child tree visible, and each created page shows its mapped content on first open', async () => {
	const host = await createPage(`Blind27 after host ${stamp}`);
	const title = `Blind27 after root ${stamp}`;
	const source = [
		'After intro.',
		'',
		'# After Alpha',
		'',
		'## After Plan',
		'',
		'alpha after body',
		'',
		'# After Beta',
		'',
		'beta after body',
	].join('\n');
	const { root, children } = await importFile(host, `${title}.md`, source, 3);

	await expect(page).toHaveURL(new RegExp(`/pages/${host}$`));
	const pageTree = page.getByRole('tree', { name: 'Page tree' });
	await expect(pageTree.getByRole('link', { name: title })).toBeVisible();
	await expect(pageTree.getByRole('link', { name: 'After Alpha' })).toBeVisible();
	await expect(pageTree.getByRole('link', { name: 'After Beta' })).toBeVisible();

	await pageTree.getByRole('link', { name: 'After Alpha' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${children[0]!.id}$`));
	await expect(page.locator('.doc').getByRole('heading', { name: 'After Plan' })).toBeVisible();
	await expect(page.locator('.doc')).toContainText('alpha after body');

	await page.goto(`/pages/${root.id}`);
	await expect(page.locator('.doc')).toContainText('After intro.');
	await page.goto(`/pages/${children[1]!.id}`);
	await expect(page.locator('.doc')).toContainText('beta after body');
});

test('C12 desktop loading: Reading file… shows in the preview area while the file is read, with no spinner', async () => {
	const host = await createPage(`Blind27 reading ${stamp}`);
	const dialog = await openImport(host);
	await page.route(IMPORT_API, async (route) => {
		await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	});
	try {
		await chooseFile(dialog, `Blind27 reading ${stamp}.md`, `# Read child ${stamp}\n\nbody`);
		const reading = dialog.getByText('Reading file…');
		await expect(reading).toBeVisible();
		await expect(reading).toHaveAttribute('role', 'status');
		await expectPreview(dialog, 2);
		await expect(reading).toHaveCount(0);
	} finally {
		await page.unroute(IMPORT_API);
	}
});

test('C12 desktop empty: a zero-content file is refused with No pages found — nothing to import and Import disabled', async () => {
	const host = await createPage(`Blind27 empty host ${stamp}`);
	const dialog = await openImport(host);
	await chooseFile(dialog, `Blind27 empty ${stamp}.md`, ' \n\n\t \n');
	await expect(dialog.locator('.alert')).toHaveText('No pages found — nothing to import');
	await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
	await expect(dialog.getByRole('button', { name: 'Choose another file' })).toBeVisible();
	await expect(dialog.getByText(/Will create/)).toHaveCount(0);
	expect((await tree()).find((n) => n.title === `Blind27 empty ${stamp}`)).toBeUndefined();
});

test('C12 desktop error: a server error is an inline .alert with the message and Choose another file, never a toast', async () => {
	const host = await createPage(`Blind27 fail ${stamp}`);
	const dialog = await openImport(host);
	await page.route(IMPORT_API, (route) =>
		route.fulfill({
			status: 400,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'import_failed', message: 'Blind27 import exploded' } }),
		}),
	);
	try {
		await chooseFile(dialog, `Blind27 fail ${stamp}.md`, 'Hello');
		await expect(dialog.locator('.alert')).toHaveText('Blind27 import exploded');
		await expect(dialog.getByRole('button', { name: 'Choose another file' })).toBeVisible();
		await expect(page.locator('.toast', { hasText: 'Blind27 import exploded' })).toHaveCount(0);
	} finally {
		await page.unroute(IMPORT_API);
	}
});

test('C12 desktop offline: the file input is disabled with "You\'re offline", nothing is queued and nothing is created', async () => {
	const host = await createPage(`Blind27 offline ${stamp}`);
	const before = (await tree()).map((n) => n.id).sort();
	await page.goto(`/pages/${host}`);
	await page.context().setOffline(true);
	try {
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menu').getByRole('menuitem', { name: 'Import Markdown…' }).click();
		const dialog = page.getByRole('dialog', { name: 'Import Markdown' });
		await expect(dialog.getByText("You're offline")).toBeVisible();
		await expect(dialog.getByLabel('Markdown file')).toBeDisabled();
		const queues = await page.evaluate(() => [
			localStorage.getItem('lt_keep_queue'),
			localStorage.getItem('lt_action_queue'),
		]);
		expect(queues.map((q) => JSON.parse(q ?? '[]').length)).toEqual([0, 0]);
	} finally {
		await page.context().setOffline(false);
	}
	expect((await tree()).map((n) => n.id).sort()).toEqual(before);
});
