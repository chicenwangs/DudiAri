// Blind tests for card 28 (Markdown export) on phone, from C9 only: the row is in the page actions sheet at
// ≥ 48 dp, tapping it opens a BottomSheet holding the Markdown with Copy, Back closes that sheet first, no
// desktop hints, offline disables the row. Both phone projects run this file. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, expectTappable, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let pageId: string;
const title = `Blind28 phone ${Date.now().toString(36)}`;

const bar = () => page.locator('.pagev .bar');
async function openActions() {
	await bar().getByRole('button', { name: 'Page menu' }).click();
	const sheet = page.getByRole('dialog', { name: 'Page actions' });
	await expect(sheet).toBeVisible();
	return sheet;
}

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	pageId = await page.evaluate(async (t) => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t }),
		});
		const id = ((await r.json()) as { page: { id: string } }).page.id;
		await fetch(`/api/pages/${id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: 1,
				doc: {
					type: 'doc',
					content: [
						{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Phone heading' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: 'Phone body' }] },
					],
				},
			}),
		});
		return id;
	}, title);
});

test.afterAll(() => page.context().close());

test('C9 phone: Export Markdown is a 48 dp row in the page actions sheet; tapping it shows the Markdown in a BottomSheet with Copy; Back closes the sheet before the page; no desktop hints', async () => {
	await page.goto(`/pages/${pageId}`);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	const sheet = await openActions();
	const row = sheet.getByRole('menuitem', { name: 'Export Markdown' });
	await expect(row).toBeVisible();
	await expectTappable(row);
	await expectTargets48(page);

	await row.click();
	await expect(sheet).toBeHidden();
	const md = page.getByRole('dialog', { name: 'Markdown' });
	await expect(md).toBeVisible();
	await expect(md.locator('pre.mdtext')).toContainText('# Phone heading');
	await expect(md.locator('pre.mdtext')).toContainText('Phone body');
	const copy = md.getByRole('button', { name: 'Copy' });
	await expectTappable(copy);
	await expectTargets48(page);
	await noDesktopHints(page);

	await copy.click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('# Phone heading');

	// Back closes the Markdown sheet first: the page is still open behind it
	const url = page.url();
	await page.goBack();
	await expect(md).toBeHidden();
	expect(page.url()).toBe(url);
	await expect(page.getByLabel('Page title')).toBeVisible();
});

test("C9 phone offline: the row is disabled in the page actions sheet with the You're offline helper, and no desktop wording appears", async () => {
	await page.goto(`/pages/${pageId}`);
	await page.context().setOffline(true);
	try {
		const sheet = await openActions();
		await expect(sheet.getByText("You're offline")).toBeVisible();
		await expect(sheet.getByRole('menuitem', { name: 'Export Markdown' })).toBeDisabled();
		await noDesktopHints(page);
		await sheet.getByRole('button', { name: 'Close' }).click();
		await expect(sheet).toBeHidden();
	} finally {
		await page.context().setOffline(false);
	}
});
