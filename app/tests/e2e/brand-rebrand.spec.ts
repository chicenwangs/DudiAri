import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1';

async function ensureSignedIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of [PW, RESET_PW]) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	if (
		await skip.waitFor({ state: 'visible', timeout: 5000 }).then(
			() => true,
			() => false,
		)
	)
		await skip.click();
}

test('auth, offline, and manifest present Dudi Ari brand cleanly', async ({ page }) => {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await expect(page).toHaveTitle(/Setup · Dudi Ari/);
		await expect(page.getByRole('heading', { name: 'Dudi Ari' })).toBeVisible();
		const logo = page.locator('.brand svg');
		await expect(logo).toHaveAttribute('viewBox', '0 0 96 96');
		await expect(logo).toHaveAttribute('width', '64');
		await expect(logo).toHaveAttribute('height', '64');
		await expect(page.getByText('Your planner, notes and pages in one place.')).toHaveCount(0);
		await expect(page.getByText('The days ahead.')).toHaveCount(0);
	}

	const offlineRes = await page.request.get('/offline.html');
	const offlineHtml = await offlineRes.text();
	expect(offlineHtml).toContain('<title>Offline · Dudi Ari</title>');
	expect(offlineHtml).not.toMatch(/Life Tracker/i);

	const manifestRes = await page.request.get('/manifest.webmanifest');
	const manifest = (await manifestRes.json()) as { name: string; short_name: string };
	expect(manifest.name).toBe('Dudi Ari');
	expect(manifest.short_name).toBe('Dudi Ari');
});

test('header wordmark, favicon SVG colors, titles, print header, and one-time rename notice', async ({
	page,
}) => {
	await ensureSignedIn(page);

	// One-time rename notice appears after tour is dismissed
	const notice = page.getByRole('region', { name: 'Life Tracker is now Dudi Ari' });
	await expect(notice).toBeVisible();
	await expect(notice).toContainText("Same app, same data, new name. You don't need to do anything.");

	// Notice must stay hidden on /print even before it is dismissed
	await page.goto('/print');
	await expect(page).toHaveTitle(/Print · Dudi Ari/);
	await expect(page.getByRole('region', { name: 'Life Tracker is now Dudi Ari' })).toHaveCount(0);

	// Returning home shows it until dismissed
	await page.goto('/');
	await expect(notice).toBeVisible();
	await notice.getByRole('button', { name: 'OK' }).click();
	await expect(notice).toHaveCount(0);
	expect(await page.evaluate(() => localStorage.getItem('lt-rebrand-dudi-ari-seen'))).toBe('1');

	// Reload: notice must not reappear
	await page.reload();
	await expect(page.getByRole('region', { name: 'Life Tracker is now Dudi Ari' })).toHaveCount(0);

	// Header mark uses Dudi Ari + simplified 16x16 favicon drawing with preserved navy #00003D
	const mark = page.getByRole('link', { name: 'Dudi Ari home' });
	await expect(mark).toBeVisible();
	await expect(mark).toContainText('Dudi Ari');
	const svg = mark.locator('svg');
	await expect(svg).toHaveAttribute('viewBox', '0 0 16 16');
	const rectFill = await svg
		.locator('rect')
		.first()
		.evaluate((el) => getComputedStyle(el).fill);
	expect(rectFill).toBe('rgb(0, 0, 61)'); // #00003D

	// Key routes have Dudi Ari titles and no stray "Life Tracker"
	for (const [route, expected] of [
		['/', 'Home · Dudi Ari'],
		['/today', 'Today · Dudi Ari'],
		['/week', 'Week · Dudi Ari'],
		['/keep', 'Keep · Dudi Ari'],
		['/pages', 'Pages · Dudi Ari'],
		['/settings', 'Settings · Dudi Ari'],
	] as const) {
		await page.goto(route);
		await expect(page).toHaveTitle(new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
		const bodyText = await page.locator('body').innerText();
		expect(bodyText, `stray Life Tracker on ${route}`).not.toMatch(/Life Tracker/i);
	}

	// Print page header shows Dudi Ari
	await page.goto('/print');
	await expect(page).toHaveTitle(/Print · Dudi Ari/);
	await expect(page.locator('section.sheet header').first()).toContainText('Dudi Ari');
});
