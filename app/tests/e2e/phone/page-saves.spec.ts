// 4.1.1 page saves on phone: Trash keeps a just-typed title (#743); slow title + text never conflict (#777).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

type Pg = { title: string; doc: unknown };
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
let id = '';
async function open(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	id = (r.j as { page: { id: string } }).page.id;
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
}
const server = async (page: Page) => ((await api(page, 'GET', `/api/pages/${id}`)).j as { page: Pg }).page;
async function typeTitle(page: Page, more: string) {
	await page.getByLabel('Page title').tap();
	await page.keyboard.press('End');
	await page.keyboard.type(more);
}

test.beforeEach(({ page }) => signIn(page));
test.afterEach(async ({ page, context }) => {
	await context.setOffline(false);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await api(page, 'DELETE', `/api/pages/${id}`);
});

test('#743 Move to Trash right after typing keeps the new title', async ({ page }) => {
	await open(page, 'Phone trash');
	await typeTitle(page, ' renamed');
	const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
	await page.getByRole('button', { name: 'Page menu' }).tap();
	await page.getByRole('menuitem', { name: 'Move to Trash' }).tap();
	const { batch } = (await (await deleted).json()) as { batch: string };
	await page.waitForTimeout(1500); // past the title debounce: nothing late may rescue the restored page
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	expect((await server(page)).title).toBe('Phone trash renamed');
});

test('#777 slow title save, then typing in the text: both saved, no conflict', async ({ page }) => {
	await open(page, 'Phone slow');
	await page.route(`**/api/pages/${id}`, async (route) => {
		if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 1500));
		await route.fallback();
	});
	const statuses: number[] = [];
	page.on('response', (r) => void (r.request().method() === 'PATCH' && statuses.push(r.status())));
	await typeTitle(page, ' title');
	await page.waitForTimeout(600); // the title PATCH is now in flight
	await page.locator('.pm').tap();
	await page.keyboard.type('body words');
	await expect.poll(() => statuses.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
	expect(statuses).not.toContain(409);
	await expect(page.locator('.pagev .state')).toHaveText('Saved');
	expect((await server(page)).title).toBe('Phone slow title');
	expect(JSON.stringify((await server(page)).doc)).toContain('body words');
});

test('offline: an icon pick keeps the unsaved text, and Retry saves it', async ({ page, context }) => {
	await open(page, 'Phone offline');
	const seen: string[] = [];
	page.on('dialog', (d) => {
		seen.push(d.type());
		void d.dismiss();
	});
	await context.setOffline(true);
	await page.locator('.pm').tap();
	await page.keyboard.type('offline words');
	await page.getByRole('button', { name: 'Page menu' }).tap();
	await page.getByRole('menuitem', { name: 'Add icon' }).tap();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await picker.getByRole('group', { name: 'Emoji' }).getByRole('button').first().tap();
	await expect(page.locator('.pagev .state')).toContainText('Save failed');
	await page.waitForTimeout(1000); // time for a refresh that should not happen
	expect(seen).toEqual([]);
	await expect(page.locator('.pm')).toContainText('offline words');
	await context.setOffline(false);
	await page.getByRole('button', { name: 'Save failed · Retry' }).tap();
	await expect(page.locator('.pagev .state')).toHaveText('Saved');
	expect(JSON.stringify((await server(page)).doc)).toContain('offline words');
});
