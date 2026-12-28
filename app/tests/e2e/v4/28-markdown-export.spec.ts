// Card 28 (D-V4-44, D-V4-49, DESIGN §2.6, board D-P5): Markdown export on desktop — the Page ⋯ row in its own
// group before Import/Archive, a downloaded .md with the block mapping and no title line, the subtree file, and
// the offline/error states.
import { readFileSync } from 'node:fs';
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
async function mkPage(
	page: Page,
	title: string,
	content: unknown[] = [p('hello')],
	parentId: string | null = null,
) {
	const r = await api(page, 'POST', '/api/pages', { parentId, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	expect(
		(await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content } })).s,
	).toBe(200);
	return id;
}
const menu = (page: Page) => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const exportRow = (page: Page) => page.getByRole('menuitem', { name: /^Export / });
async function download(page: Page, name: RegExp) {
	const [dl] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('menuitem', { name }).click(),
	]);
	const path = await dl.path();
	expect(path).toBeTruthy();
	return { name: dl.suggestedFilename(), body: readFileSync(path as string, 'utf8') };
}

/** a second account with the invite code flow (the same helper the other v4 specs use) */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `mdpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Md Partner');
	await p2.fill('#np', 'md partner phrase');
	await p2.fill('#cp', 'md partner phrase');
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

test('C1/C2 the Page ⋯ row sits in its own group before Import/Archive and downloads <title>.md without a # title', async ({
	page,
}) => {
	const title = `Export me ${stamp()}`;
	const id = await mkPage(page, title, [
		p('Hello export'),
		{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Sub' }] },
		{
			type: 'bulletList',
			content: [
				{
					type: 'listItem',
					content: [
						p('one'),
						{ type: 'bulletList', content: [{ type: 'listItem', content: [p('nested')] }] },
					],
				},
			],
		},
	]);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	const rows = await page.getByRole('menuitem').allInnerTexts();
	const at = (name: RegExp) => rows.findIndex((r) => name.test(r.trim()));
	expect(at(/^Export /)).toBeGreaterThan(at(/^Copy link$/));
	expect(at(/^Export /)).toBeLessThan(at(/^Import Markdown/));
	expect(at(/^Export /)).toBeLessThan(at(/^Archive$/));
	// the response headers + the file
	const resP = page.waitForResponse(
		(r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/export'),
	);
	const file = await download(page, /^Export /);
	const res = await resP;
	expect(res.status()).toBe(200);
	expect(res.headers()['content-type']).toBe('text/markdown; charset=utf-8');
	expect(res.headers()['content-disposition']).toContain('attachment');
	expect(file.name).toBe(`${title}.md`);
	expect(file.body).toContain('Hello export');
	expect(file.body).toContain('## Sub');
	expect(file.body).toContain('- one');
	expect(file.body).not.toContain(`# ${title}`); // no title line: the file name carries it
	expect(file.body).not.toContain('"type"'); // no raw JSON
});

test('C1/C5 a page with a child reads Export with sub-pages (.md) and downloads one parent-first file', async ({
	page,
}) => {
	const title = `Parent ${stamp()}`;
	const root = await mkPage(page, title, [p('parent body')]);
	const child = await mkPage(page, `Child ${stamp()}`, [p('child body')], root);
	const grand = await mkPage(page, `Grand ${stamp()}`, [p('grand body')], child);
	await page.goto(`/pages/${root}`);
	await menu(page).click();
	await expect(exportRow(page)).toHaveText('Export with sub-pages (.md)');
	const file = await download(page, /^Export with sub-pages/);
	expect(file.body.startsWith('parent body')).toBe(true); // the source body is before the first #
	expect(file.body).not.toContain(`# ${title}`); // the file name carries the source title
	const childTitle = (await api(page, 'GET', `/api/pages/${child}`)).j as { page: { title: string } };
	const grandTitle = (await api(page, 'GET', `/api/pages/${grand}`)).j as { page: { title: string } };
	const order = [
		file.body.indexOf(`# ${childTitle.page.title}`),
		file.body.indexOf(`# ${grandTitle.page.title}`),
	];
	expect(order.every((i) => i >= 0)).toBe(true);
	expect(order[0]).toBeLessThan(order[1] ?? 0); // parent section before the grandchild section
	expect(file.body).toContain('parent body');
	expect(file.body).toContain('child body');
	expect(file.body).toContain('grand body');
});

