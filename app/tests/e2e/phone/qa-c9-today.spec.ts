// Today left open past midnight shows the new day, unless a day was chosen (?d=).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const KL = 'Asia/Kuala_Lumpur';

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`);
			return r.json().catch(() => null);
		},
		[m, p, b] as const,
	);
const prefs = (page: Page, b: Record<string, unknown>) => api(page, 'PATCH', '/api/me/prefs', b);

test.beforeEach(async ({ page }) => {
	await signIn(page);
	await prefs(page, { timezone: KL, region: 'my' });
});
test.afterEach(async ({ page }) => {
	await prefs(page, { timezone: KL, region: 'my' }).catch(() => {});
});

test('#5: midnight rollover refreshes unpinned /today but not pinned ?d=', async ({ page }) => {
	// Resolve the server's real KL today before installing the fake clock
	const today = await page.evaluate(() =>
		new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()),
	);
	await page.clock.install({ time: new Date(`${today}T23:59:50+08:00`) });

	let refreshes = 0;
	page.on('request', (req) => {
		if (req.url().includes('/today/__data.json') && req.url().includes('x-sveltekit-invalidated')) {
			refreshes++;
		}
	});

	// Unpinned /today refreshes on the 30 s tick after midnight
	await page.goto('/today', { waitUntil: 'networkidle' });
	await page.clock.runFor(35_000);
	await expect.poll(() => refreshes).toBeGreaterThanOrEqual(1);

	// offline there is nothing to ask for: it waits for the connection
	await page.clock.setSystemTime(new Date(`${today}T23:59:50+08:00`));
	await page.goto('/today', { waitUntil: 'networkidle' });
	await page.context().setOffline(true);
	refreshes = 0;
	await page.clock.runFor(95_000);
	expect(refreshes).toBe(0);
	await page.context().setOffline(false);

	// Pinned /today?d=<today> does NOT refresh after midnight (tick or visibilitychange)
	refreshes = 0;
	await page.goto(`/today?d=${today}`);
	await page.clock.runFor(35_000);
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await page.waitForTimeout(300);
	expect(refreshes).toBe(0);
});
