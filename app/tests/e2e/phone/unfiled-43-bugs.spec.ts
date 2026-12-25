// Unfiled 4.3 bugs (phone): emoji title limit in KeepNote, DB single load, populated toggle /callout.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

const cleanupPages: string[] = [];
const cleanupNotes: string[] = [];

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterEach(async ({ page }) => {
	while (cleanupNotes.length) {
		await api(page, 'DELETE', `/api/keep/notes/${cleanupNotes.pop()!}`).catch(() => {});
	}
	while (cleanupPages.length) {
		await api(page, 'DELETE', `/api/pages/${cleanupPages.pop()!}`).catch(() => {});
	}
});

test('phone: KeepNote title allows 300 emoji code points', async ({ page }) => {
	const emoji151 = '😀'.repeat(151) + 'a';
	const nr = await api(page, 'POST', '/api/keep/notes', { type: 'text', title: emoji151, body: 'hi' });
	expect(nr.s).toBe(201);
	cleanupNotes.push((nr.j as { note: { id: string } }).note.id);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: '😀' }).first().tap();
	const box = page.getByRole('dialog').locator('input.title');
	await expect(box).toBeVisible();
	await box.tap();
	await page.keyboard.press('End');
	await page.keyboard.type('b');
	await expect(box).toHaveValue(emoji151 + 'b');
});

test('phone: opening a page with a database loads it once', async ({ page }) => {
	const dr = await api(page, 'POST', '/api/databases', { title: 'Phone DB' });
	expect(dr.s).toBe(201);
	const db = (dr.j as { database: { id: string; pageId: string } }).database;
	cleanupPages.push(db.pageId);

	const hits: string[] = [];
	page.on('request', (req) => {
		if (req.method() === 'GET' && req.url().includes(`/api/databases/${db.id}`)) hits.push(req.url());
	});

	await page.goto(`/pages/${db.pageId}`);
	await expect(page.locator(`[data-db="${db.id}"]`)).toBeVisible();
	await page.waitForLoadState('networkidle');
	expect(hits).toHaveLength(1);
});

test('phone: /callout on a populated toggle title opens the toggle and shows the callout', async ({
	page,
}) => {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title: 'Phone toggle' });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string; revision: number } }).page.id;
	cleanupPages.push(id);
	await api(page, 'PATCH', `/api/pages/${id}`, {
		revision: (r.j as { page: { revision: number } }).page.revision,
		doc: {
			type: 'doc',
			content: [
				{
					type: 'toggle',
					attrs: { open: false },
					content: [
						{ type: 'paragraph', content: [{ type: 'text', text: 'Summary' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] },
					],
				},
			],
		},
	});
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');

	await page.locator('.pm .tog').getByText('Summary', { exact: true }).tap();
	await page.keyboard.press('End');
	await page.keyboard.type(' /callout');
	await expect(page.locator('[data-slash]')).toBeAttached();
	await page.keyboard.press('Enter');

	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.pm .tog')).toContainText('Summary');
	await expect(page.locator('.pm .tog [data-callout]')).toBeVisible();
});
