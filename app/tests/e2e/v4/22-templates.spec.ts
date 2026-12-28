// Card 22 (D-V4-34, DESIGN §2.6, §3, boards D-P5 / D-P5b): page templates on desktop — the menu row directly
// after Duplicate, the header pill, the tree/Recents exit with search staying open, New page ▾ (Blank page,
// My templates ▸, Put under), a copy titled "Untitled <name>" that the template never changes, and Undo.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
/** pages this file makes: trashed after each test so the empty-template case never depends on file order */
const made = new Set<string>();
async function mkPage(page: Page, title: string, content?: unknown[], parentId: string | null = null) {
	const r = await api(page, 'POST', '/api/pages', { parentId, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	made.add(id);
	if (content) {
		expect(
			(await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content } })).s,
		).toBe(200);
	}
	return id;
}
/** owner-only flip through the real route */
const flag = async (page: Page, id: string, on: boolean) => {
	const r = await api(page, 'POST', `/api/pages/${id}/template`, { on });
	expect(r.s).toBe(200);
	return id;
};
const menu = (page: Page) => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const treeLinks = (page: Page) => page.getByRole('tree').getByRole('link');
const pill = (page: Page) =>
	page.getByText("This is a template. Changing it won't change pages already made from it.");
const flipRow = (page: Page) =>
	page.getByRole('menuitem', { name: /^(Save as template|Turn back into a page)$/ });
const newPage = (page: Page) => page.getByRole('button', { name: 'New page ▾', exact: true });

/** a second account, the way the e2e suite makes one: invite-only for a moment, one code, then /signup */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `tplpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Tpl Partner');
	await p2.fill('#np', 'tpl partner phrase');
	await p2.fill('#cp', 'tpl partner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterEach(async ({ page }) => {
	for (const id of made) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

// first in the file: no test above makes a template, so this account has none (the run starts on a fresh DB)
test('C4 New page ▾: Blank page first, then My templates ▸; with none it says how to make one', async ({
	page,
}) => {
	await page.goto('/pages');
	await newPage(page).click();
	const pop = page.getByRole('menu', { name: 'New page' });
	await expect(pop).toBeVisible();
	const rows = await pop.getByRole('menuitem').allInnerTexts();
	expect(rows[0]).toBe('Blank page');
	expect(rows[1]).toBe('My templates ▸');
	await pop.getByRole('menuitem', { name: 'My templates ▸' }).click();
	await expect(
		pop.getByText('No templates yet. Open a page, then choose ⋯ › Save as template.'),
	).toBeVisible();
	await page.screenshot({ path: 'test-results/v4-22-new-page-empty.png' });
	// Blank page makes a page and opens it
	await pop.getByRole('menuitem', { name: 'Blank page' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	made.add(new URL(page.url()).pathname.split('/').pop() as string);
	await expect(page.getByLabel('Page title')).toHaveValue('');
});

test('C3 Make template sits directly after Duplicate in the second group; the label and the pill follow the flag', async ({
	page,
}) => {
	const title = `Tpl c3 ${stamp()}`;
	const id = await mkPage(page, title);
	await api(page, 'PUT', '/api/page-shortcuts', { ids: [id] }); // one pin to lose
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	const names = (await page.getByRole('menuitem').allInnerTexts()).map((n) => n.trim());
	const dup = names.indexOf('Duplicate');
	expect(dup).toBeGreaterThanOrEqual(0);
	expect(names[dup + 1]).toBe('Save as template');
	await expect(flipRow(page)).toBeEnabled();
	await page.getByRole('menuitem', { name: 'Save as template' }).click();
	const toast = page.getByRole('status').filter({ hasText: 'Saved as template' });
	await expect(toast).toBeVisible();
	await expect(toast).toContainText('removed from header pins'); // D-V4-34: pins go, and the toast says so
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	// the --ground pill above the title
	await expect(pill(page)).toBeVisible();
	const bg = await pill(page).evaluate((n) => getComputedStyle(n).backgroundColor);
	expect(bg).not.toBe('rgba(0, 0, 0, 0)');
	// the menu now offers the inverse, in the same slot; a template has no reorder rows (card 22 review)
	await menu(page).click();
	const after = (await page.getByRole('menuitem').allInnerTexts()).map((n) => n.trim());
	expect(after[after.indexOf('Duplicate') + 1]).toBe('Turn back into a page');
	await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveCount(0);
	await expect(page.getByRole('menuitem', { name: 'Move down' })).toHaveCount(0);
	await page.getByRole('menuitem', { name: 'Turn back into a page' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Turned back into a page' })).toBeVisible();
	await expect(pill(page)).toHaveCount(0);
	// a reload keeps the flag off
	await page.reload();
	await expect(pill(page)).toHaveCount(0);
});

test('C2 Make template leaves the sidebar tree at once and on a fresh load; its subpages never become root rows', async ({
	page,
}) => {
	const title = `Tpl c2 ${stamp()}`;
	const kidTitle = `Tpl c2 kid ${stamp()}`;
	const id = await mkPage(page, title);
	await mkPage(page, kidTitle, undefined, id);
	await page.goto(`/pages/${id}`);
	await expect(treeLinks(page).filter({ hasText: title })).toHaveCount(1);
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Save as template' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Saved as template' })).toBeVisible();
	await expect(treeLinks(page).filter({ hasText: title })).toHaveCount(0);
	// a fresh load's tree hides it too, and the child keeps its parent id (no top-level row)
	await page.reload();
	await expect(pill(page)).toBeVisible();
	await expect(treeLinks(page).filter({ hasText: title })).toHaveCount(0);
	await expect(treeLinks(page).filter({ hasText: kidTitle })).toHaveCount(0);
});

test('C5 My templates ▸ creates "Untitled <name>" under the chosen Put under and opens it with the template content', async ({
	page,
}) => {
	const name = `Tpl c5 ${stamp()}`;
	const t = await mkPage(page, name, [p('Template body words')]);
	await flag(page, t, true);
	const parentTitle = `Tpl c5 parent ${stamp()}`;
	const parent = await mkPage(page, parentTitle);
	await page.goto('/pages');
	await newPage(page).click();
	const pop = page.getByRole('menu', { name: 'New page' });
	await pop.getByRole('menuitem', { name: 'My templates ▸' }).click();
	await pop.getByRole('menuitem', { name }).click();
	await expect(pop.getByLabel('Put under')).toBeVisible();
	await pop.getByLabel('Put under').selectOption(parent);
	await pop.getByRole('button', { name: 'Create' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${name}`);
	await expect(page.getByLabel('Page content')).toContainText('Template body words');
	await expect(pill(page)).toHaveCount(0); // the copy is a normal page
	// it sits under the chosen page
	const copyId = new URL(page.url()).pathname.split('/').pop() as string;
	made.add(copyId);
	const copy = (await api(page, 'GET', `/api/pages/${copyId}`)).j as { page: { parentId: string | null } };
	expect(copy.page.parentId).toBe(parent);
});

