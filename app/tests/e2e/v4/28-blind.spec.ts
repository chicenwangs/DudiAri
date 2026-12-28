// Blind tests for card 28 (Markdown export) on desktop, from its Done-when lines only: C1 (the ⋯ menu group and
// row, the sub-pages label, archived, view-only and 404), C2 (one .md download + headers + name), C3 (the block
// mapping seen in the file), C4 (the database snapshot), C5 (one concatenated subtree file), C6 (no hidden link
// titles for a sharee), C7 (nothing written: revision, journal, last_opened_at, no toast, Ctrl+Z), C8 (a server
// error shows showError and downloads nothing; an unknown id is 404), C10 (empty, offline, disabled/one download).
// No builder test was opened.
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const EXPORT_API = '**/api/pages/*/export*';

let page: Page;
let other: Page | null = null;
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
	access: string;
}
interface Reply {
	status: number;
	json: unknown;
}

const text = (t: string, marks?: DocNode['marks']): DocNode => ({
	type: 'text',
	text: t,
	...(marks?.length ? { marks } : {}),
});
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const docOfNodes = (content: DocNode[]): Doc => ({ type: 'doc', content });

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
	expect((await api(p, 'PATCH', '/api/me/prefs', { features: { graph: true } })).status).toBe(200);
}

const docOf = async (id: string, p: Page = page) =>
	(await getJson<{ page: PageJson }>(p, 'GET', `/api/pages/${id}`)).page;
async function createPage(title: string, parentId: string | null = null, p: Page = page): Promise<string> {
	const r = await getJson<{ page: { id: string } }>(p, 'POST', '/api/pages', { title, parentId });
	made.add(r.page.id);
	return r.page.id;
}
async function setDoc(id: string, content: DocNode[], p: Page = page) {
	await getJson(p, 'PATCH', `/api/pages/${id}`, {
		revision: (await getJson<{ page: { revision: number } }>(p, 'GET', `/api/pages/${id}`)).page.revision,
		doc: docOfNodes(content),
	});
}
async function sharePage(id: string, username: string, permission: 'view' | 'edit' = 'view') {
	await getJson(page, 'POST', `/api/shares/page/${id}`, { username, permission });
}

async function menu(p: Page = page): Promise<Locator> {
	await p.getByRole('button', { name: 'Page menu' }).click();
	const m = p.getByRole('menu');
	await expect(m).toBeVisible();
	return m;
}
/** the desktop ⋯ popover closes on the button or an outside click, not on Esc */
async function closeMenu(p: Page = page) {
	const m = p.getByRole('menu');
	if (await m.isVisible().catch(() => false)) await p.getByRole('button', { name: 'Page menu' }).click();
	await expect(m).toBeHidden();
}
/** open the ⋯ popover unless it is already open */
async function ensureMenu(p: Page = page): Promise<Locator> {
	const m = p.getByRole('menu');
	if (!(await m.isVisible().catch(() => false))) await p.getByRole('button', { name: 'Page menu' }).click();
	await expect(m).toBeVisible();
	return m;
}
const labels = (m: Locator) =>
	m.getByRole('menuitem').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));

/** tap the ⋯ row and read the file the browser downloaded */
async function exportViaMenu(p: Page, rowName = 'Export Markdown') {
	const m = await menu(p);
	const [dl] = await Promise.all([
		p.waitForEvent('download'),
		m.getByRole('menuitem', { name: rowName }).click(),
	]);
	const path = await dl.path();
	expect(path, 'the download has a file').toBeTruthy();
	return { name: dl.suggestedFilename(), body: readFileSync(path as string, 'utf8') };
}

/** the API answer without a download: status, headers and body */
async function exportFetch(p: Page, id: string, query = '') {
	return p.evaluate(
		async ([pid, q]) => {
			const r = await fetch(`/api/pages/${pid}/export${q}`);
			return {
				status: r.status,
				type: r.headers.get('content-type'),
				disp: r.headers.get('content-disposition'),
				body: await r.text(),
			};
		},
		[id, query] as const,
	);
}

