// PR #898 (milestone 4.4): ShareDialog suggestions + toasts, SHELL-9/11/15/17/18/19/21/22 desktop checks.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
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
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

async function ensurePartner(page: Page, username: string, displayName: string) {
	await page.goto('/settings/users');
	let code = '';
	if (
		await page
			.getByRole('button', { name: 'Make invite code' })
			.isVisible()
			.catch(() => false)
	) {
		await page.getByRole('button', { name: 'Make invite code' }).click();
		await expect(page.locator('.code code')).toBeVisible();
		code = (await page.locator('.code code').textContent())?.trim() ?? '';
	}
	const ctx = await page
		.context()
		.browser()!
		.newContext({ baseURL: new URL(page.url()).origin });
	const p = await ctx.newPage();
	await p.goto('/signup');
	if (code) await p.fill('#code', code);
	await p.fill('#nu', username);
	await p.fill('#dn', displayName);
	await p.fill('#np', 'partner pass phrase 898');
	await p.fill('#cp', 'partner pass phrase 898');
	await p.getByRole('button', { name: 'Create account' }).click();
	await expect(p).not.toHaveURL(/\/signup/);
	await ctx.close();
}

test('#558 / SHELL-24(a)(d) share dialog suggests names, requires auth, confirms share and remove', async ({
	page,
}) => {
	// Unauthenticated suggest request must be refused
	const anon = await page.request.get('/api/shares/suggest');
	expect(anon.status()).toBe(401);

	await signIn(page);
	const u = `sugg${Date.now().toString(36).slice(-5)}`;
	const u2 = `sugg2${Date.now().toString(36).slice(-5)}`;
	await ensurePartner(page, u, 'Suggest Friend');
	await ensurePartner(page, u2, 'Suggest Friend Two');

	const created = await api(page, 'POST', '/api/pages', { title: 'Share suggest test' });
	const pageId = (created.j as { page: { id: string } }).page.id;
	await page.goto(`/pages/${pageId}`);

	await page.getByRole('button', { name: 'Share', exact: true }).click();
	const dlg = page.getByRole('dialog', { name: /Share Share suggest test/i });
	await expect(dlg).toBeVisible();

	// Suggestions show matching users; ArrowDown updates aria-activedescendant;
	// Escape closes only the listbox; a second Escape closes the dialog.
	const input = dlg.getByLabel('Username');
	await input.fill('Suggest Friend');
	const listbox = dlg.getByRole('listbox', { name: 'Suggested people' });
	await expect(listbox).toBeVisible();
	await expect(input).toHaveAttribute('aria-activedescendant', 'share-suggest-0');
	await input.press('ArrowDown');
	await expect(input).toHaveAttribute('aria-activedescendant', 'share-suggest-1');
	await input.press('Escape');
	await expect(listbox).toHaveCount(0);
	await expect(dlg).toBeVisible();
	await input.press('Escape');
	await expect(dlg).toHaveCount(0);

	// Re-open, click suggestion to fill username input
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(dlg).toBeVisible();
	await input.fill('Suggest Friend');
	const option = dlg.getByRole('option', { name: new RegExp(`@${u}\\b`) });
	await expect(option).toBeVisible();
	await option.click();
	await expect(input).toHaveValue(u);

	// Permission select uses house input style
	await expect(dlg.getByLabel('Permission')).toHaveClass(/\binput\b/);

	// Share confirms with toast
	await dlg.getByRole('button', { name: 'Share' }).click();
	await expect(page.locator('.toast').first()).toContainText(/Shared with Suggest Friend/);

	// Remove confirms with toast
	await dlg.getByRole('button', { name: 'Remove' }).click();
	await expect(page.locator('.toast').first()).toContainText(/Removed Suggest Friend/);

	await api(page, 'DELETE', `/api/pages/${pageId}`);
});

test('#552 SHELL-9 / SHELL-18 / SHELL-19 notifications and preferences copy and time field', async ({
	page,
}) => {
	await signIn(page);
	await page.goto('/settings/notifications');
	await expect(page.locator('body')).not.toContainText('(D-15)');
	// Turn on daily agenda if off to measure the time input width
	const onBtn = page.getByRole('button', { name: 'On', exact: true });
	await onBtn.click();
	const timeInput = page.getByLabel('Daily agenda time');
	await expect(timeInput).toBeVisible();
	const box = await timeInput.boundingBox();
	expect(box?.width ?? 0).toBeGreaterThanOrEqual(130);
	await page.getByRole('button', { name: 'Off', exact: true }).click();

	await page.goto('/settings/preferences');
	const text = await page.locator('main').innerText();
	expect(text).not.toContain('Auto.The');
	expect(text).not.toContain('/planner.Double-clicking');
	expect(text).not.toContain('Visible hours now follow you to every device.');
});

test('#552 SHELL-15 non-calendar ICS rejected cleanly, preview lists events, View in Week link shown', async ({
	page,
}) => {
	await signIn(page);
	await page.goto('/settings/import');

	// Notion seed card collapsed when no seed is present
	const noSeed = page.getByText(/No seed found on the server/i);
	if ((await noSeed.count()) > 0) {
		await expect(noSeed).toBeHidden();
		await expect(page.getByText('Advanced: import from Notion')).toBeVisible();
	}

	const input = page.locator('input[type="file"][name="file"]');
	await input.setInputFiles({
		name: 'bad.ics',
		mimeType: 'text/calendar',
		buffer: Buffer.from('not a calendar'),
	});
	await expect(page.getByRole('alert')).toContainText('This does not look like a calendar (.ics) file.');
	await expect(page.getByRole('button', { name: /^Import / })).toHaveCount(0);

	const ics = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'BEGIN:VEVENT',
		`UID:shell15-${Date.now()}@test`,
		'SUMMARY:Shell 15 Preview Event',
		'DTSTART:20261226T100000Z',
		'END:VEVENT',
		'END:VCALENDAR',
	].join('\r\n');
	await input.setInputFiles({
		name: 'good.ics',
		mimeType: 'text/calendar',
		buffer: Buffer.from(ics),
	});
	await expect(page.getByText('Shell 15 Preview Event')).toBeVisible();
	await page.getByRole('button', { name: 'Import 1' }).click();
	await expect(page.getByRole('link', { name: 'View in Week' })).toBeVisible();
});

test('#552 SHELL-21 Ctrl+K Quick add shortcut N sits on the same line, right-aligned', async ({ page }) => {
	await signIn(page);
	await page.goto('/');
	await page.getByRole('button', { name: /Search/ }).click();
	const opt = page.getByRole('option', { name: /Quick add/ });
	await expect(opt).toBeVisible();
	const lb = await opt.locator('.l').boundingBox();
	const sb = await opt.locator('.s').boundingBox();
	expect(lb && sb).toBeTruthy();
	expect(Math.abs(lb!.y + lb!.height / 2 - (sb!.y + sb!.height / 2))).toBeLessThan(8);
	expect(sb!.x).toBeGreaterThan(lb!.x + lb!.width);
});

test('#557 SHELL-11 Keep trash shows 30-day rule even with notes in it', async ({ page }) => {
	await signIn(page);
	const created = await api(page, 'POST', '/api/keep/notes', { title: 'Trash hint note', body: 'temp' });
	const noteId = (created.j as { note: { id: string } }).note.id;
	await api(page, 'PATCH', `/api/keep/notes/${noteId}`, { trashed: true });
	await page.goto('/keep?scope=trash');
	await expect(page.getByText(/deleted for good after 30 days/i)).toBeVisible();
	await api(page, 'DELETE', `/api/keep/notes/${noteId}`);
});
