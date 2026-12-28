// #676 #694 #709: repeating items never lose a date.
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
const mkItem = async (page: Page, body: object) =>
	(await api(page, 'POST', '/api/items', body)).j.item.id as string;
const rule = async (page: Page, id: string) => (await api(page, 'GET', `/api/items/${id}`)).j.item.rrule;
/** the dates of one series between two days */
const dates = async (page: Page, id: string, from: string, to: string) => {
	const j = (await api(page, 'GET', `/api/calendar?from=${from}&to=${to}`)).j;
	return (j.items as { seriesId?: string; date: string }[]).filter((i) => i.seriesId === id).map((i) => i.date); // prettier-ignore
};

test('#676 a doubled weekday shows once on Print and Week', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	// 2031-03-04 is a Tuesday
	const id = await mkItem(page, { title: 'Twice Tuesday', date: '2031-03-04', rrule: 'FREQ=WEEKLY;BYDAY=TU,TU' }); // prettier-ignore
	try {
		await page.goto('/print?from=2031-03-03&to=2031-03-09');
		await expect(page.getByText('Twice Tuesday', { exact: true })).toHaveCount(1);
		await page.goto('/week?w=2031-03-03');
		await expect(page.getByRole('link', { name: /Twice Tuesday/ })).toHaveCount(1);
		expect(errors).toEqual([]);
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#694 "All items" on a later date of the item sheet keeps every date', async ({ page }) => {
	await signIn(page);
	// 2031-03-03 is a Monday; Wednesday 12 moves to Saturday 15
	const id = await mkItem(page, { title: 'Weekday move', date: '2031-03-03', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=9' }); // prettier-ignore
	try {
		await page.goto(`/item/${id}@2031-03-12`);
		await page.getByLabel('Date', { exact: true }).fill('2031-03-15');
		await page.getByLabel('Date', { exact: true }).press('Tab');
		const ask = page.getByRole('alertdialog', { name: /Edit repeating item/ });
		await ask.getByRole('radio', { name: 'All items' }).check();
		await ask.getByRole('button', { name: 'Save' }).click();
		await expect(page.locator('.toast')).toContainText('Date: Sat 15 Mar');
		expect(await dates(page, id, '2031-03-01', '2031-04-01')).toEqual(
			[6, 7, 8, 9, 10, 13, 14, 15, 16].map((n) => `2031-03-${String(n).padStart(2, '0')}`),
		);
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#709 an end date that gives no date is refused with a message', async ({ page }) => {
	await signIn(page);
	// starts Tuesday 4 March, repeats on Mondays
	const id = await mkItem(page, { title: 'No date end', date: '2031-03-04', rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' }); // prettier-ignore
	try {
		await page.goto(`/item/${id}`);
		await page.getByLabel('Repeat ends').selectOption('until');
		await expect(page.locator('.toast')).toContainText('until 3 Apr 2031');
		const before = await rule(page, id);
		await page.getByLabel('End date').fill('2031-03-04');
		await page.getByLabel('End date').press('Tab');
		await expect(page.locator('.toast')).toContainText('No date falls');
		await expect(page.getByLabel('End date')).toHaveValue(before.split('UNTIL=')[1]);
		expect(await rule(page, id)).toBe(before);
	} finally {
		await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#709 a planner block: the sheet says so before saving a repeat with no date', async ({ page }) => {
	await signIn(page);
	// 2031-03-08 is a Saturday: "Every weekday" ending that day has no date
	const made = await api(page, 'POST', '/api/blocks', { label: 'Saturday only', startAt: '2031-03-08T02:00:00Z' }); // prettier-ignore
	const id = made.j.block.id as string;
	try {
		await page.goto('/?d=2031-03-08');
		await page.getByRole('group', { name: 'Saturday only' }).click();
		const sheet = page.getByRole('dialog', { name: 'Item' });
		await sheet.getByLabel('Repeat', { exact: true }).selectOption('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'); // prettier-ignore
		await expect(page.locator('.toast')).toContainText('Repeats every weekday');
		let sent = false;
		page.on('request', (r) => (sent ||= r.method() === 'PATCH' && r.url().includes(id)));
		await sheet.getByLabel('Repeat ends').selectOption('until');
		// "On date" starts a month out; typing the first day itself leaves no date
		await expect.poll(() => sent).toBe(true);
		sent = false;
		await sheet.getByLabel('End date').fill('2031-03-08');
		await sheet.getByLabel('End date').press('Tab');
		await expect(page.locator('.toast')).toContainText('No date falls');
		expect(sent).toBe(false);
	} finally {
		await api(page, 'DELETE', `/api/blocks/${id}?scope=all`);
	}
});
