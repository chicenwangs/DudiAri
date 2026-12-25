// QA Charter 9 (#3, #4, #5) on phone Today:
// - #3: moveByTime() pre-fills 24h HH:MM for US 12h region, rejects invalid times with error toast,
//       and shifts overnight blocks relative to wrapped clock time.
// - #4: DST epoch-ms math for Now card, past styling, left(), and TodayWords minutes
//       across fall-back and spring-forward transitions.
// - #5: Midnight rollover triggers invalidateAll() only when ?d= is not pinned.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const KL = 'Asia/Kuala_Lumpur';
const NY = 'America/New_York';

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

async function getBlock(page: Page, id: string, from: string, to: string) {
	const cal = (await api(page, 'GET', `/api/calendar?from=${from}&to=${to}`)) as {
		blocks: Array<{ id: string; startAt: string; endAt: string }>;
	};
	return cal.blocks.find((b) => b.id === id);
}

/** Open /today?d=<day> with the server's `today` slot rewritten to `<day>` (in SSR HTML). */
async function openAsToday(page: Page, day: string, fakeTimeIso: string) {
	const realToday = await page.evaluate(() =>
		new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()),
	);
	await page.clock.install({ time: new Date(fakeTimeIso) });
	const match = (u: URL) => u.pathname === '/today' && u.searchParams.get('d') === day;
	await page.route(match, async (route) => {
		const res = await route.fetch();
		const html = await res.text();
		const patched = html.replace(new RegExp(`("?today"?\\s*:\\s*)"${realToday}"`, 'g'), `$1"${day}"`);
		expect(patched, `expected SSR HTML to contain today:"${realToday}"`).not.toBe(html);
		await route.fulfill({ response: res, body: patched });
	});
	try {
		await page.goto(`/today?d=${day}`);
		await expect(page.getByRole('region', { name: 'Now' })).toBeVisible();
	} finally {
		await page.unroute(match);
	}
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
	await prefs(page, { timezone: KL, region: 'my' });
});
test.afterEach(async ({ page }) => {
	await prefs(page, { timezone: KL, region: 'my' }).catch(() => {});
});

test('#3: US 12h moveByTime pre-fills HH:MM, rejects invalid input with error toast, and moves', async ({
	page,
}) => {
	await prefs(page, { region: 'us', timezone: KL });
	const { block } = await api(page, 'POST', '/api/blocks', {
		label: 'QA9 US block',
		startAt: '2031-06-03T06:30:00Z', // 14:30 KL
		endAt: '2031-06-03T07:30:00Z',
	});
	try {
		await page.goto('/today?d=2031-06-03');
		await page.getByRole('button', { name: 'Actions for QA9 US block' }).click();
		await page
			.getByRole('dialog', { name: 'Actions for QA9 US block' })
			.getByRole('button', { name: 'Move…' })
			.click();

		const dlg = page.getByRole('alertdialog');
		const input = dlg.getByRole('textbox', { name: 'New start time (HH:MM)' });
		await expect(input).toHaveValue('14:30');

		// Invalid hour is rejected with an error toast and leaves the block unchanged
		await input.fill('25:00');
		await dlg.getByRole('button', { name: 'Move' }).click();
		await expect(page.locator('.toast')).toContainText('HH:MM');
		expect((await getBlock(page, block.id, '2031-06-02', '2031-06-05'))?.startAt).toBe(
			'2031-06-03T06:30:00Z',
		);

		// Valid 24h time moves +30 min
		await page.getByRole('button', { name: 'Actions for QA9 US block' }).click();
		await page
			.getByRole('dialog', { name: 'Actions for QA9 US block' })
			.getByRole('button', { name: 'Move…' })
			.click();
		await dlg.getByRole('textbox', { name: 'New start time (HH:MM)' }).fill('15:00');
		await dlg.getByRole('button', { name: 'Move' }).click();
		await expect
			.poll(async () => (await getBlock(page, block.id, '2031-06-02', '2031-06-05'))?.startAt)
			.toBe('2031-06-03T07:00:00Z');
	} finally {
		await api(page, 'DELETE', `/api/blocks/${block.id}`);
	}
});

