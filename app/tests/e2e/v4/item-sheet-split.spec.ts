// Parts of the item sheet that had no test before ItemView was split into parts: steps, time block chips,
// repeat count + custom cancel, a refused save, and text still being typed when the sheet goes or swaps item.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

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
const mkItem = async (page: Page, body: Record<string, unknown>) => {
	const r = await api(page, 'POST', '/api/items', body);
	expect(r.s).toBe(201);
	return r.j.item.id as string;
};
const view = async (page: Page, id: string) => (await api(page, 'GET', `/api/items/${id}/view`)).j;
const drop = (page: Page, id: string) => api(page, 'DELETE', `/api/items/${id}`);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Item' });

test('steps: the square cycles a step and the count follows', async ({ page }) => {
	await signIn(page);
	const parent = await mkItem(page, { title: 'Split steps', date: '2031-04-01' });
	await mkItem(page, { title: 'Split step one', parentId: parent });
	try {
		await page.goto(`/item/${parent}`);
		const steps = page.locator('.steps');
		await expect(steps.locator('h2')).toHaveText('Steps 0/1');
		await steps.getByRole('button', { name: /Activate to start/ }).click();
		await steps.getByRole('button', { name: /Activate to complete/ }).click();
		await expect(steps.locator('h2')).toHaveText('Steps 1/1');
		await expect(steps.getByRole('link', { name: 'Split step one' })).toHaveClass(/done/);
	} finally {
		await drop(page, parent);
	}
});

test('time blocks: a chip moves the planner to its day', async ({ page }) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Split blocks' });
	for (const d of ['2031-04-02', '2031-04-09'])
		expect(
			(
				await api(page, 'POST', '/api/blocks', {
					itemId: id,
					startAt: `${d}T02:00:00Z`,
					endAt: `${d}T03:00:00Z`,
				})
			).s,
		).toBe(201);
	try {
		await page.goto(`/item/${id}`);
		const rows = page.getByRole('list', { name: 'Times' }).getByRole('listitem');
		await expect(rows).toHaveCount(2);
		await expect(page.getByRole('region', { name: 'Planner for Wed 2 Apr 2031' })).toBeVisible();
		await rows
			.nth(1)
			.getByRole('button', { name: /^Wed 9 Apr/ })
			.click();
		await expect(page.getByRole('region', { name: 'Planner for Wed 9 Apr 2031' })).toBeVisible();
		await expect(page.locator('.tb .planner .blk')).toHaveCount(1);
	} finally {
		await drop(page, id);
	}
});

test('repeat: Custom… Cancel leaves the rule, "After N times" saves the number', async ({ page }) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Split repeat', date: '2031-04-03', rrule: 'FREQ=WEEKLY' });
	const rule = async () => (await view(page, id)).item.rrule as string;
	try {
		await page.goto(`/item/${id}`);
		const before = await rule();
		await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('__custom__');
		const box = page.getByRole('region', { name: 'Custom repeat' });
		await box.getByRole('button', { name: 'Cancel' }).click();
		await expect(box).toBeHidden();
		expect(await rule()).toBe(before);
		await page.getByLabel('Repeat ends').selectOption('count');
		await expect.poll(rule).toContain('COUNT=5');
		await page.getByLabel('Occurrences').fill('7');
		await page.getByLabel('Occurrences').blur();
		await expect.poll(rule).toContain('COUNT=7');
	} finally {
		await drop(page, id);
	}
});

test('a refused save says why and puts the saved value back', async ({ page }) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Split refused', date: '2031-04-04', time: '10:00' });
	try {
		await page.goto(`/item/${id}`);
		await page.route(`**/api/items/${id}`, (r) =>
			r.request().method() === 'PATCH'
				? r.fulfill({
						status: 400,
						contentType: 'application/json',
						body: JSON.stringify({ error: { code: 'bad_request', message: 'Refused for the test' } }),
					})
				: r.continue(),
		);
		const time = page.locator('.props input[type="time"]');
		await time.fill('11:30');
		await expect(page.locator('.toast')).toContainText('Refused for the test');
		await expect(time).toHaveValue('10:00');
	} finally {
		await drop(page, id);
	}
});

test('typed notes and title are saved when the sheet swaps item or closes', async ({ page }) => {
	await signIn(page);
	const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
	const parent = await mkItem(page, { title: 'Split swap parent', date: day, time: '10:00' });
	const step = await mkItem(page, { title: 'Split swap step', parentId: parent });
	try {
		await page.goto('/today');
		await page.getByRole('button', { name: 'Split swap parent', exact: true }).first().click();
		const dlg = sheet(page);
		await dlg.locator('.empty').click();
		await dlg.locator('#iv-notes').fill('typed just before the swap');
		await expect(dlg.locator('.savestate')).toContainText('Saving…');
		// inside the 700 ms save wait
		await dlg.getByRole('link', { name: 'Split swap step' }).click();
		await expect(dlg).toHaveCount(1); // the old sheet fades out
		await expect(dlg.locator('.title-btn .tt')).toHaveText('Split swap step');
		await expect.poll(async () => (await view(page, parent)).item.notes).toBe('typed just before the swap');
		expect((await view(page, step)).item.notes).toBeNull();
		await dlg.locator('.title-btn').click();
		await dlg.locator('#iv-title').fill('Split swap step renamed');
		await page.goBack();
		await expect.poll(async () => (await view(page, step)).item.title).toBe('Split swap step renamed');
	} finally {
		await drop(page, step);
		await drop(page, parent);
	}
});
