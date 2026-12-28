import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('phone: DudiAri header mark, title, and one-time rename notice (>=48 dp OK)', async ({ page }) => {
	await signIn(page);
	await page.evaluate(() => localStorage.removeItem('lt-rebrand-dudi-ari-seen')); // someone who used the old name
	await page.reload();
	await expect(page).toHaveTitle(/DudiAri$/);

	const mark = page.getByRole('link', { name: 'DudiAri home' });
	await expect(mark).toBeVisible();
	const svg = mark.locator('svg');
	await expect(svg).toHaveAttribute('viewBox', '0 0 16 16');
	const rectFill = await svg
		.locator('rect')
		.first()
		.evaluate((el) => getComputedStyle(el).fill);
	expect(rectFill).toBe('rgb(0, 0, 61)'); // #00003D

	const notice = page.getByRole('region', { name: 'Life Tracker is now DudiAri' });
	await expect(notice).toBeVisible();
	const ok = notice.getByRole('button', { name: 'OK' });
	const box = await ok.boundingBox();
	expect(box && Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);

	await ok.click();
	await expect(notice).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole('region', { name: 'Life Tracker is now DudiAri' })).toHaveCount(0);
});
