// Phone: selected notes are archived with one Undo; the Add sheet says day and time and has Undo.
import { expect, test, type Page } from '@playwright/test';
import { bottomBar, longPress, signIn } from './helpers';

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

const post = (page: Page, path: string, body: unknown) =>
	page.evaluate(
		async ([p, b]) => {
			const r = await fetch(p as string, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(b),
			});
			return r.status;
		},
		[path, body] as const,
	);
async function toastUndo(page: Page) {
	const undo = page.locator('.toast').getByRole('button', { name: 'Undo' });
	await expect(undo, 'the message has Undo').toBeVisible();
	await undo.click();
}

test('selected notes: Archive, then one Undo brings them all back', async ({ page }) => {
	const s = Date.now().toString(36);
	const titles = [`psel1 ${s}`, `psel2 ${s}`];
	for (const title of titles) expect(await post(page, '/api/keep/notes', { title })).toBe(201);
	await page.goto('/keep');
	const card = (t: string) => page.locator('article.note', { hasText: t });

	await longPress(page, card(titles[1]!));
	await card(titles[0]!).getByRole('checkbox').check();
	await page
		.getByRole('toolbar', { name: 'Selected notes' })
		.getByRole('button', { name: 'Archive', exact: true })
		.click();
	for (const t of titles) await expect(card(t)).toHaveCount(0);
	await toastUndo(page);
	for (const t of titles) await expect(card(t)).toBeVisible();
});

test('Add sheet: the message says day and time, and Undo removes the item', async ({ page }) => {
	const name = `addundo ${Date.now().toString(36)}`;
	await page.goto('/today?d=2030-01-15');
	await bottomBar(page).locator('button.add').click();
	const sheet = page.getByRole('dialog', { name: 'Add' });
	await page.keyboard.type(`${name} 3pm /calendar`);
	const res = page.waitForResponse((r) => r.url().endsWith('/api/quickadd') && r.status() === 201);
	await sheet.getByRole('button', { name: 'Add', exact: true }).click();
	const id = (await (await res).json()).item.id as string;
	await expect(page.locator('.toast')).toContainText(/15 Jan.*15:00/);
	await toastUndo(page);
	await expect.poll(() => page.evaluate(async (i) => (await fetch(`/api/items/${i}`)).status, id)).toBe(404);
});

test('Trash: restoring a planner item shows Undo, which puts it back', async ({ page }) => {
	const title = `ptrash ${Date.now().toString(36)}`;
	await page.goto('/trash');
	const id = await page.evaluate(async (t) => {
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, date: '2030-01-15' }),
		});
		const item = (await r.json()).item.id as string;
		await fetch(`/api/items/${item}`, { method: 'DELETE' });
		return item;
	}, title);
	await page.reload();
	await page.locator('.r', { hasText: title }).getByRole('button', { name: 'Restore' }).click();
	await toastUndo(page);
	await expect(page.locator('.r', { hasText: title })).toBeVisible();
	expect(await page.evaluate(async (i) => (await fetch(`/api/items/${i}`)).status, id)).toBe(404);
});

test('Add sheet: a quick note has Undo, which removes it', async ({ page }) => {
	await page.goto('/today');
	await bottomBar(page).locator('button.add').click();
	const sheet = page.getByRole('dialog', { name: 'Add' });
	await sheet.getByRole('tab', { name: 'Quick note' }).click();
	await sheet.locator('textarea').fill(`quicknote ${Date.now().toString(36)}`);
	const res = page.waitForResponse((r) => r.url().endsWith('/api/keep/notes') && r.status() === 201);
	await sheet.getByRole('button', { name: 'Save note' }).click();
	const id = (await (await res).json()).note.id as string;
	await toastUndo(page);
	await expect
		.poll(() => page.evaluate(async (i) => (await fetch(`/api/keep/notes/${i}`)).status, id))
		.toBe(404);
});
