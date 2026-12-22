// Blind tests for card 23 (database board view) on desktop, from its Done-when lines only. No builder test was
// opened. Covers C1 (tabs + picker + type round trip + reload), C2 (view settings save), C3 (columns, 260 px,
// no visible scrollbar), C4 (card menu Open / Move to / Delete), C5 (+ New), C6 (Move to, toast, counts),
// C7 (drag), C8 (both Undo paths, no Ctrl+Z), C9 (filter + sort), C10 (Showing N of M, 500-row ask),
// C12 (loading / empty / no select / error / offline / view-only) and C13 (light + dark token colours).
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind23 ';

let page: Page;
let partner: Page;
let partnerUser = '';
const made = new Set<string>();

interface Reply<T> {
	status: number;
	json: T;
}
async function api<T = unknown>(p: Page, method: string, path: string, body?: unknown): Promise<Reply<T>> {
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
	) as Promise<Reply<T>>;
}

async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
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

interface Opt {
	id: string;
	label: string;
	color: string;
}
interface Prop {
	id: string;
	name: string;
	type: string;
	config: { options?: Opt[] };
}
interface ViewDto {
	id: string;
	name: string;
	type: string;
	config: { groupBy?: string; cardProps?: string[] };
}
interface RowDto {
	id: string;
	pageId: string | null;
	values: Record<string, unknown>;
}
interface DbDto {
	id: string;
	title: string;
	pageId: string;
	props: Prop[];
	views: ViewDto[];
	viewId: string;
	rows: RowDto[];
	total: number;
}

const OPS: Opt[] = [
	{ id: 'opt_backlog', label: 'Backlog', color: 'work' },
	{ id: 'opt_doing', label: 'Doing', color: 'hobby' },
	{ id: 'opt_done', label: 'Done', color: 'exam' },
];

/** database on its own page: Name + Status(select) + Owner(text) + a Board view (and the default Table view) */
async function makeBoard(
	title: string,
	o: { options?: Opt[]; extraSelect?: boolean; board?: boolean } = {},
): Promise<{
	dbId: string;
	pageId: string;
	status: Prop;
	owner: Prop;
	priority?: Prop;
	note?: Prop;
	score?: Prop;
	board?: ViewDto;
}> {
	const created = await api<{ database: { id: string; pageId: string } }>(page, 'POST', '/api/databases', {
		title,
	});
	expect(created.status, JSON.stringify(created.json)).toBe(201);
	const { id: dbId, pageId } = created.json.database;
	made.add(pageId);
	const prop = async (name: string, type: string, config: unknown = {}) => {
		const r = await api<{ prop: Prop }>(page, 'POST', `/api/databases/${dbId}/properties`, {
			name,
			type,
			config,
		});
		expect(r.status, JSON.stringify(r.json)).toBe(201);
		return r.json.prop;
	};
	const status = await prop('Status', 'select', { options: o.options ?? OPS });
	const owner = await prop('Owner', 'text');
	const priority = o.extraSelect ? await prop('Priority', 'select', { options: [{ id: 'opt_hi', label: 'High', color: 'work' } as Opt] }) : undefined; // prettier-ignore
	const note = o.extraSelect ? await prop('Notes', 'text') : undefined;
	const score = o.extraSelect ? await prop('Score', 'number') : undefined;
	const board = o.board === false ? undefined : await api<{ view: ViewDto }>(page, 'POST', `/api/databases/${dbId}/views`, { name: 'Board', type: 'board' }); // prettier-ignore
	if (board) expect(board.status, JSON.stringify(board.json)).toBe(201);
	return { dbId, pageId, status, owner, priority, note, score, board: board?.json.view };
}

