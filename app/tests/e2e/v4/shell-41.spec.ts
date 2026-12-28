// v4.1.0 easy list: shell fixes (#543 narrow desktop reaches every settings section).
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

test('#543 a narrow desktop window still reaches every settings section', async ({ page }) => {
	await signIn(page);
	// desktop UA + 400 px: before, the server redirected to Account and the section list was unreachable
	await page.setViewportSize({ width: 400, height: 800 });
	await page.goto('/settings');
	await expect(page).toHaveURL(/\/settings$/);
	await expect(page.getByRole('link', { name: /^Notifications/ })).toBeVisible();
});
