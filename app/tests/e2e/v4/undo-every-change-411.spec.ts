// Every change can be undone: Keep bulk, labels and binders, page Trash and restores, reminders, block menu.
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
	await page.goto('/notes');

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
	await page.goto('/notes');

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
		await page.goto('/notes');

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

const open = (page: Page, title: string) => card(page, title).locator('button.open').click();
const saved = (page: Page, method = 'PATCH') =>
	page.waitForResponse((r) => r.url().includes('/api/keep/notes') && r.request().method() === method);
const dialogOf = (page: Page) => page.locator('.note[role="dialog"]');

test('write a new note, close, Ctrl+Z twice never touches an older planner item', async ({ page }) => {
	const s = stamp();
	const item = (await api(page, 'POST', '/api/items', { title: `keep me ${s}`, date: '2030-01-15' })).j.item;
	await page.goto('/notes');
	await page.getByRole('button', { name: 'New note' }).click();
	const created = saved(page, 'POST');
	await dialogOf(page).getByPlaceholder('Title').fill(`new ${s}`);
	await created;
	const typed = saved(page);
	await dialogOf(page).locator('textarea.body').fill('some words');
	await typed;
	await page.keyboard.press('Escape');
	await expect(dialogOf(page)).toHaveCount(0);

	await ctrlZ(page);
	await ctrlZ(page);
	await expect(card(page, `new ${s}`)).toHaveCount(0);
	expect((await api(page, 'GET', `/api/items/${item.id}`)).s, 'the planner item is still there').toBe(200);
});

test('Ctrl+Z with the note open: the editor shows the old text and the next save is fine', async ({
	page,
}) => {
	const title = `openundo ${stamp()}`;
	const id = await note(page, { title, body: 'first' });
	await page.goto('/notes');
	await open(page, title);
	const body = dialogOf(page).locator('textarea.body');
	const typed = saved(page);
	await body.fill('first second');
	await typed;
	await body.blur();
	await ctrlZ(page);
	await expect(body).toHaveValue('first');

	const again = saved(page);
	await body.fill('first third');
	expect((await again).status()).toBe(200);
	await expect(page.getByText(/changed somewhere else/i)).toHaveCount(0);
	expect((await api(page, 'GET', `/api/keep/notes/${id}`)).j.note.body).toBe('first third');
});

test('bulk skips a note with an edit waiting to sync and says so', async ({ page }) => {
	const s = stamp();
	const titles = [`sent ${s}`, `waits ${s}`];
	await note(page, { title: titles[0] });
	const id = await note(page, { title: titles[1] });
	await page.goto('/notes');
	await page.evaluate(
		([noteId, title]) => {
			const op = { key: noteId, noteId, revision: 1, failed: true, payload: { title } };
			localStorage.setItem('lt_keep_queue', JSON.stringify([op]));
			dispatchEvent(new Event('lt:queue'));
		},
		[id, titles[1]!] as const,
	);
	await page.getByRole('button', { name: 'Select notes' }).click();
	const archive = page
		.getByRole('toolbar', { name: 'Selected notes' })
		.getByRole('button', { name: 'Archive', exact: true });

	await card(page, titles[1]!).getByRole('checkbox').check();
	await archive.click();
	await expect(page.locator('.toast')).toContainText('waiting to sync');
	await expect(page.locator('.toast')).not.toContainText('Archived 0');

	await page.reload();
	await page.getByRole('button', { name: 'Select notes' }).click();
	for (const t of titles) await card(page, t).getByRole('checkbox').check();
	await archive.click();
	await expect(page.locator('.toast')).toContainText(/Archived 1.*1 skipped.*waiting to sync/);
	await page.evaluate(() => localStorage.removeItem('lt_keep_queue'));
});

test('restoring a planner item in Trash shows a message with Undo', async ({ page }) => {
	const title = `toastrestore ${stamp()}`;
	const id = (await api(page, 'POST', '/api/items', { title, date: '2030-01-15' })).j.item.id as string;
	await api(page, 'DELETE', `/api/items/${id}`);
	await page.goto('/trash');
	await page.locator('.r', { hasText: title }).getByRole('button', { name: 'Restore' }).click();
	await toastUndo(page);
	await expect(page.locator('.r', { hasText: title })).toBeVisible();
	expect((await api(page, 'GET', `/api/items/${id}`)).s).toBe(404);
});