/** a second account to hold and receive shares; made once */
async function partner(browser: Browser): Promise<Page> {
	if (other) return other;
	const username = `blind28p${stamp}`;
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const code = (await page.locator('.code code').innerText()).trim();
	expect(code).toMatch(/^INV-/);
	other = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await other.goto('/signup');
	await other.fill('#code', code);
	await other.fill('#nu', username);
	await other.fill('#dn', 'Blind 28 partner');
	await other.fill('#np', 'blind28 good pass');
	await other.fill('#cp', 'blind28 good pass');
	await other.click('button[type=submit]');
	await expect(other).not.toHaveURL(/\/signup/);
	const skip = other.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return other;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	await api(page, 'PATCH', '/api/me/prefs', { features: { graph: false } }).catch(() => {});
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await other?.context().close();
	await page.context().close();
});

test('C1 desktop: Export Markdown is its own third menu group after Duplicate/template/Local graph and before Archive; a page with children reads Export with sub-pages (.md); archived and view-only pages offer it; an id I cannot open is 404', async ({
	browser,
}: {
	browser: Browser;
}) => {
	const own = await createPage(`Blind28 menu ${stamp}`);
	await page.goto(`/pages/${own}`);
	const m = await menu();
	const names = await labels(m);
	expect(names).toContain('Export Markdown');
	// group 2 (Duplicate / template / Local graph) is before it, Archive after it
	expect(names.indexOf('Export Markdown')).toBeGreaterThan(names.indexOf('Show links around this page'));
	expect(names.indexOf('Export Markdown')).toBeLessThan(names.indexOf('Archive'));
	// its own group: a rule above it, and a rule after it before the next group
	const row = m.getByRole('menuitem', { name: 'Export Markdown' });
	expect(await row.evaluate((el) => el.previousElementSibling?.getAttribute('role'))).toBe('separator');
	// 4.3: Save as PDF shares the group
	const pdf = m.getByRole('menuitem', { name: 'Save as PDF' });
	expect(await pdf.evaluate((el) => el.previousElementSibling?.textContent?.trim())).toBe('Export Markdown');
	expect(await pdf.evaluate((el) => el.nextElementSibling?.getAttribute('role'))).toBe('separator');
	await closeMenu();

	// a page with children: the row says sub-pages, one .md (D-V4-44)
	const parent = await createPage(`Blind28 parent ${stamp}`);
	await createPage(`Blind28 child ${stamp}`, parent);
	await page.goto(`/pages/${parent}`);
	const m2 = await menu();
	await expect(m2.getByRole('menuitem', { name: 'Export with sub-pages (.md)' })).toBeVisible();
	await expect(m2.getByRole('menuitem', { name: 'Export Markdown', exact: true })).toHaveCount(0);
	await closeMenu();

	// archived page: still offered (DESIGN line 165)
	await getJson(page, 'POST', `/api/pages/${own}/archive`);
	await page.goto(`/pages/${own}`);
	await expect(page.getByText(/Archived. Hidden from the page list/)).toBeVisible();
	const m3 = await menu();
	const archivedRow = m3.getByRole('menuitem', { name: 'Export Markdown' });
	await expect(archivedRow).toBeVisible();
	await expect(archivedRow).toBeEnabled();
	await closeMenu();

	// view-only share: offered, and no owner-only rows
	const viewer = await partner(browser);
	const shared = await createPage(`Blind28 shared ${stamp}`);
	await setDoc(shared, [para(text('shared body'))]);
	await sharePage(shared, `blind28p${stamp}`, 'view');
	await viewer.goto(`/pages/${shared}`);
	await expect(viewer.getByText('Shared with you · view only')).toBeVisible();
	const m4 = await menu(viewer);
	const names4 = await labels(m4);
	expect(names4).toContain('Export Markdown');
	expect(names4).not.toContain('Archive');
	expect(names4).not.toContain('Move to Trash');
	expect(names4).not.toContain('Save as template');
	await expect(m4.getByRole('menuitem', { name: 'Export Markdown' })).toBeEnabled();
	await closeMenu(viewer);

	// the sub-pages label counts the descendants the viewer can open (server side): share one and it appears
	const sharedKid = await createPage(`Blind28 shared kid ${stamp}`, shared);
	await setDoc(sharedKid, [para(text('shared kid body'))]);
	await sharePage(sharedKid, `blind28p${stamp}`, 'view');
	await viewer.goto(`/pages/${shared}`);
	const m5 = await menu(viewer);
	await expect(m5.getByRole('menuitem', { name: 'Export with sub-pages (.md)' })).toBeVisible();
	await closeMenu(viewer);

	// an id I cannot open is a 404 page
	await page.goto('/pages/pg_0123456789abcdef');
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await expect(page.getByText("We can't find that page.", { exact: false })).toBeVisible();
});

