// One shared bottom sheet (#92): half then full, handle tap path, swipe down, scrim, Close, Back.
import { expect, test, type Page } from '@playwright/test';
import { bottomBar, expectTappable, signIn, swipe } from './helpers';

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

const openAdd = async () => {
	await page.goto('/today');
	await bottomBar(page).getByRole('button', { name: 'Add' }).click();
	await page.waitForTimeout(300); // the sheet grows out of the + (#93)
	return page.getByRole('dialog', { name: 'Add' });
};

test('Add sheet opens at half, grows to full on the handle, Back closes it', async () => {
	const sheet = await openAdd();
	await expect(sheet).toBeVisible();
	const half = (await sheet.boundingBox())?.height ?? 0;
	if (test.info().project.name === 'phone-landscape') {
		// sideways: half of a short screen is too little, the sheet opens tall (#110)
		expect(half).toBeGreaterThanOrEqual(412 * 0.85);
		await page.goBack();
		await expect(sheet).toBeHidden();
		return;
	}
	expect(half).toBeLessThanOrEqual(915 * 0.52);

	await page.getByRole('button', { name: 'Expand sheet' }).click();
	await expect(page.getByRole('button', { name: 'Collapse sheet' })).toBeVisible();
	await page.waitForTimeout(350); // height transition
	const full = (await sheet.boundingBox())?.height ?? 0;
	expect(full).toBeGreaterThan(half + 150);

	await page.goBack();
	await expect(sheet).toBeHidden();
	expect(new URL(page.url()).pathname).toBe('/today');
});

test('swipe down on the handle closes the sheet and keeps the page', async () => {
	const sheet = await openAdd();
	const handle = page.getByRole('button', { name: 'Expand sheet' });
	await swipe(page, handle, 'down', 200);
	await expect(sheet).toBeHidden();
	expect(new URL(page.url()).pathname).toBe('/today');
});

test('Close button and scrim tap close the sheet', async () => {
	let sheet = await openAdd();
	await page.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toBeHidden();

	sheet = await openAdd();
	await page.mouse.click(8, 8); // scrim above the sheet
	await expect(sheet).toBeHidden();
});

test('item peek uses the same sheet and Back closes it', async () => {
	await page.goto('/today');
	const today = await page.evaluate(() => {
		const d = new Date();
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	});
	const title = `Sheet test item ${test.info().project.name}`;
	await page.evaluate(
		([date, title]) =>
			fetch('/api/items', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title, date, time: '23:00' }),
			}),
		[today, title],
	);
	await page.goto('/today');
	await page.getByRole('button', { name: title, exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Item' });
	await expect(sheet).toBeVisible();
	await expect(page.getByRole('button', { name: 'Expand sheet' })).toBeVisible();
	// no duplicate ×: the sheet's own, plus the 4.2 "Close" button at the foot of the item
	await expect(sheet.locator('.top .close')).toBeHidden();
	await expect(sheet.getByRole('button', { name: 'Close' })).toHaveCount(2);

	await page.goBack();
	await expect(sheet).toBeHidden();
	expect(new URL(page.url()).pathname).toBe('/today');
});

test('widget + (/today?add): Back closes the sheet and stays on Today', async () => {
	await page.goto('/week');
	await page.goto('/today?add');
	const sheet = page.getByRole('dialog', { name: 'Add' });
	await expect(sheet).toBeVisible();
	await expect(page).toHaveURL(/\/today$/);
	await page.goBack();
	await expect(sheet).toBeHidden();
	await expect(page).toHaveURL(/\/today$/);
	await page.goBack();
	await expect(page).toHaveURL(/\/week$/);
});

test('closing the Add sheet returns focus to the + button', async () => {
	await page.goto('/today');
	const plus = bottomBar(page).getByRole('button', { name: 'Add' });
	await plus.click();
	await page.getByRole('dialog', { name: 'Add' }).getByRole('button', { name: 'Close' }).click();
	await expect(plus).toBeFocused();
});

test('wide screen: Add sheet still has a visible Close', async () => {
	await page.goto('/today?add');
	const sheet = page.getByRole('dialog', { name: 'Add' });
	await expect(sheet).toBeVisible();
	await page.setViewportSize({ width: 915, height: 412 });
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toBeHidden();
	await page.setViewportSize(test.info().project.use.viewport!);
});

test('/ menu in the Add sheet: every option tappable at half and full height (#120 regression)', async () => {
	const sheet = await openAdd();
	await page.keyboard.type('gym tmr 6pm /');
	await expectTappable(sheet.getByRole('option'));
	await page.keyboard.press('Escape'); // closes the menu only
	await page.getByRole('button', { name: 'Expand sheet' }).click();
	await page.waitForTimeout(350);
	await page.getByRole('combobox', { name: 'What and when' }).press('End');
	await page.keyboard.type(' /');
	await expectTappable(sheet.getByRole('option'));
	// a tap picks the option
	await sheet.getByRole('option').filter({ hasText: '/both' }).click();
	await expect(page.getByRole('combobox', { name: 'What and when' })).toHaveValue(/\/both $/);
	await page.goBack();
	await expect(sheet).toBeHidden();
});
