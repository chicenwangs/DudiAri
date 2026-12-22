// Card 31 (D-V4-47, DESIGN §2.1): the phone page actions sheet gets Add/Change/Remove cover at 48 dp,
// the cover is 120 px with the 44 px icon overlapping it, tapping the banner opens the sheet and Back closes it.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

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

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const png = () =>
	Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
		'base64',
	);
async function mkPage(title: string) {
	const id = await page.evaluate(async (t) => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ parentId: null, title: t }),
		});
		const { page: pg } = (await r.json()) as { page: { id: string } };
		await fetch(`/api/pages/${pg.id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ revision: 1, icon: '📄' }),
		});
		return pg.id;
	}, title);
	await page.goto(`/pages/${id}`);
	return id;
}
const sheet = () => page.getByRole('dialog', { name: 'Page actions' });
async function openSheet() {
	await page.getByRole('button', { name: 'Page menu' }).tap();
	await expect(sheet()).toBeVisible();
}
async function addCover() {
	const chooser = page.waitForEvent('filechooser');
	await sheet().getByRole('menuitem', { name: 'Add cover' }).tap();
	(await chooser).setFiles({ name: `phone${stamp()}.png`, mimeType: 'image/png', buffer: png() });
}

test('C1 C3 C11 the page actions sheet adds a cover at 48 dp, the banner is 120 px with the icon overlap, and Back closes the sheet', async () => {
	await mkPage(`Phone cover ${stamp()}`);
	await expect(page.locator('.cover')).toHaveCount(0);
	await openSheet();
	const row = sheet().getByRole('menuitem', { name: 'Add cover' });
	await expect(row).toBeVisible();
	await expectTargets48(page);
	await addCover();
	await expect(page.locator('.cover img')).toBeVisible();
	await expect(sheet()).toHaveCount(0);

	const box = (await page.locator('.cover').boundingBox())!;
	expect(Math.round(box.height)).toBe(120);
	const icon = (await page.locator('.picon').boundingBox())!;
	expect(Math.round(icon.y)).toBe(Math.round(box.y + box.height - 28));
	expect(Math.round(icon.height)).toBeLessThanOrEqual(50); // 44 px visual + line box
	await expectTargets48(page);

	// C11: Change cover uploads a new image in one step; Undo puts the previous image back
	const first = (await page.locator('.cover img').getAttribute('src'))!;
	await page.getByRole('button', { name: 'Page cover' }).tap();
	await expect(sheet()).toBeVisible();
	const chooser = page.waitForEvent('filechooser');
	await sheet().getByRole('menuitem', { name: 'Change cover' }).tap();
	(await chooser).setFiles({
		name: `changed${stamp()}.png`,
		mimeType: 'image/png',
		buffer: png(),
	});
	await expect(page.locator('.cover img')).not.toHaveAttribute('src', first);
	const changed = await page.locator('.cover img').getAttribute('src');
	await expect(page.locator('.toast')).toContainText('Cover changed');
	await expectTargets48(page);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).tap();
	await expect(page.locator('.cover img')).toHaveAttribute('src', first);
	expect(changed).not.toBe(first);

	// tapping the banner opens the page actions sheet with Change cover · Remove; Back closes it first
	await page.getByRole('button', { name: 'Page cover' }).tap();
	await expect(sheet()).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Change cover' })).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Remove' })).toBeVisible();
	await expectTargets48(page);
	await noDesktopHints(page);
	const url = page.url();
	await page.waitForTimeout(200);
	await page.goBack();
	await expect(sheet()).toHaveCount(0);
	expect(page.url()).toBe(url);

	// Remove clears the banner and the Add cover row comes back
	await page.getByRole('button', { name: 'Page cover' }).tap();
	await sheet().getByRole('menuitem', { name: 'Remove' }).tap();
	await expect(page.locator('.cover')).toHaveCount(0);
	await openSheet();
	await expect(sheet().getByRole('menuitem', { name: 'Add cover' })).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Change cover' })).toHaveCount(0);
});

test('C10 the phone cover entries are disabled offline with the helper', async () => {
	await mkPage(`Phone cover offline ${stamp()}`);
	await page.context().setOffline(true);
	try {
		await openSheet();
		await expect(sheet().getByText("You're offline")).toBeVisible();
		await expect(sheet().getByRole('menuitem', { name: 'Add cover' })).toBeDisabled();
		await expect(page.getByLabel('Cover image')).toBeDisabled();
	} finally {
		await page.context().setOffline(false);
	}
});
