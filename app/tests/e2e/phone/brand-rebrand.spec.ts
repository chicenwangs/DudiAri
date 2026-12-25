import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('phone: Dudi Ari header mark, title, and one-time rename notice (>=48 dp OK)', async ({ page }) => {
	await signIn(page);
	await expect(page).toHaveTitle(/Dudi Ari$/);

	const mark = page.getByRole('link', { name: 'Dudi Ari home' });
	await expect(mark).toBeVisible();
	const svg = mark.locator('svg');
	await expect(svg).toHaveAttribute('viewBox', '0 0 16 16');
	const rectFill = await svg
		.locator('rect')
		.first()
		.evaluate((el) => getComputedStyle(el).fill);
	expect(rectFill).toBe('rgb(0, 0, 61)'); // #00003D

	const notice = page.getByRole('region', { name: 'Life Tracker is now Dudi Ari' });
	await expect(notice).toBeVisible();
	const ok = notice.getByRole('button', { name: 'OK' });
	const box = await ok.boundingBox();
	expect(box && Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);

	await ok.click();
	await expect(notice).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole('region', { name: 'Life Tracker is now Dudi Ari' })).toHaveCount(0);
});