async function addRecord(dbId: string, values: Record<string, unknown>): Promise<RowDto> {
	const r = await api<{ row: RowDto }>(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	return r.json.row;
}

async function openBoard(p: Page, pageId: string): Promise<void> {
	await p.goto(`/pages/${pageId}`);
	const db = p.locator('section.dbv').first();
	await expect(db).toBeVisible();
	const tab = db.getByRole('tab', { name: /Board/ });
	await expect(tab).toBeVisible();
	if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
	await expect(db.locator('.board')).toBeVisible();
}

const section = () => page.locator('section.dbv').first();
const boardEl = () => section().locator('.board');
const col = (label: string) => boardEl().locator(`.col[data-column="${label}"]`);
const colNames = () =>
	boardEl()
		.locator('.col')
		.evaluateAll((els) => els.map((e) => e.getAttribute('data-column') ?? ''));
const countOf = async (label: string) => Number((await col(label).locator('.ch .n').innerText()).trim());
const card = (label: string, title: string) => col(label).locator('article.card').filter({ hasText: title });
const cardTitles = async (label: string) =>
	(await col(label).locator('article.card .ct').allInnerTexts()).map((t) => t.trim());
async function cardMenu(title: string, label = 'No value') {
	await card(label, title)
		.getByRole('button', { name: `Card actions for ${title}` })
		.click();
	const m = page.getByRole('menu', { name: `Card ${title}` });
	await expect(m).toBeVisible();
	return m;
}
async function moveViaMenu(title: string, from: string, to: string) {
	const m = await cardMenu(title, from);
	await m.getByRole('menuitem', { name: 'Move to ▸' }).click();
	const target = m.getByRole('menuitem', { name: `Move to ${to}`, exact: true });
	await expect(target).toBeVisible();
	const patched = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-records/'),
	);
	await target.click();
	expect((await patched).status()).toBe(200);
}
const token = (name: string) =>
	page.evaluate((n) => {
		const probe = document.createElement('span');
		probe.style.background = `var(--${n})`;
		document.body.append(probe);
		const c = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return c;
	}, name);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);

	// a second account for the view-only state. Invite only: the open route is capped per IP.
	partnerUser = `b23${Date.now().toString(36).slice(-8)}`;
	partner = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		const codeEl = page.locator('[role="status"] code').first();
		await expect(codeEl).toBeVisible();
		const code = (await codeEl.innerText()).trim();
		expect(code).toMatch(/^INV-/);
		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind23 partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		const skip = partner.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
	} finally {
		await inviteOnly().catch(() => {}); // leave the shared e2e DB invite-only
	}
});