test('C2 desktop: a childless page downloads one file named <title>.md (illegal characters replaced, an empty title is Untitled.md) with text/markdown; charset=utf-8 and attachment; the body is the mapping and carries no # title line', async () => {
	const title = `Blind28/28* ${stamp}`;
	const id = await createPage(title);
	await setDoc(id, [para(text('hello body'))]);

	const res = await exportFetch(page, id);
	expect(res.status).toBe(200);
	expect(res.type).toBe('text/markdown; charset=utf-8');
	expect(res.disp ?? '').toMatch(/^attachment;/i);
	expect(res.disp ?? '').toMatch(/filename\*=UTF-8''/i);
	expect(res.body).toContain('hello body');
	expect(res.body).not.toContain(`# ${title}`);
	expect(res.body.trimStart().startsWith('#')).toBe(false);

	await page.goto(`/pages/${id}`);
	const file = await exportViaMenu(page);
	expect(file.name).toBe(`Blind28-28- ${stamp}.md`); // / and * replaced, spaces kept
	expect(file.name).not.toMatch(/[\\/:*?"<>|]/);
	expect(file.body).toBe(res.body);

	// empty title -> Untitled.md
	const empty = await createPage('');
	await page.goto(`/pages/${empty}`);
	const file2 = await exportViaMenu(page);
	expect(file2.name).toBe('Untitled.md');
	const res2 = await exportFetch(page, empty);
	expect(res2.disp ?? '').toContain('filename="Untitled.md"');
	expect(res2.body).toBe('');
});

test('C3 desktop: the file maps paragraphs, H1–H3, nested lists, to-dos, quotes, a fenced language, a rule, a table, marks, callout keywords, a toggle, an image and [[Title]] — an inaccessible target is Unavailable page, never its title', async () => {
	const target = await createPage(`Blind28 link target ${stamp}`);
	const id = await createPage(`Blind28 blocks ${stamp}`);
	await setDoc(id, [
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
			],
		},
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
		{ type: 'callout', attrs: { tone: 'red', emoji: '💡' }, content: [para(text('red body'))] },
		{ type: 'toggle', attrs: { open: true }, content: [para(text('More')), para(text('Hidden line'))] },
		{
			type: 'paragraph',
			content: [{ type: 'image', attrs: { src: '/api/attachments/att_0123456789abcdef', alt: 'Chart' } }],
		},
		{
			type: 'paragraph',
			content: [
				{ type: 'pageLink', attrs: { pageId: target } },
				text(' and '),
				{ type: 'pageLink', attrs: { pageId: 'pg_0123456789abcdef' } },
			],
		},
	]);

	await page.goto(`/pages/${id}`);
	const body = (await exportViaMenu(page)).body;
	for (const line of [
		'A plain paragraph.',
		'# Top one',
		'## Second',
		'### Third',
		'- one\n    - nested\n- two',
		'1. first\n2. second',
		'- [ ] todo\n- [x] done',
		'> quoted text',
		'**B** *I* ~~S~~ `C`',
		'```js\nconst x = 1;\n```',
		'---',
		'| A | B |\n| --- | --- |\n| 1 | 2 |',
		'> [!note]\n> grey body',
		'> [!danger]\n> red body',
		'<details>\n<summary>More</summary>\n\nHidden line\n</details>',
		'![Chart](/api/attachments/att_0123456789abcdef)',
		`[[Blind28 link target ${stamp}]] and Unavailable page`,
	])
		expect(body, `the file contains: ${line.split('\n')[0]}`).toContain(line);
	expect(body).not.toContain('pg_0123456789abcdef');
	expect(body).not.toContain(`# Blind28 blocks ${stamp}`);
});