test('Undo of a deleted to-do block brings its reminder back', async ({ page }) => {
	const pageId = await newPage(page, `todo rem ${stamp()}`);
	const todo = {
		type: 'taskItem',
		attrs: { checked: false, id: 'abcd1234' },
		content: [para('Buy milk')],
	};
	const doc = { type: 'doc', content: [{ type: 'taskList', content: [todo] }, para('after')] };
	expect((await api(page, 'PATCH', `/api/pages/${pageId}`, { doc, revision: 1 })).s).toBe(200);
	const at = '2030-01-10T01:00:00Z';
	const source = { source: 'page_todo', sourceId: `${pageId}:abcd1234` };
	expect((await api(page, 'POST', '/api/reminders', { ...source, at })).s).toBe(201);
	await page.goto(`/pages/${pageId}`);
	const chip = page.locator('.pm').getByText('🔔');
	await expect(chip).toBeVisible();

	const gone = page.waitForResponse((r) => r.url().endsWith(`/api/pages/${pageId}`) && r.request().method() === 'PATCH'); // prettier-ignore
	await page.locator('.pm li').first().hover();
	await page.locator('.gutter .bh[data-i="0"]').click();
	await page
		.getByRole('menu', { name: 'Block actions' })
		.getByRole('menuitem', { name: /^Delete/ })
		.click();
	await gone;
	const back = page.waitForResponse((r) => r.url().endsWith(`/api/pages/${pageId}`) && r.request().method() === 'PATCH'); // prettier-ignore
	await toastUndo(page);
	await back;
	await expect(chip).toBeVisible();
	await page.reload();
	await expect(page.locator('.pm li').first()).toContainText('Buy milk');
	await expect(chip, 'the reminder is still there after a reload').toBeVisible();
});

test('Ctrl+Z works with the focus on a tick box', async ({ page }) => {
	const title = `tickz ${stamp()}`;
	await note(page, { title });
	await note(page, { title: `${title} other` });
	await page.goto('/notes');
	await bulkArchive(page, [`${title} other`]);
	await page.getByRole('button', { name: 'Select notes' }).click();
	const box = card(page, title).getByRole('checkbox');
	await box.check();
	await expect(box).toBeFocused();
	await ctrlZ(page);
	await expect(card(page, `${title} other`)).toBeVisible();
});

test('Ctrl+Z on a switch or choice without an Undo entry leaves older changes alone', async ({ page }) => {
	const title = `older ${stamp()}`;
	const id = (await api(page, 'POST', '/api/items', { title, date: '2027-03-04' })).j.item.id as string;
	const undos: string[] = [];
	page.on('request', (r) => r.url().endsWith('/api/undo') && undos.push(r.url()));

	await page.goto('/settings/types');
	const month = page.getByRole('switch', { name: /^Month calendar for / }).first();
	const saved = () => page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
	let done = saved();
	await month.click();
	await done;
	await month.press('Control+z');
	done = saved();
	await month.click(); // as it was, and time for a wrong Undo to go out
	await done;

	expect((await api(page, 'GET', `/api/items/${id}/view`)).s, 'the older item is still there').toBe(200);
	expect(undos).toEqual([]);
});

test('typing while an Undo of the open note runs: neither text is lost', async ({ page }) => {
	const s = stamp();
	const n = await note(page, {
		type: 'checklist',
		title: `before ${s}`,
		items: [{ text: 'first', checked: false, parentId: null }],
	});
	await page.goto(`/notes?note=${n}`);
	const dialog = page.getByRole('dialog');
	const title = dialog.getByPlaceholder('Title');
	await title.fill(`after ${s}`);
	await expect(dialog.getByRole('status')).toHaveText('Saved');
	const row = dialog.getByRole('textbox', { name: 'List item' }).or(dialog.getByPlaceholder('List item'));
	await page.route('**/api/undo', async (route) => {
		const response = await route.fetch(); // the undo has happened
		await row.first().fill(`typed ${s}`);
		await route.fulfill({ response });
	});
	await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
	await ctrlZ(page);

	await dialog.getByRole('button', { name: 'Save as new note' }).click();
	await expect(dialog.getByRole('status')).toHaveText('Saved');
	await expect(row.first()).toHaveValue(`typed ${s}`);
	await row.first().fill(`typed more ${s}`); // and the new note goes on saving
	await expect(dialog.getByRole('status')).toHaveText('Saved');
	const all = (await api(page, 'GET', '/api/keep/notes')).j.notes as {
		id: string;
		title: string;
		items: { text: string }[];
	}[];
	expect(all.find((x) => x.id === n)?.title).toBe(`before ${s}`);
	expect(all.filter((x) => x.items.some((i) => i.text === `typed more ${s}`))).toHaveLength(1);
});