test('C1/C5 a sharee sees Export with sub-pages on a shared parent with an independently shared child', async ({
	page,
	browser,
}) => {
	const parentTitle = `Shared parent ${stamp()}`;
	const childTitle = `Shared child ${stamp()}`;
	const parent = await mkPage(page, parentTitle, [p('parent body')]);
	const child = await mkPage(page, childTitle, [p('child body')], parent);
	const them = await partner(browser, page);
	try {
		for (const id of [parent, child])
			expect(
				(await api(page, 'POST', `/api/shares/page/${id}`, { username: them.username, permission: 'view' }))
					.s,
			).toBe(200);
		await them.p.goto(`/pages/${parent}`);
		await them.p.getByText('Shared with you').waitFor();
		await them.p.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
		const row = them.p.getByRole('menuitem', { name: /^Export with sub-pages/ });
		await expect(row).toBeVisible();
		const [dl] = await Promise.all([them.p.waitForEvent('download'), row.click()]);
		const body = readFileSync((await dl.path()) as string, 'utf8');
		expect(body).toContain('parent body');
		expect(body).not.toContain(`# ${parentTitle}`); // the source body is before the first #
		expect(body).toContain(`# ${childTitle}`);
		expect(body).toContain('child body');
	} finally {
		await them.ctx.close();
	}
});

test('C10 offline disables the row with the helper; an empty page still downloads', async ({ page }) => {
	const empty = await mkPage(page, `Empty export ${stamp()}`, []);
	await page.goto(`/pages/${empty}`);
	await menu(page).click();
	await page.context().setOffline(true);
	await expect(page.getByRole('menu').getByText("You're offline")).toBeVisible();
	await expect(exportRow(page)).toBeDisabled();
	await page.context().setOffline(false);
	const file = await download(page, /^Export /);
	expect(file.body).toBe(''); // no title line, no blocks
});

test.describe('route-mocked states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C8 a server failure shows the error toast and downloads nothing', async ({ page }) => {
		const id = await mkPage(page, `Broken export ${stamp()}`);
		await page.route('**/api/pages/*/export*', (route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: '{"error":{"code":"boom","message":"Disk full"}}',
			}),
		);
		let downloads = 0;
		page.on('download', () => downloads++);
		await page.goto(`/pages/${id}`);
		await menu(page).click();
		await exportRow(page).click();
		await expect(page.getByRole('alert')).toContainText('Disk full');
		await page.waitForTimeout(300);
		expect(downloads).toBe(0);
	});

	test('#800 a slow export says Exporting…, runs once, and a lost reply is not called offline', async ({
		page,
	}) => {
		const id = await mkPage(page, `Slow export ${stamp()}`, [p('slow body')]);
		let asked = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		await page.route('**/api/pages/*/export*', async (route) => {
			asked++;
			await gate;
			await route.abort();
		});
		await page.goto(`/pages/${id}`);
		await menu(page).click();
		await exportRow(page).click();
		await expect(page.getByRole('status').filter({ hasText: 'Exporting…' })).toBeVisible();
		await menu(page).click();
		await expect(exportRow(page)).toBeDisabled();
		await page.keyboard.press('Escape');
		release();
		await expect(page.getByRole('alert')).toContainText('No reply from the server');
		await expect(page.getByRole('alert')).not.toContainText('offline');
		await expect(page.getByRole('status').filter({ hasText: 'Exporting…' })).toHaveCount(0);
		expect(asked).toBe(1);
	});
});