test.afterAll(async () => {
	await page.context().close();
	await partner.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: the tab row lists every view, + offers Table · Board + a name, the type decides the layout and survives a reload', async () => {
	const { dbId, pageId } = await makeBoard(PREFIX + 'C1', { board: false });
	await page.goto(`/pages/${pageId}`);
	const db = page.locator('section.dbv').first();
	await expect(db).toBeVisible();
	await expect(db.getByRole('tab')).toHaveCount(1); // only the default Table so far
	await expect(db.getByRole('tab', { name: /Table/ })).toBeVisible();

	// + opens the picker: Table · Board · Calendar · Gallery plus a name field (card 25 adds Gallery)
	await db.getByRole('button', { name: '+ Add view' }).click();
	const panel = page.getByRole('group', { name: 'New view' });
	await expect(panel).toBeVisible();
	expect(await panel.locator('.types button').allInnerTexts()).toEqual([
		'Table',
		'Board',
		'Calendar',
		'Gallery',
	]);
	await expect(panel.getByLabel('View name')).toBeVisible();
	await panel.locator('.types button').filter({ hasText: 'Board' }).click();
	await panel.getByLabel('View name').fill('Blind23 Board');
	const posted = page.waitForResponse(
		(r) =>
			r.request().method() === 'POST' && /\/api\/databases\/[^/]+\/views$/.test(new URL(r.url()).pathname),
	);
	await panel.getByRole('button', { name: 'Add view' }).click();
	const res = await posted;
	expect(res.status()).toBe(201);
	const created = (await res.json()) as { view: ViewDto };
	expect(created.view.type).toBe('board');
	expect(created.view.name).toBe('Blind23 Board');
	await expect(db.locator('.board')).toBeVisible();

	// a second named Table view: every view shows with its name
	await db.getByRole('button', { name: '+ Add view' }).click();
	await panel.getByLabel('View name').fill('Grid');
	await panel.getByRole('button', { name: 'Add view' }).click();
	await expect(db.locator('table')).toBeVisible();
	const labels = (await db.getByRole('tab').allInnerTexts()).map((t) => t.replace(/^\S+\s/, '').trim());
	expect(labels).toEqual(['Table', 'Blind23 Board', 'Grid']);

	// the view's type decides the layout
	await db.getByRole('tab', { name: /Table/ }).click();
	await expect(db.locator('table')).toBeVisible();
	await expect(db.locator('.board')).toHaveCount(0);
	await db.getByRole('tab', { name: /Blind23 Board/ }).click();
	await expect(db.locator('.board')).toBeVisible();
	await expect(db.locator('table')).toHaveCount(0);

	// reload: the Board view is still a tab and still renders as a board
	await page.reload();
	const db2 = page.locator('section.dbv').first();
	await expect(db2).toBeVisible();
	await db2.getByRole('tab', { name: /Blind23 Board/ }).click();
	await expect(db2.locator('.board')).toBeVisible();

	// stored in database_views.view_type (the API reads the column back)
	const got = await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`);
	expect(got.json.database.views.map((v) => [v.name, v.type])).toEqual([
		['Table', 'table'],
		['Blind23 Board', 'board'],
		['Grid', 'table'],
	]);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: ⚙ shows Group by (select only) and two Card shows pickers, saved and kept across a reload', async () => {
	const { dbId, pageId, status, priority, note, score } = await makeBoard(PREFIX + 'C2', {
		extraSelect: true,
	});
	await openBoard(page, pageId);
	await section().getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings).toBeVisible();

	// Group by lists select properties only
	const groupOptions = (await settings.getByLabel('Group by').locator('option').allInnerTexts()).map((t) => t.trim()); // prettier-ignore
	expect(groupOptions).toEqual(['Status', 'Priority']);

	const groupSaved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Group by').selectOption({ label: 'Priority' });
	const groupRes = await groupSaved;
	expect(groupRes.status()).toBe(200);
	expect((groupRes.request().postDataJSON() as { config: { groupBy: string } }).config.groupBy).toBe(priority!.id); // prettier-ignore

	const card1Saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Card shows 1').selectOption({ label: 'Notes' });
	expect((await card1Saved).status()).toBe(200);
	const card2Saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Card shows 2').selectOption({ label: 'Score' });
	const card2Res = await card2Saved;
	expect((card2Res.request().postDataJSON() as { config: { cardProps: string[] } }).config.cardProps).toEqual([note!.id, score!.id]); // prettier-ignore

	// saved through PATCH and read back in the view config
	const got = await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`);
	const view = got.json.database.views.find((v) => v.type === 'board')!;
	expect(view.config.groupBy).toBe(priority!.id);
	expect(view.config.cardProps).toEqual([note!.id, score!.id]);

	// reload: the picks are still there
	await openBoard(page, pageId);
	await section().getByRole('button', { name: 'View settings' }).click();
	await expect(settings.getByLabel('Group by')).toHaveValue(priority!.id);
	await expect(settings.getByLabel('Card shows 1')).toHaveValue(note!.id);
	await expect(settings.getByLabel('Card shows 2')).toHaveValue(score!.id);
	// columns follow the newly picked select
	expect(await colNames()).toEqual(['High', 'No value']);
	expect(status.id).not.toBe(priority!.id);
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: one column per option in option order, then No value, colour dot + name + count, 260 px, no visible scrollbar', async () => {
	const options: Opt[] = [
		{ id: 'opt_backlog', label: 'Backlog', color: 'work' },
		{ id: 'opt_doing', label: 'Doing', color: 'hobby' },
		{ id: 'opt_review', label: 'Review', color: 'exam' },
		{ id: 'opt_done', label: 'Done', color: 'event' },
		{ id: 'opt_blocked', label: 'Blocked', color: 'dating' },
	];
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C3', { options });
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(dbId, { [nameId]: 'Blind23 C3 A', [status.id]: 'opt_backlog' });
	await addRecord(dbId, { [nameId]: 'Blind23 C3 B', [status.id]: 'opt_backlog' });
	await addRecord(dbId, { [nameId]: 'Blind23 C3 C', [status.id]: 'opt_doing' });
	await addRecord(dbId, { [nameId]: 'Blind23 C3 D', [status.id]: 'opt_done' });
	await addRecord(dbId, { [nameId]: 'Blind23 C3 E' });
	await openBoard(page, pageId);

	expect(await colNames()).toEqual(['Backlog', 'Doing', 'Review', 'Done', 'Blocked', 'No value']);
	const counts = await Promise.all(
		['Backlog', 'Doing', 'Review', 'Done', 'Blocked', 'No value'].map(countOf),
	);
	expect(counts).toEqual([2, 1, 0, 1, 0, 1]);
	for (const label of ['Backlog', 'Doing', 'Review', 'Done', 'Blocked', 'No value']) {
		await expect(col(label).locator('.ch .nm')).toHaveText(label);
		expect(await countOf(label)).toBe(await col(label).locator('article.card').count());
	}
	// option colour dot from a token
	expect(
		await col('Backlog')
			.locator('.ch .dot')
			.evaluate((n) => getComputedStyle(n).backgroundColor),
	).toBe(await token('work-bg'));
	expect(
		await col('Doing')
			.locator('.ch .dot')
			.evaluate((n) => getComputedStyle(n).backgroundColor),
	).toBe(await token('hobby-bg'));
	// columns are 260 px wide and the row scrolls horizontally without a visible scrollbar
	for (const label of ['Backlog', 'No value']) {
		expect(Math.round((await col(label).boundingBox())!.width)).toBe(260);
	}
	const cols = await boardEl()
		.locator('.cols')
		.evaluate((el) => {
			const box = el as HTMLElement;
			return {
				scrollWidth: box.scrollWidth,
				clientWidth: box.clientWidth,
				offsetHeight: box.offsetHeight,
				clientHeight: box.clientHeight,
				scrollbarWidth: getComputedStyle(box).scrollbarWidth,
			};
		});
	expect(cols.scrollWidth).toBeGreaterThan(cols.clientWidth);
	expect(cols.scrollbarWidth).toBe('none');
	expect(cols.offsetHeight - cols.clientHeight).toBe(0); // no visible scrollbar takes layout space
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: card = title + two chips; ⋯ holds Open · Move to ▸ · Delete; Open and Delete use the table paths', async () => {
	const { dbId, pageId, status, owner } = await makeBoard(PREFIX + 'C4');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(dbId, {
		[nameId]: 'Blind23 C4 A',
		[status.id]: 'opt_doing',
		[owner.id]: 'Ana',
	});
	await addRecord(dbId, { [nameId]: 'Blind23 C4 B', [status.id]: 'opt_backlog' });
	await openBoard(page, pageId);

	const a = card('Doing', 'Blind23 C4 A');
	await expect(a).toBeVisible();
	await expect(a.locator('.ct')).toHaveText('Blind23 C4 A');
	expect(await a.locator('.chip').allInnerTexts()).toEqual(['Doing', 'Ana']);

	const m = await cardMenu('Blind23 C4 A', 'Doing');
	expect(await m.getByRole('menuitem').allInnerTexts()).toEqual(['Open', 'Move to ▸', 'Delete']);
	await m.getByRole('menuitem', { name: 'Move to ▸' }).click();
	for (const label of [...OPS.map((o) => o.label), 'No value']) {
		await expect(m.getByRole('menuitem', { name: `Move to ${label}`, exact: true })).toBeVisible();
	}
	await page.keyboard.press('Escape');
	await expect(m).toHaveCount(0);

	// Open uses the existing record-to-page path
	await (await cardMenu('Blind23 C4 A', 'Doing')).getByRole('menuitem', { name: 'Open' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_[0-9a-z]+$/);
	await expect(page.getByLabel('Page title')).toHaveValue('Blind23 C4 A');
	// the card body opens the record page too (D-V4-35)
	await openBoard(page, pageId);
	await card('Backlog', 'Blind23 C4 B').locator('.ct').click();
	await expect(page).toHaveURL(/\/pages\/pg_[0-9a-z]+$/);
	await expect(page.getByLabel('Page title')).toHaveValue('Blind23 C4 B');

	// Delete keeps the table confirm + Trash behaviour
	await openBoard(page, pageId);
	await (await cardMenu('Blind23 C4 A', 'Doing')).getByRole('menuitem', { name: 'Delete' }).click();
	const dlg = page.getByRole('alertdialog');
	await expect(dlg).toContainText('Delete "Blind23 C4 A"?');
	await expect(dlg).toContainText('Trash');
	const deleted = page.waitForResponse(
		(r) =>
			r.request().method() === 'DELETE' && new URL(r.url()).pathname.startsWith('/api/database-records/'),
	);
	await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
	expect((await deleted).status()).toBe(200);
	await expect(card('Doing', 'Blind23 C4 A')).toHaveCount(0);
	const got = await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`);
	expect(got.json.database.total).toBe(1);
	await page.goto('/pages/trash');
	await expect(page.locator('.row', { hasText: 'Blind23 C4 A' })).toBeVisible();
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: + New at a column bottom creates the record with that option and the card appears without a reload', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C5');
	await openBoard(page, pageId);
	await expect(col('Doing').locator('article.card')).toHaveCount(0);

	const posted = page.waitForResponse(
		(r) =>
			r.request().method() === 'POST' && /\/api\/databases\/[^/]+\/records$/.test(new URL(r.url()).pathname),
	);
	await col('Doing').getByRole('button', { name: '+ New' }).click();
	const res = await posted;
	expect(res.status()).toBe(201);
	expect((res.request().postDataJSON() as { values: Record<string, unknown> }).values[status.id]).toBe(
		'opt_doing',
	);
	await expect(col('Doing').locator('article.card')).toHaveCount(1);
	await expect(card('Doing', 'Untitled')).toBeVisible();
	expect(await countOf('Doing')).toBe(1);
	await expect(page.locator('.toast')).toContainText('Item added');

	// the last column creates a record with no value for the grouped property
	const last = page.waitForResponse(
		(r) =>
			r.request().method() === 'POST' && /\/api\/databases\/[^/]+\/records$/.test(new URL(r.url()).pathname),
	);
	await col('No value').getByRole('button', { name: '+ New' }).click();
	const lastRes = await last;
	expect(lastRes.status()).toBe(201);
	expect((lastRes.request().postDataJSON() as { values: Record<string, unknown> }).values[status.id]).toBeUndefined(); // prettier-ignore
	await expect(col('No value').locator('article.card')).toHaveCount(1);
	// no reload: the board is still the selected view and the URL did not change
	await expect(page).toHaveURL(new RegExp(`/pages/${pageId}$`));
	await expect(section().getByRole('tab', { name: /Board/ })).toHaveAttribute('aria-selected', 'true');
	const got = await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`);
	expect(got.json.database.total).toBe(2);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: Card ⋯ → Move to ▸ <column> writes the value, moves the card, changes both counts and toasts', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C6');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	const a = await addRecord(dbId, { [nameId]: 'Blind23 C6 A', [status.id]: 'opt_backlog' });
	await addRecord(dbId, { [nameId]: 'Blind23 C6 B', [status.id]: 'opt_doing' });
	await openBoard(page, pageId);
	expect([await countOf('Backlog'), await countOf('Doing'), await countOf('Done')]).toEqual([1, 1, 0]);

	// the keyboard path: focus + Enter on ⋯, Move to ▸ and the column row
	const more = card('Backlog', 'Blind23 C6 A').getByRole('button', { name: 'Card actions for Blind23 C6 A' }); // prettier-ignore
	await more.focus();
	await page.keyboard.press('Enter');
	const m = page.getByRole('menu', { name: 'Card Blind23 C6 A' });
	await expect(m).toBeVisible();
	await m.getByRole('menuitem', { name: 'Move to ▸' }).focus();
	await page.keyboard.press('Enter');
	const target = m.getByRole('menuitem', { name: 'Move to Done', exact: true });
	await expect(target).toBeVisible();
	await target.focus();
	const patched = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/database-records/${a.id}`,
	);
	await page.keyboard.press('Enter');
	const res = await patched;
	expect(res.status()).toBe(200);
	expect((res.request().postDataJSON() as { values: Record<string, unknown> }).values[status.id]).toBe('opt_done'); // prettier-ignore

	await expect(card('Done', 'Blind23 C6 A')).toBeVisible();
	await expect(card('Backlog', 'Blind23 C6 A')).toHaveCount(0);
	expect([await countOf('Backlog'), await countOf('Doing'), await countOf('Done')]).toEqual([0, 1, 1]);
	await expect(page.locator('.toast')).toContainText('Moved to Done');
	const got = await api<{ row: RowDto }>(page, 'GET', `/api/database-records/${a.id}`);
	expect(got.json.row.values[status.id]).toBe('opt_done');
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: dragging a card onto another column performs the same write and shows the same toast', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C7');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	const a = await addRecord(dbId, { [nameId]: 'Blind23 C7 A', [status.id]: 'opt_backlog' });
	await openBoard(page, pageId);
	await expect(card('Backlog', 'Blind23 C7 A')).toHaveAttribute('draggable', 'true');

	const patched = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/database-records/${a.id}`,
	);
	await card('Backlog', 'Blind23 C7 A').dragTo(col('Done'));
	const res = await patched;
	expect(res.status()).toBe(200);
	expect((res.request().postDataJSON() as { values: Record<string, unknown> }).values[status.id]).toBe('opt_done'); // prettier-ignore

	await expect(card('Done', 'Blind23 C7 A')).toBeVisible();
	await expect(card('Backlog', 'Blind23 C7 A')).toHaveCount(0);
	expect([await countOf('Backlog'), await countOf('Done')]).toEqual([0, 1]);
	await expect(page.locator('.toast')).toContainText('Moved to Done');
	const got = await api<{ row: RowDto }>(page, 'GET', `/api/database-records/${a.id}`);
	expect(got.json.row.values[status.id]).toBe('opt_done');
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: Undo restores a move and removes a + New card; Ctrl+Z is not the undo', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C8');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	const a = await addRecord(dbId, { [nameId]: 'Blind23 C8 A', [status.id]: 'opt_backlog' });
	await openBoard(page, pageId);

	// a move shows Undo; Undo writes the old value back
	await moveViaMenu('Blind23 C8 A', 'Backlog', 'Done');
	await expect(card('Done', 'Blind23 C8 A')).toBeVisible();
	await expect(page.locator('.toast')).toContainText('Moved to Done');
	const undoMove = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/database-records/${a.id}`,
	);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	expect((await undoMove).status()).toBe(200);
	await expect(card('Backlog', 'Blind23 C8 A')).toBeVisible();
	await expect(card('Done', 'Blind23 C8 A')).toHaveCount(0);
	expect([await countOf('Backlog'), await countOf('Done')]).toEqual([1, 0]);
	const back = await api<{ row: RowDto }>(page, 'GET', `/api/database-records/${a.id}`);
	expect(back.json.row.values[status.id]).toBe('opt_backlog');

	// + New shows Undo; Undo removes the created card
	const total = (await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)).json.database.total;
	await col('Doing').getByRole('button', { name: '+ New' }).click();
	await expect(card('Doing', 'Untitled')).toBeVisible();
	await expect(page.locator('.toast')).toContainText('Item added');
	const undoAdd = page.waitForResponse(
		(r) =>
			r.request().method() === 'DELETE' && new URL(r.url()).pathname.startsWith('/api/database-records/'),
	);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	expect((await undoAdd).status()).toBe(200);
	await expect(card('Doing', 'Untitled')).toHaveCount(0);
	expect((await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)).json.database.total).toBe(
		total,
	);

	// D-V4-35: Ctrl+Z is not part of the board undo
	await moveViaMenu('Blind23 C8 A', 'Backlog', 'Done');
	await expect(card('Done', 'Blind23 C8 A')).toBeVisible();
	await page.keyboard.press('Control+z');
	await page.waitForTimeout(500);
	await expect(card('Done', 'Blind23 C8 A')).toBeVisible();
	const after = await api<{ row: RowDto }>(page, 'GET', `/api/database-records/${a.id}`);
	expect(after.json.row.values[status.id]).toBe('opt_done');
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: the view filter hides a record from the board and every column count equals its visible cards; sort orders them', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C9');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(dbId, { [nameId]: 'Alpha', [status.id]: 'opt_doing' });
	await addRecord(dbId, { [nameId]: 'Bravo', [status.id]: 'opt_doing' });
	await addRecord(dbId, { [nameId]: 'Charlie', [status.id]: 'opt_done' });
	await addRecord(dbId, { [nameId]: 'Delta' });
	await openBoard(page, pageId);
	expect(await cardTitles('Doing')).toEqual(['Alpha', 'Bravo']);

	// filter: Status is Done -> only one card, the other columns empty
	await section().getByRole('button', { name: '+ Filter' }).click();
	await section().getByLabel('Filter column').selectOption({ label: 'Status' });
	await section().getByLabel('Filter value').selectOption({ label: 'Done' });
	const filtered = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await section().getByRole('button', { name: 'Add filter' }).click();
	const filterRes = await filtered;
	expect((filterRes.request().postDataJSON() as { config: { filters: unknown[] } }).config.filters).toEqual([
		{ prop: status.id, op: 'is', value: 'opt_done' },
	]);
	await expect(page.getByRole('button', { name: 'Remove filter: Status is Done' })).toBeVisible();
	await expect(card('Done', 'Charlie')).toBeVisible();
	await expect(card('Doing', 'Alpha')).toHaveCount(0);
	await expect(card('No value', 'Delta')).toHaveCount(0);
	const counts = await Promise.all(['Backlog', 'Doing', 'Done', 'No value'].map(countOf));
	expect(counts).toEqual([0, 0, 1, 0]);
	for (const label of ['Backlog', 'Doing', 'Done', 'No value']) {
		expect(await countOf(label)).toBe(await col(label).locator('article.card').count());
	}

	// sort: Name descending -> Bravo before Alpha inside Doing, once the filter is removed
	await section().getByRole('button', { name: '+ Sort' }).click();
	await section().getByLabel('Sort column').selectOption({ label: 'Name' });
	await section().getByLabel('Sort direction').selectOption('desc');
	const sorted = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await section().getByRole('button', { name: 'Sort', exact: true }).click();
	expect((await sorted).request().postDataJSON()).toMatchObject({
		config: { sort: { prop: nameId, dir: 'desc' } },
	});
	const removed = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await page.getByRole('button', { name: 'Remove filter: Status is Done' }).click();
	await removed;
	await expect(card('Doing', 'Alpha')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Remove filter: Status is Done' })).toHaveCount(0);
	expect(await cardTitles('Doing')).toEqual(['Bravo', 'Alpha']);
	expect(await cardTitles('Done')).toEqual(['Charlie']);
	expect(await cardTitles('No value')).toEqual(['Delta']);
	for (const label of ['Backlog', 'Doing', 'Done', 'No value']) {
		expect(await countOf(label)).toBe(await col(label).locator('article.card').count());
	}

	// the same dbs.get() path the table uses: the API rows are those cards in that order
	const views = (await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)).json.database.views;
	const boardView = views.find((v) => v.type === 'board')!;
	const got = await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}?view=${boardView.id}`);
	expect(got.json.database.rows.map((r) => r.values[nameId])).toEqual(['Delta', 'Charlie', 'Bravo', 'Alpha']);
});

