// 4.3 Keep links: phone E2E for "Plan this" and "Make page" (≥ 48 dp targets, sheet, menu, Undo).
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, expectTappable, signIn } from './helpers';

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

test('open note shows Plan this and Make page buttons (48 dp) and in ⋮ menu', async () => {
	const title = `PhoneMove ${test.info().project.name}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'Call bank tomorrow' }),
		});
	}, title);

	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	await expect(dlg).toBeVisible();

	const planBtn = dlg.getByRole('button', { name: 'Plan this', exact: true });
	const pageBtn = dlg.getByRole('button', { name: 'Make page', exact: true });
	await expectTappable(planBtn);
	await expectTappable(pageBtn);
	expect((await planBtn.boundingBox())!.height).toBeGreaterThanOrEqual(48);
	expect((await pageBtn.boundingBox())!.height).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);

	// Also in ⋮ menu
	await dlg.getByRole('button', { name: 'Note menu' }).click();
	const menu = page.getByRole('dialog', { name: `Actions for ${title}` });
	await expect(menu.getByRole('button', { name: 'Plan this', exact: true })).toBeVisible();
	await expect(menu.getByRole('button', { name: 'Make page', exact: true })).toBeVisible();
	await page.goBack();
	await expect(menu).toBeHidden();

	// Open Plan this sheet, verify 48 dp targets, submit, and Undo
	await planBtn.click();
	const sheet = page.getByRole('dialog', { name: `Plan ${title}` });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Close' })).toHaveCount(1);
	// the chosen part of "Show on" is filled over its whole width
	const part = sheet.locator('label', { hasText: 'Calendar' });
	const [whole, filled] = [await part.boundingBox(), await part.locator('span').boundingBox()];
	expect(Math.round(whole!.width - filled!.width)).toBe(0);
	await expectTargets48(page);
	await sheet.getByRole('button', { name: 'Tomorrow', exact: true }).click();
	await sheet.getByRole('button', { name: /^Move to / }).click();
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Moved out of Keep');
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('article.note', { hasText: title })).toBeVisible();
});

test('Make page on phone moves note to page and Undo restores it', async () => {
	const title = `PhonePage ${test.info().project.name}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'Convert me to page' }),
		});
	}, title);

	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	await dlg.getByRole('button', { name: 'Make page', exact: true }).click();

	await expect(page).toHaveURL(/\/pages\/pg_/);
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Note is now a page');
	await toast.getByRole('button', { name: 'Undo' }).click();
	await page.goto('/notes');
	await expect(page.locator('article.note', { hasText: title })).toBeVisible();
});
