// 4.3: Save a page as PDF — phone E2E verifying bottom sheet entry, 48x48 dp targets, and clean print view.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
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
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

test('4.3 · Phone: Save as PDF sheet has 48 dp targets and opens clean print view', async ({ page }) => {
	await signIn(page);
	const title = `Phone PDF ${stamp()}`;
	const r = await api(page, 'POST', '/api/pages', { title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	expect(
		(
			await api(page, 'PATCH', `/api/pages/${id}`, {
				revision: 1,
				doc: {
					type: 'doc',
					content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Phone body' }] }],
				},
			})
		).s,
	).toBe(200);

	await page.goto(`/pages/${id}`);
	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	const sheetMenu = page.getByRole('menu', { name: 'Page actions' });
	await expect(sheetMenu).toBeVisible();
	const items = await sheetMenu.getByRole('menuitem').allInnerTexts();
	const exportIdx = items.findIndex((t) => /^Export /.test(t.trim()));
	const pdfIdx = items.findIndex((t) => t.trim() === 'Save as PDF');
	expect(exportIdx).toBeGreaterThanOrEqual(0);
	expect(pdfIdx).toBe(exportIdx + 1);

	await sheetMenu.getByRole('menuitem', { name: 'Save as PDF' }).click();
	const dlg = page.getByRole('dialog', { name: 'Save as PDF' });
	await expect(dlg).toBeVisible();

	// Every interactive button/switch inside the sheet must meet 48x48 dp minimum target height
	for (const role of ['button', 'switch'] as const) {
		const els = dlg.getByRole(role);
		const n = await els.count();
		expect(n).toBeGreaterThan(0);
		for (let i = 0; i < n; i++) {
			const box = await els.nth(i).boundingBox();
			expect(box).not.toBeNull();
			expect(box!.height).toBeGreaterThanOrEqual(48);
			expect(box!.width).toBeGreaterThanOrEqual(48);
		}
	}

	await dlg.getByRole('button', { name: 'Save as PDF' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${id}/print\\?paper=a4&title=1&toggles=1&subpages=0$`));
	await expect(page.getByRole('heading', { name: title })).toBeVisible();
	await expect(page.getByText('Phone body')).toBeVisible();

	// No horizontal overflow on phone viewport
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
	expect(overflow).toBe(false);

	// Print action bar buttons meet 48 dp on phone
	const printBtn = page.getByRole('button', { name: 'Save as PDF' });
	const pBox = await printBtn.boundingBox();
	expect(pBox).not.toBeNull();
	expect(pBox!.height).toBeGreaterThanOrEqual(48);
});
