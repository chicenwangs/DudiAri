// Blind tests for card 22 (page templates) on desktop, from its Done-when lines only:
// C1 (owner-only flag route, 403/404, reload keeps it), C2 (a template leaves the sidebar tree while its
// subpages stay under it, recent drops it), C3 (one Make/Stop row directly after Duplicate, the label follows
// the flag, the --ground pill), C4 (New page ▾ = Blank page first + My templates ▸, empty copy), C5 (from
// template makes "Untitled <name>" under Put under, content and icon copied, databases empty), C6 (template
// and copy never change each other), C7 (the copy is a page in the tree, two copies differ, the template keeps
// its flag/blocks/shares), C8 (search and /api/pages/find keep templates), C9 (both Undo paths, from-template
// journal-free), C11 (disabled while running, failed flip, offline, view-only). No builder test was opened.
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind22 ';
const PILL = "This is a template. Changing it won't change pages already made from it.";
const EMPTY = 'No templates yet. Open a page, then choose ⋯ › Save as template.';

let page: Page;
let partner: Page;
let partnerUser = '';
const made = new Set<string>();
const partnerMade = new Set<string>();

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

interface Node {
	id: string;
	title: string;
	parentId: string | null;
}
interface DTO extends Node {
	revision: number;
	icon: string | null;
	isTemplate: boolean;
	archived: boolean;
	doc: { type: 'doc'; content: { type?: string; attrs?: Record<string, unknown> }[] };
}
interface DbDTO {
	id: string;
	title: string;
	props: { id: string; name: string; type: string }[];
	views: { id: string; name: string; type: string }[];
	rows: { id: string }[];
	total: number;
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

/** undo journal straight from the e2e DB (from-template must write no row) */
function journalCount(): number {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return (db.prepare('SELECT count(*) AS n FROM undo_actions').get() as { n: number }).n;
	} finally {
		db.close();
	}
}

async function makePage(
	title: string,
	opts: { p?: Page; keep?: Set<string>; parentId?: string; icon?: string } = {},
): Promise<DTO> {
	const p = opts.p ?? page;
	const r = await api(p, 'POST', '/api/pages', { parentId: opts.parentId ?? null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: DTO }).page;
	(opts.keep ?? made).add(created.id);
	if (opts.icon) {
		const icon = await api(p, 'PATCH', `/api/pages/${created.id}`, { revision: 1, icon: opts.icon });
		expect(icon.status, JSON.stringify(icon.json)).toBe(200);
	}
	return created;
}
async function getPage(id: string): Promise<DTO> {
	const r = await api(page, 'GET', `/api/pages/${id}`);
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return (r.json as { page: DTO }).page;
}
async function tree(p: Page = page): Promise<Node[]> {
	return ((await api(p, 'GET', '/api/pages')).json as { tree: Node[] }).tree;
}
async function flag(id: string, on: boolean): Promise<Reply> {
	return api(page, 'POST', `/api/pages/${id}/template`, { on });
}
async function makeTemplate(title: string, icon = '📚'): Promise<DTO> {
	const p = await makePage(title, { icon });
	const r = await flag(p.id, true);
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return { ...p, icon, isTemplate: true };
}
/** a template with one paragraph and one database block (one property, two views, one record) */
async function templatedDb() {
	const tpl = await makeTemplate(PREFIX + 'db template');
	const dbRes = await api(page, 'POST', '/api/databases', { pageId: tpl.id, title: PREFIX + 'db' });
	expect(dbRes.status, JSON.stringify(dbRes.json)).toBe(201);
	const dbId = (dbRes.json as { database: { id: string } }).database.id;
	const prop = await api(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Status',
		type: 'select',
		config: { options: [{ id: 'opt1', label: 'Done', color: 'green' }] },
	});
	expect(prop.status, JSON.stringify(prop.json)).toBe(201);
	const view = await api(page, 'POST', `/api/databases/${dbId}/views`, { name: 'Board' });
	expect(view.status, JSON.stringify(view.json)).toBe(201);
	const rec = await api(page, 'POST', `/api/databases/${dbId}/records`, { values: {} });
	expect(rec.status, JSON.stringify(rec.json)).toBe(201);
	const doc = {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text: PREFIX + 'body text' }] },
			{ type: 'database', attrs: { databaseId: dbId } },
		],
	};
	const saved = await api(page, 'PATCH', `/api/pages/${tpl.id}`, {
		revision: (await getPage(tpl.id)).revision,
		doc,
	});
	expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	return { tpl, dbId };
}
const dbOf = (p: DTO) =>
	(p.doc.content.find((n) => n.type === 'database')?.attrs as { databaseId: string }).databaseId;

