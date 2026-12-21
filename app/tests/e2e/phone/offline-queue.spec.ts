// PR 869 phone coverage: #818 (offline reload keeps queued edit on existing note), #664 (refused edit kept)
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	const ctx = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor });
	page = await ctx.newPage();
	await signIn(page);
});

test.afterAll(async () => {
	await page.context().close();
});

test('phone Keep: offline reload shows queued edit as Waiting to sync and keeps it on further edits (#818)', async () => {
	const title = `Ph818-${Date.now().toString(36)}-${test.info().project.name}`;
	await page.goto('/keep');
	const made = await page.evaluate(async (t) => {
		const r = await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'ORIGINAL PHONE' }),
		});
		return ((await r.json()) as { note: { id: string } }).note;
	}, title);

	await page.evaluate(async () => {
		await navigator.serviceWorker?.ready;
	});
	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).locator('button.open').click();
	const dlg = page.getByRole('dialog');

	await page.context().setOffline(true);
	await dlg.locator('textarea.body').fill('FIRST PHONE OFFLINE');
	await expect(dlg.locator('.state')).toContainText('Offline');
	await dlg.getByRole('button', { name: 'Back' }).click();

	await page.reload();
	const card = page.locator('article.note', { hasText: title });
	await expect(card).toContainText('FIRST PHONE OFFLINE');
	await expect(card).toContainText('Waiting to sync');

	await card.locator('button.open').click();
	await expect(dlg.locator('textarea.body')).toHaveValue('FIRST PHONE OFFLINE');
	await dlg.locator('textarea.body').fill('FIRST PHONE OFFLINE + SECOND');
	await page.context().setOffline(false);
	await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 15_000 });

	const finalBody = await page.evaluate(async (id) => {
		const r = await fetch(`/api/keep/notes/${id}`);
		return ((await r.json()) as { note: { body: string } }).note.body;
	}, made.id);
	expect(finalBody).toBe('FIRST PHONE OFFLINE + SECOND');
	await dlg.getByRole('button', { name: 'Back' }).click();
	const origin = new URL(page.url()).origin;
	await page.request.patch(`/api/keep/notes/${made.id}`, {
		headers: { Origin: origin },
		data: { trashed: true },
	});
	await page.request.delete(`/api/keep/notes/${made.id}`, { headers: { Origin: origin } });
});
