// 4.1.1 page content on phone: mixed web paste saves (#839 and more), emoji title grows (#807).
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
let id = '';
async function open(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	id = (r.j as { page: { id: string } }).page.id;
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
}
const server = async (page: Page) =>
	((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { title: string; doc: unknown } }).page;

test.beforeEach(async ({ page }) => void (await signIn(page)));
test.afterEach(async ({ page }) => void (await api(page, 'DELETE', `/api/pages/${id}`)));

test('what you paste can be saved', async ({ page }) => {
	await open(page, 'Paste');
	await page.locator('.pm').tap();
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await page.locator('.pm').evaluate((el) => {
		const data = new DataTransfer();
		data.setData('text/html', '<h4>phone heading</h4><p>ring <a href="tel:1">one</a> <img src="https://example.org/a.png"> <a class="x" href="https://example.org">site</a></p>'); // prettier-ignore
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
	});
	expect((await saved).status()).toBe(200);
	await page.reload();
	for (const w of ['phone heading', 'ring', 'one', 'site'])
		await expect(page.locator('.pm')).toContainText(w);
});

test('#807 a title with emoji can be extended', async ({ page }) => {
	const emoji = '😀'.repeat(151) + 'a';
	await open(page, emoji);
	await page.getByLabel('Page title').tap();
	await page.keyboard.press('End');
	await page.keyboard.type('b');
	await expect.poll(async () => (await server(page)).title).toBe(emoji + 'b');
});

test('a title composed at the limit keeps the character typed', async ({ page }) => {
	const full = 'x'.repeat(299);
	await open(page, full);
	await page.getByLabel('Page title').tap();
	await page.keyboard.press('End');
	const cdp = await page.context().newCDPSession(page);
	for (const s of ['n', 'ni', 'nih'])
		await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length });
	await cdp.send('Input.insertText', { text: '日本' });
	await expect(page.getByLabel('Page title')).toHaveValue(full + '日');
	await expect.poll(async () => (await server(page)).title).toBe(full + '日');
});
