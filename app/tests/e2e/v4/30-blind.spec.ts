// Blind tests for card 30 (reminders on page to-dos) on desktop, from its Done-when lines only:
// C1 (menu row only on a to-do, the picker with the exact-time rule only), C2 (one page_todo row + GET API),
// C3 (chip text, first paint/reload, no-reload update, chip opens the picker), C4 (tick cancels all, strike,
// toast Undo restores the same rules), C5 (deleting the block cancels on save, keeps the others), C6 (trash
// cancels, archive keeps), C7 (native shape + notify_pages), C8 (no row and 404s on a shared page), C11
// (empty/loading/error/failed save/offline) and C12 (add/remove write no journal). No builder test was opened.
import Database from 'better-sqlite3';
import { join } from 'node:path';
import {
	expect,
	test,
	type Browser,
	type Locator,
	type Page,
	type Request,
	type Route,
} from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1';
const EDITOR = 'Page content';
const stamp = Date.now().toString(36);

type Block = { type: string; text?: string; attrs?: Record<string, unknown>; content?: Block[] };
interface PageJson {
	id: string;
	revision: number;
	doc: { type: 'doc'; content: Block[] };
}
interface Reminder {
	id: string;
	kind: string;
	offset: string | null;
	dueAt: string;
	status: string;
}
interface RemRow {
	id: string;
	owner_id: string;
	source_type: string;
	source_id: string;
	rule_kind: string;
	at_time: string | null;
	due_at: string | null;
	status: string;
}
interface Reply {
	status: number;
	json: unknown;
}

const text = (t: string): Block => ({ type: 'text', text: t });
const para = (t: string): Block => ({ type: 'paragraph', content: [text(t)] });
const bullet = (...items: Block[]): Block => ({ type: 'bulletList', content: items });
const item = (t: string): Block => ({ type: 'listItem', content: [para(t)] });
const taskItem = (id: string, t: string, checked = false): Block => ({
	type: 'taskItem',
	attrs: { id, checked },
	content: [para(t)],
});
const taskList = (...items: Block[]): Block => ({ type: 'taskList', content: items });

let nodeSeq = 0;
/** 8 lowercase base36 chars, the server's block-id shape */
const nid = () => `n${(++nodeSeq).toString(36).padStart(7, '0')}`;
/** a UTC Z instant `ms` from now, seconds precision (the reminders schema) */
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 19) + 'Z';

let page: Page;
let partner: Page | null = null;
let partnerUser = '';
const made: string[] = [];

