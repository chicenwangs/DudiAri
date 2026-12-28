// v4.1.0 easy list: pages fixes (#545 title focus, #582 menu Escape, #583 icon focus, #584 file inputs).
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

const mkPage = (page: Page) =>
	page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Pages 41 probe' }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	});
const dropPage = (page: Page, id: string) =>
	page.evaluate(async (id) => {
		await fetch(`/api/pages/${id}`, { method: 'DELETE' });
	}, id);

test('#545 a new page opens with the title focused; Enter goes into the editor', async ({ page }) => {
	await signIn(page);
	await page.goto('/pages');
	await page.getByRole('button', { name: 'New page', exact: true }).first().click();
	await expect(page).toHaveURL(/\/pages\/pg/);
	const id = page.url().split('/pages/')[1]!.split(/[?#]/)[0]!;
	try {
		const title = page.getByLabel('Page title');
		await expect(title).toBeFocused();
		await title.fill('Focus probe');
		await title.press('Enter');
		await expect(page.getByLabel('Page content')).toBeFocused();
	} finally {
		await dropPage(page, id);
	}
});

test('#582 the page menu closes on Escape and returns focus', async ({ page }) => {
	await signIn(page);
	const id = await mkPage(page);
	try {
		await page.goto(`/pages/${id}`);
		const btn = page.getByRole('button', { name: 'Page menu' });
		await btn.click();
		await expect(page.getByRole('menu')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
		await expect(btn).toBeFocused();
	} finally {
		await dropPage(page, id);
	}
});

test('#583 picking an icon keeps focus on the icon button', async ({ page }) => {
	await signIn(page);
	const id = await mkPage(page);
	try {
		await page.goto(`/pages/${id}`);
		await page.getByRole('button', { name: 'Add icon' }).click();
		const dlg = page.getByRole('dialog', { name: 'Icon' });
		await dlg.getByRole('group', { name: 'Emoji' }).getByRole('button').first().click();
		await expect(page.locator('.iconbtn').first()).toBeFocused();
	} finally {
		await dropPage(page, id);
	}
});

test('#584 the hidden file inputs are not Tab stops', async ({ page }) => {
	await signIn(page);
	const id = await mkPage(page);
	try {
		await page.goto(`/pages/${id}`);
		// both 1x1 file inputs: the visible triggers are the buttons, so they leave the tab order
		await expect(page.getByLabel('Insert image or file')).toHaveAttribute('tabindex', '-1');
		await expect(page.getByLabel('Cover image')).toHaveAttribute('tabindex', '-1');
		for (let i = 0; i < 40; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => document.activeElement?.getAttribute('type'))).not.toBe('file');
		}
	} finally {
		await dropPage(page, id);
	}
});

test('#575 rename with typing pause = one undo entry, keeps body text, and updates search', async ({
	page,
}) => {
	await signIn(page);
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'KumquatOrig575' }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	});
	try {
		await page.goto(`/pages/${id}`);
		const title = page.getByLabel('Page title');
		await title.click();
		await title.fill('MangoPart575');
		await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
		// pause while still focused, then add more text in the same rename session
		const renameSave = page.waitForResponse(
			(r) =>
				r.url().endsWith(`/api/pages/${id}`) &&
				r.request().method() === 'PATCH' &&
				(r.request().postData()?.includes('Smoothie575') ?? false) &&
				r.ok(),
		);
		await title.type(' Smoothie575');
		await renameSave;
		await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
		// type body text after renaming and wait for the body save to finish
		const bodySave = page.waitForResponse(
			(r) =>
				r.url().endsWith(`/api/pages/${id}`) &&
				r.request().method() === 'PATCH' &&
				(r.request().postData()?.includes('Body stays intact') ?? false) &&
				r.ok(),
		);
		await title.press('Enter');
		await expect(page.getByLabel('Page content')).toBeFocused();
		await page.keyboard.type('Body stays intact');
		await bodySave;
		await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
		// PageEditor owns Ctrl+Z on a page (D-V4-22); drive the app-wide journal from /pages
		await page.goto('/pages');
		await page.waitForLoadState('networkidle');
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await page.keyboard.press('Control+z');
		await expect(
			page.getByRole('status').filter({ hasText: 'Undid: Rename "KumquatOrig575"' }),
		).toBeVisible();
		await page.goto(`/pages/${id}`);
		await expect(page.getByLabel('Page title')).toHaveValue('KumquatOrig575');
		await expect(page.getByLabel('Page content')).toContainText('Body stays intact');
		// search must find the restored old title and not the undone new title
		const searchRes = await page.evaluate(async () => {
			const [oldR, newR] = await Promise.all([
				fetch('/api/search?q=KumquatOrig575').then((r) => r.json()),
				fetch('/api/search?q=MangoPart575').then((r) => r.json()),
			]);
			return { oldHits: oldR.hits, newHits: newR.hits };
		});
		expect((searchRes.oldHits as { id: string }[]).some((h) => h.id === id)).toBe(true);
		expect((searchRes.newHits as { id: string }[]).some((h) => h.id === id)).toBe(false);
	} finally {
		await dropPage(page, id);
	}
});

