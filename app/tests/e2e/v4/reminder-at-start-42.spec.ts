// 4.2: a reminder "at start" (0 minutes before) says so on the item; the other rule texts stay as they were.
import { expect, test } from '@playwright/test';
import { signIn } from '../phone/helpers';

test('reminder rules on the item: "At start", and "before" texts as before', async ({ page }) => {
	await signIn(page);
	const post = async (path: string, data: unknown) => {
		const r = await page.request.post(path, { data, headers: { origin: new URL(page.url()).origin } });
		expect(r.status()).toBe(201);
		return r.json();
	};
	const { item } = await post('/api/items', { title: 'at start 42', date: '2031-12-02', time: '10:00' });
	for (const offset of ['at start', '15min', '1d', '90min'])
		await post('/api/reminders', { source: 'planner_item', sourceId: item.id, offset });
	await page.goto(`/item/${item.id}`);
	const rules = page.locator('.rem .row', { hasText: '⏰' }).locator('span:first-child');
	// in the order they fire
	await expect(rules).toHaveText([
		/· 1 day before$/,
		/· 90 minutes before$/,
		/· 15 minutes before$/,
		/· At start$/,
	]);
	await page.request.delete(`/api/items/${item.id}`, { headers: { origin: new URL(page.url()).origin } });
});
