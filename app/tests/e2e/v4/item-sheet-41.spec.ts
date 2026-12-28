// v4.1.0 easy list: item sheet fixes (#562, #608, #625, #626, #627).
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { prettyDate } from '../../../src/lib/time';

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
const drop = (page: Page, id: string) => api(page, 'DELETE', `/api/items/${id}`);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Item' });

test('#562 the item eyebrow shows the type name, not its stored key', async ({ page }) => {
	await signIn(page);
	// the built-in Exam type is named Deadline: the sheet must say Deadline, not Exam
	const id = await mkItem(page, { title: 'Eyebrow probe', date: '2031-03-04', type: 'Exam' });
	try {
		await page.goto(`/item/${id}`);
		await expect(page.getByLabel('Type').locator('option:checked')).toHaveText('Deadline');
	} finally {
		await drop(page, id);
	}
});

test('#608 history shows the owner-local day, not the UTC day', async ({ page }) => {
	await signIn(page);
	// a zone where "now" is on a different date than UTC, so the buggy UTC slice is visibly wrong
	const tz = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Etc/GMT+12';
	const id = await mkItem(page, { title: 'History probe', date: '2031-03-05' });
	try {
		expect((await api(page, 'PATCH', '/api/me/prefs', { timezone: tz })).s).toBe(200);
		await page.goto(`/item/${id}`);
		const local = new Date().toLocaleDateString('en-CA', { timeZone: tz });
		await expect(page.locator('.hist dd').first()).toHaveText(prettyDate(local));
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { timezone: 'Asia/Kuala_Lumpur' });
		await drop(page, id);
	}
});

test('#625 a step link swaps the open sheet instead of stacking', async ({ page }) => {
	await signIn(page);
	const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
	const parent = await mkItem(page, { title: 'Parent probe', date: day, time: '10:00' });
	const step = (await api(page, 'POST', '/api/items', { title: 'Step probe', parentId: parent })).j.item
		.id as string;
	try {
		await page.goto('/today');
		await page.getByRole('button', { name: 'Parent probe', exact: true }).first().click();
		await expect(sheet(page)).toBeVisible();
		await sheet(page).getByRole('link', { name: 'Step probe' }).click();
		await expect(page).toHaveURL(new RegExp(`/item/${step}$`));
		// one sheet, now showing the step (before: the parent sheet stayed over the step page)
		await expect(sheet(page)).toHaveCount(1);
		await expect(sheet(page).locator('.title .tt')).toHaveText('Step probe');
	} finally {
		await drop(page, step);
		await drop(page, parent);
	}
});

test('#626 undo of a postponed occurrence never leaves /item/null', async ({ page }) => {
	await signIn(page);
	// widen the race: the bus-triggered reload after Undo is still in flight when the sheet closes
	await page.route('**/api/items/*/view', async (route) => {
		await new Promise((r) => setTimeout(r, 500));
		await route.continue();
	});
	const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
	const id = await mkItem(page, { title: 'Undo date probe', date: day, time: '09:00', rrule: 'FREQ=DAILY' });
	try {
		await page.goto('/today');
		await page.getByRole('button', { name: 'Undo date probe', exact: true }).first().click();
		await expect(sheet(page)).toBeVisible();
		await page.getByRole('button', { name: /Postpone/ }).click();
		await page.getByRole('group', { name: 'Postpone' }).getByRole('button', { name: 'Tomorrow' }).click();
		await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
		await expect(page).not.toHaveURL(/\/item\/(null|undefined)/);
		// the sheet still shows a real row, not a 404 card
		await expect(page.getByText('Could not load this item.')).toHaveCount(0);
	} finally {
		await drop(page, id);
	}
});

test('#627 a save on an item deleted elsewhere says so instead of keeping the dead row', async ({ page }) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Deleted probe', date: '2031-03-07' });
	await page.goto(`/item/${id}`);
	await expect(page.locator('.title .tt')).toHaveText('Deleted probe');
	// deleted elsewhere (another tab / the trash job)
	await drop(page, id);
	// change Type -> a save that answers 404
	await page.getByLabel('Type').selectOption({ index: 1 });
	await expect(page.getByText('This item was deleted.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
});
