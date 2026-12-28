// Hardening regression test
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

test('hardening: 404 navigation clears cached route entries', async ({ page }) => {
	await signIn(page);
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'HardeningRoute' }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	});
	await page.goto(`/pages/${id}`);
	await page.evaluate(async () => {
		await navigator.serviceWorker?.ready;
	});
	await page.reload();
	await expect(page.getByLabel('Page title')).toHaveValue('HardeningRoute');

	// seed/verify cache entries exist for this route, then delete and visit in-app
	await page.evaluate(async (pid) => {
		const c = await caches.open('lt-data-v1');
		await c.put(`/pages/${pid}`, new Response('<html>cached</html>'));
		await c.put(`/pages/${pid}/__data.json`, new Response('{"type":"data"}'));
	}, id);
	await page.goto('/pages');
	await page.evaluate(async (pid) => {
		await fetch(`/api/pages/${pid}`, { method: 'DELETE' });
	}, id);
	// in-app navigation to the deleted page triggers +error.svelte 404
	await page.evaluate((pid) => {
		const a = document.createElement('a');
		a.href = `/pages/${pid}`;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, id);
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await expect
		.poll(async () =>
			page.evaluate(async (pid) => {
				const c = await caches.open('lt-data-v1');
				const [a, b] = await Promise.all([
					c.match(`/pages/${pid}`, { ignoreSearch: true }),
					c.match(`/pages/${pid}/__data.json`, { ignoreSearch: true }),
				]);
				return Boolean(a || b);
			}, id),
		)
		.toBe(false);
});
