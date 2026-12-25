// Card 28 (D-V4-44, DESIGN §2.6 line 103, board M-P5): Markdown export on the phone — the page-actions row at
// 48 dp opens a BottomSheet with the Markdown and Copy, Back closes it before the page, and offline disables it.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let id = '';
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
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
const menu = () => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const actions = () => page.getByRole('dialog', { name: 'Page actions' });
const sheet = () => page.getByRole('dialog', { name: 'Markdown' });
const exportRow = () => page.getByRole('menuitem', { name: /^Export/ });
async function openActions() {
	await page.goto(`/pages/${id}`);
	await menu().click();
	await expect(actions()).toBeVisible();
}

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	const title = `Phone export ${stamp()}`;
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	id = (r.j as { page: { id: string } }).page.id;
	await api(page, 'PATCH', `/api/pages/${id}`, {
		revision: 1,
		doc: {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: 'Phone export body' }] },
				{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Section' }] },
			],
		},
	});
});

test.afterAll(() => page.context().close());

test('C9 the Export row is a 48 dp page-actions row; it opens the Markdown sheet with Copy', async () => {
	await openActions();
	const row = exportRow();
	await expect(row).toBeVisible();
	const box = (await row.boundingBox())!;
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(48);
	await row.click();
	await expect(sheet()).toBeVisible();
	await expect(sheet().locator('.mdtext')).toContainText('Phone export body');
	await expect(sheet().locator('.mdtext')).toContainText('## Section');
	await expect(sheet().getByRole('button', { name: 'Copy' })).toBeVisible();
	await expectTargets48(page);
	await noDesktopHints(page);
});

test('C9 Back closes the Markdown sheet before the page', async () => {
	await openActions();
	await exportRow().click();
	await expect(sheet()).toBeVisible();
	await page.goBack();
	await expect(sheet()).toBeHidden();
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
});

test('Back closes a sheet that opens while the closed menu is still stepping back', async () => {
	await openActions();
	// the export arrives exactly when the closed menu asks for its Back step (about 200 ms on a real network)
	await page.evaluate(() => {
		const real = window.fetch;
		let arrive = () => {};
		const back = history.back.bind(history);
		history.back = () => {
			back();
			arrive();
		};
		window.fetch = (...a) =>
			String(a[0]).includes('/export')
				? new Promise((ok) => (arrive = () => ok({ ok: true, text: async () => 'late export' } as Response)))
				: real(...a);
	});
	await exportRow().click();
	await expect(sheet()).toContainText('late export');
	await page.waitForTimeout(300); // both history steps are over
	await page.goBack();
	await expect(sheet()).toBeHidden();
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
	await page.goBack();
	expect(new URL(page.url()).pathname).not.toBe(`/pages/${id}`); // one entry per sheet, none left over
});

test('C10 offline disables the row with the helper', async () => {
	await openActions();
	await page.context().setOffline(true);
	await expect(actions().getByText("You're offline")).toBeVisible();
	await expect(exportRow()).toBeDisabled();
	await page.context().setOffline(false);
	await expect(exportRow()).toBeEnabled();
});

test('#800 phone export shows Exporting… status while the export is in flight', async () => {
	await openActions();
	await page.evaluate(() => {
		const real = window.fetch.bind(window);
		let done!: () => void;
		(window as unknown as { __releaseExport?: () => void }).__releaseExport = () => done?.();
		window.fetch = async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/export')) {
				const resp = await real(input, init);
				await new Promise<void>((r) => (done = r));
				return resp;
			}
			return real(input, init);
		};
	});
	await exportRow().click();
	await expect(page.getByRole('status').filter({ hasText: 'Exporting…' })).toBeVisible();
	await page.evaluate(() => (window as unknown as { __releaseExport?: () => void }).__releaseExport?.());
	await expect(sheet()).toBeVisible();
	await expect(sheet().locator('.mdtext')).toContainText('Phone export body');
	await expect(page.getByRole('status').filter({ hasText: 'Exporting…' })).toHaveCount(0);
});
