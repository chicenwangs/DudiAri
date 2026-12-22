// Database changes can be undone on the phone: column, view and board move.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const createdPages: string[] = [];

const api = async (page: Page, method: string, path: string, data?: unknown) => {
	const origin = new URL(page.url()).origin;
	const res = await page.request.fetch(path, {
		method,
		data,
		headers: data !== undefined || method !== 'GET' ? { Origin: origin } : undefined,
	});
	const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
	return { s: res.status(), j };
};

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

async function makeDb(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/databases', { title: `${title} ${stamp()}` });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const created = (r.j as { database: { id: string; pageId: string } }).database;
	createdPages.push(created.pageId);
	const g = await api(page, 'GET', `/api/databases/${created.id}`);
	expect(g.s, JSON.stringify(g.j)).toBe(200);
	return (g.j as { database: { id: string; pageId: string; viewId: string; props: { id: string }[] } })
		.database;
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterAll(async ({ browser }) => {
	if (!createdPages.length) return;
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await signIn(page);
	for (const id of createdPages.splice(0)) {
		await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	}
	await ctx.close();
});

async function seeded(page: Page) {
	const db = await makeDb(page, 'PhoneUndo');
	const s = await api(page, 'POST', `/api/databases/${db.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: {
			options: [
				{ id: 'o1', label: 'To do', color: 'work' },
				{ id: 'o2', label: 'Done', color: 'hobby' },
			],
		},
	});
	const statusId = (s.j as { prop: { id: string } }).prop.id;
	const r = await api(page, 'POST', `/api/databases/${db.id}/records`, {
		values: { [db.props[0]!.id]: 'Row1', [statusId]: 'o2' },
	});
	return { db, statusId, rec: (r.j as { row: { id: string } }).row.id };
}
const toastUndo = (page: Page, text: string) =>
	page.locator('.toast', { hasText: text }).getByRole('button', { name: 'Undo' }).click();
const status = async (page: Page, t: { rec: string; statusId: string }) =>
	(
		(await api(page, 'GET', `/api/database-records/${t.rec}`)).j as {
			row: { values: Record<string, unknown> };
		}
	).row.values[t.statusId];

test('deleting a column from its sheet has Undo, and the value comes back', async ({ page }) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await page.getByRole('button', { name: 'Edit Status' }).click();
	await page
		.getByRole('dialog', { name: 'Status column settings' })
		.getByRole('button', { name: 'Delete…' })
		.click();
	await page.getByRole('button', { name: 'Go ahead' }).click();
	await toastUndo(page, 'Column deleted');
	await expect.poll(() => status(page, t)).toBe('o2');
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o2');
});

test('deleting a view has Undo', async ({ page }) => {
	const t = await seeded(page);
	await api(page, 'POST', `/api/databases/${t.db.id}/views`, { name: 'Second', type: 'table' });
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('tab', { name: 'Second' }).click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await page.getByRole('button', { name: 'Delete view' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
	await toastUndo(page, 'View deleted');
	await expect(page.getByRole('tab', { name: 'Second' })).toBeVisible();
});

test('a board move from the card sheet is undone in one step', async ({ page }) => {
	const t = await seeded(page);
	await api(page, 'POST', `/api/databases/${t.db.id}/views`, { name: 'Board', type: 'board' });
	// the step right before the move: one Undo after the move's own must reach exactly this
	const marker = await api(page, 'PATCH', `/api/databases/${t.db.id}`, { title: `Before ${stamp()}` });
	const before = (marker.j as { undo: { label: string } }).undo.label;
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('tab', { name: 'Board' }).click();
	await page.getByRole('tab', { name: /^Done/ }).click();
	await page.getByRole('button', { name: 'Card actions for Row1' }).click();
	await page.getByRole('button', { name: 'Move to To do' }).click();
	await expect.poll(() => status(page, t)).toBe('o1');
	const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'));
	await toastUndo(page, 'Moved to To do');
	await undone;
	await expect.poll(() => status(page, t)).toBe('o2');
	const next = await api(page, 'POST', '/api/undo', {});
	expect((next.j as { label: string }).label).toBe(before);
});
