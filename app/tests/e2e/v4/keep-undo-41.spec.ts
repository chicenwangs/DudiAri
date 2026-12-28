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
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

test('#542: Keep toast Undo still unarchives after note text changed (both card and editor)', async ({
	page,
}) => {
	await signIn(page);

	// 1. Card quick() path on /notes
	const t1 = `QuickArch ${Date.now()}`;
	const n1 = (await api(page, 'POST', '/api/keep/notes', { title: t1, body: 'v1' })).j.note.id as string;
	await page.goto('/notes');
	const card1 = page.locator('article.note', { hasText: t1 });
	await expect(card1).toBeVisible();
	await card1.getByRole('button', { name: 'Archive', exact: true }).click();
	const toast = page.locator('.toast');
	await expect(toast).toContainText(/archived/i);
	// Note text changes while toast is open (e.g. another tab or partner)
	expect((await api(page, 'PATCH', `/api/keep/notes/${n1}`, { body: 'v2-edited' })).s).toBe(200);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('.toast[role="alert"]')).toHaveCount(0);
	await expect
		.poll(async () => {
			const r = (await api(page, 'GET', `/api/keep/notes/${n1}`)).j.note as {
				archived: boolean;
				body: string;
			};
			return [r.archived, r.body];
		})
		.toEqual([false, 'v2-edited']);
	await expect(card1).toBeVisible();

	// 2. Open KeepNote editor act() path
	const t2 = `EditorArch ${Date.now()}`;
	const n2 = (await api(page, 'POST', '/api/keep/notes', { title: t2, body: 'e1' })).j.note.id as string;
	await page.goto('/notes');
	const card2 = page.locator('article.note', { hasText: t2 });
	await expect(card2).toBeVisible();
	await card2.click();
	const dlg = page.getByRole('dialog');
	await expect(dlg).toBeVisible();
	await dlg.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(dlg).toBeHidden();
	await expect(toast).toContainText(/archived/i);
	expect((await api(page, 'PATCH', `/api/keep/notes/${n2}`, { body: 'e2-edited' })).s).toBe(200);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('.toast[role="alert"]')).toHaveCount(0);
	await expect
		.poll(async () => {
			const r = (await api(page, 'GET', `/api/keep/notes/${n2}`)).j.note as {
				archived: boolean;
				body: string;
			};
			return [r.archived, r.body];
		})
		.toEqual([false, 'e2-edited']);
	await expect(card2).toBeVisible();
});
