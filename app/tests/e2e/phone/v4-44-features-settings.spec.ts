// 4.4 Settings › Features (phone + landscape): >= 48 dp targets, no overflow, bottom bar & + Add hide turned-off parts.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

async function api(method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([m, u, b]) => {
			const has = b !== undefined && b !== null;
			const r = await fetch(u as string, {
				method: m as string,
				headers: has ? { 'content-type': 'application/json' } : undefined,
				body: has ? JSON.stringify(b) : undefined,
			});
			return { status: r.status };
		},
		[method, path, body ?? null] as const,
	);
}

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	await api('PATCH', '/api/me/prefs', {
		features: { calendar: true, notes: true, pages: true, graph: false },
	}).catch(() => {});
	await page.context().close();
});

test('phone Settings lists Features and toggles are >= 48 dp with no overflow', async () => {
	await page.goto('/settings');
	const link = page.getByRole('link', { name: 'Features' });
	await expect(link).toBeVisible();
	await link.click();
	await expect(page).toHaveURL(/\/settings\/features$/);
	await expect(page.getByRole('heading', { name: 'Features' })).toBeVisible();
	await expectTargets48(page);

	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > document.documentElement.clientWidth,
	);
	expect(overflow).toBe(false);
});

test('turning Notes and Pages off removes them from bottom bar and + Add, direct /pages link recovers', async () => {
	await page.goto('/settings/features');
	await page.getByRole('switch', { name: 'Notes' }).click();
	await page.getByRole('switch', { name: 'Pages' }).click();
	await page
		.getByRole('alertdialog', { name: 'Hide Pages?' })
		.getByRole('button', { name: 'Hide Pages' })
		.click();

	const mbar = page.getByRole('navigation', { name: 'Phone navigation' });
	await expect(mbar.getByRole('link', { name: 'Today' })).toBeVisible();
	await expect(mbar.getByRole('link', { name: 'Calendar' })).toBeVisible();
	await expect(mbar.getByRole('link', { name: 'Notes' })).toHaveCount(0);
	await expect(mbar.getByRole('link', { name: 'Pages' })).toHaveCount(0);

	// + Add sheet hides Quick note and Page tabs
	await mbar.getByRole('button', { name: 'Add' }).click();
	const dlg = page.getByRole('dialog', { name: 'Add' });
	await expect(dlg).toBeVisible();
	await expect(dlg.getByRole('tab', { name: 'Quick note' })).toHaveCount(0);
	await expect(dlg.getByRole('tab', { name: 'Page' })).toHaveCount(0);
	await dlg.getByRole('button', { name: 'Close' }).click();

	// phone Search recents must hide Notes and Pages entries when turned off (without erasing them)
	await page.evaluate(() => {
		localStorage.setItem(
			'lt-search-recent',
			JSON.stringify([
				{ group: 'Planner', label: 'Recent Planner Item', go: { item: 'itm_1' } },
				{ group: 'Notes', label: 'Recent Keep Note', go: { to: '/notes?note=kn_1' } },
				{ group: 'Pages', label: 'Recent Secret Page', go: { to: '/pages/pg_1' } },
			]),
		);
	});
	await page.getByRole('button', { name: 'Search' }).click();
	const search = page.getByRole('dialog', { name: 'Search and go' });
	await expect(search.getByRole('option', { name: 'Recent Planner Item' })).toBeVisible();
	await expect(search.getByRole('option', { name: 'Recent Keep Note' })).toHaveCount(0);
	await expect(search.getByRole('option', { name: 'Recent Secret Page' })).toHaveCount(0);
	await search.getByRole('button', { name: 'Close search' }).click();

	// direct /pages link still works, + label falls back to Add, and offers a >= 48 dp "Switch Pages on" button
	await page.goto('/pages');
	await expect(mbar.getByRole('button', { name: 'Add' })).toBeVisible();
	const btn = page.getByRole('button', { name: 'Switch Pages on' });
	await expect(btn).toBeVisible();
	const box = await btn.boundingBox();
	expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
	await btn.click();
	await expect(btn).toHaveCount(0);
	await expect(mbar.getByRole('link', { name: 'Pages' })).toBeVisible();

	// once Pages is back ON, preserved Page recent reappears
	await page.getByRole('button', { name: 'Search' }).click();
	await expect(search.getByRole('option', { name: 'Recent Secret Page' })).toBeVisible();
	await expect(search.getByRole('option', { name: 'Recent Keep Note' })).toHaveCount(0);
	await search.getByRole('button', { name: 'Close search' }).click();
});
