// 4.2 on a phone: a block made without an item has one, and opens it like any other planner row.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

test('a block opens its item from Today and Week', async ({ page }) => {
	await signIn(page);
	const d = await page.evaluate(() =>
		new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()),
	);
	const label = 'e2e phone one item';
	const at = (hm: string) => new Date(`${d}T${hm}:00+08:00`).toISOString().slice(0, 19) + 'Z';
	const made = await api(page, 'POST', '/api/blocks', { label, startAt: at('10:00'), endAt: at('11:00') });
	const itemId = made.j.block.itemId as string;
	const title = page.getByRole('dialog', { name: 'Item' }).locator('.title-btn .tt');
	try {
		await page.goto('/today');
		await page.getByRole('button', { name: label, exact: true }).click();
		await expect(title).toHaveText(label);
		await page.goto('/week');
		await page.getByRole('link', { name: label }).first().click();
		await expect(title).toHaveText(label);
	} finally {
		await api(page, 'DELETE', `/api/items/${itemId}`);
	}
});
