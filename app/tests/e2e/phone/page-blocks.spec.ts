// 4.1.1 page blocks on phone: "/" in a closed toggle (#682), an import shows at once (#549 PAGES-3).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

test.beforeEach(async ({ page }) => void (await signIn(page)));

test('#682 a block picked in a closed toggle opens it and is there', async ({ page }) => {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title: 'Phone toggle' });
	const id = (r.j as { page: { id: string } }).page.id;
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
	await page.locator('.pm').tap();
	await page.keyboard.type('/toggle');
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'false');
	await page.keyboard.type('/quote');
	await expect(page.locator('[data-slash]')).toBeAttached();
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.pm .tog blockquote')).toBeVisible();
});

test('#549 an import shows in All pages without a reload and the message has Open', async ({ page }) => {
	const name = `Import ${test.info().project.name}`; // both phone projects share one database
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title: 'Phone host' });
	await page.goto(`/pages/${(r.j as { page: { id: string } }).page.id}`);
	await page.waitForLoadState('networkidle');
	// phone has no New page menu: Import sits in the page menu
	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).tap();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).tap();
	const sheet = page.getByRole('dialog', { name: 'Import Markdown' });
	await sheet.getByLabel('Markdown file').setInputFiles({ name: `${name}.md`, mimeType: 'text/markdown', buffer: Buffer.from('intro') }); // prettier-ignore
	await sheet.getByRole('combobox').selectOption({ label: 'Top level' });
	await sheet.getByRole('button', { name: 'Import 1 pages' }).tap();
	const toast = page.getByRole('status').filter({ hasText: 'Imported 1 pages' });
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Open' })).toBeVisible();
	await expect(page.getByLabel('Page title')).toHaveValue(name);
	// back to All pages inside the app, no reload: the new page is listed
	await page.locator('.pagev').getByRole('link', { name: 'Pages', exact: true }).first().tap();
	await expect(page.getByRole('navigation', { name: 'Pages', exact: true }).getByRole('link', { name, exact: true })).toBeVisible(); // prettier-ignore
});