async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}
async function getJson<T>(p: Page, method: string, path: string, body?: unknown): Promise<T> {
	const r = await api(p, method, path, body);
	expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
	return r.json as T;
}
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
		for (const pw of [PW, RESET_PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const getPage = async (id: string): Promise<PageJson> =>
	(await getJson<{ page: PageJson }>(page, 'GET', `/api/pages/${id}`)).page;

async function makePage(title: string, content: Block[] = []): Promise<string> {
	const r = await getJson<{ page: PageJson }>(page, 'POST', '/api/pages', { title });
	made.push(r.page.id);
	if (content.length)
		await getJson(page, 'PATCH', `/api/pages/${r.page.id}`, { revision: 1, doc: { type: 'doc', content } });
	return r.page.id;
}

const sid = (pageId: string, node: string) => `${pageId}:${node}`;
async function addReminder(pageId: string, node: string, at = isoIn(3_600_000), p: Page = page) {
	return (
		await getJson<{ reminder: Reminder }>(p, 'POST', '/api/reminders', {
			source: 'page_todo',
			sourceId: sid(pageId, node),
			at,
		})
	).reminder;
}
const listReminders = async (pageId: string, node: string, p: Page = page) =>
	(
		await getJson<{ reminders: Reminder[] }>(
			p,
			'GET',
			`/api/reminders?source=page_todo&id=${encodeURIComponent(sid(pageId, node))}`,
		)
	).reminders;

// ---- DB reads (the screen cannot show a cancelled row: the list hides those) -----------------------------
type Db = InstanceType<typeof Database>;
function readDb<T>(fn: (db: Db) => T): T {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
const reminderRows = (sourceId: string) =>
	readDb(
		(db) =>
			db
				.prepare(
					'SELECT id, owner_id, source_type, source_id, rule_kind, at_time, due_at, status FROM reminders WHERE source_id = ? ORDER BY due_at',
				)
				.all(sourceId) as RemRow[],
	);
const journalCount = () =>
	readDb((db) => (db.prepare('SELECT count(*) AS n FROM undo_actions').get() as { n: number }).n);
const pageOwner = (id: string) =>
	readDb(
		(db) => (db.prepare('SELECT owner_id FROM pages WHERE id = ?').get(id) as { owner_id: string }).owner_id,
	);

// ---- chips and pickers ----------------------------------------------------------------------------------
/** the chip label in the owner's zone: `(bell) Fri 09:00` */
function klDate(ms: number): string {
	const parts: Record<string, string> = {};
	for (const x of new Intl.DateTimeFormat('en-CA', {
		timeZone: 'Asia/Kuala_Lumpur',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(new Date(ms)))
		parts[x.type] = x.value;
	return `${parts.year}-${parts.month}-${parts.day}`;
}
const plusDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** a datetime-local value in the owner's zone, always at 09:00 so a 24:00 formatter cannot bite */
const nextNine = () => `${plusDay(klDate(Date.now()))}T09:00`;
const labelOf = (local: string) => {
	const ms = Date.parse(`${local}:00+08:00`); // Asia/Kuala_Lumpur has no DST
	const wd = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'Asia/Kuala_Lumpur' }).format(ms);
	const hm = new Intl.DateTimeFormat('en-GB', {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone: 'Asia/Kuala_Lumpur',
	}).format(ms);
	return { wd, hm, dueAt: new Date(ms).toISOString().slice(0, 19) + 'Z' };
};

const handles = () => page.locator('.bh');
const menu = () => page.getByRole('menu', { name: 'Block actions' });
const dialog = () => page.getByRole('dialog', { name: 'Reminders' });
const chip = () => page.locator('.todo-chip');
const toast = () => page.locator('.toast');

async function openPicker(i: number, todoText?: string): Promise<Locator> {
	if (todoText) await page.locator('.pm li p').filter({ hasText: todoText }).click();
	await handles().nth(i).hover();
	await handles().nth(i).click();
	await expect(menu()).toBeVisible();
	await menu()
		.getByRole('menuitem', { name: /Remind me/ })
		.click();
	await expect(dialog()).toBeVisible();
	return dialog();
}
async function fillExact(dlg: Locator, local: string) {
	await dlg.getByLabel('Exact reminder time').fill(local);
	await dlg.getByRole('button', { name: 'Add at time' }).click();
}
async function closePicker() {
	await page.getByRole('button', { name: 'Close reminders' }).click();
	await expect(dialog()).toHaveCount(0);
}

// ---- a second account for C8 ----------------------------------------------------------------------------
async function ensurePartner(browser: Browser): Promise<Page> {
	if (partner) return partner;
	partnerUser = `b30${stamp.slice(-8)}`;
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="0"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	await expect(page.locator('.code code').first()).toBeVisible();
	const code = (await page.locator('.code code').first().innerText()).trim();
	expect(code).toMatch(/^INV-/);
	partner = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await partner.goto('/signup');
	await partner.fill('#code', code);
	await partner.fill('#nu', partnerUser);
	await partner.fill('#dn', 'Blind 30 partner');
	await partner.fill('#np', 'blind30 good pass');
	await partner.fill('#cp', 'blind30 good pass');
	await partner.getByRole('button', { name: 'Create account' }).click();
	await partner.waitForURL((u) => u.pathname === '/');
	const skip = partner.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return partner;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await partner?.context().close();
	await page.context().close();
});

test('C1 desktop: a to-do block menu holds Remind me..., every other block type does not, and the picker offers the exact-time rule only', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c1 ${stamp}`, [
		taskList(taskItem(n, 'Buy milk')),
		para('A plain paragraph'),
		bullet(item('a bullet')),
		para('end'),
	]);
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(4);

	// the to-do block: the row sits in the block menu
	await page.locator('.pm li p').first().click();
	await handles().nth(0).hover();
	await handles().nth(0).click();
	await expect(menu()).toBeVisible();
	await expect(menu().getByRole('menuitem', { name: /Remind me/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu()).toHaveCount(0);

	// a paragraph and a bullet list: no row (a checked-only to-do has no row either)
	for (const i of [1, 2]) {
		await handles().nth(i).click();
		await expect(menu()).toBeVisible();
		await expect(menu().getByRole('menuitem', { name: /Remind me/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
	}
	const checkedId = await makePage(`Blind30 c1 checked ${stamp}`, [
		taskList(taskItem(nid(), 'All done', true)),
	]);
	await page.goto(`/pages/${checkedId}`);
	await expect(handles()).toHaveCount(1);
	await handles().nth(0).click();
	await expect(menu()).toBeVisible();
	await expect(menu().getByRole('menuitem', { name: /Remind me/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// the existing Reminders picker opens for the to-do, exact time only
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(4);
	const dlg = await openPicker(0, 'Buy milk');
	await expect(dlg.getByLabel('Exact reminder time')).toBeVisible();
	await expect(dlg.getByRole('button', { name: 'Add at time' })).toBeDisabled();
	await expect(dlg.locator('select')).toHaveCount(0); // no relative rule: a to-do has no date
	await expect(dlg.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
	await closePicker();
});

test('C2 desktop: adding a reminder from the picker writes exactly one page_todo row owned by me with source_id pageId:nodeId, and the reminders API returns it', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c2 ${stamp}`, [taskList(taskItem(n, 'Renew passport')), para('end')]);
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(2);
	const local = nextNine();
	const dlg = await openPicker(0, 'Renew passport');
	await fillExact(dlg, local);
	await expect(chip()).toHaveCount(1);

	const list = await listReminders(id, n);
	expect(list).toHaveLength(1);
	expect(list[0]?.dueAt).toBe(labelOf(local).dueAt);

	const rows = reminderRows(sid(id, n));
	expect(rows).toHaveLength(1);
	expect(rows[0]?.source_type).toBe('page_todo');
	expect(rows[0]?.source_id).toBe(sid(id, n));
	expect(rows[0]?.owner_id).toBe(pageOwner(id));
	expect(rows[0]?.rule_kind).toBe('absolute');
	expect(rows[0]?.status).toBe('scheduled');
	await closePicker();
});

