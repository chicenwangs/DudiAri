// Hardening regression tests: two accounts on one phone
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { bottomBar, PW, signIn } from './helpers';

const stamp = Date.now().toString(36);
const OTHER = 'pocketuser'; // one per database: sign-up is rate limited
let ctx: BrowserContext;
let page: Page;

async function signInOther(p: Page) {
	await p.goto('/login');
	await p.fill('#u', OTHER);
	await p.fill('#p', `${PW} 2`);
	await p.click('button[type=submit]');
	await expect(p).not.toHaveURL(/\/login/);
}
const search = (p: Page, t: string) =>
	p.evaluate(async (t) => {
		const r = await fetch('/api/keep/notes');
		const j = (await r.json()) as { notes: { title: string; body: string }[] };
		return j.notes.filter((n) => `${n.title} ${n.body}`.includes(t)).length;
	}, t);
async function openSheet(p: Page) {
	const sheet = p.getByRole('dialog', { name: 'Add' });
	await expect(async () => {
		if (!(await sheet.isVisible())) await bottomBar(p).locator('button.add').click({ timeout: 5_000 });
		await expect(sheet).toBeVisible({ timeout: 2_000 });
	}).toPass({ timeout: 20_000 });
	return sheet;
}

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = info.project.use;
	const base = { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL, serviceWorkers: 'block' as const }; // prettier-ignore
	ctx = await browser.newContext(base);
	page = await ctx.newPage();
	await signIn(page);
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="1"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	if (await page.getByText(OTHER).count()) return; // made before this worker restarted
	const other = await browser.newContext(base);
	const p = await other.newPage();
	await p.goto('/signup');
	await p.fill('#nu', OTHER);
	await p.fill('#dn', 'Pocket');
	await p.fill('#np', `${PW} 2`);
	await p.fill('#cp', `${PW} 2`);
	await p.getByRole('button', { name: 'Create account' }).click();
	await p.waitForURL((u) => u.pathname === '/');
	await p.getByRole('button', { name: 'Skip tour' }).click();
	await other.close();
});
test.afterAll(() => ctx.close());
test.beforeEach(async () => {
	await ctx.clearCookies();
	await signIn(page);
});
test.afterEach(async () => {
	for (const p of ctx.pages()) if (p !== page) await p.close();
});

test('a quick note waiting on the phone stays with its own account', async () => {
	const t = `pocket waiting ${stamp}`;
	await page.goto('/today', { waitUntil: 'networkidle' });
	const sheet = await openSheet(page);
	await sheet.getByRole('tab', { name: 'Quick note' }).click();
	await sheet.getByLabel('Note').fill(t);
	await ctx.clearCookies();
	await sheet.getByRole('button', { name: 'Save note', exact: true }).click();
	await expect(page).toHaveURL(/\/login/);
	await signInOther(page);
	await page.goto('/keep', { waitUntil: 'networkidle' });
	await page.waitForTimeout(1500);
	expect(await search(page, t)).toBe(0);
	await expect(page.locator('body')).not.toContainText(t);
	await ctx.clearCookies();
	await signIn(page);
	await expect.poll(() => search(page, t)).toBe(1);
});

test('a draft in another tab goes with the sign-out', async () => {
	const t = `pocket draft ${stamp}`;
	await page.goto('/today', { waitUntil: 'networkidle' });
	const sheet = await openSheet(page);
	await sheet.getByRole('tab', { name: 'Quick note' }).click();
	await sheet.getByLabel('Note').fill(t);
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('lt_add_note_draft'))).toBe(t);
	const tab2 = await ctx.newPage();
	await tab2.goto('/more', { waitUntil: 'networkidle' });
	await tab2.getByRole('button', { name: 'Sign out' }).click();
	await expect(tab2).toHaveURL(/\/login/);
	await expect(page).toHaveURL(/\/login/);
	expect(await page.evaluate(() => sessionStorage.getItem('lt_add_note_draft'))).toBeNull();
});

test('note text typed when the session ends is sent after sign-in', async () => {
	const t = `pocket note ${stamp}`;
	await page.goto('/keep?new', { waitUntil: 'networkidle' });
	const body = page.locator('.note[role="dialog"] textarea.body');
	await expect(body).toBeVisible();
	page.once('dialog', (d) => void d.accept());
	await ctx.clearCookies();
	await body.fill(t);
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await expect.poll(() => search(page, t)).toBe(1);
});