test('C8 the template stays searchable on title and body; the result opens it with the pill', async ({
	page,
}) => {
	const name = `Tpl c8 ${stamp()}`;
	const id = await mkPage(page, name, [p('hiddenbodyword')]);
	await flag(page, id, true);
	await page.goto('/pages');
	await page
		.getByRole('banner')
		.getByRole('button', { name: /^Search/ })
		.click();
	const pal = page.getByRole('dialog', { name: 'Search and go' });
	await expect(pal).toBeVisible();
	await pal.getByRole('combobox', { name: 'Search' }).fill('hiddenbodyword');
	const hit = pal.getByRole('option').filter({ hasText: name });
	await expect(hit.first()).toBeVisible();
	await hit.first().click();
	await expect(page).toHaveURL(new RegExp(`/pages/${id}$`));
	await expect(pill(page)).toBeVisible();
});

test('C9 Undo flips the flag back; Created from template · Undo trashes the copy', async ({ page }) => {
	const name = `Tpl c9 ${stamp()}`;
	const id = await mkPage(page, name, [p('copy me')]);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Save as template' }).click();
	const flipToast = page.getByRole('status').filter({ hasText: 'Saved as template' });
	await expect(flipToast).toBeVisible();
	await flipToast.getByRole('button', { name: 'Undo' }).click();
	await expect(pill(page)).toHaveCount(0);
	expect(
		((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { isTemplate: boolean } }).page.isTemplate,
	).toBe(false);
	// back to a template, then make a copy and undo the copy
	await flag(page, id, true);
	await page.reload();
	await page.goto('/pages');
	await newPage(page).click();
	const pop = page.getByRole('menu', { name: 'New page' });
	await pop.getByRole('menuitem', { name: 'My templates ▸' }).click();
	await pop.getByRole('menuitem', { name }).click();
	await pop.getByRole('button', { name: 'Create' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const copyId = new URL(page.url()).pathname.split('/').pop() as string;
	made.add(copyId);
	const copyToast = page.getByRole('status').filter({ hasText: 'Created from template' });
	await expect(copyToast.getByRole('button', { name: 'Undo' })).toBeVisible();
	// leave the page first (client-side, so the toast survives): Undo trashes the copy, a load on it would 404
	await page.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('link', { name: 'Pages', exact: true }).click(); // prettier-ignore
	await expect(page).toHaveURL(/\/pages$/);
	await copyToast.getByRole('button', { name: 'Undo' }).click();
	expect((await api(page, 'GET', `/api/pages/${copyId}`)).s).toBe(404); // trashed, not hard-deleted
	await page.goto('/pages/trash');
	await expect(page.getByText(`Untitled ${name}`)).toBeVisible();
	// the template itself is untouched
	expect(
		((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { isTemplate: boolean } }).page.isTemplate,
	).toBe(true);
});

test('C9 Created from template · Undo while the copy is open lands on a real page, not the copy 404', async ({
	page,
}) => {
	const name = `Tpl undo ${stamp()}`;
	const id = await mkPage(page, name);
	await flag(page, id, true);
	await page.goto('/pages');
	await newPage(page).click();
	const pop = page.getByRole('menu', { name: 'New page' });
	await pop.getByRole('menuitem', { name: 'My templates ▸' }).click();
	await pop.getByRole('menuitem', { name }).click();
	await pop.getByRole('button', { name: 'Create' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const copyId = new URL(page.url()).pathname.split('/').pop() as string;
	made.add(copyId);
	const toast = page.getByRole('status').filter({ hasText: 'Created from template' });
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await toast.getByRole('button', { name: 'Undo' }).click();
	// the copy is in Trash now: Undo leaves its own route for Pages before the refresh (card 22 review)
	await expect(page).toHaveURL(/\/pages$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Pages' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Not found' })).toHaveCount(0);
	expect((await api(page, 'GET', `/api/pages/${copyId}`)).s).toBe(404);
	await expect(treeLinks(page).filter({ hasText: `Untitled ${name}` })).toHaveCount(0);
});

test('C6 editing the template after a copy exists leaves the copy alone; editing the copy leaves the template alone', async ({
	page,
}) => {
	const name = `Tpl c6 ${stamp()}`;
	const id = await mkPage(page, name, [p('original template text')]);
	await flag(page, id, true);
	const copy = (await api(page, 'POST', `/api/pages/${id}/from-template`, { parentId: null })).j as {
		page: { id: string };
	};
	const copyId = copy.page.id;
	made.add(copyId);
	// edit the template, reload the copy
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: ((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { revision: number } }).page.revision, title: `${name} v2`, doc: { type: 'doc', content: [p('changed template text')] } })).s).toBe(200); // prettier-ignore
	await page.goto(`/pages/${copyId}`);
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${name}`);
	await expect(page.getByLabel('Page content')).toContainText('original template text');
	await expect(page.getByLabel('Page content')).not.toContainText('changed template text');
	// edit the copy, the template stays as it was
	expect((await api(page, 'PATCH', `/api/pages/${copyId}`, { revision: ((await api(page, 'GET', `/api/pages/${copyId}`)).j as { page: { revision: number } }).page.revision, title: 'Mine now', doc: { type: 'doc', content: [p('copy only text')] } })).s).toBe(200); // prettier-ignore
	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(`${name} v2`);
	await expect(page.getByLabel('Page content')).toContainText('changed template text');
	await expect(pill(page)).toBeVisible(); // still a template
});

test('C11 a double tap makes one change; a failed flip keeps the old flag; offline is the usual toast', async ({
	page,
}) => {
	const name = `Tpl c11 ${stamp()}`;
	const id = await mkPage(page, name);
	const slow = async (route: import('@playwright/test').Route) => {
		await new Promise((r) => setTimeout(r, 600));
		await route.continue();
	};
	const pred = (url: URL) => url.pathname.endsWith(`/api/pages/${id}/template`);
	await page.route(pred, slow);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	const row = page.getByRole('menuitem', { name: 'Save as template' });
	await row.evaluate((b) => ((b as HTMLButtonElement).click(), (b as HTMLButtonElement).click()));
	await expect(row).toBeDisabled();
	await expect(page.getByRole('status').filter({ hasText: 'Saved as template' })).toBeVisible();
	// one request: one Undo puts the flag back
	await page
		.getByRole('status')
		.filter({ hasText: 'Saved as template' })
		.getByRole('button', { name: 'Undo' })
		.click();
	await expect(pill(page)).toHaveCount(0);
	await page.unroute(pred, slow);
	// a failed flip: the row comes back and no pill appears
	const fail = (route: import('@playwright/test').Route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Disk full' } }),
		});
	await page.route(pred, fail);
	await page.reload();
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Save as template' }).click();
	await expect(page.getByRole('alert')).toContainText('Disk full');
	await expect(pill(page)).toHaveCount(0);
	expect(
		((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { isTemplate: boolean } }).page.isTemplate,
	).toBe(false);
	await page.unroute(pred, fail);
	// offline: the usual toast, nothing queued
	await page.context().setOffline(true);
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Save as template' }).click();
	await expect(page.getByRole('alert')).toContainText("You're offline");
	await page.context().setOffline(false);
	await page.reload();
	await menu(page).click();
	await expect(page.getByRole('menuitem', { name: 'Save as template' })).toBeVisible();
	await expect(pill(page)).toHaveCount(0);
});

test('C3/C11 Make template is hidden on archived pages and on database record pages', async ({ page }) => {
	const title = `Tpl hidden ${stamp()}`;
	const id = await mkPage(page, title);
	expect((await api(page, 'POST', `/api/pages/${id}/archive`)).s).toBe(200);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
	await expect(flipRow(page)).toHaveCount(0);
	// a record page of a database
	const db = (await api(page, 'POST', '/api/databases', { title: `Tpl db ${stamp()}` })).j as {
		database: { id: string; pageId: string };
	};
	made.add(db.database.pageId); // trashes the record page with it
	const row = (await api(page, 'POST', `/api/databases/${db.database.id}/records`, {})).j as {
		row: { id: string };
	};
	const rec = (await api(page, 'POST', `/api/database-records/${row.row.id}/page`)).j as { pageId: string };
	await page.goto(`/pages/${rec.pageId}`);
	await menu(page).click();
	await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
	await expect(flipRow(page)).toHaveCount(0);
});

test('C1 a page shared with me with an edit share is never offered Make template and the request is 403', async ({
	page,
	browser,
}) => {
	const name = `Tpl shared ${stamp()}`;
	const id = await mkPage(page, name);
	const them = await partner(browser, page);
	try {
		expect(
			(await api(page, 'POST', `/api/shares/page/${id}`, { username: them.username, permission: 'edit' })).s,
		).toBe(200);
		await them.p.goto(`/pages/${id}`);
		await them.p.getByText('Shared with you').waitFor();
		await menu(them.p).click();
		await expect(them.p.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
		await expect(
			them.p.getByRole('menuitem', { name: /Save as template|Turn back into a page/ }),
		).toHaveCount(0);
		const r = await api(them.p, 'POST', `/api/pages/${id}/template`, { on: true });
		expect(r.s).toBe(403);
		// owner still can
		await flag(page, id, true);
		// a template shared with me still shows its pill, still offers no flip
		await page.goto('/pages');
		await them.p.goto(`/pages/${id}`);
		await expect(
			them.p.getByText("This is a template. Changing it won't change pages already made from it."),
		).toBeVisible();
		await menu(them.p).click();
		await expect(
			them.p.getByRole('menuitem', { name: /Save as template|Turn back into a page/ }),
		).toHaveCount(0);
		// New page ▾ never lists someone else's template
		await them.p.goto('/pages');
		await newPage(them.p).click();
		const pop = them.p.getByRole('menu', { name: 'New page' });
		await pop.getByRole('menuitem', { name: 'My templates ▸' }).click();
		await expect(
			pop.getByText('No templates yet. Open a page, then choose ⋯ › Save as template.'),
		).toBeVisible();
	} finally {
		await them.ctx.close();
	}
});
