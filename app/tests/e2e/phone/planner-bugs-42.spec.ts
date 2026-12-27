// Planner view bugs of 4.2 (docs/v4.2/ADD-SHEET.md step 4), on the phone.
import { expect, test, type Page } from '@playwright/test';
import { api, stamp } from '../hardening-3-setup';
import { bottomBar, signIn } from './helpers';

test.use({ serviceWorkers: 'block' });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const cell = (p: Page) => p.getByRole('navigation', { name: /^Days\./ }).locator('a.sel');
const planned = async (p: Page) => Number(/(\d+) planned/.exec((await cell(p).getAttribute('aria-label')) ?? '')?.[1]); // prettier-ignore

test('#762 Month follows an add, its Undo and a tick', async ({ page }) => {
	await signIn(page);
	const name = `Dot ${stamp()}`;
	await page.goto('/month', { waitUntil: 'networkidle' });
	const before = await planned(page);
	await bottomBar(page).getByRole('button', { name: 'Add', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Add', exact: true });
	await sheet.getByRole('combobox', { name: 'What and when' }).fill(`${name} /calendar`);
	await sheet.getByRole('button', { name: /^Add to / }).click();
	await expect.poll(() => planned(page)).toBe(before + 1);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => planned(page)).toBe(before);
	await expect(page.locator('.agenda').getByText(name)).toHaveCount(0);

	const r = await api<{ item: { id: string } }>(page, 'POST', '/api/items', { title: name, date: today() });
	await page.reload({ waitUntil: 'networkidle' });
	const more = page.locator('.agenda .morebtn');
	if (await more.count()) await more.click();
	await page.getByRole('button', { name: `Actions for ${name}` }).click();
	const fresh = page.waitForResponse((x) => x.url().includes('/month/__data.json')); // the menu shows the row as it was when opened
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await fresh;
	await page.getByRole('button', { name: `Actions for ${name}` }).click();
	await expect(page.getByRole('button', { name: 'Not done', exact: true })).toBeVisible();
	await api(page, 'DELETE', `/api/items/${r.json.item.id}?scope=all`);
});

test('#706 phone Today leaves out a hidden type', async ({ page }) => {
	await signIn(page);
	const name = `Hid ${stamp()}`;
	const r = await api<{ item: { id: string } }>(page, 'POST', '/api/items', { title: name, date: today(), time: '09:00', type: 'Work' }); // prettier-ignore
	await page.goto('/today', { waitUntil: 'networkidle' });
	await expect(page.getByText(name).first()).toBeAttached();
	try {
		await api(page, 'PATCH', '/api/me/prefs', { hiddenTypes: ['Work'] });
		await page.reload({ waitUntil: 'networkidle' });
		await expect(page.getByText(name)).toHaveCount(0);
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { hiddenTypes: [] });
		await api(page, 'DELETE', `/api/items/${r.json.item.id}?scope=all`);
	}
});
