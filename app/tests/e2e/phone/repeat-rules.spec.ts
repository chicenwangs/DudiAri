// #676 #694 #709 on the phone: repeating items never lose a date.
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
const mkItem = async (page: Page, body: object) =>
	(await api(page, 'POST', '/api/items', body)).j.item.id as string;

test('#676 a doubled weekday shows once on Print', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const id = await mkItem(page, { title: 'Phone twice Tuesday', date: '2032-03-02', rrule: 'FREQ=WEEKLY;BYDAY=TU,TU' }); // prettier-ignore
	try {
		await page.goto('/print?from=2032-03-01&to=2032-03-07');
		await expect(page.getByText('Phone twice Tuesday', { exact: true })).toHaveCount(1);
		expect(errors).toEqual([]);
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#694 "All items" on a later date of the item sheet keeps every date', async ({ page }) => {
	await signIn(page);
	// 2032-03-01 is a Monday; Wednesday 10 moves to Saturday 13
	const id = await mkItem(page, { title: 'Phone weekday move', date: '2032-03-01', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=9' }); // prettier-ignore
	try {
		await page.goto(`/item/${id}@2032-03-10`);
		await page.getByLabel('Date', { exact: true }).fill('2032-03-13');
		await page.getByLabel('Date', { exact: true }).blur();
		const ask = page.getByRole('alertdialog', { name: /Edit repeating item/ });
		await ask.getByRole('radio', { name: 'All items' }).check();
		await ask.getByRole('button', { name: 'Save' }).click();
		await expect(page.locator('.toast')).toContainText('Date: ');
		const j = (await api(page, 'GET', '/api/calendar?from=2032-03-01&to=2032-04-01')).j;
		expect((j.items as { seriesId?: string; date: string }[]).filter((i) => i.seriesId === id).map((i) => i.date)).toEqual(
			[4, 5, 6, 7, 8, 11, 12, 13, 14].map((n) => `2032-03-${String(n).padStart(2, '0')}`),
		); // prettier-ignore
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#709 an end date that gives no date is refused with a message', async ({ page }) => {
	await signIn(page);
	// starts Tuesday 2 March, repeats on Mondays
	const id = await mkItem(page, { title: 'Phone no date end', date: '2032-03-02', rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' }); // prettier-ignore
	const rule = async () => (await api(page, 'GET', `/api/items/${id}`)).j.item.rrule as string;
	try {
		await page.goto(`/item/${id}`);
		await page.getByLabel('Repeat ends').selectOption('until');
		await expect(page.locator('.toast')).toContainText('Repeats ');
		const before = await rule();
		await page.getByLabel('End date').fill('2032-03-02');
		await page.getByLabel('End date').blur();
		await expect(page.locator('.toast')).toContainText('No date falls');
		expect(await rule()).toBe(before);
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});