test('C4 desktop: a database block exports as a heading + GFM table of every property (title first) with the first view by position (filters + sort) and asText cells', async () => {
	const host = await createPage(`Blind28 db host ${stamp}`);
	const dbTitle = `Blind28 DB ${stamp}`;
	const madeDb = await getJson<{ database: { id: string } }>(page, 'POST', '/api/databases', {
		pageId: host,
		title: dbTitle,
	});
	const dbId = madeDb.database.id;
	const info = await getJson<{
		database: { props: { id: string; type: string }[]; views: { id: string }[] };
	}>(page, 'GET', `/api/databases/${dbId}`);
	const titleProp = info.database.props.find((p) => p.type === 'title')!.id;
	const status = await getJson<{ prop: { id: string } }>(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Status',
		type: 'select',
		config: {
			options: [
				{ id: 'todo', label: 'To do', color: 'work' },
				{ id: 'done', label: 'Done', color: 'hobby' },
			],
		},
	});
	const flag = await getJson<{ prop: { id: string } }>(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Done?',
		type: 'checkbox',
		config: {},
	});
	// the first view by position filters to Done and sorts by title
	await getJson(page, 'PATCH', `/api/database-views/${info.database.views[0]!.id}`, {
		config: {
			filters: [{ prop: status.prop.id, op: 'is', value: 'done' }],
			sort: { prop: titleProp, dir: 'asc' },
		},
	});
	// a later view with the opposite sort must be ignored on this path
	await getJson(page, 'POST', `/api/databases/${dbId}/views`, { name: 'Other', type: 'table' });
	for (const [t, s, y] of [
		['Alpha', 'todo', false],
		['Beta', 'done', true],
		['Gamma', 'done', true],
	] as const)
		await getJson(page, 'POST', `/api/databases/${dbId}/records`, {
			values: { [titleProp]: t, [status.prop.id]: s, [flag.prop.id]: y },
		});
	await setDoc(host, [{ type: 'database', attrs: { databaseId: dbId } }]);

	await page.goto(`/pages/${host}`);
	const body = (await exportViaMenu(page)).body;
	expect(body).toContain(`## ${dbTitle}`);
	expect(body).toContain('| Name | Status | Done? |');
	expect(body).toContain('| Beta | Done | Yes |');
	expect(body).toContain('| Gamma | Done | Yes |');
	expect(body).not.toContain('| Alpha |');
	expect(body.indexOf('| Beta |')).toBeLessThan(body.indexOf('| Gamma |'));
	expect(body).not.toContain('Showing');
});

test('C5 desktop: a page with children exports its subtree as one .md, the source page first, then every descendant parent-before-child', async () => {
	const root = await createPage(`Blind28 sub root ${stamp}`);
	await setDoc(root, [para(text('root body'))]);
	const kid = await createPage(`Blind28 sub kid ${stamp}`, root);
	await setDoc(kid, [para(text('kid body'))]);
	const grand = await createPage(`Blind28 sub grand ${stamp}`, kid);
	await setDoc(grand, [para(text('grand body'))]);
	const sibling = await createPage(`Blind28 sub sibling ${stamp}`, root);
	await setDoc(sibling, [para(text('sibling body'))]);

	await page.goto(`/pages/${root}`);
	const file = await exportViaMenu(page, 'Export with sub-pages (.md)');
	expect(file.name).toBe(`Blind28 sub root ${stamp}.md`);
	expect(file.name.endsWith('.md')).toBe(true);
	expect(file.name.endsWith('.zip')).toBe(false);
	// the file name carries the source title: its body comes before the first #, with no # source section
	expect(file.body.startsWith('root body')).toBe(true);
	expect(file.body).not.toContain(`# Blind28 sub root ${stamp}`);
	const firstHash = file.body.indexOf('#');
	expect(firstHash).toBeGreaterThan(file.body.indexOf('root body'));
	const at = (t: string) => file.body.indexOf(`# ${t}`);
	expect(at(`Blind28 sub kid ${stamp}`)).toBe(firstHash); // the first # opens the first child's section
	expect(at(`Blind28 sub grand ${stamp}`)).toBeGreaterThan(at(`Blind28 sub kid ${stamp}`));
	expect(at(`Blind28 sub sibling ${stamp}`)).toBeGreaterThan(at(`Blind28 sub grand ${stamp}`));
	// every child section carries its own body
	expect(file.body).toContain(`# Blind28 sub kid ${stamp}\n\nkid body`);
	expect(file.body).toContain(`# Blind28 sub grand ${stamp}\n\ngrand body`);
	expect(file.body).toContain(`# Blind28 sub sibling ${stamp}\n\nsibling body`);
	for (const t of ['root body', 'kid body', 'grand body', 'sibling body']) expect(file.body).toContain(t);
});