// ---- C10 ---------------------------------------------------------------------------------------------------
test('C10 desktop: the board asks for 500 rows and says Showing 500 of 501 when the set is larger', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C10');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await page.evaluate(
		async ([d, s, n, t]) => {
			for (let i = 1; i <= (n as number); i++) {
				const r = await fetch(`/api/databases/${d as string}/records`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						values: { [t as string]: `Blind23 row ${i}`, [s as string]: 'opt_backlog' },
					}),
				});
				if (r.status !== 201) throw new Error(`record ${i}: ${r.status}`);
			}
		},
		[dbId, status.id, 501, nameId] as const,
	);
	// the board becomes the database's first view (its Table view is deleted)
	const views = (await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)).json.database.views;
	const table = views.find((v) => v.type === 'table')!;
	expect((await api(page, 'DELETE', `/api/database-views/${table.id}`)).status).toBe(200);

	const urls: string[] = [];
	const listen = (r: { method(): string; url(): string }) => {
		if (r.method() === 'GET' && new URL(r.url()).pathname === `/api/databases/${dbId}`) urls.push(r.url());
	};
	page.on('request', listen);
	try {
		await page.goto(`/pages/${pageId}`);
		await expect(page.getByText('Showing 500 of 501')).toBeVisible({ timeout: 20_000 });
	} finally {
		page.off('request', listen);
	}
	expect(urls.some((u) => new URL(u).searchParams.get('limit') === '500')).toBe(true);
	expect(await countOf('Backlog')).toBe(500);
	expect(await countOf('No value')).toBe(0);
});

