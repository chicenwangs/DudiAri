// 4.3 Export a timeframe on phone: clean layout, ≥ 48×48 dp targets, no horizontal overflow.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('4.3 print options fit phone width with >= 48dp targets and no overflow', async ({ page }) => {
	await signIn(page);
	await page.goto('/print?from=2033-05-02&to=2033-05-08');

	await expect(page.getByRole('group', { name: 'Print range' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save as PDF' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeVisible();

	// No horizontal page overflow on phone
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	expect(overflow).toBeLessThanOrEqual(1);

	// All interactive option controls meet the 48×48 dp touch floor
	const controls = [
		page.getByLabel('From', { exact: true }),
		page.getByLabel('To', { exact: true }),
		page.getByRole('button', { name: 'This week' }),
		page.getByRole('button', { name: 'Next week' }),
		page.getByRole('button', { name: 'This month' }),
		page.getByRole('group', { name: 'Paper' }).getByRole('button', { name: 'A4' }),
		page.getByRole('group', { name: 'Paper' }).getByRole('button', { name: 'Letter' }),
		page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Landscape' }),
		page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Portrait' }),
		page.getByRole('button', { name: 'Save as PDF' }),
		page.getByRole('button', { name: 'Print', exact: true }),
	];
	for (const loc of controls) {
		const box = (await loc.boundingBox())!;
		expect(box.height, `height of ${await loc.innerText().catch(() => 'input')}`).toBeGreaterThanOrEqual(48);
		expect(box.width, `width of ${await loc.innerText().catch(() => 'input')}`).toBeGreaterThanOrEqual(48);
	}
	for (const name of ['Descriptions', 'Page shortcuts', 'Done items', 'All-day items row']) {
		const lbl = page.locator('label', { hasText: name });
		const box = (await lbl.boundingBox())!;
		expect(box.height, `height of checkbox label ${name}`).toBeGreaterThanOrEqual(48);
	}

	// Segmented controls and toggles work cleanly on phone
	await page.getByRole('group', { name: 'Paper' }).getByRole('button', { name: 'Letter' }).click();
	await expect(page).toHaveURL(/paper=letter/);
	await page.getByLabel('Done items').uncheck();
	await expect(page).toHaveURL(/done=0/);
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
	).toBeLessThanOrEqual(1);
});