test('C6 desktop: a shared page exports its own content plus only the linked/child pages the viewer can open — no hidden title leaks', async ({
	browser,
}: {
	browser: Browser;
}) => {
	const viewer = await partner(browser);
	const a = await createPage(`Blind28 share A ${stamp}`);
	const b = await createPage(`Blind28 share B ${stamp}`);
	const secret = await createPage(`Blind28 share SECRET ${stamp}`);
	const child = await createPage(`Blind28 share child ${stamp}`, a);
	await setDoc(a, [
		para(text('A body')),
		para(text('See '), { type: 'pageLink', attrs: { pageId: b } }, text(' and '), {
			type: 'pageLink',
			attrs: { pageId: secret },
		}),
	]);
	await setDoc(child, [para(text('child body'))]);
	await sharePage(a, `blind28p${stamp}`, 'view');
	await sharePage(b, `blind28p${stamp}`, 'view');

	await viewer.goto(`/pages/${a}`);
	await expect(viewer.getByText('Shared with you · view only')).toBeVisible();
	const m = await menu(viewer);
	await expect(m.getByRole('menuitem', { name: 'Export Markdown' })).toBeVisible();
	const [dl] = await Promise.all([
		viewer.waitForEvent('download'),
		m.getByRole('menuitem', { name: 'Export Markdown' }).click(),
	]);
	const body = readFileSync((await dl.path()) as string, 'utf8');
	expect(body).toContain('A body');
	expect(body).toContain(`[[Blind28 share B ${stamp}]]`);
	expect(body).toContain('Unavailable page');
	expect(body).not.toContain(`Blind28 share SECRET ${stamp}`);

	// the unshared child is left out of a subtree export for the viewer: the source body is the whole file...
	const first = await exportFetch(viewer, a, '?tree=1');
	expect(first.status).toBe(200);
	expect(first.body.startsWith('A body')).toBe(true);
	expect(first.body).not.toContain('#');
	expect(first.body).not.toContain(`# Blind28 share A ${stamp}`);
	expect(first.body).not.toContain(`Blind28 share child ${stamp}`);
	// ...and an independently shared child is a # section after the source body
	await sharePage(child, `blind28p${stamp}`, 'view');
	const second = await exportFetch(viewer, a, '?tree=1');
	expect(second.body.startsWith('A body')).toBe(true);
	expect(second.body.indexOf('A body')).toBeLessThan(second.body.indexOf('#'));
	expect(second.body).toContain(`# Blind28 share child ${stamp}\n\nchild body`);
	expect(second.body).not.toContain(`Blind28 share SECRET ${stamp}`);
});

test('C7 desktop: exporting writes nothing — revision unchanged, no journal entry (Ctrl+Z undoes the icon change, not the export), no last_opened_at write, no toast', async () => {
	const id = await createPage(`Blind28 write free ${stamp}`);
	await setDoc(id, [para(text('body stays'))]);
	// one journaled mutation, so Ctrl+Z has a previous action to undo
	await getJson(page, 'PATCH', `/api/pages/${id}`, { revision: (await docOf(id)).revision, icon: '📄' });

	await page.goto(`/pages/${id}`);
	const revision = (await docOf(id)).revision;
	const recent = async () =>
		(
			await getJson<{ pages: { id: string; lastOpenedAt: string }[] }>(page, 'GET', '/api/pages/recent?n=50')
		).pages.find((p) => p.id === id)?.lastOpenedAt;
	const opened = await recent();
	expect(opened, 'the page was opened').toBeTruthy();
	await page.waitForTimeout(1200);

	const file = await exportViaMenu(page);
	expect(file.body).toContain('body stays');

	expect(await recent(), 'export must not move last_opened_at').toBe(opened);
	expect((await docOf(id)).revision, 'export must not bump revision').toBe(revision);
	// UX audit #532: an "Exported" note is fine; it must never offer Undo (nothing was written)
	await expect(
		page.locator('.toast').getByRole('button', { name: 'Undo' }),
		'export offers no Undo',
	).toHaveCount(0);

	// Ctrl+Z undoes the previous mutation, not the export. The page editor owns Ctrl+Z on a page
	// (PageEditor.svelte: one page = the page's own history), so drive the app-wide journal from /today.
	await page.goto('/today');
	await page.waitForLoadState('networkidle'); // hydrated: the layout's keydown listener exists
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('Control+z');
	await expect(page.getByRole('status').filter({ hasText: 'Undid: Icon' })).toBeVisible();
});

