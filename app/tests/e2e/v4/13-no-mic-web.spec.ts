// Card 13 (O-7, O-8, D-V4-20): the web build has no microphone. A browser note editor shows no mic button,
// no rationale sheet and no speech path at all — voice notes are the Android app's only (PLAN §3).
// A faked Capacitor bridge (the unit test's shape) also proves the app-only sheet stacks above the note on a wide
// WebView; it is not dictation (O-8).
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
const PASSWORDS = [PW, 'reset pass phrase 1'];

/** makes the page think it is the Android app, with a Speech plugin the test drives */
const fakeApp = (page: Page) =>
	page.addInitScript(() => {
		const w = window as unknown as Record<string, unknown>;
		w.Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				Speech: {
					listen: (o: { preferOffline?: boolean }) => {
						w.__speech = o;
						return new Promise(() => {}); // stays listening; the test only checks the sheet
					},
				},
			},
		};
	});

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

test('C4 a browser note editor has no mic and no microphone rationale', async ({ page }) => {
	await signIn(page);
	const title = `No mic ${Date.now().toString(36)}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'hello' }),
		});
	}, title);
	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const note = page.getByRole('dialog', { name: title, exact: true });
	await expect(note).toBeVisible();
	const body = note.getByPlaceholder('Note');
	await expect(body).toBeVisible();

	// C4: no mic button and no "Use the microphone?" sheet anywhere
	await expect(note.getByRole('button', { name: 'Speak note' })).toHaveCount(0);
	await expect(page.getByRole('dialog', { name: 'Use the microphone?' })).toHaveCount(0);
	expect(await page.locator('.mic').count()).toBe(0);
	// typing still works and saves with the existing autosave
	await body.fill('typed, not spoken');
	await expect(note.getByRole('status')).toContainText('Saved');
	// the Android bridge is absent in a browser: nothing could call a recognizer even if it were shown
	expect(await page.evaluate(() => 'Capacitor' in globalThis)).toBe(false);
});

test('C5/C6/C10 desktop: the rationale sheet sits above the note and Continue is clickable', async ({
	page,
}) => {
	await fakeApp(page);
	await signIn(page);
	const title = `Desk mic ${Date.now().toString(36)}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'hello' }),
		});
	}, title);
	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const note = page.getByRole('dialog', { name: title, exact: true });
	await expect(note).toBeVisible();
	await expect(note.getByRole('button', { name: 'Speak note' })).toBeVisible();

	// C6: the rationale opens over the note
	await note.getByRole('button', { name: 'Speak note' }).click();
	const sheet = page.getByRole('dialog', { name: 'Use the microphone?' });
	await expect(sheet).toBeVisible();
	const cont = sheet.getByRole('button', { name: 'Continue' });
	const box = (await cont.boundingBox())!;
	// C10: at desktop width the note card must not cover the sheet — the hit test lands on Continue
	const hit = await page.evaluate(
		([x, y]) =>
			document
				.elementFromPoint(x as number, y as number)
				?.closest('button')
				?.textContent?.trim() ?? null,
		[box.x + box.width / 2, box.y + box.height / 2],
	);
	expect(hit).toBe('Continue');
	await cont.click(); // Playwright's own hit-target check: a covered button never gets here
	await expect(sheet).toBeHidden();
	expect(await page.evaluate(() => (window as unknown as { __speech?: unknown }).__speech)).toEqual({
		preferOffline: true,
	});
});
