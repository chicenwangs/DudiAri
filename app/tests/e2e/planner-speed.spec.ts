// #546: planner speed, capped long lists (20 + "N more"), MonthCalendar burst cap, and navigation loading bar.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const PREFIX = `spd546-${Date.now().toString(36)}`;

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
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

async function api(page: Page, method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b !== undefined ? { 'Content-Type': 'application/json' } : undefined,
				body: b !== undefined ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => ({})) };
		},
		[method, path, body],
	);
}

async function makeItems(
	page: Page,
	list: Array<{ title: string; date: string | null; time?: string | null }>,
) {
	const ids: string[] = [];
	for (const it of list) {
		const r = await api(page, 'POST', '/api/items', it);
		expect(r.s).toBe(201);
		ids.push(r.j.item.id as string);
	}
	return ids;
}

async function deleteAll(page: Page, ids: string[]) {
	for (const id of ids) {
		await api(page, 'DELETE', `/api/items/${encodeURIComponent(id)}`);
	}
}

test('small-data Home, Week, and Month each open in under 1.5 s', async ({ page }) => {
	await signIn(page);
	for (const path of ['/', '/week', '/month']) {
		const t0 = Date.now();
		await page.goto(path, { waitUntil: 'networkidle' });
		const elapsed = Date.now() - t0;
		expect(elapsed, `${path} took ${elapsed} ms`).toBeLessThan(1500);
	}
});

test('Due today caps at 20 chips with expandable "N more", and MonthCalendar caps burst cell DOM while keeping honest count', async ({
	page,
}) => {
	await signIn(page);
	const today = await page.evaluate(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
	// Use a dedicated date in this month for the burst cell check so existing data doesn't interfere
	const burstDate = `${today.slice(0, 7)}-${today.endsWith('15') ? '16' : '15'}`;
	const ids: string[] = [];
	try {
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} due ${String(i).padStart(2, '0')}`,
					date: today,
				})),
			)),
		);
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} burst ${String(i).padStart(2, '0')}`,
					date: burstDate,
				})),
			)),
		);

		await page.goto(`/?d=${today}`, { waitUntil: 'networkidle' });

		// Due today capped at 20 chips initially, with "N more" button showing the rest
		const due = page.locator('.due');
		const initialChips = await due.locator('.chip').count();
		expect(initialChips).toBe(20);
		const moreBtn = due.getByRole('button', { name: /\d+ more/i });
		await expect(moreBtn).toBeVisible();
		await moreBtn.click();
		expect(await due.locator('.chip').count()).toBeGreaterThanOrEqual(25);

		// Burst day cell keeps honest +N more count while keeping FullCalendar DOM bounded (<= 20 harnesses in cell)
		const cell = page.locator(`.fc-daygrid-day[data-date="${burstDate}"]`);
		const cellEvents = await cell.locator('.fc-daygrid-event-harness').count();
		expect(cellEvents).toBeLessThanOrEqual(20);
		const moreLink = cell.locator('.fc-daygrid-more-link');
		await expect(moreLink).toBeVisible();
		const text = ((await moreLink.textContent()) ?? '').trim();
		const m = /^\+(\d+)\s*more$/i.exec(text);
		expect(m, `unexpected more link text: ${text}`).not.toBeNull();
		// 25 items on burstDate, 4 shown visibly -> at least +21 more
		expect(Number(m![1])).toBeGreaterThanOrEqual(21);
	} finally {
		await deleteAll(page, ids);
	}
});

test('Week "Not scheduled" caps at 20 rows with real total and expandable "N more"', async ({ page }) => {
	await signIn(page);
	const ids: string[] = [];
	try {
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} unsch ${String(i).padStart(2, '0')}`,
					date: null,
				})),
			)),
		);
		await page.goto('/week', { waitUntil: 'networkidle' });
		const region = page.getByRole('region', { name: 'Not scheduled' });
		const countText = (await region.locator('h2 .n').textContent()) ?? '0';
		expect(Number(countText)).toBeGreaterThanOrEqual(25);
		await expect(region.locator('.row')).toHaveCount(20);
		const moreBtn = region.getByRole('button', { name: /\d+ more/i });
		await expect(moreBtn).toBeVisible();
		await moreBtn.click();
		expect(await region.locator('.row').count()).toBeGreaterThanOrEqual(25);
	} finally {
		await deleteAll(page, ids);
	}
});

test.describe('navigation progress bar', () => {
	test.use({ serviceWorkers: 'block' });
	test('navigation progress bar appears during slow client-side navigation and clears after', async ({
		page,
	}) => {
		await signIn(page);
		await page.goto('/', { waitUntil: 'networkidle' });
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const pred = (url: URL) => url.pathname.includes('/week');
		const slow = async (route: import('@playwright/test').Route) => {
			await gate;
			await route.continue();
		};
		await page.route(pred, slow);
		try {
			const bar = page.locator('[role="progressbar"]');
			await page.click('nav a[href="/week"]');
			await expect(bar).toBeVisible({ timeout: 2000 });
			release();
			await page.waitForURL('**/week');
			await expect(bar).toHaveCount(0);
		} finally {
			release();
			await page.unroute(pred, slow);
		}
	});
});
