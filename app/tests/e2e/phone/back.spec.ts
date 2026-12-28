// Back closes the top layer first (#91): search, menus, Keep note, page menu. Closing in the UI leaves no dead Back.
import { expect, test, type Page } from '@playwright/test';
import { bottomBar, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
const path = () => new URL(page.url()).pathname;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

const post = (url: string, body: unknown) =>
	page.evaluate(
		async ([u, b]) =>
			(await fetch(u as string, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json(), // prettier-ignore
		[url, body],
	);

test('Back closes search and stays on the page', async () => {
	await page.goto('/week');
	await page.goto('/today');
	await page.locator('[aria-label^="Search"]').first().click();
	const dlg = page.getByRole('dialog', { name: 'Search and go' });
	await expect(dlg).toBeVisible();
	await page.goBack();
	await expect(dlg).toBeHidden();
	expect(path()).toBe('/today');
	await page.goBack();
	expect(path()).toBe('/week');
});

test('closing in the UI uses up the entry: next Back leaves the page', async () => {
	await page.goto('/week');
	await page.goto('/today');
	await page.locator('[aria-label^="Search"]').first().click();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Search and go' })).toBeHidden();
	await expect.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.layer)).toBeUndefined();
	await page.goBack();
	expect(path()).toBe('/week');
});

test('Back closes the account sheet; a link in it navigates once', async () => {
	await page.goto('/today');
	const avatar = page.getByRole('button', { name: 'Account menu' });
	await avatar.click();
	const sheet = page.getByRole('dialog', { name: 'Account' });
	await expect(sheet).toBeVisible();
	await page.goBack();
	await expect(sheet).toBeHidden();
	expect(path()).toBe('/today');

	await avatar.click();
	await sheet.getByRole('link', { name: 'Settings' }).click();
	await expect(page).toHaveURL(/\/settings$/);
	await page.waitForTimeout(300); // a wrong history.back() would land here
	expect(path()).toBe('/settings');
	await expect(sheet).toBeHidden();
	await page.goBack();
	expect(path()).toBe('/today');
	await expect(page).toHaveTitle(/^Today/); // the page itself, not only the URL (#221)
	await expect(sheet).toBeHidden();
});

test('Back closes an open Keep note', async () => {
	await post('/api/keep/notes', { title: 'Back test note', body: 'hello' });
	await page.goto('/notes');
	await page.getByText('Back test note').first().click();
	const note = page.getByRole('dialog');
	await expect(note).toBeVisible();
	await page.goBack();
	await expect(note).toBeHidden();
	expect(path()).toBe('/notes');
});

test('Back closes the page menu', async () => {
	const r = (await post('/api/pages', { title: 'Back test page' })) as { page: { id: string } };
	await page.goto(`/pages/${r.page.id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	await page.goBack();
	await expect(menu).toBeHidden();
	expect(path()).toBe(`/pages/${r.page.id}`);
});

test('Back closes the Custom repeat panel, not the item (#294)', async () => {
	const r = (await post('/api/items', { title: 'Back custom', date: '2031-03-03' })) as {
		item: { id: string };
	};
	await page.goto('/today');
	await page.goto(`/item/${r.item.id}`);
	await page.getByLabel('Repeat', { exact: true }).selectOption('__custom__');
	const panel = page.getByRole('region', { name: 'Custom repeat' });
	await expect(panel).toBeVisible();
	await page.goBack();
	await expect(panel).toBeHidden();
	expect(path()).toBe(`/item/${r.item.id}`);
});

// A layer may refuse to close (an invalid reminder): it takes its history entry back, so none is lost or doubled.
test('Back on an invalid reminder stays; corrected, one Back per layer and no dead entry', async () => {
	const layer = () => page.evaluate(() => history.state?.['sveltekit:states']?.layer as number | undefined);
	const length = () => page.evaluate(() => history.length);
	const sheet = page.getByRole('dialog', { name: 'Add', exact: true });
	const picker = page.getByRole('dialog', { name: 'Remind me', exact: true });
	const openPicker = async () => {
		await sheet.getByRole('button', { name: /^Remind\b/ }).click();
		await expect(picker).toBeVisible();
		await page.waitForTimeout(300);
	};
	const invalid = async () => {
		await picker.getByLabel('Number').fill('9');
		await picker.getByLabel('Unit').selectOption('week'); // over 4 weeks
		await page.goBack();
		await expect(picker.getByRole('alert')).toBeVisible();
		await page.waitForTimeout(300); // the entry is taken again
		await expect(picker).toBeVisible();
	};
	await page.goto('/week');
	await page.goto('/today?d=2030-01-15');
	await page.waitForLoadState('networkidle');
	const base = await length();
	await bottomBar(page).locator('button.add').click();
	await expect(sheet).toBeVisible();
	await page.waitForTimeout(300);
	const sheetLayer = await layer();
	await openPicker();
	const pickerLayer = await layer();
	expect(pickerLayer).not.toBe(sheetLayer);

	await invalid();
	await invalid(); // and again
	expect(await layer()).toBe(pickerLayer);
	expect(await length()).toBe(base + 2);
	await picker.getByLabel('Number').fill('2');
	await page.goBack();
	await expect(picker).toBeHidden();
	await expect(sheet).toBeVisible();
	await expect.poll(layer).toBe(sheetLayer);

	// the same, then closed with Done: the taken-back entry is given up like any other
	await openPicker();
	await invalid();
	await picker.getByLabel('Number').fill('3');
	await picker.getByRole('button', { name: 'Done' }).click();
	await expect(picker).toBeHidden();
	await expect.poll(layer).toBe(sheetLayer);
	expect(await length()).toBe(base + 2);

	await page.goBack();
	await expect(sheet).toBeHidden();
	await expect.poll(layer).toBeUndefined();
	expect(path()).toBe('/today');
	await page.goBack();
	expect(path()).toBe('/week');
});
