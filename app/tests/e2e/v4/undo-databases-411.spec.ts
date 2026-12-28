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

/** a page with a line of text above its database */
async function written(page: Page) {
	const t = await seeded(page);
	const pg = (await api(page, 'GET', `/api/pages/${t.db.pageId}`)).j as { page: { revision: number } };
	const content = [
		{ type: 'paragraph', content: [{ type: 'text', text: 'start' }] },
		{ type: 'database', attrs: { databaseId: t.db.id } },
	];
	await api(page, 'PATCH', `/api/pages/${t.db.pageId}`, { doc: { type: 'doc', content }, revision: pg.page.revision }); // prettier-ignore
	await page.goto(`/pages/${t.db.pageId}`);
	return t;
}
const sent = (page: Page, method: string, part: string) =>
	page.waitForResponse((r) => r.request().method() === method && r.url().includes(part));
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).blur());
async function pick(page: Page, label: string, value: string) {
	const saved = sent(page, 'PATCH', '/api/database-records/');
	await page.getByLabel(label).focus(); // as a user's click: selectOption alone moves no focus
	await page.getByLabel(label).selectOption(value);
	await saved;
	await blur(page);
}
async function typeText(page: Page) {
	const text = page.locator('.ProseMirror');
	await text.getByText('start').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' typed words');
	await expect(text).toContainText('typed words');
	await blur(page);
	return text;
}
/** Ctrl+Z that must reach the server's journal */
async function appUndo(page: Page) {
	const done = sent(page, 'POST', '/api/undo');
	await page.keyboard.press('Control+z');
	await done;
}
const slow = (page: Page) =>
	page.route('**/api/database-records/*', async (route) => {
		if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 1500));
		await route.continue();
	});