test('C3 desktop: the chip reads (bell) + weekday + time, is there on first paint after a reload without a reminders fetch, updates on add/remove without a full reload, and opens the same picker', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c3 ${stamp}`, [taskList(taskItem(n, 'Call the bank')), para('end')]);
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(2);
	const local = nextNine();
	const expected = labelOf(local);
	const dlg = await openPicker(0, 'Call the bank');
	await fillExact(dlg, local);
	await expect(chip()).toHaveCount(1);
	expect(await chip().innerText()).toContain(`${expected.wd} ${expected.hm}`);
	expect(await chip().evaluate((el) => el.textContent?.codePointAt(0))).toBe(0x1f514);
	expect(page.url()).toContain(`/pages/${id}`); // added without leaving the page
	await closePicker();

	// the load paints the chip: a reload fetches no reminder list and the chip is still there
	const seen: string[] = [];
	const onReq = (r: Request) => {
		if (r.url().includes('/api/reminders?source=page_todo')) seen.push(r.url());
	};
	page.on('request', onReq);
	await page.reload();
	await expect(chip()).toHaveCount(1);
	await expect(chip()).toContainText(`${expected.wd} ${expected.hm}`);
	expect(seen, 'the chip comes from the page load, not a reminders fetch').toEqual([]);
	page.off('request', onReq);

	// clicking the chip opens the picker with the reminder listed
	await chip().click();
	await expect(dialog()).toBeVisible();
	await expect(dialog().getByRole('button', { name: /^Remove reminder/ })).toHaveCount(1);

	// removing it updates the chip with no reload
	await dialog()
		.getByRole('button', { name: /^Remove reminder/ })
		.click();
	await expect(chip()).toHaveCount(0);
	expect(await listReminders(id, n)).toEqual([]);
	expect(page.url()).toContain(`/pages/${id}`);
	await closePicker();
});

test('C4 desktop: ticking the to-do cancels every open reminder, strikes the chip and shows Reminder cancelled + Undo, and Undo restores the same rules so it can fire again', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c4 ${stamp}`, [taskList(taskItem(n, 'Water the plants')), para('end')]);
	const at = isoIn(3_600_000);
	await addReminder(id, n, at);
	await page.goto(`/pages/${id}`);
	await expect(chip()).toHaveCount(1);
	await addReminder(id, n, isoIn(7_200_000)); // a second open rule on the same to-do: both must cancel
	await expect(chip()).toHaveCount(1);

	await page.locator('.pm ul[data-type="taskList"] input[type="checkbox"]').first().click();
	await expect(toast()).toContainText('Reminder cancelled');
	await expect(chip()).toHaveClass(/done/);
	expect(await chip().evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain('line-through');
	await expect.poll(() => reminderRows(sid(id, n)).map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
	const after = reminderRows(sid(id, n));

	await toast().getByRole('button', { name: 'Undo' }).click();
	await expect(chip()).not.toHaveClass(/done/);
	await expect.poll(() => reminderRows(sid(id, n)).map((r) => r.status)).toEqual(['scheduled', 'scheduled']);
	const restored = reminderRows(sid(id, n));
	expect(restored.map((r) => r.due_at)).toEqual(after.map((r) => r.due_at));
	expect(restored.map((r) => r.at_time)).toEqual(after.map((r) => r.at_time));
	expect(restored.every((r) => Date.parse(r.due_at ?? '') > Date.now())).toBe(true);
});

