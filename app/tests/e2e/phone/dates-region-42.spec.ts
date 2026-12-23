// #548 #728 on phone: the account's zone and Region, not the browser's (Los Angeles / en-US).
import { expect, test, type Page } from '@playwright/test';
import { prettyDate, utcToLocal } from '../../../src/lib/time';
import { signIn } from './helpers';

test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' });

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
	await prefs(page, { timezone: KL, region: 'my' });
});

test('Pages recent list shows the account day, day before month', async ({ page }) => {
	const { page: p } = await api(page, 'POST', '/api/pages', { title: 'recent 42' });
	await page.goto(`/pages/${p.id}`);
	await expect(page.getByText('recent 42').first()).toBeVisible();
	await page.goto('/pages');
	const day = prettyDate(utcToLocal(new Date().toISOString(), KL).date).split(' ').slice(1, 3).join(' ');
	await expect(
		page.getByRole('list', { name: 'Recent pages' }).locator('li', { hasText: 'recent 42' }).locator('.hint'),
	).toHaveText(day);
	await api(page, 'DELETE', `/api/pages/${p.id}`);
});

test('Week list and Month agenda use 12 h for region us', async ({ page }) => {
	await prefs(page, { region: 'us' });
	const { block } = await api(page, 'POST', '/api/blocks', {
		label: 'phone 42',
		startAt: '2031-06-03T06:30:00Z', // 14:30 KL
		endAt: '2031-06-03T07:30:00Z',
	});
	await page.goto('/week?w=2031-06-02');
	const row = page.locator('.rw', { hasText: 'phone 42' });
	await expect(row.locator('.tm')).toHaveText('2:30pm');
	await page.goto('/month?m=2031-06&d=2031-06-03');
	await expect(page.getByRole('region', { name: /Agenda for/ })).toContainText('2:30pm');
	await api(page, 'DELETE', `/api/blocks/${block.id}`);
});