async function toBoard(page: Page, t: { db: { id: string } }) {
	await api(page, 'POST', `/api/databases/${t.db.id}/views`, { name: 'Board', type: 'board' });
	await page.reload();
	await page.getByRole('tab', { name: 'Board' }).click();
}
async function moveToDone(page: Page) {
	await page.getByRole('button', { name: 'Card actions for Row1' }).click();
	await page.getByRole('menuitem', { name: /Move to/ }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
}

test('Ctrl+Z on a record page waits for two ticks still being saved and takes the second back', async ({
	page,
}) => {
	const t = await seeded(page);
	const a = await addProp(page, t.db.id, 'Alpha', 'checkbox');
	const b = await addProp(page, t.db.id, 'Beta', 'checkbox');
	const made = await api(page, 'POST', `/api/database-records/${t.rec}/page`);
	await page.goto(`/pages/${(made.j as { pageId: string }).pageId}`);
	await slow(page);
	const beta = page.getByRole('checkbox', { name: 'Beta' });
	await page.getByRole('checkbox', { name: 'Alpha' }).check();
	await beta.check();
	const done = sent(page, 'POST', '/api/undo');
	await beta.press('Control+z');
	await done;
	await expect(beta).not.toBeChecked();
	await expect(page.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
	const now = await values(page, t.rec);
	expect([now[a], now[b] ?? false]).toEqual([true, false]);
});

test('text typed, then a view tab clicked: Ctrl+Z takes the text back, not a database change', async ({
	page,
}) => {
	const t = await written(page);
	const text = await typeText(page);
	await page.getByRole('tab', { name: 'Table' }).click();
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('typed words');
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('text typed, then a cell changed: Ctrl+Z twice takes back the cell, then the text', async ({ page }) => {
	await written(page);
	const text = await typeText(page);
	await pick(page, 'Status of Row1', 'o2');
	await appUndo(page);
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
	await expect(text).toContainText('typed words');
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('typed words');
});

test('two databases on one page: both changes come back first, then the text', async ({ page }) => {
	const t = await seeded(page);
	const two = await seeded(page);
	const pg = (await api(page, 'GET', `/api/pages/${t.db.pageId}`)).j as { page: { revision: number } };
	const content = [
		{ type: 'paragraph', content: [{ type: 'text', text: 'start' }] },
		{ type: 'database', attrs: { databaseId: t.db.id } },
		{ type: 'database', attrs: { databaseId: two.db.id } },
	];
	await api(page, 'PATCH', `/api/pages/${t.db.pageId}`, { doc: { type: 'doc', content }, revision: pg.page.revision }); // prettier-ignore
	await page.goto(`/pages/${t.db.pageId}`);
	const text = await typeText(page);
	const cell = (n: number) => page.getByLabel('Status of Row1').nth(n);
	for (const n of [0, 1]) {
		const saved = sent(page, 'PATCH', '/api/database-records/');
		await cell(n).focus();
		await cell(n).selectOption('o2');
		await saved;
		await blur(page);
	}
	await appUndo(page);
	await expect(cell(1)).toHaveValue('o1');
	await appUndo(page);
	await expect(cell(0)).toHaveValue('o1');
	await expect(text).toContainText('typed words');
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('typed words');
});

test('the message Undo of a board move counts down: Ctrl+Z is then the text’s', async ({ page }) => {
	const t = await written(page);
	await toBoard(page, t);
	const text = await typeText(page);
	await moveToDone(page);
	const done = sent(page, 'POST', '/api/undo');
	await toastUndo(page, 'Moved to Done');
	await done;
	await blur(page);
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('typed words');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('Ctrl+Z right after a slow board move takes that move back', async ({ page }) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	await toBoard(page, t);
	await slow(page);
	const moved = sent(page, 'PATCH', '/api/database-records/');
	await moveToDone(page);
	await blur(page);
	const done = sent(page, 'POST', '/api/undo');
	await page.keyboard.press('Control+z');
	await Promise.all([moved, done]);
	await expect(page.getByRole('group', { name: 'To do column' }).getByRole('button', { name: 'Open Row1' })).toBeVisible(); // prettier-ignore
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('a row renamed, its page opened and written in: two Ctrl+Z bring back the name on row and page', async ({
	page,
}) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	const name = page.getByLabel('Name of Row1');
	const saved = sent(page, 'PATCH', '/api/database-records/');
	await name.fill('Renamed');
	await name.press('Enter');
	await saved;
	await page.getByRole('button', { name: 'Open Renamed as page' }).click();
	await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('Renamed');
	const recordPage = new URL(page.url()).pathname;
	const written = sent(page, 'PATCH', '/api/pages/');
	await page.locator('.ProseMirror').click();
	await page.keyboard.type('notes');
	await written;
	await page.goBack();
	// the first is refused (the page was written in), the second takes the name back
	await page.getByRole('tab', { name: 'Table' }).click();
	await appUndo(page);
	await expect(page.locator('.toast', { hasText: "Can't undo safely" })).toBeVisible();
	await page.getByRole('tab', { name: 'Table' }).click();
	await appUndo(page);
	await expect(page.getByLabel('Name of Row1')).toHaveValue('Row1');
	await page.goto(recordPage);
	await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('Row1');
});

test('after leaving a database page and coming back (SPA nav), Ctrl+Z still undoes the last cell edit', async ({
	page,
}) => {
	const t = await seeded(page);
	// pre-create the record page so clicking "Open Row1 as page" adds no undo step of its own
	await api(page, 'POST', `/api/database-records/${t.rec}/page`);
	await page.goto(`/pages/${t.db.pageId}`);
	await pick(page, 'Status of Row1', 'o2');
	await page.getByRole('button', { name: 'Open Row1 as page' }).click();
	await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('Row1');
	await page.goBack();
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o2');
	await blur(page);
	await appUndo(page);
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('after leaving a database page via full reload and coming back, Ctrl+Z still undoes the last cell edit', async ({
	page,
}) => {
	const t = await seeded(page);
	await page.goto(`/pages/${t.db.pageId}`);
	await pick(page, 'Status of Row1', 'o2');
	await page.goto('/today');
	await page.goto(`/pages/${t.db.pageId}`);
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o2');
	await blur(page);
	await appUndo(page);
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('a refused Undo of an unrelated change keeps the newest database step for the next Ctrl+Z', async ({
	page,
}) => {
	const t = await seeded(page);
	// create the unrelated page before the cell edit so only the icon undo sits above the cell edit
	const pg = (
		(await api(page, 'POST', '/api/pages', { title: `Other ${stamp()}` })).j as {
			page: { id: string; revision: number };
		}
	).page;
	createdPages.push(pg.id);
	await page.goto(`/pages/${t.db.pageId}`);
	await pick(page, 'Status of Row1', 'o2');
	// make an unrelated page change, then alter the page so undoing it is refused (409)
	const icon = await api(page, 'PATCH', `/api/pages/${pg.id}`, { icon: '🔥', revision: pg.revision });
	expect(icon.s).toBe(200);
	const iconRev = (icon.j as { page: { revision: number } }).page.revision;
	const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'changed' }] }] };
	expect((await api(page, 'PATCH', `/api/pages/${pg.id}`, { doc, revision: iconRev })).s).toBe(200);
	// first Ctrl+Z refuses the icon edit (409), second Ctrl+Z MUST still undo the database cell
	await blur(page);
	const refusedRes = sent(page, 'POST', '/api/undo');
	await page.keyboard.press('Control+z');
	const refused = await refusedRes;
	expect(refused.status()).toBe(409);
	const refusedBody = (await refused.json()) as { error?: { id?: string } };
	expect(refusedBody.error?.id).toBe((icon.j as { undo: { id: string } }).undo.id);
	await expect(page.locator('.toast', { hasText: "Can't undo safely" })).toBeVisible();
	await appUndo(page);
	await expect(page.getByLabel('Status of Row1')).toHaveValue('o1');
	expect((await values(page, t.rec))[t.statusId]).toBe('o1');
});

test('a row renamed in the table, its page opened: Ctrl+Z, then what is typed there saves', async ({
	page,
}) => {
	const t = await seeded(page);
	await api(page, 'POST', `/api/database-records/${t.rec}/page`);
	await page.goto(`/pages/${t.db.pageId}`);
	const name = page.getByLabel('Name of Row1');
	const saved = sent(page, 'PATCH', '/api/database-records/');
	await name.fill('Renamed');
	await name.press('Enter');
	await saved;
	await page.getByRole('button', { name: 'Open Renamed as page' }).click();
	const title = page.getByRole('textbox', { name: 'Page title' });
	await expect(title).toHaveValue('Renamed');
	const recordPage = new URL(page.url()).pathname;
	await blur(page);
	await appUndo(page);
	await expect(title).toHaveValue('Row1');
	const written = sent(page, 'PATCH', '/api/pages/');
	await page.locator('.ProseMirror').click();
	await page.keyboard.type('notes');
	expect((await written).status()).toBe(200);
	await expect(page.getByText('changed somewhere else')).toHaveCount(0);
	await page.goto(recordPage);
	await expect(page.locator('.ProseMirror')).toContainText('notes');
});

test('after a change on another screen, Ctrl+Z on a fresh page leaves both that change and the database', async ({
	page,
}) => {
	const t = await seeded(page);
	const other = ((await api(page, 'POST', '/api/pages', { title: `Other ${stamp()}` })).j as { page: { id: string } }).page; // prettier-ignore
	createdPages.push(other.id);
	await page.goto(`/pages/${t.db.pageId}`);
	await pick(page, 'Status of Row1', 'o2');
	await page.goto(`/pages/${other.id}`);
	const title = page.getByRole('textbox', { name: 'Page title' });
	const saved = sent(page, 'PATCH', '/api/pages/');
	await title.fill('Kept name');
	await title.press('Enter');
	await saved;
	await blur(page);
	let undone = false;
	page.on('request', (r) => (undone ||= r.url().endsWith('/api/undo')));
	await page.keyboard.press('Control+z');
	await page.waitForTimeout(1000);
	expect(undone).toBe(false);
	expect((await values(page, t.rec))[t.statusId]).toBe('o2');
});
