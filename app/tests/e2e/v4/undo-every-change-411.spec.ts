// Every change can be undone: Keep bulk, labels and binders, page Trash and restores, reminders, block menu.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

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

const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const note = async (page: Page, body: Record<string, unknown>) =>
	(await api(page, 'POST', '/api/keep/notes', body)).j.note.id as string;
const card = (page: Page, title: string) => page.locator('article.note', { hasText: title });
async function toastUndo(page: Page) {
	const undo = page.locator('.toast').getByRole('button', { name: 'Undo' });
	await expect(undo, 'the message has Undo').toBeVisible();
	await undo.click();
}

async function ctrlZ(page: Page) {
	const done = page.waitForResponse((r) => r.url().endsWith('/api/undo'));
	await page.keyboard.press('Control+z');
	await done;
}

async function bulkArchive(page: Page, titles: string[]) {
	await page.getByRole('button', { name: 'Select notes' }).click();
	for (const t of titles) await card(page, t).getByRole('checkbox').check();
	await page
		.getByRole('toolbar', { name: 'Selected notes' })
		.getByRole('button', { name: 'Archive', exact: true })
		.click();
	for (const t of titles) await expect(card(page, t)).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('bulk archive: one Undo in the message, or Ctrl+Z, brings every note back', async ({ page }) => {
	const s = stamp();
	const titles = [`bulk1 ${s}`, `bulk2 ${s}`, `bulk3 ${s}`];
	for (const title of titles) await note(page, { title });
	await page.goto('/keep');

	await bulkArchive(page, titles);
	await toastUndo(page);
	for (const t of titles) await expect(card(page, t)).toBeVisible();

	await bulkArchive(page, titles);
	await ctrlZ(page);
	for (const t of titles) await expect(card(page, t)).toBeVisible();
});

test('Ctrl+Z in Keep undoes the Keep change, not an older planner change', async ({ page }) => {
	const s = stamp();
	const item = (await api(page, 'POST', '/api/items', { title: `older ${s}`, date: '2030-01-15' })).j.item;
	const titles = [`keepz1 ${s}`, `keepz2 ${s}`];
	for (const title of titles) await note(page, { title });
	await page.goto('/keep');

	await bulkArchive(page, titles);
	await ctrlZ(page);
	expect((await api(page, 'GET', `/api/items/${item.id}`)).s, 'the planner item is still there').toBe(200);
	for (const t of titles) await expect(card(page, t)).toBeVisible();
});

for (const kind of ['label', 'binder'] as const) {
	test(`deleting a ${kind} can be undone and the note has it again`, async ({ page }) => {
		const s = stamp();
		const name = `${kind} ${s}`;
		const id = (await api(page, 'POST', `/api/keep/${kind}s`, { name })).j[kind].id as string;
		const n = await note(page, { title: `has ${s}`, [`${kind}s`]: [id] });
		await page.goto('/keep');

		await page.getByRole('button', { name: `Rename or delete ${kind} ${name}` }).click();
		const dialog = page.getByRole('alertdialog');
		await dialog.getByRole('textbox').fill('');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await dialog.getByRole('button', { name: 'Delete' }).click();
		await expect(page.getByRole('button', { name: `Rename or delete ${kind} ${name}` })).toHaveCount(0);

		await toastUndo(page);
		await expect(page.getByRole('button', { name: `Rename or delete ${kind} ${name}` })).toBeVisible();
		await expect
			.poll(async () => (await api(page, 'GET', `/api/keep/notes/${n}`)).j.note[`${kind}s`])
			.toEqual([id]);
	});
}

const newPage = async (page: Page, title: string) =>
	(await api(page, 'POST', '/api/pages', { parentId: null, title })).j.page.id as string;
const pinned = async (page: Page, id: string) =>
	((await api(page, 'GET', '/api/page-shortcuts')).j.pins as { id: string }[]).some((p) => p.id === id);

test('Move to Trash, then Undo: the page is back and still pinned', async ({ page }) => {
	const id = await newPage(page, `trash ${stamp()}`);
	expect((await api(page, 'PUT', '/api/page-shortcuts', { ids: [id] })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
	await expect(page).toHaveURL(/\/pages$/);
	await toastUndo(page);
	await expect(page).toHaveURL(new RegExp(`/pages/${id}$`));
	await expect.poll(() => pinned(page, id)).toBe(true);
});

test('restoring a page from Trash shows Undo, which puts it back in Trash', async ({ page }) => {
	const title = `untrash ${stamp()}`;
	const id = await newPage(page, title);
	await api(page, 'DELETE', `/api/pages/${id}`);
	await page.goto('/pages/trash');
	await page.locator('.row', { hasText: title }).getByRole('button', { name: 'Restore' }).click();
	await expect(page.locator('.toast')).toContainText('Restored');
	await toastUndo(page);
	await expect(page.locator('.row', { hasText: title })).toBeVisible();
	expect((await api(page, 'GET', `/api/pages/${id}`)).s).toBe(404);
});

test('restoring a page from Archive shows Undo, which archives it again', async ({ page }) => {
	const title = `unarchive ${stamp()}`;
	const id = await newPage(page, title);
	await api(page, 'POST', `/api/pages/${id}/archive`);
	await page.goto('/pages/archive');
	await page.locator('.row', { hasText: title }).getByRole('button', { name: 'Restore' }).click();
	await expect(page.locator('.toast')).toContainText('Restored');
	await toastUndo(page);
	await expect(page.locator('.row', { hasText: title })).toBeVisible();
	expect((await api(page, 'GET', `/api/pages/${id}`)).j.page.archived).toBe(true);
});

test('restoring a planner item in Trash, then Ctrl+Z, puts it back in Trash', async ({ page }) => {
	const title = `restore ${stamp()}`;
	const id = (await api(page, 'POST', '/api/items', { title, date: '2030-01-15' })).j.item.id as string;
	await api(page, 'DELETE', `/api/items/${id}`);
	await page.goto('/trash');
	await page.locator('.r', { hasText: title }).getByRole('button', { name: 'Restore' }).click();
	await expect(page.getByText('Restored 1 item.')).toBeVisible();
	await ctrlZ(page);
	await expect.poll(async () => (await api(page, 'GET', `/api/items/${id}`)).s).toBe(404);
	await expect(page.locator('.r', { hasText: title })).toBeVisible();
});

test('adding and removing a reminder each show an Undo that works', async ({ page }) => {
	const r = await api(page, 'POST', '/api/items', {
		title: `remind ${stamp()}`,
		date: '2030-01-15',
		time: '10:00',
	});
	await page.goto(`/item/${r.j.item.id}`);
	const box = page.locator('.rem');
	const remove = box.getByRole('button', { name: /^Remove reminder/ });
	await expect(box.getByText('None yet.')).toBeVisible();

	await box.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(remove).toHaveCount(1);
	await toastUndo(page);
	await expect(remove).toHaveCount(0);

	await box.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(remove).toHaveCount(1);
	await remove.click();
	await expect(remove).toHaveCount(0);
	await toastUndo(page);
	await expect(remove).toHaveCount(1);
});

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const texts = (page: Page) =>
	page.locator('.pm > p').evaluateAll((ns) => ns.map((n) => n.textContent?.trim()).filter(Boolean));
async function blockPage(page: Page) {
	const id = await newPage(page, `blocks ${stamp()}`);
	const doc = { type: 'doc', content: [para('one'), para('two'), para('three')] };
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { doc, revision: 1 })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	await expect.poll(() => texts(page)).toEqual(['one', 'two', 'three']);
}
async function blockMenu(page: Page, i: number) {
	await page.locator('.pm > p').nth(i).hover();
	await page.locator(`.gutter .bh[data-i="${i}"]`).click();
	const menu = page.getByRole('menu', { name: 'Block actions' });
	await expect(menu).toBeVisible();
	return menu;
}

test('block menu has Move up and Move down, and Delete is last', async ({ page }) => {
	await blockPage(page);
	const menu = await blockMenu(page, 1);
	const names = (await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
	expect(names.at(-1)).toMatch(/^Delete/);
	await menu.getByRole('menuitem', { name: /^Move up/ }).click();
	await expect.poll(() => texts(page)).toEqual(['two', 'one', 'three']);
	await (await blockMenu(page, 0)).getByRole('menuitem', { name: /^Move down/ }).click();
	await expect.poll(() => texts(page)).toEqual(['one', 'two', 'three']);
});

test('deleting a block says so, and Undo brings it back', async ({ page }) => {
	await blockPage(page);
	await (await blockMenu(page, 1)).getByRole('menuitem', { name: /^Delete/ }).click();
	await expect.poll(() => texts(page)).toEqual(['one', 'three']);
	await toastUndo(page);
	await expect.poll(() => texts(page)).toEqual(['one', 'two', 'three']);
});
