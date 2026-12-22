// Android shell, the web side: the bundled offline page (#564) and Settings > Notifications (#623).
// The Android side is a faked window.Capacitor; the real WebView is checked on an emulator.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test('#564 every tap on "Try again" asks the app to load again', async ({ page }) => {
	const html = readFileSync(resolve('../mobile/www/offline.html'), 'utf8');
	let retries = 0;
	await page.route('https://offline.test/**', (r) => {
		if (new URL(r.request().url()).pathname === '/retry') retries++;
		return r.fulfill({ contentType: 'text/html', body: html }); // still offline: the same page again
	});
	await page.goto('https://offline.test/offline.html');
	for (const n of [1, 2, 3]) {
		await page.getByRole('button', { name: 'Try again' }).click();
		await expect.poll(() => retries).toBe(n);
	}
});

/** notify: what the phone answers; null = an older app without the call */
async function asApp(page: Page, notify: boolean | null) {
	await page.addInitScript((enabled) => {
		const w = window as unknown as { Capacitor: unknown; __opened: number };
		w.__opened = 0;
		w.Capacitor = {
			isNativePlatform: () => true,
			Plugins:
				enabled === null
					? {}
					: {
							Notify: {
								status: () => Promise.resolve({ enabled }),
								openSettings: () => Promise.resolve(void w.__opened++),
							},
						},
		};
	}, notify);
	await signIn(page);
	await page.goto('/settings/notifications');
	await expect(page.getByText('In the Android app')).toBeVisible();
}

test('#623 blocked by Android: says so, claims no ringing, opens the system setting', async ({ page }) => {
	await asApp(page, false);
	await expect(page.getByText('Blocked', { exact: false })).toBeVisible();
	await expect(page.getByText(/ring on time/)).toHaveCount(0);
	const open = page.getByRole('button', { name: 'Open Android settings' });
	expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(48);
	await open.click();
	expect(await page.evaluate(() => (window as unknown as { __opened: number }).__opened)).toBe(1);
});

test('#623 allowed: says allowed', async ({ page }) => {
	await asApp(page, true);
	await expect(page.getByText('Allowed', { exact: true })).toBeVisible();
	await expect(page.getByText(/ring on time/)).toBeVisible();
});

test('#623 an older app: no claim about what it cannot check', async ({ page }) => {
	await asApp(page, null);
	await expect(page.getByText(/if Android allows notifications/)).toBeVisible();
	await expect(page.getByText('Allowed', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Blocked', { exact: false })).toHaveCount(0);
});