test('#3: overnight block moveByTime computes delta relative to wrapped clock time', async ({ page }) => {
	const { block } = await api(page, 'POST', '/api/blocks', {
		label: 'QA9 overnight',
		startAt: '2031-06-02T15:00:00Z', // 23:00 Jun 2 KL
		endAt: '2031-06-02T17:00:00Z', // 01:00 Jun 3 KL
	});
	try {
		await page.goto('/today?d=2031-06-03');
		await page.getByRole('button', { name: 'Actions for QA9 overnight' }).click();
		await page
			.getByRole('dialog', { name: 'Actions for QA9 overnight' })
			.getByRole('button', { name: 'Move…' })
			.click();

		const dlg = page.getByRole('alertdialog');
		const input = dlg.getByRole('textbox', { name: 'New start time (HH:MM)' });
		await expect(input).toHaveValue('23:00');
		await input.fill('23:30');
		await dlg.getByRole('button', { name: 'Move' }).click();

		// +30 min, NOT +24.5 hours
		await expect
			.poll(async () => (await getBlock(page, block.id, '2031-06-01', '2031-06-05'))?.startAt)
			.toBe('2031-06-02T15:30:00Z');
	} finally {
		await api(page, 'DELETE', `/api/blocks/${block.id}`);
	}
});

test.describe('#4 DST epoch-ms math', () => {
	// Block the service worker so page.route can rewrite data.today in the SSR HTML.
	// Match browser timezoneId to NY because Playwright's fake Date (page.clock) does not
	// preserve TZDate's zone override when subclassing Date.
	test.use({ serviceWorkers: 'block', timezoneId: NY });

	test('#4: DST fall-back block stays live in Now card with full 60 min duration', async ({ page }) => {
		await prefs(page, { timezone: NY, region: 'my' });
		const { item } = await api(page, 'POST', '/api/items', {
			title: 'QA9 fallback',
			notes: 'Line one\nLine two',
		});
		const { block } = await api(page, 'POST', '/api/blocks', {
			itemId: item.id,
			startAt: '2026-11-01T05:30:00Z', // 01:30 EDT
			endAt: '2026-11-01T06:30:00Z', // 01:30 EST (60 real min)
		});
		try {
			await openAsToday(page, '2026-11-01', '2026-11-01T05:45:00Z'); // 01:45 EDT
			const nowCard = page.getByRole('region', { name: 'Now' });
			await expect(nowCard).toContainText('QA9 fallback');
			await expect(nowCard).toContainText(/01:30\s*–\s*01:30\s*·\s*45 min left/);
			const row = page.getByRole('group', { name: 'QA9 fallback', exact: true });
			await expect(row).toHaveClass(/live/);
			await expect(row).not.toHaveClass(/past/);
			// TodayWords receives real 60 min (>= 45), so multi-line notes render in .bn (not .bnline)
			await expect(row.locator('.bn')).toContainText('Line one');
		} finally {
			await api(page, 'DELETE', `/api/blocks/${block.id}`).catch(() => {});
			await api(page, 'DELETE', `/api/items/${item.id}`).catch(() => {});
		}
	});

	test('#4: DST spring-forward block reports 1 h left, not 2 h left', async ({ page }) => {
		await prefs(page, { timezone: NY, region: 'my' });
		const { block } = await api(page, 'POST', '/api/blocks', {
			label: 'QA9 spring',
			startAt: '2026-03-08T06:30:00Z', // 01:30 EST
			endAt: '2026-03-08T07:30:00Z', // 03:30 EDT (60 real min)
		});
		try {
			await openAsToday(page, '2026-03-08', '2026-03-08T06:30:00Z'); // 01:30 EST
			const nowCard = page.getByRole('region', { name: 'Now' });
			await expect(nowCard).toContainText('QA9 spring');
			await expect(nowCard).toContainText(/01:30\s*–\s*03:30\s*·\s*1 h left/);
		} finally {
			await api(page, 'DELETE', `/api/blocks/${block.id}`).catch(() => {});
		}
	});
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
	await page.goto('/today');
	await page.clock.runFor(35_000);
	await expect.poll(() => refreshes).toBeGreaterThanOrEqual(1);

	// Pinned /today?d=<today> does NOT refresh after midnight (tick or visibilitychange)
	refreshes = 0;
	await page.goto(`/today?d=${today}`);
	await page.clock.runFor(35_000);
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await page.waitForTimeout(300);
	expect(refreshes).toBe(0);
});
