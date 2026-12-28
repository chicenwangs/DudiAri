// PR #897 (closes #544 #572, part of #559): Duck Pond removed; Classic stays, light/dark preserved, no SSR flash.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1';

async function signIn(page: Page) {
	await page.goto('/?desktop=1');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of [PW, RESET_PW]) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

test.describe('remove Duck Pond look (desktop)', () => {
	test.describe.configure({ mode: 'serial' });
	let page: Page;

	test.beforeAll(async ({ browser }) => {
		page = await (await browser.newContext()).newPage();
		await signIn(page);
	});
	test.afterAll(() => page.context().close());

	for (const { theme, color } of [
		{ theme: 'light', color: '#e8d9e6' },
		{ theme: 'dark', color: '#0e0d2a' },
	] as const) {
		test(`lt_look=duck lands cleanly on Classic (${theme}) on SSR first paint and after hydration`, async () => {
			const baseURL = test.info().project.use.baseURL!;
			await page.evaluate(async (t) => {
				await fetch('/api/me/prefs', {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ themeMode: t }),
				});
				localStorage.setItem('lt_look', 'duck');
				localStorage.setItem('look', 'duck');
			}, theme);
			await page.context().addCookies([{ name: 'lt_look', value: 'duck', url: baseURL }]);

			const res = await page.context().request.get('/today');
			expect(res.ok()).toBe(true);
			const html = await res.text();
			const htmlTag = html.match(/<html[^>]*>/)?.[0] ?? '';
			const themeColor = html.match(/<meta name="theme-color" content="([^"]*)"/)?.[1];
			const header = html.match(/<header class="hdr[^"]*">([\s\S]*?)<\/header>/)?.[1] ?? '';

			expect(htmlTag).toContain(`data-theme="${theme}"`);
			expect(htmlTag).not.toContain('data-look');
			expect(themeColor).toBe(color);
			expect(html).not.toContain('wavewrap');
			expect(header).not.toMatch(/<svg[^>]*class="duck/);
			expect(header).toMatch(/aria-label="DudiAri home">(<!--[^>]*-->)*<svg class="icon/);
			const setCookies = res
				.headersArray()
				.filter((h) => h.name.toLowerCase() === 'set-cookie')
				.map((h) => h.value)
				.join('\n');
			expect(setCookies).toMatch(/lt_look=;/);

			await page.context().addCookies([{ name: 'lt_look', value: 'duck', url: baseURL }]);
			await page.goto('/?desktop=1');
			await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
			await expect(page.locator('html')).not.toHaveAttribute('data-look');
			await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', color);
			await expect(page.locator('svg.duck, .wavewrap, .perch, main.duck')).toHaveCount(0);
			const cookiesAfter = await page.context().cookies();
			expect(cookiesAfter.find((c) => c.name === 'lt_look')).toBeUndefined();
		});
	}

	test('Settings › Preferences has no Duck Pond option and Error 404 has no duck mascot', async () => {
		await page.goto('/settings/preferences');
		await expect(page.getByRole('heading', { name: 'Preferences' })).toBeVisible();
		await expect(page.getByText('Duck Pond')).toHaveCount(0);
		await expect(page.locator('input[name="look"]')).toHaveCount(0);
		await expect(page.locator('svg.duck')).toHaveCount(0);

		const res = await page.goto('/this-page-does-not-exist-897');
		expect(res?.status()).toBe(404);
		await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
		await expect(page.locator('svg.duck')).toHaveCount(0);
		await expect(page.getByText(/swam away/i)).toHaveCount(0);
		await expect(page.getByText("We can't find that page.")).toBeVisible();
	});
});