const menuButton = () => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const menu = () => page.getByRole('menu');
async function openMenu() {
	await menuButton().click();
	await expect(menu()).toBeVisible();
	return menu();
}
const treeLink = (title: string) =>
	page.locator('nav[aria-label="Pages"]').getByRole('link', { name: title });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function openNewPageMenu() {
	await page.goto('/pages');
	await page.getByRole('button', { name: 'New page ▾' }).click();
	const m = page.getByRole('menu', { name: 'New page' });
	await expect(m).toBeVisible();
	return m;
}
/** New page ▾ → My templates ▸ → <title> → Put under → Create; returns the created page */
async function fromTemplateViaMenu(title: string, parentId?: string): Promise<DTO> {
	const m = await openNewPageMenu();
	await m.getByRole('menuitem', { name: 'My templates ▸' }).click();
	const sub = page.getByRole('menu', { name: 'Templates' });
	await expect(sub).toBeVisible();
	await sub.getByRole('menuitem', { name: new RegExp(esc(title)) }).click();
	const put = page.locator('.npm select');
	await expect(put).toBeVisible();
	await expect(page.getByText(`From “${title}”`)).toBeVisible();
	if (parentId) await put.selectOption(parentId);
	const done = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/from-template'),
	);
	await page.locator('.npm').getByRole('button', { name: 'Create' }).click();
	const res = await done;
	expect(res.status(), await res.text()).toBe(201);
	const body = (await res.json()) as { page: DTO };
	made.add(body.page.id);
	await expect(page).toHaveURL(new RegExp(`/pages/${body.page.id}$`));
	return body.page;
}

async function groundColour(): Promise<string> {
	return page.evaluate(() => {
		const probe = document.createElement('p');
		probe.style.background = 'var(--ground)';
		document.body.append(probe);
		const c = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return c;
	});
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);

	// a second account for the share cases. Invite only: the open route is capped per IP and the run has used it.
	partnerUser = `b22${Date.now().toString(36).slice(-8)}`;
	partner = await (await browser.newContext()).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		const codeEl = page.locator('[role="status"] code').first();
		await expect(codeEl).toBeVisible();
		const code = (await codeEl.innerText()).trim();
		expect(code).toMatch(/^INV-/);
		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind22 partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		const skip = partner.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
	} finally {
		await inviteOnly().catch(() => {}); // leave the shared e2e DB invite-only
	}
});

