// #546 (phone): capped Today / Week / Month agenda (20 + "N more", >= 48 dp), small-data speed, and loading bar.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const PREFIX = `spd546p-${Date.now().toString(36)}`;

async function api(page: import('@playwright/test').Page, method: string, path: string, body?: unknown) {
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

async function deleteAll(page: import('@playwright/test').Page, ids: string[]) {
	for (const id of ids) {
		await api(page, 'DELETE', `/api/items/${encodeURIComponent(id)}`);
	}
}

test('small-data Today, Week, and Month open in under 1.5 s on phone', async ({ page }) => {
	await signIn(page);
	for (const path of ['/today', '/week', '/month']) {
		const t0 = Date.now();
		await page.goto(path, { waitUntil: 'networkidle' });
		const elapsed = Date.now() - t0;
		expect(elapsed, `${path} took ${elapsed} ms`).toBeLessThan(1500);
	}
});

test('Phone Today, Week, and Month agenda cap at 20 rows with 48 dp "N more" button', async ({ page }) => {
	await signIn(page);
	const day = '2035-06-15';
	const ym = '2035-06';
	const ids: string[] = [];
	try {
		for (let i = 0; i < 25; i++) {
			const r = await api(page, 'POST', '/api/items', {
				title: `${PREFIX} ${String(i).padStart(2, '0')}`,
				date: day,
				time: `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
			});
			expect(r.s).toBe(201);
			ids.push(r.j.item.id as string);
		}

		// Today
		await page.goto(`/today?d=${day}`, { waitUntil: 'networkidle' });
		await expect(page.locator('.tl .ent')).toHaveCount(20);
		const tMore = page.locator('.tl').getByRole('button', { name: /5 more/i });
		await expect(tMore).toBeVisible();
		expect((await tMore.boundingBox())!.height).toBeGreaterThanOrEqual(48);
		await tMore.click();
		await expect(page.locator('.tl .ent')).toHaveCount(25);

		// Week
		await page.goto(`/week?w=${day}`, { waitUntil: 'networkidle' });
		const sec = page.locator(`.pweek section[data-date="${day}"]`);
		await expect(sec.locator('.rw')).toHaveCount(20);
		const wMore = sec.getByRole('button', { name: /5 more/i });
		await expect(wMore).toBeVisible();
		expect((await wMore.boundingBox())!.height).toBeGreaterThanOrEqual(48);
		await wMore.click();
		await expect(sec.locator('.rw')).toHaveCount(25);

		// Month agenda
		await page.goto(`/month?m=${ym}&d=${day}`, { waitUntil: 'networkidle' });
		const ag = page.locator('.agenda');
		await expect(ag.locator('.rw')).toHaveCount(20);
		const mMore = ag.getByRole('button', { name: /5 more/i });
		await expect(mMore).toBeVisible();
		expect((await mMore.boundingBox())!.height).toBeGreaterThanOrEqual(48);
		await mMore.click();
		await expect(ag.locator('.rw')).toHaveCount(25);
	} finally {
		await deleteAll(page, ids);
	}
});

test.describe('navigation progress bar (phone)', () => {
	test.use({ serviceWorkers: 'block' });
	test('navigation progress bar appears during slow client-side navigation on phone', async ({ page }) => {
		await signIn(page);
		await page.goto('/today', { waitUntil: 'networkidle' });
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const pred = (url: URL) => url.pathname.includes('/week');
		const slow = async (route: import('@playwright/test').Route) => {
			await gate;
			await route.continue().catch(() => {});
		};
		await page.route(pred, slow);
		try {
			const bar = page.locator('[role="progressbar"]');
			await page.getByRole('link', { name: 'Calendar' }).click();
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