test('C5 desktop: deleting the to-do block cancels its reminder on the next save and keeps an untouched one; the editor undo brings the block and its reminder back', async () => {
	const a = nid();
	const b = nid();
	const id = await makePage(`Blind30 c5 ${stamp}`, [
		taskList(taskItem(a, 'Delete me')),
		taskList(taskItem(b, 'Keep me')),
		para('end'),
	]);
	await addReminder(id, a);
	await addReminder(id, b);
	await page.goto(`/pages/${id}`);
	await expect(chip()).toHaveCount(2);
	await expect(handles()).toHaveCount(3);

	await handles().nth(0).click();
	await expect(menu()).toBeVisible();
	await menu().getByRole('menuitem', { name: 'Delete' }).click();
	await expect.poll(() => reminderRows(sid(id, a))[0]?.status).toBe('cancelled');
	expect(reminderRows(sid(id, b))[0]?.status).toBe('scheduled');
	expect(reminderRows(sid(id, a))).toHaveLength(1); // cancelled, not deleted

	// the editor's own Ctrl+Z restores the block; the save after it switches the reminder on again
	await page.locator('.pagev .bar .crumbs .here').click();
	await page.keyboard.press('Control+z');
	await expect(page.locator('.pm')).toContainText('Delete me');
	await expect.poll(async () => JSON.stringify((await getPage(id)).doc).includes('Delete me')).toBe(true);
	await expect.poll(() => reminderRows(sid(id, a))[0]?.status).toBe('scheduled');
	expect(reminderRows(sid(id, b))[0]?.status).toBe('scheduled');
});