test.afterAll(async () => {
	await api(page, 'PATCH', '/api/me/prefs', { features: { graph: false } }).catch(() => {});
	await page.context().close();
	await partner.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
	for (const id of [...partnerMade]) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
	partnerMade.clear();
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: the flag is owner-only (edit share 403, unseen 404) and a reload keeps it', async () => {
	const p = await makePage(PREFIX + 'C1 page');
	await page.goto(`/pages/${p.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C1 page');

	const on = await flag(p.id, true);
	expect(on.status, JSON.stringify(on.json)).toBe(200);
	expect((on.json as { page: DTO }).page.isTemplate).toBe(true);

	await page.reload();
	await expect(page.getByText(PILL, { exact: true })).toBeVisible();
	expect((await getPage(p.id)).isTemplate).toBe(true);

	// an edit share can see it but cannot flip it
	const shared = await makePage(PREFIX + 'C1 edit share');
	const share = await api(page, 'POST', `/api/shares/page/${shared.id}`, {
		username: partnerUser,
		permission: 'edit',
	});
	expect(share.status, JSON.stringify(share.json)).toBe(200);
	await partner.goto(`/pages/${shared.id}`);
	await expect(partner.getByLabel('Page title')).toHaveValue(PREFIX + 'C1 edit share');
	await partner.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	await expect(partner.getByRole('menu')).toBeVisible();
	await expect(partner.getByRole('menuitem', { name: 'Save as template' })).toHaveCount(0);
	await expect(partner.getByRole('menuitem', { name: 'Turn back into a page' })).toHaveCount(0);
	const denied = await api(partner, 'POST', `/api/pages/${shared.id}/template`, { on: true });
	expect(denied.status).toBe(403);
	expect((denied.json as { error: { message: string } }).error.message).toBe('Only the owner can do that.');
	expect((await getPage(shared.id)).isTemplate).toBe(false);

	// an id I cannot see is 404: unknown, and the partner's private page
	expect((await flag('pg_0000000000000000', true)).status).toBe(404);
	const privatePage = await makePage(PREFIX + 'C1 private', { p: partner, keep: partnerMade });
	expect((await flag(privatePage.id, true)).status).toBe(404);

	// clearing it persists too
	expect((await flag(p.id, false)).status).toBe(200);
	await page.reload();
	await expect(page.getByText(PILL, { exact: true })).toHaveCount(0);
	expect((await getPage(p.id)).isTemplate).toBe(false);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: Make template removes the page from the sidebar, a fresh load and recent; its subpage stays under it', async () => {
	const parent = await makePage(PREFIX + 'C2 parent');
	const child = await makePage(PREFIX + 'C2 child', { parentId: parent.id });
	await page.goto(`/pages/${parent.id}`);
	await expect(treeLink(PREFIX + 'C2 parent')).toBeVisible();

	await openMenu();
	const done = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith(`/api/pages/${parent.id}/template`),
	);
	await menu().getByRole('menuitem', { name: 'Save as template' }).click();
	expect((await done).status()).toBe(200);
	await expect(page.locator('.toast')).toContainText('Saved as template');

	await expect(treeLink(PREFIX + 'C2 parent')).toHaveCount(0);
	// the subpage keeps its parent id; it never shows as a root row while the parent is hidden
	const nodes = await tree();
	expect(nodes.map((n) => n.id)).not.toContain(parent.id);
	expect(nodes.find((n) => n.id === child.id)?.parentId).toBe(parent.id);
	await expect(treeLink(PREFIX + 'C2 child')).toHaveCount(0);

	await page.reload();
	await expect(treeLink(PREFIX + 'C2 parent')).toHaveCount(0);
	expect((await tree()).map((n) => n.id)).not.toContain(parent.id);

	const recent = (await api(page, 'GET', '/api/pages/recent?n=20')).json as { pages: Node[] };
	expect(recent.pages.map((n) => n.id)).not.toContain(parent.id);
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: exactly one Make/Stop row directly after Duplicate, the label follows the flag, and the --ground pill shows', async () => {
	const p = await makePage(PREFIX + 'C3 page');
	await page.goto(`/pages/${p.id}`);

	let items = await openMenu().then((m) => m.getByRole('menuitem'));
	let labels = await items.allInnerTexts();
	const dup = labels.findIndex((t) => t === 'Duplicate');
	expect(dup, labels.join(' | ')).toBeGreaterThanOrEqual(0);
	expect(labels.filter((t) => t === 'Save as template' || t === 'Turn back into a page')).toEqual([
		'Save as template',
	]);
	expect(labels[dup + 1]).toBe('Save as template');
	expect(labels[dup + 2]).toBe('Show links around this page');
	// the second group starts with Duplicate, after a rule
	expect(await items.nth(dup).evaluate((n) => n.previousElementSibling?.getAttribute('role'))).toBe(
		'separator',
	);

	const done = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/template'));
	await items.nth(dup + 1).click();
	expect((await done).status()).toBe(200);
	const pill = page.getByText(PILL, { exact: true });
	await expect(pill).toBeVisible();
	expect(await pill.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await groundColour());

	items = await openMenu().then((m) => m.getByRole('menuitem'));
	labels = await items.allInnerTexts();
	const dup2 = labels.findIndex((t) => t === 'Duplicate');
	expect(labels.filter((t) => t === 'Save as template' || t === 'Turn back into a page')).toEqual([
		'Turn back into a page',
	]);
	expect(labels[dup2 + 1]).toBe('Turn back into a page');
	await items.nth(dup2 + 1).click();
	await expect(pill).toHaveCount(0);
	labels = await openMenu().then((m) => m.getByRole('menuitem').allInnerTexts());
	expect(labels.filter((t) => t === 'Save as template' || t === 'Turn back into a page')).toEqual([
		'Save as template',
	]);
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: New page ▾ is Blank page first + My templates ▸, the empty copy, then the template rows', async () => {
	let m = await openNewPageMenu();
	expect(await m.getByRole('menuitem').allInnerTexts()).toEqual([
		'Blank page',
		'My templates ▸',
		'Import Markdown…',
		'Ready-made templates ▸',
	]);
	await m.getByRole('menuitem', { name: 'My templates ▸' }).click();
	const sub = page.getByRole('menu', { name: 'Templates' });
	await expect(sub).toBeVisible();
	await expect(sub.getByText(EMPTY, { exact: true })).toBeVisible();
	expect(await sub.getByRole('menuitem').count()).toBe(0);

	// Blank page creates and opens one
	const blank = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/pages',
	);
	await m.getByRole('menuitem', { name: 'Blank page' }).click();
	const created = (await (await blank).json()) as { page: DTO };
	made.add(created.page.id);
	await expect(page).toHaveURL(new RegExp(`/pages/${created.page.id}$`));
	await expect(page.getByLabel('Page title')).toHaveValue('');

	// a template shows its icon + title in the submenu
	const tpl = await makeTemplate(PREFIX + 'C4 listed');
	m = await openNewPageMenu();
	await m.getByRole('menuitem', { name: 'My templates ▸' }).click();
	await expect(page.getByRole('menu', { name: 'Templates' })).toBeVisible();
	const row = page.getByRole('menuitem', { name: new RegExp(esc(PREFIX + 'C4 listed')) });
	await expect(row).toBeVisible();
	expect(await row.innerText()).toContain('📚');
	expect(await page.getByRole('menu', { name: 'Templates' }).locator('.empty')).toHaveCount(0);
	await expect(tpl.isTemplate).toBe(true);
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: From template creates "Untitled <name>" under Put under and opens it with the content; databases are empty', async () => {
	const target = await makePage(PREFIX + 'C5 link target');
	const under = await makePage(PREFIX + 'C5 put under');
	const { tpl, dbId } = await templatedDb();
	const share = await api(page, 'POST', `/api/shares/page/${tpl.id}`, {
		username: partnerUser,
		permission: 'view',
	});
	expect(share.status, JSON.stringify(share.json)).toBe(200);
	const child = await makePage(PREFIX + 'C5 child', { parentId: tpl.id });
	const linkDoc = await api(page, 'PATCH', `/api/pages/${tpl.id}`, {
		revision: (await getPage(tpl.id)).revision,
		doc: {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: PREFIX + 'C5 copied text' }] },
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'see ' },
						{ type: 'pageLink', attrs: { pageId: target.id } },
					],
				},
				{ type: 'database', attrs: { databaseId: dbId } },
			],
		},
	});
	expect(linkDoc.status, JSON.stringify(linkDoc.json)).toBe(200);

	const copy = await fromTemplateViaMenu(PREFIX + 'db template', under.id);
	expect(copy.title).toBe(`Untitled ${PREFIX}db template`);
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${PREFIX}db template`);
	expect(copy.parentId).toBe(under.id);
	expect(copy.isTemplate).toBe(false);
	expect(copy.icon).toBe('📚');
	await expect(page.getByRole('button', { name: 'Page icon 📚' })).toBeVisible();

	// blocks and the page link came along; the database block points at the copy's own database
	const editor = page.getByLabel('Page content');
	await expect(editor).toContainText(PREFIX + 'C5 copied text');
	await expect(editor.locator('a.pl')).toHaveAttribute('href', `/pages/${target.id}`);
	const copyDb = dbOf(await getPage(copy.id));
	expect(copyDb).not.toBe(dbId);

	const schema = (await api(page, 'GET', `/api/databases/${copyDb}`)).json as { database: DbDTO };
	expect(schema.database.title).toBe(PREFIX + 'db');
	expect(schema.database.props.map((p) => p.name)).toEqual(['Name', 'Status']);
	expect(schema.database.views.map((v) => v.name)).toEqual(['Table', 'Board']);
	expect(schema.database.rows).toEqual([]);
	expect(schema.database.total).toBe(0);
	const source = (await api(page, 'GET', `/api/databases/${dbId}`)).json as { database: DbDTO };
	expect(source.database.total).toBe(1); // the template keeps its record

	// child pages and shares are not copied
	expect((await tree()).find((n) => n.id === child.id)?.parentId).toBe(tpl.id);
	expect((await tree()).filter((n) => n.parentId === copy.id)).toEqual([]);
	const copyShares = (await api(page, 'GET', `/api/shares/page/${copy.id}`)).json as { shares: unknown[] };
	expect(copyShares.shares).toEqual([]);
	const tplShares = (await api(page, 'GET', `/api/shares/page/${tpl.id}`)).json as { shares: unknown[] };
	expect(tplShares.shares).toHaveLength(1);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: editing the template after a copy leaves the copy alone on reload, and the reverse', async () => {
	const { tpl, dbId } = await templatedDb();
	const r = await api(page, 'POST', `/api/pages/${tpl.id}/from-template`, { parentId: null });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const copy = (r.json as { page: DTO }).page;
	made.add(copy.id);
	const copyBefore = await getPage(copy.id);
	const copyDb = dbOf(copyBefore);
	await page.goto(`/pages/${copy.id}`);
	await expect(page.getByLabel('Page content')).toContainText(PREFIX + 'body text');

	// edit the template: title, body, database title + schema
	const t1 = await api(page, 'PATCH', `/api/pages/${tpl.id}`, {
		revision: (await getPage(tpl.id)).revision,
		title: PREFIX + 'C6 template edited',
	});
	expect(t1.status).toBe(200);
	const t2 = await api(page, 'PATCH', `/api/pages/${tpl.id}`, {
		revision: (await getPage(tpl.id)).revision,
		doc: {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: PREFIX + 'C6 NEW template body' }] },
				{ type: 'database', attrs: { databaseId: dbId } },
			],
		},
	});
	expect(t2.status).toBe(200);
	expect((await api(page, 'PATCH', `/api/databases/${dbId}`, { title: PREFIX + 'C6 renamed' })).status).toBe(
		200,
	);
	const prop = await api(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Later',
		type: 'text',
		config: {},
	});
	expect(prop.status).toBe(201);

	await page.reload();
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${PREFIX}db template`);
	await expect(page.getByLabel('Page content')).toContainText(PREFIX + 'body text');
	await expect(page.getByLabel('Page content')).not.toContainText('NEW template body');
	const copyAfter = await getPage(copy.id);
	expect(copyAfter.title).toBe(copyBefore.title);
	expect(JSON.stringify(copyAfter.doc)).toBe(JSON.stringify(copyBefore.doc));
	const copySchema = (await api(page, 'GET', `/api/databases/${copyDb}`)).json as { database: DbDTO };
	expect(copySchema.database.title).toBe(PREFIX + 'db');
	expect(copySchema.database.props.map((p) => p.name)).toEqual(['Name', 'Status']);

	// edit the copy: the template stays as the edits above left it
	const tplBefore = await getPage(tpl.id);
	const tplSchemaBefore = (await api(page, 'GET', `/api/databases/${dbId}`)).json as { database: DbDTO };
	expect(
		(
			await api(page, 'PATCH', `/api/pages/${copy.id}`, {
				revision: (await getPage(copy.id)).revision,
				title: PREFIX + 'C6 copy edited',
			})
		).status,
	).toBe(200);
	const c2 = await api(page, 'PATCH', `/api/pages/${copy.id}`, {
		revision: (await getPage(copy.id)).revision,
		doc: {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: PREFIX + 'C6 copy body' }] },
				{ type: 'database', attrs: { databaseId: copyDb } },
			],
		},
	});
	expect(c2.status).toBe(200);
	const copyProp = await api(page, 'POST', `/api/databases/${copyDb}/properties`, {
		name: 'CopyOnly',
		type: 'text',
		config: {},
	});
	expect(copyProp.status).toBe(201);

	const tplAfter = await getPage(tpl.id);
	expect(tplAfter.title).toBe(tplBefore.title);
	expect(JSON.stringify(tplAfter.doc)).toBe(JSON.stringify(tplBefore.doc));
	const tplSchemaAfter = (await api(page, 'GET', `/api/databases/${dbId}`)).json as { database: DbDTO };
	expect(tplSchemaAfter.database.props.map((p) => p.name)).toEqual(
		tplSchemaBefore.database.props.map((p) => p.name),
	);
	expect(tplSchemaAfter.database.title).toBe(PREFIX + 'C6 renamed');
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: the copy is not a template and sits in the tree; a second copy differs; the template keeps its flag, blocks and shares', async () => {
	const { tpl } = await templatedDb();
	await api(page, 'POST', `/api/shares/page/${tpl.id}`, { username: partnerUser, permission: 'view' });
	const tplDoc = JSON.stringify((await getPage(tpl.id)).doc);

	const one = await fromTemplateViaMenu(PREFIX + 'db template');
	expect(one.isTemplate).toBe(false);
	await expect(treeLink(one.title)).toBeVisible();

	const second = await api(page, 'POST', `/api/pages/${tpl.id}/from-template`, { parentId: null });
	expect(second.status).toBe(201);
	const two = (second.json as { page: DTO }).page;
	made.add(two.id);
	expect(two.id).not.toBe(one.id);
	expect(two.isTemplate).toBe(false);
	expect(two.title).toBe(one.title);
	await page.goto('/pages');
	await expect(treeLink(one.title)).toHaveCount(2); // both copies are root pages with the same title

	const after = await getPage(tpl.id);
	expect(after.isTemplate).toBe(true);
	expect(JSON.stringify(after.doc)).toBe(tplDoc);
	expect((await tree()).map((n) => n.id)).not.toContain(tpl.id);
	const shares = (await api(page, 'GET', `/api/shares/page/${tpl.id}`)).json as { shares: unknown[] };
	expect(shares.shares).toHaveLength(1);

	// the source template still shows its pill after two copies; a copy's own page never does
	await page.goto(`/pages/${tpl.id}`);
	await expect(page.getByText(PILL, { exact: true })).toBeVisible();
	await page.goto(`/pages/${one.id}`);
	await expect(page.getByText(PILL, { exact: true })).toHaveCount(0);

	// independent: trashing one copy keeps the other
	expect((await api(page, 'DELETE', `/api/pages/${one.id}`)).status).toBe(200);
	expect((await api(page, 'GET', `/api/pages/${one.id}`)).status).toBe(404);
	expect((await api(page, 'GET', `/api/pages/${two.id}`)).status).toBe(200);
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: the header search finds a template by title and body and opens it with the pill; /api/pages/find returns it', async () => {
	const tpl = await makeTemplate(PREFIX + 'C8 discoverable');
	const body = await api(page, 'PATCH', `/api/pages/${tpl.id}`, {
		revision: (await getPage(tpl.id)).revision,
		doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'blind22c8haystack' }] }] }, // prettier-ignore
	});
	expect(body.status).toBe(200);

	const found = (await api(page, 'GET', '/api/pages/find?q=Blind22%20C8%20discoverable')).json as {
		hits: { id: string }[];
	};
	expect(found.hits.map((h) => h.id)).toContain(tpl.id);

	await page.goto('/pages');
	await page.getByRole('button', { name: /^Search/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Search and go' });
	await expect(dialog).toBeVisible();
	const input = dialog.getByRole('combobox', { name: 'Search' });
	await input.fill('blind22c8haystack');
	const hit = dialog.getByRole('option').filter({ hasText: PREFIX + 'C8 discoverable' });
	await expect(hit).toBeVisible();
	await hit.click();
	await expect(page).toHaveURL(new RegExp(`/pages/${tpl.id}$`));
	await expect(page.getByText(PILL, { exact: true })).toBeVisible();

	await page.getByRole('button', { name: /^Search/ }).click();
	await expect(dialog).toBeVisible();
	await dialog.getByRole('combobox', { name: 'Search' }).fill('C8 discoverable');
	await expect(dialog.getByRole('option').filter({ hasText: PREFIX + 'C8 discoverable' })).toBeVisible();
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: the flag toast Undo sets the flag back; Created from template · Undo trashes the copy and adds no journal row of its own', async () => {
	const p = await makePage(PREFIX + 'C9 flag');
	await page.goto(`/pages/${p.id}`);

	const on = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/template'));
	await (await openMenu()).getByRole('menuitem', { name: 'Save as template' }).click();
	expect((await on).status()).toBe(200);
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Saved as template');
	const undo = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/undo',
	);
	await toast.getByRole('button', { name: 'Undo' }).click();
	expect((await undo).status()).toBe(200);
	expect((await getPage(p.id)).isTemplate).toBe(false);
	await expect(treeLink(PREFIX + 'C9 flag')).toBeVisible();

	// Stop being a template → Undo sets it back on
	const on2 = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/template'));
	await (await openMenu()).getByRole('menuitem', { name: 'Save as template' }).click();
	expect((await on2).status()).toBe(200);
	await expect(page.getByText(PILL, { exact: true })).toBeVisible();
	const off = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/template'));
	await (await openMenu()).getByRole('menuitem', { name: 'Turn back into a page' }).click();
	expect((await off).status()).toBe(200);
	expect((await getPage(p.id)).isTemplate).toBe(false);
	const offUndo = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/undo',
	);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	expect((await offUndo).status()).toBe(200);
	expect((await getPage(p.id)).isTemplate).toBe(true);

	// from template (no database): one journal row for the create; the toast Undo = DELETE to Trash, no new row
	await makeTemplate(PREFIX + 'C9 template');
	await page.goto('/pages');
	const before = journalCount();
	const run = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/from-template'),
	);
	await page.getByRole('button', { name: 'New page ▾' }).click();
	await page
		.getByRole('menu', { name: 'New page' })
		.getByRole('menuitem', { name: 'My templates ▸' })
		.click();
	await page
		.getByRole('menu', { name: 'Templates' })
		.getByRole('menuitem', { name: new RegExp(esc(PREFIX + 'C9 template')) })
		.click();
	await page.locator('.npm').getByRole('button', { name: 'Create' }).click();
	const res = await run;
	expect(res.status()).toBe(201);
	const copy = ((await res.json()) as { page: DTO }).page;
	made.add(copy.id);
	await expect(page.locator('.toast')).toContainText('Created from template');
	expect(journalCount()).toBe(before + 1);

	const deleted = page.waitForResponse(
		(r) => r.request().method() === 'DELETE' && r.url().endsWith(`/api/pages/${copy.id}`),
	);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	expect((await deleted).status()).toBe(200);
	// the copy's own route is left first (the page is in Trash now): no 404 under the toast
	await expect(page).toHaveURL(/\/pages$/);
	expect(journalCount()).toBe(before + 1);
	expect((await api(page, 'GET', `/api/pages/${copy.id}`)).status).toBe(404);
	await page.goto('/pages/trash');
	await expect(page.locator('.row', { hasText: 'Untitled ' + PREFIX + 'C9 template' })).toBeVisible();
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 desktop: a running flip disables its row (double tap = one change), a failed flip keeps the old flag; offline; view-only', async () => {
	const p = await makePage(PREFIX + 'C11 states');
	await page.goto(`/pages/${p.id}`);
	const url = `/api/pages/${p.id}/template`;

	// loading: the row is disabled while the request runs and a second tap changes nothing
	const slow = async (route: Route) => {
		if (route.request().method() !== 'POST') return route.continue();
		await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	};
	await page.route(url, slow);
	try {
		const row = (await openMenu()).getByRole('menuitem', { name: 'Save as template' });
		const done = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(url));
		const journal = journalCount();
		await row.click();
		await expect(row).toBeDisabled();
		await row.dispatchEvent('click');
		expect((await done).status()).toBe(200);
		expect((await getPage(p.id)).isTemplate).toBe(true);
		expect(journalCount()).toBe(journal + 1); // exactly one flag change
		await expect(page.locator('.toast')).toContainText('Saved as template');
	} finally {
		await page.unroute(url, slow);
	}
	expect((await flag(p.id, false)).status).toBe(200);
	await page.reload();

	// error: the old flag stays and the usual error toast shows
	const fail = (r: Route) =>
		r.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind22 failed flip.' } }),
		});
	await page.route(url, fail);
	try {
		await (await openMenu()).getByRole('menuitem', { name: 'Save as template' }).click();
		const alert = page.locator('.toast.error');
		await expect(alert).toBeVisible();
		await expect(alert).toHaveAttribute('role', 'alert');
		await expect(alert).toContainText('Blind22 failed flip.');
	} finally {
		await page.unroute(url, fail);
	}
	await page.reload();
	expect((await getPage(p.id)).isTemplate).toBe(false);
	await expect(page.getByText(PILL, { exact: true })).toHaveCount(0);
	await expect(treeLink(PREFIX + 'C11 states')).toBeVisible();

	// offline: the real path — the toast stays, the flag does not change and nothing is journaled
	const journal = journalCount();
	const urlBefore = page.url();
	await page.context().setOffline(true);
	try {
		await (await openMenu()).getByRole('menuitem', { name: 'Save as template' }).click();
		const alert = page.locator('.toast.error');
		await expect(alert).toBeVisible();
		await expect(alert).toContainText("You're offline. Not saved.");
		// the toast survives the moment after: a failed refresh must not reload the document under it
		await page.waitForTimeout(700);
		await expect(alert).toBeVisible();
		await expect(page).toHaveURL(urlBefore);
		await expect(page.getByText(PILL, { exact: true })).toHaveCount(0);
	} finally {
		await page.context().setOffline(false);
	}
	expect(journalCount()).toBe(journal); // no journal row for a write that never happened
	await page.reload();
	expect((await getPage(p.id)).isTemplate).toBe(false);

	// view-only: no Make/Stop, no From template row, but the shared template still shows its pill
	const viewTpl = await makeTemplate(PREFIX + 'C11 shared template');
	await api(page, 'POST', `/api/shares/page/${viewTpl.id}`, { username: partnerUser, permission: 'view' });
	await partner.goto(`/pages/${viewTpl.id}`);
	await expect(partner.getByLabel('Page title')).toHaveValue(PREFIX + 'C11 shared template');
	await expect(partner.getByText(PILL, { exact: true })).toBeVisible();
	await partner.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	await expect(partner.getByRole('menu')).toBeVisible();
	await expect(partner.getByRole('menuitem', { name: /Save as template|Turn back into a page/ })).toHaveCount(
		0,
	);
	await partner.keyboard.press('Escape');
	await partner.getByRole('button', { name: 'New page ▾' }).click();
	await partner
		.getByRole('menu', { name: 'New page' })
		.getByRole('menuitem', { name: 'My templates ▸' })
		.click();
	const sub = partner.getByRole('menu', { name: 'Templates' });
	await expect(sub.getByText(EMPTY, { exact: true })).toBeVisible();
	await expect(
		sub.getByRole('menuitem', { name: new RegExp(esc(PREFIX + 'C11 shared template')) }),
	).toHaveCount(0);
});
