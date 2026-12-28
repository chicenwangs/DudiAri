// Blind tests for card 31 (page cover image) on the phone projects, from C11: the cover rows live in the page
// actions sheet at >= 48 dp, the image picker is the platform's, the banner is 120 px (icon 44 px, overlap
// 28 px), tapping the banner opens the sheet with Change cover · Remove, Back closes the sheet before the page,
// no desktop wording, and offline shows the helper with the rows disabled. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { HINTS, expectTargets48, noDesktopHints, setHints } from './helpers';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // a desktop reset in the same run must not block this file
const PREFIX = 'Blind31 ';
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
);

let page: Page;
const made: string[] = [];

async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
		await p.fill('#u', 'jeremy');
		await p.fill('#dn', 'Jeremy');
		await p.fill('#p', PW);
		await p.fill('#cp', PW);
		await p.click('button[type=submit]');
	} else if (p.url().includes('/login')) {
		for (const pw of [RESET_PW, PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await setHints(p, HINTS);
}

interface Reply {
	status: number;
	json: unknown;
}
async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}
async function makePage(title: string): Promise<string> {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const id = (r.json as { page: { id: string } }).page.id;
	made.push(id);
	return id;
}
const getPage = async (id: string) =>
	(
		(await api(page, 'GET', `/api/pages/${id}`)).json as {
			page: { coverAttachmentId: string | null };
		}
	).page;
const pageMenu = () => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const sheet = () => page.getByRole('dialog', { name: 'Page actions' });
const cover = () => page.locator('.body > .cover');
const coverImg = () => page.locator('.body > .cover img');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	const ctx = await browser.newContext({
		serviceWorkers: 'block',
		viewport,
		isMobile,
		hasTouch,
		userAgent,
		deviceScaleFactor,
	});
	page = await ctx.newPage();
	await signIn(page);
});
test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
});
test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`);
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 phone: cover rows in the page actions sheet at 48 dp, the platform picker, a 120 px banner (44 px icon, 28 px overlap), tapping the banner opens the sheet, Back closes it, no hints, offline disables it', async () => {
	const id = await makePage(PREFIX + 'C11');
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, icon: '📗' })).status).toBe(200);
	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C11');

	// no desktop-style entry beside the title: the phone entries are sheet rows
	await expect(page.locator('.coveradd')).toHaveCount(0);
	await expect(cover()).toHaveCount(0);

	await pageMenu().click();
	await expect(sheet()).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Add icon' })).toBeVisible();
	const addRow = sheet().getByRole('menuitem', { name: 'Add cover' });
	await expect(addRow).toBeVisible();
	const rowBox = (await addRow.boundingBox())!;
	expect(Math.round(rowBox.height)).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);

	// the platform picker: tapping the row opens it
	const chooser = page.waitForEvent('filechooser');
	await addRow.click();
	const fc = await chooser;
	await fc.setFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG });
	await expect(coverImg()).toBeVisible();
	const att = (await getPage(id)).coverAttachmentId!;
	expect(att).toMatch(/^att_/);
	await expect(coverImg()).toHaveAttribute('src', `/api/attachments/${att}`);

	// banner 120 px, full width; the 44 px icon overlaps its bottom edge by 28 px
	const cb = (await cover().boundingBox())!;
	expect(Math.round(cb.height)).toBe(120);
	const widths = await page.evaluate(() => {
		const b = document.querySelector('.body')!;
		const s = getComputedStyle(b);
		return {
			body: b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
			cover: document.querySelector('.body > .cover')!.getBoundingClientRect().width,
		};
	});
	expect(Math.round(widths.cover)).toBe(Math.round(widths.body));
	await expect(coverImg()).toHaveAttribute('alt', '');
	const icon = page.locator('.picon');
	await expect(icon).toBeVisible();
	expect(await icon.evaluate((n) => getComputedStyle(n).fontSize)).toBe('44px');
	expect(Math.abs((await icon.boundingBox())!.y - (cb.y + cb.height - 28))).toBeLessThanOrEqual(1);

	// once a cover exists the sheet offers Change cover · Remove, still 48 dp
	await pageMenu().click();
	await expect(sheet()).toBeVisible();
	const changeRow = sheet().getByRole('menuitem', { name: 'Change cover' });
	const removeRow = sheet().getByRole('menuitem', { name: 'Remove' });
	await expect(changeRow).toBeVisible();
	await expect(removeRow).toBeVisible();
	expect(Math.round((await changeRow.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
	expect(Math.round((await removeRow.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);
	await noDesktopHints(page); // nothing says Ctrl / Click / Esc, visible or read out
	await page.goBack(); // Back closes the sheet, not the page
	await expect(sheet()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// tapping the banner opens the same sheet
	const hit = page.getByRole('button', { name: 'Page cover' });
	await expect(hit).toBeVisible();
	await hit.click();
	await expect(sheet()).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Change cover' })).toBeVisible();
	await expect(sheet().getByRole('menuitem', { name: 'Remove' })).toBeVisible();
	// Back closes the sheet before the page
	await page.goBack();
	await expect(sheet()).toHaveCount(0);
	await expect(page.getByLabel('Page title')).toBeVisible();
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// offline: the helper shows and the cover rows are disabled
	await page.context().setOffline(true);
	try {
		await pageMenu().click();
		await expect(sheet()).toBeVisible();
		await expect(sheet().getByText("You're offline", { exact: true })).toBeVisible();
		await expect(sheet().getByRole('menuitem', { name: 'Change cover' })).toBeDisabled();
		await expect(sheet().getByRole('menuitem', { name: 'Remove' })).toBeDisabled();
		await expectTargets48(page);
	} finally {
		await page.context().setOffline(false);
	}
	await page.goBack();
	await expect(sheet()).toHaveCount(0);
});