test('#575 Move up / Move down shows Undo toast and restores order', async ({ page }) => {
	await signIn(page);
	const [idA, idB] = await page.evaluate(async () => {
		const mk = async (t: string) =>
			(
				(await (
					await fetch('/api/pages', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ title: t }),
					})
				).json()) as { page: { id: string } }
			).page.id;
		return [await mk('MoveOrderA575'), await mk('MoveOrderB575')] as const;
	});
	try {
		await page.goto(`/pages/${idB}`);
		const order = () =>
			page
				.locator('nav.tree a[href^="/pages/pg_"]')
				.evaluateAll((els) => els.map((e) => e.getAttribute('href')));
		const before = await order();
		expect(before.indexOf(`/pages/${idA}`)).toBeLessThan(before.indexOf(`/pages/${idB}`));
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: 'Move up' }).click();
		await expect(page.locator('.toast')).toContainText('Moved up');
		await expect
			.poll(async () => {
				const o = await order();
				return o.indexOf(`/pages/${idB}`) < o.indexOf(`/pages/${idA}`);
			})
			.toBe(true);
		await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
		await expect
			.poll(async () => {
				const o = await order();
				return o.indexOf(`/pages/${idA}`) < o.indexOf(`/pages/${idB}`);
			})
			.toBe(true);
	} finally {
		await dropPage(page, idA);
		await dropPage(page, idB);
	}
});

test('#591 #588 Retry saves failed title and leave warning handles Stay and Leave', async ({ page }) => {
	await signIn(page);
	const id = await mkPage(page);
	let failOnce = true;
	await page.route(`**/api/pages/${id}`, (route) => {
		if (route.request().method() === 'PATCH' && failOnce) {
			return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' });
		}
		return route.continue();
	});
	try {
		await page.goto(`/pages/${id}`);
		const title = page.getByLabel('Page title');
		await title.fill('FailedTitle591');
		const retry = page.getByRole('button', { name: /Retry/ });
		await expect(retry).toBeVisible();

		// attempt to navigate away -> leave warning appears -> Stay keeps us on the page
		await page.locator('.crumbs a', { hasText: 'Pages' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toBeVisible();
		await confirm.getByRole('button', { name: 'Stay' }).click();
		await expect(confirm).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`/pages/${id}$`));

		// Retry saves the failed title once the server is healthy again
		failOnce = false;
		await retry.click();
		await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
		const savedTitle = await page.evaluate(
			async (pid) =>
				((await (await fetch(`/api/pages/${pid}`)).json()) as { page: { title: string } }).page.title,
			id,
		);
		expect(savedTitle).toBe('FailedTitle591');

		// fail another edit and choose Leave -> navigates away cleanly
		failOnce = true;
		await title.fill('DiscardMe588');
		await expect(retry).toBeVisible();
		await page.locator('.crumbs a', { hasText: 'Pages' }).click();
		await expect(confirm).toBeVisible();
		await confirm.getByRole('button', { name: 'Leave' }).click();
		await expect(page).toHaveURL(/\/pages$/);
	} finally {
		await page.unroute(`**/api/pages/${id}`);
		await dropPage(page, id);
	}
});