// ---- C12 ---------------------------------------------------------------------------------------------------
test('C12 desktop: loading, empty, no select, missing database, offline and view-only states', async () => {
	// loading
	const loading = await makeBoard(PREFIX + 'C12 loading');
	const gate = /\/api\/databases\/[^/?]+/;
	await page.route(gate, async (route) => {
		if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	});
	try {
		await page.goto(`/pages/${loading.pageId}`);
		await expect(page.getByText('Loading database…')).toBeAttached(); // screen-reader status beside the skeleton (UX #533);
		const db = page.locator('section.dbv').first();
		await expect(db).toBeVisible({ timeout: 15_000 });
		await db.getByRole('tab', { name: /Board/ }).click();
		await expect(page.locator('section.dbv .board')).toBeVisible({ timeout: 15_000 });
	} finally {
		await page.unroute(gate);
	}

	// empty: the columns still show, every count 0 and every + New
	const empty = await makeBoard(PREFIX + 'C12 empty');
	await openBoard(page, empty.pageId);
	expect(await colNames()).toEqual(['Backlog', 'Doing', 'Done', 'No value']);
	for (const label of ['Backlog', 'Doing', 'Done', 'No value']) {
		expect(await countOf(label)).toBe(0);
		await expect(col(label).getByRole('button', { name: '+ New' })).toBeVisible();
	}

	// no select property: the copy + Add a Status column adds it in one click
	const bare = await api<{ database: { id: string; pageId: string } }>(page, 'POST', '/api/databases', {
		title: PREFIX + 'C12 no select',
	});
	made.add(bare.json.database.pageId);
	const bareBoard = await api<{ view: ViewDto }>(
		page,
		'POST',
		`/api/databases/${bare.json.database.id}/views`,
		{
			name: 'Board',
			type: 'board',
		},
	);
	expect(bareBoard.status).toBe(201);
	await page.goto(`/pages/${bare.json.database.pageId}`);
	const bareSection = page.locator('section.dbv').first();
	await expect(bareSection).toBeVisible();
	await bareSection.getByRole('tab', { name: /Board/ }).click();
	await expect(page.getByText('A board needs a column to sort cards by, like Status.')).toBeVisible();
	await expect(boardEl()).toHaveCount(0);
	await page.getByRole('button', { name: 'Add a Status column' }).click();
	await expect(boardEl()).toBeVisible();
	await expect(boardEl().locator('[data-column="To do"]')).toBeVisible();

	// a missing database shows the unavailable copy
	const broken = await api<{ page: { id: string } }>(page, 'POST', '/api/pages', {
		parentId: null,
		title: PREFIX + 'C12 error',
	});
	made.add(broken.json.page.id);
	const doc = { type: 'doc', content: [{ type: 'database', attrs: { databaseId: 'pdb_missing23' } }] };
	expect((await api(page, 'PATCH', `/api/pages/${broken.json.page.id}`, { doc, revision: 1 })).status).toBe(
		200,
	);
	await page.goto(`/pages/${broken.json.page.id}`);
	await expect(page.getByText('This database is unavailable.')).toBeVisible();

	// offline: + New / Move to / drag disabled with the helper
	const off = await makeBoard(PREFIX + 'C12 offline');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${off.dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(off.dbId, { [nameId]: 'Blind23 C12 offline card', [off.status.id]: 'opt_backlog' });
	await openBoard(page, off.pageId);
	await page.context().setOffline(true);
	try {
		await expect(boardEl().getByText("You're offline")).toBeVisible();
		for (const label of ['Backlog', 'No value']) {
			await expect(col(label).getByRole('button', { name: '+ New' })).toBeDisabled();
		}
		await expect(card('Backlog', 'Blind23 C12 offline card')).toHaveAttribute('draggable', 'false');
		await card('Backlog', 'Blind23 C12 offline card')
			.getByRole('button', { name: 'Card actions for Blind23 C12 offline card' })
			.click();
		const m = page.getByRole('menu', { name: 'Card Blind23 C12 offline card' });
		await expect(m).toBeVisible();
		await expect(m.getByRole('menuitem', { name: 'Move to ▸' })).toHaveCount(0);
		await page.keyboard.press('Escape');
	} finally {
		await page.context().setOffline(false);
	}
	await expect(boardEl().getByText("You're offline")).toHaveCount(0);

	// view-only share: no drag, no + New, no Move to, settings read-only
	const shared = await makeBoard(PREFIX + 'C12 shared');
	const titleId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${shared.dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(shared.dbId, { [titleId]: 'Blind23 C12 shared card', [shared.status.id]: 'opt_doing' });
	const share = await api(page, 'POST', `/api/shares/page/${shared.pageId}`, {
		username: partnerUser,
		permission: 'view',
	});
	expect(share.status, JSON.stringify(share.json)).toBe(200);
	await partner.goto(`/pages/${shared.pageId}`);
	const viewer = partner.locator('section.dbv').first();
	await expect(viewer).toBeVisible();
	await viewer.getByRole('tab', { name: /Board/ }).click();
	await expect(viewer.locator('.board')).toBeVisible();
	await expect(partner.getByRole('button', { name: '+ New' })).toHaveCount(0);
	await expect(partner.getByRole('button', { name: 'Add a Status column' })).toHaveCount(0);
	const vc = viewer.locator('article.card', { hasText: 'Blind23 C12 shared card' });
	await expect(vc).toBeVisible();
	await expect(vc).toHaveAttribute('draggable', 'false');
	await vc.getByRole('button', { name: 'Card actions for Blind23 C12 shared card' }).click();
	const vm = partner.getByRole('menu', { name: 'Card Blind23 C12 shared card' });
	await expect(vm).toBeVisible();
	expect(await vm.getByRole('menuitem').allInnerTexts()).toEqual(['Open']);
	await partner.keyboard.press('Escape');
	await viewer.getByRole('button', { name: 'View settings' }).click();
	const vs = partner.getByRole('group', { name: 'View settings' });
	await expect(vs).toBeVisible();
	await expect(vs.getByLabel('Group by')).toBeDisabled();
	await expect(vs.getByLabel('Card shows 1')).toBeDisabled();
	await expect(vs.getByLabel('Card shows 2')).toBeDisabled();
});

// ---- C13 ---------------------------------------------------------------------------------------------------
test('C13 desktop: board colours come from token pairs, screenshots in light and dark', async () => {
	const { dbId, pageId, status } = await makeBoard(PREFIX + 'C13');
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find((p) => p.type === 'title')!.id;
	await addRecord(dbId, { [nameId]: 'Blind23 C13', [status.id]: 'opt_doing' });
	await openBoard(page, pageId);
	const look = () =>
		boardEl().evaluate((el) => {
			const cs = (sel: string) => getComputedStyle(el.querySelector(sel) as Element);
			return {
				col: cs('.col').backgroundColor,
				card: cs('.card').backgroundColor,
				ink: cs('.ct').color,
				chip: cs('.chip').backgroundColor,
				chipInk: cs('.chip').color,
			};
		});
	const setTheme = async (theme: 'light' | 'dark') => {
		await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
		await page.waitForTimeout(500); // theme transition
	};

	await setTheme('light');
	const light = await look();
	await boardEl().screenshot({ path: test.info().outputPath('board-light.png') });
	expect(light.col).toBe(await token('ground'));
	expect(light.card).toBe(await token('card'));
	expect(light.ink).toBe(await token('ink'));
	expect(light.chip).toBe(await token('pill'));
	expect(light.chipInk).toBe(await token('pill-ink'));

	await setTheme('dark');
	const dark = await look();
	await boardEl().screenshot({ path: test.info().outputPath('board-dark.png') });
	expect(dark.col).toBe(await token('ground'));
	expect(dark.card).toBe(await token('card'));
	expect(dark.ink).toBe(await token('ink'));
	expect(dark.chip).toBe(await token('pill'));
	expect(dark.chipInk).toBe(await token('pill-ink'));
	// the pairs really differ between themes (tokens, not hard-coded light values)
	expect(dark.col).not.toBe(light.col);
	expect(dark.card).not.toBe(light.card);
	expect(dark.ink).not.toBe(light.ink);
	expect(dark.chip).not.toBe(light.chip);
	await setTheme('light');
});
