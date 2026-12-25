// The new item sheet on the phone: rows as on the board, More closed, Times as its own view with swipes.
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { expectTargets48, noDesktopHints, signIn, swipe } from './helpers';

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const sheet = (p: Page) => p.getByRole('dialog', { name: 'Item' });
const showOn = (p: Page) => p.getByRole('radiogroup', { name: 'Show on' });
const times = (p: Page) => p.getByRole('list', { name: 'Times' }).getByRole('listitem');
const at = (d: string, h = '02') => ({ startAt: `${d}T${h}:00:00Z`, endAt: `${d}T${h}:45:00Z` });

test('a tap on a Today block opens the item: rows, three-part switch, More closed', async ({ page }) => {
	await signIn(page);
	const label = `Tap ${stamp()}`;
	const b = (await api(page, 'POST', '/api/blocks', { label, ...at(today()) })).block;
	await page.goto('/today');
	await page.getByRole('button', { name: label, exact: true }).tap();
	const s = sheet(page);
	await expect(s.getByLabel('Day', { exact: true })).toHaveValue(today());
	await expect(showOn(page).getByRole('radio', { name: 'Planner' })).toBeChecked();
	for (const n of ['Calendar', 'Planner', 'Both']) {
		const box = await showOn(page).getByText(n, { exact: true }).boundingBox();
		expect(box!.height).toBeGreaterThanOrEqual(47.5);
	}
	for (const n of ['Day', 'Start', 'End']) {
		const box = await s.locator('label.prop', { has: page.getByLabel(n, { exact: true }) }).boundingBox();
		expect(box!.height).toBeGreaterThanOrEqual(47.5);
	}
	await expect(s.getByRole('button', { name: 'Duplicate' })).toBeHidden();
	await s.getByText('More', { exact: true }).tap();
	await expect(s.getByRole('button', { name: 'Duplicate' })).toBeVisible();
	await noDesktopHints(page);
	await expectTargets48(page);
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('Times is its own view: swipe right done, left delete, Back returns to the item', async ({ page }) => {
	await signIn(page);
	const title = `Sit ${stamp()}`;
	const id = (await api(page, 'POST', '/api/items', { title })).item.id as string;
	for (const d of ['2031-08-05', '2031-08-07'])
		await api(page, 'POST', '/api/blocks', { itemId: id, ...at(d) });
	await page.goto(`/item/${id}`);
	await page.getByRole('button', { name: /^Times 0 of 2 done/ }).tap();
	await expect(times(page)).toHaveCount(2);
	await expect(showOn(page)).toBeHidden();
	await swipe(page, times(page).first().locator('.trow'), 'right');
	await expect(page.locator('.toast')).toContainText('Done. 1 left, Thu 7 Aug');
	await swipe(page, times(page).nth(1).locator('.trow'), 'left');
	await expect(times(page)).toHaveCount(1);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).tap();
	await expect(times(page)).toHaveCount(2);
	await expectTargets48(page);
	await noDesktopHints(page);
	await page.goBack();
	await expect(showOn(page)).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/item/${id}$`));
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('several times: Day and time opens the list with the tapped row open; Back closes the row first', async ({
	page,
}) => {
	await signIn(page);
	const title = `Rows ${stamp()}`;
	const id = (await api(page, 'POST', '/api/items', { title })).item.id as string;
	for (const h of ['02', '05']) await api(page, 'POST', '/api/blocks', { itemId: id, ...at(today(), h) });
	await page.goto('/today');
	await page.getByRole('button', { name: title, exact: true }).nth(1).tap();
	const s = sheet(page);
	await s.getByRole('button', { name: /^Day and time/ }).tap();
	const open = times(page).locator('[aria-expanded="true"]');
	await expect(open).toHaveCount(1);
	await expect(times(page).nth(1).locator('[aria-expanded="true"]')).toHaveCount(1);
	await expect(s.getByLabel('Start', { exact: true })).toHaveValue('13:00');
	await s.getByLabel('Start', { exact: true }).fill('12:00');
	await expect.poll(async () => (await api(page, 'GET', `/api/items/${id}/view`)).blocks.map((b: any) => b.startAt).sort()[1]).toBe(`${today()}T04:00:00Z`); // prettier-ignore
	await expect(open).toHaveCount(1);
	await expectTargets48(page);
	await page.goBack(); // the row first
	await expect(open).toHaveCount(0);
	await expect(times(page)).toHaveCount(2);
	await times(page).first().locator('button.when').tap();
	await expect(open).toHaveCount(1);
	await times(page).first().locator('button.when').tap();
	await expect(open).toHaveCount(0);
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('a value typed by hand is saved on Back and on Close', async ({ page }) => {
	await signIn(page);
	const label = `Typed ${stamp()}`;
	const b = (await api(page, 'POST', '/api/blocks', { label, ...at(today()) })).block;
	const start = async () => (await api(page, 'GET', `/api/items/${b.itemId}/view`)).blocks[0].startAt;
	await page.goto('/today');
	for (const [value, iso, leave] of [
		['08:00', '00:00', () => page.goBack()],
		[
			'08:15',
			'00:15',
			() => sheet(page).locator('[data-part="end"]').getByRole('button', { name: 'Close' }).tap(),
		],
	] as const) {
		await page.getByRole('button', { name: label, exact: true }).tap();
		const f = sheet(page).getByLabel('Start', { exact: true });
		await f.press('Home');
		await f.fill(value);
		await leave();
		await expect(sheet(page)).toBeHidden();
		await expect.poll(start).toBe(`${today()}T${iso}:00Z`);
	}
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});