test('C6 desktop: trashing the page cancels its to-do reminders, archiving it keeps them scheduled', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c6 trash ${stamp}`, [
		taskList(taskItem(n, 'Goes to trash')),
		para('end'),
	]);
	await addReminder(id, n);
	await page.goto(`/pages/${id}`);
	await expect(chip()).toHaveCount(1);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: /^Move to Trash/ }).click();
	await expect(page).toHaveURL(/\/pages$/);
	await expect.poll(() => reminderRows(sid(id, n))[0]?.status).toBe('cancelled');

	const an = nid();
	const arch = await makePage(`Blind30 c6 archive ${stamp}`, [
		taskList(taskItem(an, 'Stays armed')),
		para('end'),
	]);
	await addReminder(arch, an);
	await getJson(page, 'POST', `/api/pages/${arch}/archive`);
	await expect.poll(() => reminderRows(sid(arch, an))[0]?.status).toBe('scheduled');
	const live = await listReminders(arch, an);
	expect(live).toHaveLength(1);
	expect(live[0]?.status).toBe('scheduled');
});

test('C7 desktop: sourceInfo/native carry the to-do as a pages reminder (title, route, sourceType/sourceId), and notify_pages gates it', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c7 ${stamp}`, [taskList(taskItem(n, 'Native alarm')), para('end')]);
	const at = isoIn(3_600_000);
	const reminder = await addReminder(id, n, at);
	expect(sid(id, n).length).toBeLessThanOrEqual(40); // the API's max(40)

	type Native = {
		reminders: {
			id: string;
			title: string;
			route: string;
			dueAt: string;
			sourceType: string;
			sourceId: string;
		}[];
	};
	const on = await getJson<Native>(page, 'GET', '/api/native');
	expect(on.reminders.find((r) => r.sourceId === sid(id, n))).toMatchObject({
		id: reminder.id,
		title: 'Native alarm',
		route: `/pages/${id}`,
		dueAt: at,
		sourceType: 'page_todo',
		sourceId: sid(id, n),
	});

	await getJson(page, 'PATCH', '/api/me/prefs', { notifyPages: false });
	const off = await getJson<Native>(page, 'GET', '/api/native');
	expect(off.reminders.find((r) => r.sourceId === sid(id, n))).toBeUndefined();
	await getJson(page, 'PATCH', '/api/me/prefs', { notifyPages: true });
	const back = await getJson<Native>(page, 'GET', '/api/native');
	expect(back.reminders.find((r) => r.sourceId === sid(id, n))).toBeDefined();
});

test('C8 desktop: a page shared with me offers no Remind me row and no chip (view and edit), and the reminders API answers 404 for my page and my reminder id', async ({
	browser,
}: {
	browser: Browser;
}) => {
	const viewer = await ensurePartner(browser);
	const n = nid();
	const id = await makePage(`Blind30 c8 ${stamp}`, [taskList(taskItem(n, 'Owner only')), para('end')]);
	const reminder = await addReminder(id, n);

	// view share: no editor gutter at all, no chip, API 404
	await getJson(page, 'POST', `/api/shares/page/${id}`, { username: partnerUser, permission: 'view' });
	await viewer.goto(`/pages/${id}`);
	await expect(viewer.getByText(/Shared with you/)).toBeVisible();
	await expect(viewer.getByLabel(EDITOR)).toContainText('Owner only');
	await expect(viewer.locator('.todo-chip')).toHaveCount(0);
	await expect(viewer.locator('.bh')).toHaveCount(0);
	await expect(viewer.getByRole('menuitem', { name: /Remind me/ })).toHaveCount(0);
	expect(
		(await api(viewer, 'GET', `/api/reminders?source=page_todo&id=${encodeURIComponent(sid(id, n))}`)).status,
	).toBe(404);
	expect((await api(viewer, 'DELETE', `/api/reminders/${reminder.id}`)).status).toBe(404);
	expect(reminderRows(sid(id, n))[0]?.status).toBe('scheduled');

	// edit share: the gutter is back, but the reminder row still is not
	await getJson(page, 'POST', `/api/shares/page/${id}`, { username: partnerUser, permission: 'edit' });
	await viewer.reload();
	await expect(viewer.getByText(/Shared with you/)).toContainText('you can edit');
	await expect(viewer.locator('.bh')).toHaveCount(2);
	await expect(viewer.locator('.todo-chip')).toHaveCount(0);
	await viewer.locator('.bh').nth(0).click();
	await expect(viewer.getByRole('menu', { name: 'Block actions' })).toBeVisible();
	await expect(
		viewer.getByRole('menu', { name: 'Block actions' }).getByRole('menuitem', { name: /Remind me/ }),
	).toHaveCount(0);
	expect(
		(await api(viewer, 'GET', `/api/reminders?source=page_todo&id=${encodeURIComponent(sid(id, n))}`)).status,
	).toBe(404);
});

