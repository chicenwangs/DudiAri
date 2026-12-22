// Database changes can be undone: column, view, cell and board move, on desktop.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const createdPages: string[] = [];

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

async function addProp(
	page: Page,
	dbId: string,
	name: string,
	type: string,
	config: Record<string, unknown> = {},
) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/properties`, { name, type, config });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { prop: { id: string } }).prop.id;
}

async function addRecord(page: Page, dbId: string, values: Record<string, unknown>) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { row: { id: string } }).row.id;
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

const values = async (page: Page, rec: string) =>
	((await api(page, 'GET', `/api/database-records/${rec}`)).j as { row: { values: Record<string, unknown> } })
		.row.values;
async function toastUndo(page: Page, text: string) {
	const toast = page.locator('.toast', { hasText: text });
	await toast.getByRole('button', { name: 'Undo' }).click();
}
const status = { options: [{ id: 'o1', label: 'To do', color: 'work' }, { id: 'o2', label: 'Done', color: 'hobby' }] }; // prettier-ignore

async function seeded(page: Page) {
	const db = await makeDb(page, 'Undo');
	const titleId = db.props[0]!.id;
	const statusId = await addProp(page, db.id, 'Status', 'select', status);
	const rec = await addRecord(page, db.id, { [titleId]: 'Row1', [statusId]: 'o1' });
	return { db, titleId, statusId, rec };
}

test('deleting a column: the message has Undo and the column comes back with its value', async ({ page }) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	await page.getByRole('button', { name: 'Delete…' }).click();
	await page.getByRole('button', { name: 'Go ahead' }).click();
	await expect(page.getByRole('button', { name: 'Column Status' })).toHaveCount(0);
	await toastUndo(page, 'Column deleted');
	await expect(page.getByRole('button', { name: 'Column Status' })).toBeVisible();
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
});

test('Ctrl+Z after a cell edit puts the value back in the open database', async ({ page }) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	const cell = page.getByLabel('Status of Row1');
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await cell.focus();
	await cell.selectOption('o2');
	await saved;
	await cell.blur();
	await page.locator('body').press('Control+z');
	await expect(cell).toHaveValue('o1');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('Ctrl+Z with the focus on a tick box in a row takes that tick back', async ({ page }) => {
	const t = await seeded(page);
	const doneId = await addProp(page, t.db.id, 'Paid', 'checkbox');
	const tagId = await addProp(page, t.db.id, 'Tags', 'multi_select', status);
	await page.goto(`/pages/${t.db.pageId}`);
	const tickAndUndo = async (box: ReturnType<Page['getByRole']>) => {
		const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
		await box.check();
		await saved;
		const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'), { timeout: 5000 });
		await box.press('Control+z');
		await undone;
	};
	await tickAndUndo(page.getByRole('checkbox', { name: 'Paid of Row1' }));
	expect((await values(page, t.rec))[doneId]).toBeUndefined();
	await page.getByLabel('Tags of Row1').click();
	await tickAndUndo(page.getByRole('checkbox', { name: 'Done', exact: true }));
	expect((await values(page, t.rec))[tagId]).toBeUndefined();
});

test('deleting a view: Undo in the message brings it back', async ({ page }) => {
	const t = await seeded(page);
	const r = await api(page, 'POST', `/api/databases/${t.db.id}/views`, { name: 'Second', type: 'table' });
	expect(r.s).toBe(201);
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('tab', { name: 'Second' }).click();
	await expect(page.getByRole('tab', { name: 'Second' })).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('button', { name: 'View settings' }).click();
	await page.getByRole('button', { name: 'Delete view' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('tab', { name: 'Second' })).toHaveCount(0);
	await toastUndo(page, 'View deleted');
	await expect(page.getByRole('tab', { name: 'Second' })).toBeVisible();
});

test('a board move is one Undo step: the message Undo leaves nothing to redo', async ({ page }) => {
	const t = await seeded(page);
	await api(page, 'POST', `/api/databases/${t.db.id}/views`, { name: 'Board', type: 'board' });
	await page.goto(`/pages/${t.db.pageId}`);
	await page.getByRole('tab', { name: 'Board' }).click();
	await page.getByRole('button', { name: 'Card actions for Row1' }).click();
	await page.getByRole('menuitem', { name: /Move to/ }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
	const moved = page.getByRole('group', { name: 'Done column' });
	await expect(moved.getByRole('button', { name: 'Open Row1' })).toBeVisible();
	await toastUndo(page, 'Moved to Done');
	await expect(page.getByRole('group', { name: 'To do column' }).getByRole('button', { name: 'Open Row1' })).toBeVisible(); // prettier-ignore
	// the next step back is the record itself, not the move again
	const done = page.waitForResponse((r) => r.url().endsWith('/api/undo'));
	await page.locator('body').press('Control+z');
	expect((await (await done).json()).label).not.toMatch(/Status|Edit/);
});

test('after typing in the page text, Ctrl+Z is the text’s again, not the database’s', async ({ page }) => {
	const t = await seeded(page);
	const pg = (await api(page, 'GET', `/api/pages/${t.db.pageId}`)).j as { page: { revision: number } };
	const doc = {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text: 'start' }] },
			{ type: 'database', attrs: { databaseId: t.db.id } },
		],
	};
	await api(page, 'PATCH', `/api/pages/${t.db.pageId}`, { doc, revision: pg.page.revision });
	await page.goto(`/pages/${t.db.pageId}`);
	const cell = page.getByLabel('Status of Row1');
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await cell.focus();
	await cell.selectOption('o2');
	await saved;
	const text = page.locator('.ProseMirror');
	await text.getByText('start').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' typed words');
	await expect(text).toContainText('typed words');
	// focus leaves the text, as after a toolbar click
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('typed words');
	expect((await values(page, t.rec))[t.statusId]).toBe('o2');
});
