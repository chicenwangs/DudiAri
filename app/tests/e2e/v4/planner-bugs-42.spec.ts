// Planner view bugs of 4.2 (docs/v4.2/ADD-SHEET.md step 4), on the computer.
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

// routes are cut here: nothing may be answered from the service worker's copy
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const mk = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/items', body)).item.id as string; // prettier-ignore
const drop = (p: Page, id: string) => call(p, 'DELETE', `/api/items/${id}?scope=all`);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const toast = (p: Page) => p.locator('.toast');
const status = async (p: Page, id: string) => (await api(p, 'GET', `/api/items/${id}/view`)).item.status;
async function week(page: Page, day: string) {
	await page.goto(`/week?w=${day}`, { waitUntil: 'networkidle' });
}

test('#769 a Week tick has a toast with Undo, and offline it waits to sync', async ({ page, context }) => {
	await signIn(page);
	const [a, b] = [`Tick ${stamp()}`, `Later ${stamp()}`];
	const one = await mk(page, { title: a, date: '2031-05-06', time: '09:00' });
	const two = await mk(page, { title: b, date: '2031-05-07', time: '09:00' });
	await week(page, '2031-05-05');
	const sq = (name: string) => page.locator('.wrap .lt-sq').and(page.getByRole('button', { name: new RegExp(`^${name}: `) })); // prettier-ignore
	await sq(a).click();
	await expect(toast(page)).toContainText(a);
	await toast(page).getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => status(page, one)).toBe('todo');
	await expect(sq(a)).not.toHaveClass(/\bon\b/);

	await context.setOffline(true);
	await sq(b).click();
	await expect(toast(page)).toContainText('Waiting to sync');
	await expect(sq(b)).toHaveAccessibleName(new RegExp(`^${b}: In progress`));
	await sq(b).click();
	await expect(sq(b)).toHaveClass(/\bon\b/);
	await context.setOffline(false);
	await expect.poll(() => status(page, two)).toBe('done');
	await expect(sq(b)).toHaveClass(/\bon\b/);
	// synced: from here on the row follows the server again
	await api(page, 'PATCH', `/api/items/${two}`, { status: 'todo' });
	await sq(a).click(); // any change reloads the week
	await expect(sq(a)).toHaveAccessibleName(new RegExp(`^${a}: In progress`));
	await expect(sq(b)).not.toHaveClass(/\bon\b/);
	await drop(page, one);
	await drop(page, two);
});

test('the Week menu closes on Escape, on an outside click and on Back', async ({ page }) => {
	await signIn(page);
	await week(page, '2031-05-05');
	const button = page.getByRole('button', { name: 'Week menu' });
	const menu = page.getByRole('menu');
	await button.click();
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(button).toBeFocused();
	await button.click();
	await page.locator('.wrap h1').click();
	await expect(menu).toHaveCount(0);
	await button.click();
	await button.click();
	await expect(menu).toHaveCount(0);
	await button.click();
	await expect(menu).toBeVisible();
	await page.goBack();
	await expect(menu).toHaveCount(0);
	await expect(page).toHaveURL(/\/week\?w=2031-05-05/);
});

