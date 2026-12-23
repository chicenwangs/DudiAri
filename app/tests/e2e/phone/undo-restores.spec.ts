// Phone: a double tap on Move all to today keeps the one real Undo.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('#735 a double tap on Move all to today: one request, and Undo brings the row back', async ({
	page,
}) => {
	await signIn(page);
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: `slip ${Date.now().toString(36)}`, date: '2020-01-01' }),
		});
		return ((await r.json()) as { item: { id: string } }).item.id;
	});
	let sent = 0;
	page.on('request', (r) => void (r.url().endsWith('/api/items/move-all') && sent++));
	await page.goto('/today');
	await page.waitForLoadState('networkidle');
	await page.locator('main .slip .all').evaluate((b: HTMLElement) => {
		b.click();
		b.click();
	});
	await expect(page.locator('.toast')).toContainText(/Moved [1-9]/);
	await page.waitForLoadState('networkidle');
	expect(sent).toBe(1);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	const date = () => page.evaluate(async (i) => ((await (await fetch(`/api/items/${i}`)).json()) as { item: { date: string } }).item.date, id); // prettier-ignore
	await expect.poll(date).toBe('2020-01-01');
	await page.evaluate((i) => fetch(`/api/items/${i}`, { method: 'DELETE' }), id);
});
