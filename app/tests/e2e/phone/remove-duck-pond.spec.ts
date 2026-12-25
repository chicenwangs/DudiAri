// PR #897 (closes #544 #572, part of #559): Duck Pond removed on phone; Classic stays, light/dark preserved.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

for (const { theme, color } of [
	{ theme: 'light', color: '#e8d9e6' },
	{ theme: 'dark', color: '#0e0d2a' },
] as const) {
	test(`phone: lt_look=duck lands on Classic (${theme}) with no wave or duck flash`, async () => {
		const baseURL = test.info().project.use.baseURL!;
		await page.evaluate(async (t) => {
			await fetch('/api/me/prefs', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ themeMode: t }),
			});
			localStorage.setItem('lt_look', 'duck');
		}, theme);
		await page.context().addCookies([{ name: 'lt_look', value: 'duck', url: baseURL }]);

		const res = await page.context().request.get('/today');
		expect(res.ok()).toBe(true);
		const html = await res.text();
		expect(html).not.toContain('data-look');
		expect(html).not.toContain('wavewrap');
		expect(html.match(/<meta name="theme-color" content="([^"]*)"/)?.[1]).toBe(color);

		await page.goto('/today');
		await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
		await expect(page.locator('html')).not.toHaveAttribute('data-look');
		await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', color);
		await expect(page.locator('svg.duck, .wavewrap')).toHaveCount(0);

		const cookiesAfter = await page.context().cookies();
		expect(cookiesAfter.find((c) => c.name === 'lt_look')).toBeUndefined();
	});
}

test('phone: Preferences shows no Duck Pond option', async () => {
	await page.goto('/settings/preferences');
	await expect(page.getByRole('heading', { name: 'Preferences' })).toBeVisible();
	await expect(page.getByText('Duck Pond')).toHaveCount(0);
	await expect(page.locator('input[name="look"]')).toHaveCount(0);
});