test('#714 Escape in the Week popup closes it without a page error', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await week(page, '2031-05-05');
	const lane = page.locator('.fc-timegrid-slot-lane[data-time="09:00:00"]');
	await lane.scrollIntoViewIfNeeded();
	const y = (await lane.boundingBox())!.y + 4;
	const col = (await page.locator('.fc-timegrid-col[data-date="2031-05-08"]').boundingBox())!;
	const popup = page.getByRole('dialog', { name: 'New entry' });
	for (let i = 0; i < 2; i++) {
		await page.mouse.click(col.x + col.width / 2, y);
		await expect(popup.getByRole('combobox', { name: 'What and when' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(popup).toHaveCount(0);
	}
	expect(errors).toEqual([]);
});

test('#706 a hidden type leaves the due chips too', async ({ page }) => {
	await signIn(page);
	const name = `Due ${stamp()}`;
	const id = await mk(page, { title: name, date: today(), type: 'Work' });
	await page.goto(`/?d=${today()}`, { waitUntil: 'networkidle' });
	const chip = page.locator('.due .chip', { hasText: name });
	await expect(chip).toBeVisible();
	const bar = page.locator('.cal').getByRole('button', { name: 'Work', exact: true });
	await bar.click();
	await expect(chip).toHaveCount(0);
	await bar.click();
	await expect(chip).toBeVisible();
	await drop(page, id);
});

test('#707 the new type box is wholly on screen with 9 types, also at 1024 x 700', async ({ page }) => {
	await signIn(page);
	const made: string[] = [];
	const count = async () => (await api(page, 'GET', '/api/item-types')).types.length as number;
	while ((await count()) < 9) made.push((await api(page, 'POST', '/api/item-types', { name: `T${made.length}${stamp()}`.slice(0, 30), bg: '#E5D4F5', slug: `zz${made.length}${Date.now() % 100000}` })).type.id); // prettier-ignore
	try {
		for (const size of [
			{ width: 1440, height: 900 },
			{ width: 1024, height: 700 },
		]) {
			// prettier-ignore
			await page.setViewportSize(size);
			await page.goto('/', { waitUntil: 'networkidle' });
			await page.locator('.cal').getByRole('button', { name: 'New type' }).click();
			const name = page.locator('.pop input').first();
			const add = page.getByRole('button', { name: 'Add type', exact: true });
			await expect(add).toBeAttached();
			// a hit test, not a click: a click scrolls a clipping card and would hide the fault
			expect(
				await add.evaluate((el) => {
					const r = el.getBoundingClientRect();
					return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
				}),
			).toBe(true);
			const box = (await page.locator('.pop').boundingBox())!;
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(size.width);
			expect(box.y + box.height).toBeLessThanOrEqual(size.height);
			await name.press('Escape');
			await expect(page.locator('.pop')).toHaveCount(0);
		}
	} finally {
		for (const id of made) await call(page, 'DELETE', `/api/item-types/${id}`);
	}
});

test('#669 too long a text is said in a sentence, while typing and by the old body', async ({ page }) => {
	await signIn(page);
	const old = await call(page, 'POST', '/api/quickadd', { text: `${'y'.repeat(530)} 15:00` });
	expect(old.status).toBe(400);
	expect((old.json as any).error.message).toBe('Text can be at most 500 characters.');
	await page.goto('/today', { waitUntil: 'networkidle' });
	await page.keyboard.press('n');
	const box = page.getByRole('dialog', { name: 'Quick add' });
	await box.getByRole('combobox', { name: 'What and when' }).fill('y'.repeat(201));
	await expect(box.getByRole('alert')).toContainText('Title can be at most 200 characters (201 now).');
	await box.getByRole('combobox', { name: 'What and when' }).fill('');
});

test('two reminder checks at once ask the server once, so none is swallowed', async ({ page }) => {
	await signIn(page);
	let asked = 0;
	let open!: () => void;
	const gate = new Promise<void>((r) => (open = r));
	await page.route('**/api/reminders/inbox', async (route) => {
		const n = ++asked;
		await gate;
		await route.fulfill({ json: { reminders: [{ id: `r${n}`, title: `Ring ${n}`, route: '/', late: false, more: 0 }] } }); // prettier-ignore
	});
	await page.goto('/today', { waitUntil: 'load' });
	await expect.poll(() => asked).toBe(1);
	await page.evaluate(() => {
		for (let i = 0; i < 2; i++) document.dispatchEvent(new Event('visibilitychange'));
	});
	await page.waitForTimeout(300);
	open();
	await expect(toast(page)).toContainText('Ring 1');
	expect(asked).toBe(1);
});
