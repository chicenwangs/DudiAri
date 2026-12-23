// PR 883 on desktop, 1280 px: a long unbroken title never pushes Undo or × out of the delete toast (#699).
import { expect, test } from '@playwright/test';
import { api, stamp } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

test('#699: the delete toast keeps Undo and Close inside it', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await signIn(page);
	const title = `T${stamp()}`.padEnd(200, 'W');
	const day = '2031-05-14';
	expect((await api(page, 'POST', '/api/items', { title, date: day, time: '10:00' })).status).toBeLessThan(300); // prettier-ignore
	await page.goto(`/today?d=${day}`);
	await page.getByRole('button', { name: `Actions for ${title}` }).click();
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	const toast = page.locator('.toast');
	await expect(toast).toBeVisible();
	const box = (await toast.boundingBox())!;
	for (const name of ['Undo', 'Close']) {
		const b = (await toast.getByRole('button', { name }).boundingBox())!;
		expect(b.x + b.width, name).toBeLessThanOrEqual(box.x + box.width + 1);
	}
	await toast.getByRole('button', { name: 'Undo' }).click();
});
