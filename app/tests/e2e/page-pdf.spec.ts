// 4.3: Save a page as PDF — desktop E2E covering Page ⋯ menu entry, options dialog defaults, print route
// rendering (A4/Letter @page, optional title, open/closed toggles, non-trashed readable sub-pages, rich blocks,
// unauthorized/trashed 404/403), @media print hiding chrome, and window.print() trigger.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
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

async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `pdfpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'PDF Partner');
	await p2.fill('#np', 'pdf partner phrase');
	await p2.fill('#cp', 'pdf partner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p2, username };
}

test('4.3 · Save as PDF menu entry, options dialog defaults, and navigation to print route', async ({
	page,
}) => {
	await signIn(page);
	const title = `Meal plan ${stamp()}`;
	const id = await mkPage(page, title, [p('Shop on Thursday.')]);
	await page.goto(`/pages/${id}`);

	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	const items = await page.getByRole('menuitem').allInnerTexts();
	const exportIdx = items.findIndex((t) => /^Export /.test(t.trim()));
	const pdfIdx = items.findIndex((t) => t.trim() === 'Save as PDF');
	expect(exportIdx).toBeGreaterThanOrEqual(0);
	expect(pdfIdx).toBe(exportIdx + 1);

	await page.getByRole('menuitem', { name: 'Save as PDF' }).click();
	const dlg = page.getByRole('dialog', { name: 'Save as PDF' });
	await expect(dlg).toBeVisible();

	// Defaults: A4, Page title on top (on), Open toggles (on), Sub-pages too (off)
	await expect(dlg.getByRole('button', { name: 'A4' })).toHaveAttribute('aria-pressed', 'true');
	await expect(dlg.getByRole('button', { name: 'Letter' })).toHaveAttribute('aria-pressed', 'false');
	await expect(dlg.getByRole('switch', { name: 'Page title on top' })).toHaveAttribute(
		'aria-checked',
		'true',
	);
	await expect(dlg.getByRole('switch', { name: 'Open toggles' })).toHaveAttribute('aria-checked', 'true');
	await expect(dlg.getByRole('switch', { name: 'Sub-pages too' })).toHaveAttribute('aria-checked', 'false');

	// Escape closes cleanly
	await page.keyboard.press('Escape');
	await expect(dlg).toBeHidden();

	// Reopen, toggle options, and submit
	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Save as PDF' }).click();
	await expect(dlg).toBeVisible();
	await dlg.getByRole('button', { name: 'Letter' }).click();
	await dlg.getByRole('switch', { name: 'Page title on top' }).click();
	await dlg.getByRole('switch', { name: 'Open toggles' }).click();
	await dlg.getByRole('switch', { name: 'Sub-pages too' }).click();
	await dlg.getByRole('button', { name: 'Save as PDF' }).click();

	await expect(page).toHaveURL(new RegExp(`/pages/${id}/print\\?paper=letter&title=0&toggles=0&subpages=1$`));
});

test('4.3 · Print route preserves rich content, honours options, hides chrome in print media, and enforces access', async ({
	page,
	browser,
}) => {
	await signIn(page);

	const dbCreate = await api(page, 'POST', '/api/databases', { title: `Groceries ${stamp()}` });
	expect(dbCreate.s).toBe(201);
	const dbId = (dbCreate.j as { database: { id: string; props?: { id: string; type: string }[] } }).database
		.id;
	const dbFull = await api(page, 'GET', `/api/databases/${dbId}`);
	expect(dbFull.s).toBe(200);
	const props = (dbFull.j as { database: { props: { id: string; type: string }[] } }).database.props;
	const titleProp = props.find((pr) => pr.type === 'title')!;
	expect(
		(await api(page, 'POST', `/api/databases/${dbId}/records`, { values: { [titleProp.id]: 'Lentils' } })).s,
	).toBe(201);

	const rootTitle = `Print Root ${stamp()}`;
	const childTitle = `Visible Child ${stamp()}`;
	const hiddenChildTitle = `Private Child ${stamp()}`;
	const trashedChildTitle = `Trashed Child ${stamp()}`;

	const rootId = await mkPage(page, rootTitle, [
		{
			type: 'paragraph',
			content: [
				{ type: 'text', text: 'Visit ' },
				{
					type: 'text',
					text: 'Example',
					marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
				},
			],
		},
		{
			type: 'callout',
			attrs: { tone: 'blue', emoji: '💡' },
			content: [p('Callout tip text')],
		},
		{
			type: 'taskList',
			content: [
				{ type: 'taskItem', attrs: { checked: true }, content: [p('Done item')] },
				{ type: 'taskItem', attrs: { checked: false }, content: [p('Open item')] },
			],
		},
		{
			type: 'table',
			content: [
				{
					type: 'tableRow',
					content: [
						{ type: 'tableHeader', content: [p('Item')] },
						{ type: 'tableHeader', content: [p('Cost')] },
					],
				},
				{
					type: 'tableRow',
					content: [
						{ type: 'tableCell', content: [p('Chicken')] },
						{ type: 'tableCell', content: [p('RM 18')] },
					],
				},
			],
		},
		{
			type: 'toggle',
			attrs: { open: false },
			content: [p('Secret toggle summary'), p('Inside toggle body')],
		},
		{ type: 'database', attrs: { databaseId: dbId } },
	]);
	const childId = await mkPage(page, childTitle, [p('Child content')], rootId);
	await mkPage(page, hiddenChildTitle, [p('Private content')], rootId);
	const trashedId = await mkPage(page, trashedChildTitle, [p('Trashed content')], rootId);
	expect((await api(page, 'DELETE', `/api/pages/${trashedId}`)).s).toBe(200);

	// Default options: A4, title on, toggles expanded, subpages off
	await page.goto(`/pages/${rootId}/print?paper=a4&title=1&toggles=1&subpages=0`);
	await expect(page.getByRole('heading', { name: rootTitle })).toBeVisible();
	await expect(page.locator('a[href="https://example.com"]')).toHaveText('Example');
	await expect(page.getByText('Callout tip text')).toBeVisible();
	await expect(page.locator('input[type="checkbox"]').first()).toBeChecked();
	await expect(page.locator('table').first()).toContainText('Chicken');
	await expect(page.locator('details').first()).toHaveAttribute('open', '');
	await expect(page.getByText('Inside toggle body')).toBeVisible();
	await expect(page.getByText('Lentils')).toBeVisible();
	await expect(page.getByText(childTitle)).toHaveCount(0);

	const htmlA4 = await page.content();
	expect(htmlA4).toMatch(/@page\s*\{[^}]*A4\s+portrait/i);

	// Print media hides toolbar and app chrome
	await page.emulateMedia({ media: 'print' });
	await expect(page.locator('.printbar')).toBeHidden();
	await page.emulateMedia({ media: 'screen' });

	// Print button calls window.print()
	await page.evaluate(() => {
		(window as unknown as { __printed?: number }).__printed = 0;
		window.print = () => {
			(window as unknown as { __printed?: number }).__printed =
				((window as unknown as { __printed?: number }).__printed ?? 0) + 1;
		};
	});
	await page.getByRole('button', { name: 'Save as PDF' }).click();
	expect(await page.evaluate(() => (window as unknown as { __printed?: number }).__printed)).toBe(1);

	// Letter, title off, toggles collapsed, subpages on
	await page.goto(`/pages/${rootId}/print?paper=letter&title=0&toggles=0&subpages=1`);
	await expect(page.getByRole('heading', { name: rootTitle })).toHaveCount(0);
	await expect(page.locator('details').first()).not.toHaveAttribute('open');
	await expect(page.getByText(childTitle)).toBeVisible();
	await expect(page.getByText(hiddenChildTitle)).toBeVisible();
	await expect(page.getByText(trashedChildTitle)).toHaveCount(0);
	const htmlLetter = await page.content();
	expect(htmlLetter).toMatch(/@page\s*\{[^}]*letter\s+portrait/i);

	// Trashed root page returns 404
	const trashRes = await page.goto(`/pages/${trashedId}/print`);
	expect([403, 404]).toContain(trashRes?.status());

	// Unauthorized user gets 403/404; once shared root + one child, private child is NOT leaked
	const { ctx, p2, username } = await partner(browser, page);
	try {
		const deny = await p2.goto(`/pages/${rootId}/print`);
		expect([403, 404]).toContain(deny?.status());

		expect((await api(page, 'POST', `/api/shares/page/${rootId}`, { username, permission: 'view' })).s).toBe(
			200,
		);
		expect((await api(page, 'POST', `/api/shares/page/${childId}`, { username, permission: 'view' })).s).toBe(
			200,
		);
		const ok = await p2.goto(`/pages/${rootId}/print?subpages=1`);
		expect(ok?.status()).toBe(200);
		await expect(p2.getByText(childTitle)).toBeVisible();
		await expect(p2.getByText(hiddenChildTitle)).toHaveCount(0);
		await expect(p2.getByText(trashedChildTitle)).toHaveCount(0);
	} finally {
		await ctx.close();
	}
});
