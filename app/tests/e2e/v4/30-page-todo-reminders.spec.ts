// Card 30 (D-V4-46, DESIGN §2.9): a page to-do carries a reminder set from its ⋮⋮ menu — the page load
// paints the 🔔 chip, ticking cancels with Undo, deleting the block cancels on the next save.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const AT = '2031-03-05T01:00:00Z'; // Wed 09:00 Asia/Kuala_Lumpur
const LOCAL = '2031-03-05T09:00';
const CHIP = '🔔 Wed 09:00';
const ID1 = 'todo0001';
const ID2 = 'todo0002';
const LIST = 'list0001';
const PARA = 'para0001';

async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
		await p.fill('#u', 'jeremy');
		await p.fill('#dn', 'Jeremy');
		await p.fill('#p', PW);
		await p.fill('#cp', PW);
		await p.click('button[type=submit]');
	} else if (p.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (p: Page, method: string, path: string, body?: unknown) =>
	p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

/** the e2e DB as the screen cannot show `source_type`/`owner_id`/a cancelled row */
function remRow(id: string) {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return db
			.prepare(
				`SELECT status, source_type, source_id, owner_id, rule_kind, at_time FROM reminders WHERE id = ?`,
			)
			.get(id) as
			| {
					status: string;
					source_type: string;
					source_id: string;
					owner_id: string;
					rule_kind: string;
					at_time: string;
			  }
			| undefined;
	} finally {
		db.close();
	}
}
function userId(name: string): string {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return (db.prepare(`SELECT id FROM users WHERE username = ?`).get(name) as { id: string }).id;
	} finally {
		db.close();
	}
}

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const p = (text: string, id?: string) => ({
	type: 'paragraph',
	attrs: id ? { id } : undefined,
	content: [{ type: 'text', text }],
});
const todo = (id: string, text: string, checked = false) => ({
	type: 'taskItem',
	attrs: { id, checked },
	content: [p(text)],
});
const list = (id: string, ...items: unknown[]) => ({ type: 'taskList', attrs: { id }, content: items });
async function mkPage(page: Page, title: string, content: unknown[]) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	const saved = await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content } });
	expect(saved.s, JSON.stringify(saved.j)).toBe(200);
	return id;
}
const blocks = (page: Page) => page.locator('.pm > *');
const handleAt = (page: Page, i: number) => page.locator(`.gutter .bh[data-i="${i}"]`);
const menu = (page: Page) => page.getByRole('menu', { name: 'Block actions' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Reminders' });
const chip = (page: Page) => page.locator('.todo-chip');

async function openMenu(page: Page, i: number) {
	await blocks(page).nth(i).hover();
	await handleAt(page, i).click();
	await expect(menu(page)).toBeVisible();
}
async function addReminder(page: Page, when = LOCAL) {
	const d = dialog(page);
	await expect(d).toBeVisible();
	await expect(d.getByLabel('When')).toHaveCount(0); // exact-time only on a page to-do
	await d.getByLabel('Exact reminder time').fill(when);
	await d.getByRole('button', { name: 'Add at time' }).click();
}
async function openTodoMenu(page: Page, text: string) {
	await page.locator('.pm li p', { hasText: text }).click();
	await page.waitForTimeout(100);
	await openMenu(page, 1);
}
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `todo${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Todo Viewer');
	await p2.fill('#np', 'todo viewer phrase');
	await p2.fill('#cp', 'todo viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 C2 C7 the to-do ⋮⋮ menu holds Remind me…, the picker is exact-time only, and the row writes one page_todo reminder', async ({
	page,
}) => {
	const id = await mkPage(page, `Todo c1 ${stamp()}`, [
		p('Plain block', PARA),
		list(LIST, todo(ID1, 'Buy milk'), todo(ID2, 'Call mum')),
	]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(2);

	// every other block type: no Remind me…
	await openMenu(page, 0);
	expect((await menu(page).getByRole('menuitem').allInnerTexts()).map((t) => t.trim())).not.toContain(
		'Remind me…',
	);
	await page.keyboard.press('Escape');

	await openTodoMenu(page, 'Buy milk');
	expect((await menu(page).getByRole('menuitem').allInnerTexts()).map((t) => t.trim())).toContain(
		'Remind me…',
	);
	await menu(page).getByRole('menuitem', { name: 'Remind me' }).click();
	await addReminder(page);
	await expect(dialog(page).locator('.row').filter({ hasText: '5 Mar' }).first()).toBeVisible();

	await expect(chip(page)).toHaveText(CHIP);
	const source = `${id}:${ID1}`;
	const listed = await api(page, 'GET', `/api/reminders?source=page_todo&id=${source}`);
	expect(listed.s).toBe(200);
	const reminders = (listed.j as { reminders: { id: string; dueAt: string; status: string }[] }).reminders;
	expect(reminders).toHaveLength(1);
	expect(reminders[0]).toMatchObject({ dueAt: AT, status: 'scheduled' });
	const row = remRow(reminders[0]!.id);
	expect(row).toMatchObject({
		status: 'scheduled',
		source_type: 'page_todo',
		source_id: source,
		owner_id: userId('jeremy'),
		rule_kind: 'absolute',
		at_time: AT,
	});

	// page load paints the chip, no client fetch
	await page.keyboard.press('Escape'); // close the picker
	await page.reload();
	await expect(chip(page)).toHaveText(CHIP);
	await expect(page.locator('.pm li', { hasText: 'Call mum' }).locator('.todo-chip')).toHaveCount(0);
});

test('C3 C4 the chip survives reload; ticking cancels every open reminder, strikes the chip and Undo restores the rule', async ({
	page,
}) => {
	const id = await mkPage(page, `Todo c4 ${stamp()}`, [list(LIST, todo(ID1, 'Buy milk'))]);
	const src = `${id}:${ID1}`;
	const ids = [
		(await api(page, 'POST', '/api/reminders', { source: 'page_todo', sourceId: src, at: AT })).j,
		(
			await api(page, 'POST', '/api/reminders', {
				source: 'page_todo',
				sourceId: src,
				at: '2031-03-06T01:00:00Z',
			})
		).j,
	] as { reminder: { id: string } }[];
	expect(ids.every((r) => !!r.reminder.id)).toBe(true);

	await page.goto(`/pages/${id}`);
	await expect(chip(page)).toHaveText(CHIP); // first paint from the page load

	await page.locator('.pm li input[type=checkbox]').check();
	await expect(page.locator('.toast')).toContainText('Reminder cancelled');
	await expect(chip(page)).toHaveClass(/done/);
	expect(remRow(ids[0]!.reminder.id)?.status).toBe('cancelled');
	expect(remRow(ids[1]!.reminder.id)?.status).toBe('cancelled');

	// a struck chip is not a dead control: it opens the picker (the cancelled rows are not listed)
	await chip(page).click();
	await expect(dialog(page)).toBeVisible();
	await expect(dialog(page).getByText('None yet.')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog(page)).toHaveCount(0);

	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(chip(page)).not.toHaveClass(/done/);
	await expect.poll(() => remRow(ids[0]!.reminder.id)?.status).toBe('scheduled');
	await expect.poll(() => remRow(ids[1]!.reminder.id)?.status).toBe('scheduled');

	// unticking does not bring a cancelled reminder back (D-V4-46); here nothing was cancelled by the untick
	await page.locator('.pm li input[type=checkbox]').uncheck();
	await page.waitForTimeout(900);
	expect(remRow(ids[0]!.reminder.id)?.status).toBe('scheduled');
});

test('C4 C11 a failed page save keeps the chip unstruck; Retry then cancels it', async ({ page }) => {
	const id = await mkPage(page, `Todo fail ${stamp()}`, [list(LIST, todo(ID1, 'Buy milk'))]);
	const src = `${id}:${ID1}`;
	const added = (await api(page, 'POST', '/api/reminders', { source: 'page_todo', sourceId: src, at: AT }))
		.j as {
		reminder: { id: string };
	};
	await page.goto(`/pages/${id}`);
	await expect(chip(page)).toHaveText(CHIP);

	const saveRoute = (route: import('@playwright/test').Route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"boom","message":"No save"}}' }) // prettier-ignore
			: route.continue();
	await page.route('**/api/pages/*', saveRoute);
	try {
		await page.locator('.pm li input[type=checkbox]').check();
		await expect(page.getByRole('button', { name: 'Save failed · Retry' })).toBeVisible();
		await expect(chip(page)).not.toHaveClass(/done/);
		expect(remRow(added.reminder.id)?.status).toBe('scheduled');
	} finally {
		await page.unroute('**/api/pages/*');
	}
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(page.locator('.toast')).toContainText('Reminder cancelled');
	await expect(chip(page)).toHaveClass(/done/);
	expect(remRow(added.reminder.id)?.status).toBe('cancelled');
});

test('C5 deleting the to-do block cancels its reminder on the next save (cancelled, not deleted)', async ({
	page,
}) => {
	const id = await mkPage(page, `Todo c5 ${stamp()}`, [
		list(LIST, todo(ID1, 'Buy milk')),
		p('After the list', PARA),
	]);
	const src = `${id}:${ID1}`;
	const added = (await api(page, 'POST', '/api/reminders', { source: 'page_todo', sourceId: src, at: AT }))
		.j as {
		reminder: { id: string };
	};
	await page.goto(`/pages/${id}`);
	await expect(chip(page)).toHaveText(CHIP);

	await openMenu(page, 0);
	await menu(page).getByRole('menuitem', { name: 'Delete' }).click();
	await expect(page.locator('.pm > *')).toHaveCount(1);
	await expect.poll(() => remRow(added.reminder.id)?.status).toBe('cancelled');
	expect(remRow(added.reminder.id)?.source_id).toBe(src); // row kept, not deleted
	await expect(page.locator('.pm li')).toHaveCount(0);
});

test('C8 a shared page offers no Remind me… or chip; the API is 404 for the non-owner', async ({
	page,
	browser,
}) => {
	const id = await mkPage(page, `Todo c8 ${stamp()}`, [list(LIST, todo(ID1, 'Buy milk'))]);
	const src = `${id}:${ID1}`;
	await api(page, 'POST', '/api/reminders', { source: 'page_todo', sourceId: src, at: AT });

	const viewer = await partner(browser, page);
	try {
		expect((await api(page, 'POST', `/api/shares/page/${id}`, { username: viewer.username, permission: 'edit' })).s).toBe(200); // prettier-ignore
		await viewer.p.goto(`/pages/${id}`);
		await expect(viewer.p.locator('.pm li input[type=checkbox]')).toBeVisible();
		await expect(viewer.p.locator('.todo-chip')).toHaveCount(0);
		await viewer.p.locator('.pm li p').click();
		await viewer.p.locator('.gutter .bh').first().click();
		const m = viewer.p.getByRole('menu', { name: 'Block actions' });
		await expect(m).toBeVisible();
		expect((await m.getByRole('menuitem').allInnerTexts()).map((t) => t.trim())).not.toContain('Remind me…');
		const refused = await api(viewer.p, 'POST', '/api/reminders', {
			source: 'page_todo',
			sourceId: src,
			at: AT,
		});
		expect(refused.s).toBe(404);
		const listed = await api(viewer.p, 'GET', `/api/reminders?source=page_todo&id=${src}`);
		expect(listed.s).toBe(404);
	} finally {
		await viewer.ctx.close();
	}
});

test('C11 offline adding shows the usual toast and queues nothing', async ({ page }) => {
	const id = await mkPage(page, `Todo offline ${stamp()}`, [list(LIST, todo(ID1, 'Buy milk'))]);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm li p').click();
	await page.waitForTimeout(100);
	await openMenu(page, 0);
	await menu(page).getByRole('menuitem', { name: 'Remind me' }).click();
	await expect(dialog(page)).toBeVisible();
	// a refresh cut off by the lost connection makes SvelteKit reload the page
	await page.waitForLoadState('networkidle');
	await page.context().setOffline(true);
	try {
		await addReminder(page);
		await expect(page.locator('.toast')).toContainText("You're offline");
		await expect(chip(page)).toHaveCount(0);
		expect(
			await page.evaluate(() => ({
				keep: localStorage.getItem('lt_keep_queue'),
				actions: localStorage.getItem('lt_action_queue'),
			})),
		).toEqual({ keep: null, actions: null });
	} finally {
		await page.context().setOffline(false);
	}
});

test('C11 the picker shows the server message inline and adds nothing', async ({ page }) => {
	const id = await mkPage(page, `Todo c11 ${stamp()}`, [list(LIST, todo(ID1, 'Buy milk'))]);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm li p').click();
	await page.waitForTimeout(100);
	await openMenu(page, 0);
	await menu(page).getByRole('menuitem', { name: 'Remind me' }).click();
	await page.route('**/api/reminders', (route) =>
		route.request().method() === 'POST'
			? route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"code":"past","message":"That reminder time has already passed."}}' }) // prettier-ignore
			: route.continue(),
	);
	try {
		await addReminder(page);
		await expect(dialog(page).getByRole('alert')).toHaveText('That reminder time has already passed.');
		await expect(chip(page)).toHaveCount(0);
	} finally {
		await page.unroute('**/api/reminders');
	}
});
