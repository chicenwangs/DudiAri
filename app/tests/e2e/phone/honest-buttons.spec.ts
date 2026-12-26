// PR 895 (phone): honest buttons for #737, #802, #630 and phone Markdown export Copy (#638/#794).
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

test('#737 phone Preferences timezone reverts after failed offline save', async () => {
	await page.goto('/settings/preferences');
	const tz = page.getByLabel('Timezone');
	const stored = await tz.inputValue();
	const other = stored === 'America/New_York' ? 'Europe/Paris' : 'America/New_York';
	await page.context().setOffline(true);
	try {
		await tz.selectOption(other);
		await expect(page.locator('.toast').first()).toContainText(/offline|not saved/i);
		await expect(tz).toHaveValue(stored);
	} finally {
		await page.context().setOffline(false);
	}
});

test('#630 phone Account display name typed offline is kept', async () => {
	await page.goto('/settings/account');
	await page.waitForLoadState('networkidle');
	const dn = page.locator('#dn');
	await dn.fill('Phone Offline Name');
	await page.context().setOffline(true);
	try {
		await page.locator('form[action="?/profile"] button[type=submit]').click();
		await expect(page.locator('.toast').first()).toContainText(/offline/i);
		await expect(page.locator('h1')).toHaveText('Account');
		await expect(dn).toHaveValue('Phone Offline Name');
	} finally {
		await page.context().setOffline(false);
	}
});

test('#638/#794 phone Markdown export Copy does not say Copied when clipboard rejects', async () => {
	const errors: string[] = [];
	const onErr = (e: Error) => errors.push(e.message);
	page.on('pageerror', onErr);
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Phone export copy test' }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	});
	try {
		await page.goto(`/pages/${id}`);
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page
			.getByRole('dialog', { name: 'Page actions' })
			.getByRole('menuitem', { name: /Export/ })
			.click();
		const sheet = page.getByRole('dialog', { name: 'Markdown' });
		await expect(sheet).toBeVisible();
		await page.evaluate(() => {
			navigator.clipboard.writeText = () =>
				Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
		});
		const copyBtn = sheet.getByRole('button', { name: 'Copy' });
		await copyBtn.click();
		await expect(page.locator('.toast').first()).toContainText(/Couldn't copy/i);
		await expect(copyBtn).toHaveText('Copy');
		expect(errors).toEqual([]);
	} finally {
		page.off('pageerror', onErr);
		await page.evaluate((id) => fetch(`/api/pages/${id}`, { method: 'DELETE' }), id);
	}
});