test('C8 desktop: a server failure answers with the JSON error body, the page shows showError and no file is produced; an unknown page is a 404', async () => {
	const id = await createPage(`Blind28 error ${stamp}`);
	await setDoc(id, [para(text('body'))]);
	let downloads = 0;
	const onDownload = () => downloads++;
	page.on('download', onDownload);
	await page.route(EXPORT_API, (route: Route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind28 export failed' } }),
		}),
	);
	try {
		await page.goto(`/pages/${id}`);
		const m = await menu();
		await m.getByRole('menuitem', { name: 'Export Markdown' }).click();
		await expect(page.locator('.toast')).toContainText('Blind28 export failed');
		await page.waitForTimeout(300);
		expect(downloads, 'no partial file or download on an error').toBe(0);
	} finally {
		await page.unroute(EXPORT_API);
		page.off('download', onDownload);
	}

	// the real API: an id nobody can open is a JSON 404
	const missing = await exportFetch(page, 'pg_0123456789abcdef');
	expect(missing.status).toBe(404);
	expect(JSON.parse(missing.body)).toEqual({
		error: { code: 'not_found', message: 'Not found' },
	});
});

test('C10 desktop loading: the row is disabled while the file is built and one tap makes exactly one download', async () => {
	const id = await createPage(`Blind28 slow ${stamp}`);
	await setDoc(id, [para(text('slow body'))]);
	await page.goto(`/pages/${id}`);

	let downloads = 0;
	const onDownload = () => downloads++;
	page.on('download', onDownload);
	await page.route(EXPORT_API, async (route) => {
		await new Promise((r) => setTimeout(r, 1500));
		await route.continue();
	});
	try {
		const m = await menu();
		const pending = page.waitForEvent('download');
		await m.getByRole('menuitem', { name: 'Export Markdown' }).click();
		await expect(page.getByRole('menu')).toBeHidden();
		// re-open while the fetch is in flight: the row is disabled
		const m2 = await menu();
		await expect(m2.getByRole('menuitem', { name: 'Export Markdown' })).toBeDisabled();
		const dl = await pending;
		expect(dl.suggestedFilename()).toBe(`Blind28 slow ${stamp}.md`);
		// the programmatic download click also closes the menu; open it again once the file is built
		const m3 = await ensureMenu(page);
		await expect(m3.getByRole('menuitem', { name: 'Export Markdown' })).toBeEnabled();
		await closeMenu();
		await page.waitForTimeout(300);
		expect(downloads, 'one tap = one download').toBe(1);
	} finally {
		await page.unroute(EXPORT_API);
		page.off('download', onDownload);
	}
});

test('C10 desktop empty: an empty page still downloads a file with an empty body, no title line and no error', async () => {
	const id = await createPage(`Blind28 empty ${stamp}`);
	await page.goto(`/pages/${id}`);
	const file = await exportViaMenu(page);
	expect(file.name).toBe(`Blind28 empty ${stamp}.md`);
	expect(file.body).toBe('');
	// UX audit #532: the export confirms itself; still never an error
	await expect(page.locator('.toast.error')).toHaveCount(0);
	await expect(page.locator('.toast')).toContainText('Exported');
});

test("C10 desktop offline: the row is disabled with the You're offline helper", async () => {
	const id = await createPage(`Blind28 offline ${stamp}`);
	await setDoc(id, [para(text('offline body'))]);
	await page.goto(`/pages/${id}`);
	await page.context().setOffline(true);
	try {
		const m = await menu();
		await expect(m.getByText("You're offline")).toBeVisible();
		await expect(m.getByRole('menuitem', { name: 'Export Markdown' })).toBeDisabled();
	} finally {
		await page.context().setOffline(false);
	}
});