test('C11 desktop: loading shows None yet. with no spinner, an empty to-do has no chip, the picker shows the server error inline, a failed save keeps the chip, and offline adding fails with the usual toast and queues nothing', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c11 ${stamp}`, [taskList(taskItem(n, 'States')), para('end')]);
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(2);
	expect(await chip().count()).toBe(0); // empty: no reminder, no chip
	const dlg = await openPicker(0, 'States');
	await expect(dlg.getByText('None yet.')).toBeVisible();
	await expect(dlg.locator('[role="progressbar"]')).toHaveCount(0);
	await expect(dlg.getByRole('button', { name: 'Add at time' })).toBeDisabled();

	// error: a past instant is refused with the server message inline
	await dlg.getByLabel('Exact reminder time').fill('2020-01-01T09:00');
	await dlg.getByRole('button', { name: 'Add at time' }).click();
	await expect(dlg.locator('.alert')).toContainText('already passed');
	await expect(chip()).toHaveCount(0);
	await closePicker();

	// failed page save: the tick does not settle the chip
	await addReminder(id, n, isoIn(3_600_000));
	await page.reload();
	await expect(chip()).toHaveCount(1);
	const saveRoute = (route: Route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'boom', message: 'Blind30 save failed' } }),
				})
			: route.continue();
	await page.route('**/api/pages/*', saveRoute);
	try {
		await page.locator('.pm ul[data-type="taskList"] input[type="checkbox"]').first().click();
		await expect(page.getByRole('button', { name: /Save failed/ })).toBeVisible();
		await expect(chip()).toHaveCount(1);
		await expect(chip()).not.toHaveClass(/done/);
		expect(reminderRows(sid(id, n))[0]?.status).toBe('scheduled');
	} finally {
		await page.unroute('**/api/pages/*');
	}
	await page.getByRole('button', { name: /Save failed/ }).click();
	await expect(page.locator('.pagev .bar .state')).toContainText('Saved');

	// offline: adding a reminder shows the usual toast and nothing is queued
	const off = await makePage(`Blind30 c11 offline ${stamp}`, [
		taskList(taskItem(nid(), 'Offline')),
		para('end'),
	]);
	await page.goto(`/pages/${off}`);
	await expect(handles()).toHaveCount(2);
	await page.context().setOffline(true);
	try {
		const od = await openPicker(0, 'Offline');
		await fillExact(od, nextNine());
		await expect(toast()).toContainText("You're offline");
		await expect(chip()).toHaveCount(0);
		await expect(od.locator('.alert')).toHaveCount(0); // the offline path is the toast, not the inline alert
		expect(
			await page.evaluate(() => ({
				keep: localStorage.getItem('lt_keep_queue'),
				actions: localStorage.getItem('lt_action_queue'),
			})),
		).toEqual({ keep: null, actions: null });
		await closePicker();
	} finally {
		await page.context().setOffline(false);
	}
});

test('C12 desktop: adding and removing a reminder write one undo-journal row each', async () => {
	const n = nid();
	const id = await makePage(`Blind30 c12 ${stamp}`, [taskList(taskItem(n, 'No journal')), para('end')]);
	await page.goto(`/pages/${id}`);
	await expect(handles()).toHaveCount(2);
	const before = journalCount();

	const dlg = await openPicker(0, 'No journal');
	await fillExact(dlg, nextNine());
	await expect(chip()).toHaveCount(1);
	await closePicker();
	expect(journalCount(), 'adding a reminder is one entry').toBe(before + 1);

	await chip().click();
	await expect(dialog()).toBeVisible();
	await dialog()
		.getByRole('button', { name: /^Remove reminder/ })
		.click();
	await expect(chip()).toHaveCount(0);
	await closePicker();
	expect(journalCount(), 'removing a reminder is one entry').toBe(before + 2);
});
