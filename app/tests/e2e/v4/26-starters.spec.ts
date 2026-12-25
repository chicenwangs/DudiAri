// Card 26 (D-V4-48, D-V4-42, DESIGN §2.6 / §2.12, board D-P5): starter templates on desktop — the
// `Ready-made templates ▸` submenu after `My templates ▸`, each tap making one normal page with its ready database
// (gallery / table + calendar / board), the one-time hint, the toast Undo, the disabled row, error and offline.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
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

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);
const HINT = 'New page from a template. Give it a title, then edit freely.';
const newPage = (page: Page) => page.getByRole('button', { name: 'New page ▾', exact: true });
const hint = (page: Page) => page.getByText(HINT, { exact: true });
type DbDto = {
	database: {
		id: string;
		title: string;
		props: {
			id: string;
			name: string;
			type: string;
			config: { options?: { id: string; label: string }[] };
		}[];
		views: { id: string; name: string; type: string; config: Record<string, unknown> }[];
		viewId: string;
	};
};

/** open the New page ▾ menu, retrying if a click landed before hydration */
async function openNewPageMenu(page: Page) {
	const pop = page.getByRole('menu', { name: 'New page' });
	await expect(async () => {
		if (!(await pop.isVisible())) await newPage(page).click({ timeout: 1000 });
		await expect(pop).toBeVisible({ timeout: 1000 });
	}).toPass();
	return pop;
}
/** New page ▾ -> Ready-made templates ▸; returns the submenu */
async function starters(page: Page) {
	await page.goto('/pages');
	const pop = await openNewPageMenu(page);
	await pop.getByRole('menuitem', { name: 'Ready-made templates ▸' }).click();
	const sub = pop.getByRole('menu', { name: 'Starter templates' });
	await expect(sub).toBeVisible();
	return { pop, sub };
}
async function create(page: Page, name: string) {
	const { sub } = await starters(page);
	await sub.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	return new URL(page.url()).pathname.split('/').pop() as string;
}
async function dbOf(page: Page, pageId: string) {
	const p = (await api(page, 'GET', `/api/pages/${pageId}`)).j as {
		page: { title: string; doc: { content: { type: string; attrs: { databaseId: string } }[] } };
	};
	const dbId = p.page.doc.content[0]?.attrs.databaseId as string;
	const d = (await api(page, 'GET', `/api/databases/${dbId}`)).j as DbDto;
	return { page: p.page, db: d.database };
}
const pageIds = async (page: Page) =>
	((await api(page, 'GET', '/api/pages')).j as { tree: { id: string; title: string }[] }).tree;

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 New page ▾ lists Ready-made templates ▸ after My templates ▸; exactly three rows with their views at ≥ 24 px', async ({
	page,
}) => {
	await page.goto('/pages');
	const pop = await openNewPageMenu(page);
	await expect(pop.getByRole('menuitem')).toHaveText([
		'Blank page',
		'My templates ▸',
		'Import Markdown…',
		'Ready-made templates ▸',
	]);
	await pop.getByRole('menuitem', { name: 'Ready-made templates ▸' }).click();
	const sub = pop.getByRole('menu', { name: 'Starter templates' });
	await expect(sub).toBeVisible();
	const rows = sub.getByRole('menuitem');
	await expect(rows).toHaveCount(5);
	const names = await rows.evaluateAll((els) => els.map((e) => (e.firstChild?.textContent ?? '').trim()));
	expect(names).toEqual(['Log', 'Board', 'Collection', 'Schedule', 'Directory']);
	// each row says what it could be used for (owner review)
	await expect(rows.nth(0).locator('small')).toContainText('habits, spending');
	for (const r of await rows.all()) expect((await r.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(24);
});

test('C2 Collection opens a page with a selected gallery, Status + Rating cards, the hint once', async ({
	page,
}) => {
	const id = await create(page, 'Collection');
	await expect(hint(page)).toBeVisible(); // C7: immediately, before any reload
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
	await expect(page.getByRole('tab', { name: 'Gallery' })).toHaveAttribute('aria-selected', 'true');
	const { page: pg, db } = await dbOf(page, id);
	expect(pg.title).toBe('Collection');
	expect(JSON.stringify(pg.doc)).not.toContain('then edit freely'); // the hint is never stored
	expect(db.props.map((p) => [p.name, p.type])).toEqual([
		['Name', 'title'],
		['Status', 'select'],
		['Rating', 'number'],
		['Category', 'select'],
		['Link', 'url'],
	]);
	expect(db.props[1]?.config.options?.map((o) => o.label)).toEqual(['Want', 'In progress', 'Done']);
	expect(db.views.map((v) => v.type)).toEqual(['gallery']);
	expect(db.viewId).toBe(db.views[0]?.id);
	expect(db.views[0]?.config.cardProps).toEqual([db.props[1]?.id, db.props[2]?.id]);
	// a record with Status + Rating shows the two chips on its card
	const rec = await api(page, 'POST', `/api/databases/${db.id}/records`, {
		values: { [db.props[1]!.id]: 'o1', [db.props[2]!.id]: 4 },
	});
	expect(rec.s).toBe(201);
	await page.reload();
	await expect(page.getByRole('tab', { name: 'Gallery' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('.gal .gcard .chip')).toHaveText(['In progress', '4']);
	await expect(hint(page)).toHaveCount(0); // C7: a reload never shows it again
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Card shows 1')).toHaveValue(db.props[1]!.id);
	await expect(page.getByLabel('Card shows 2')).toHaveValue(db.props[2]!.id);
	// a later visit is clean too
	await page.goto('/pages');
	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
	await expect(hint(page)).toHaveCount(0);
});

test('C3 Log opens on the table with a calendar view on Date', async ({ page }) => {
	const id = await create(page, 'Log');
	await expect(page.getByLabel('Page title')).toHaveValue('Log');
	await expect(page.getByRole('tab', { name: 'Table' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('table')).toBeVisible();
	const { db } = await dbOf(page, id);
	expect(db.props.map((p) => [p.name, p.type])).toEqual([
		['Entry', 'title'],
		['Date', 'date'],
		['Amount', 'number'],
		['Tag', 'select'],
		['Note', 'text'],
	]);
	expect(db.views.map((v) => v.type)).toEqual(['table', 'calendar']);
	expect(db.viewId).toBe(db.views[0]?.id); // the table opens the page
	const cal = db.views.find((v) => v.type === 'calendar');
	expect(cal?.config.dateProp).toBe(db.props[1]?.id);
	// a dated record is a chip in the calendar view
	const day = new Intl.DateTimeFormat('en-CA', {
		timeZone: 'Asia/Kuala_Lumpur',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(new Date());
	const rec = await api(page, 'POST', `/api/databases/${db.id}/records`, {
		values: { [db.props[1]!.id]: day, [db.props[2]!.id]: 3 },
	});
	expect(rec.s).toBe(201);
	await page.reload();
	await page.getByRole('tab', { name: 'Calendar' }).click();
	await expect(page.locator(`.cal .cell[data-day="${day}"] .chip`)).toHaveText(['Untitled']);
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Date property')).toHaveValue(db.props[1]!.id);
});

test('C4 Board opens on a board grouped by Status with the four columns and + New', async ({ page }) => {
	const id = await create(page, 'Board');
	await expect(page.getByLabel('Page title')).toHaveValue('Board');
	await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
	expect(await page.locator('.board .ch .nm').allInnerTexts()).toEqual([
		'To do',
		'Doing',
		'Waiting',
		'Done',
		'No value',
	]);
	for (const label of ['To do', 'Doing', 'Waiting', 'Done'])
		await expect(
			page.locator(`.col[data-column="${label}"]`).getByRole('button', { name: '+ New' }),
		).toBeVisible();
	const { db } = await dbOf(page, id);
	expect(db.props.map((p) => [p.name, p.type])).toEqual([
		['Name', 'title'],
		['Status', 'select'],
		['Priority', 'select'],
		['Due', 'date'],
	]);
	expect(db.props[1]?.config.options?.map((o) => o.label)).toEqual(['To do', 'Doing', 'Waiting', 'Done']);
	expect(db.props[2]?.config.options?.map((o) => o.label)).toEqual(['Low', 'Medium', 'High']);
	expect(db.views.map((v) => v.type)).toEqual(['board']);
	expect(db.views[0]?.config.groupBy).toBe(db.props[1]?.id);
	// the starter's board works: + New puts a card in To do
	await page.locator('.col[data-column="To do"]').getByRole('button', { name: '+ New' }).click();
	await expect(page.locator('.col[data-column="To do"] article.card')).toHaveCount(1);
});

test('C6/C9 one call makes one page; the toast Undo trashes it and Trash restores the batch', async ({
	page,
}) => {
	let calls = 0;
	page.on('request', (r) => {
		if (new URL(r.url()).pathname === '/api/pages/starter') calls++;
	});
	const before = (await pageIds(page)).length;
	const id = await create(page, 'Collection');
	expect(calls).toBe(1); // one server call builds everything
	expect((await pageIds(page)).length).toBe(before + 1);
	const toast = page.getByRole('status').filter({ hasText: 'Created Collection' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page).toHaveURL(/\/pages$/);
	await expect(page.getByRole('tree').locator(`a[href="/pages/${id}"]`)).toHaveCount(0);
	expect((await api(page, 'GET', `/api/pages/${id}`)).s).toBe(404);
	// the Undo endpoint takes every created root at once and Trash restores the one batch (D-V4-42)
	const one = await create(page, 'Collection');
	const two = await create(page, 'Board');
	const del = (await api(page, 'DELETE', '/api/pages/starter', { ids: [one, two] })).j as {
		batch: string;
		count: number;
	};
	expect(del.count).toBe(2);
	await page.goto('/pages');
	expect((await api(page, 'GET', `/api/pages/${one}`)).s).toBe(404);
	expect((await api(page, 'GET', `/api/pages/${two}`)).s).toBe(404);
	expect((await api(page, 'POST', `/api/pages/trash/${del.batch}/restore`)).s).toBe(200);
	await page.goto(`/pages/${one}`);
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
});

test('C7 a cancelled navigation keeps the Created toast and drops the hint marker', async ({ page }) => {
	// the menu is open and the page loads normally; only the navigation into the new page is broken
	const { sub } = await starters(page);
	let created = '';
	await page.route('**/api/pages/starter', async (route) => {
		const res = await route.fetch();
		const body = (await res.json()) as { page: { id: string } };
		created = body.page.id;
		await page.route(`**/pages/${created}/__data.json*`, (r) =>
			r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }),
		);
		await route.fulfill({ response: res, json: body });
	});
	await sub.getByRole('menuitem', { name: /^Collection/ }).click();
	await expect.poll(() => created).not.toBe('');
	// the page exists, so the Created/Undo toast stays instead of being replaced by an error
	const toast = page.getByRole('status').filter({ hasText: 'Created Collection' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await expect(page.getByRole('menu', { name: 'New page' })).toHaveCount(0); // the call settled
	await expect(page.getByRole('alert')).toHaveCount(0);
	// the failed navigation left no hint marker: a later visit to the existing page is clean
	await page.unroute(`**/pages/${created}/__data.json*`);
	await page.goto(`/pages/${created}`);
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
	await expect(page.getByText(HINT, { exact: true })).toHaveCount(0);
});

test('C11 the tapped row is disabled while the one call runs (a double tap makes one page)', async ({
	page,
}) => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	await page.route('**/api/pages/starter', async (route) => {
		await gate;
		await route.continue();
	});
	const before = (await pageIds(page)).length;
	const { sub } = await starters(page);
	const watch = sub.getByRole('menuitem', { name: /^Collection/ });
	await watch.click();
	await expect(watch).toBeDisabled();
	await watch.click({ force: true }).catch(() => {});
	release();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
	expect((await pageIds(page)).length).toBe(before + 1); // one page, never two
	await page.unroute('**/api/pages/starter');
});

test.describe('route-mocked and offline states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C11 a failed create shows the server message and creates nothing; offline says so, nothing queued', async ({
		page,
	}) => {
		const before = (await pageIds(page)).length;
		await page.route('**/api/pages/starter', (route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: '{"error":{"code":"boom","message":"Disk full"}}',
			}),
		);
		const { sub } = await starters(page);
		await sub.getByRole('menuitem', { name: /^Collection/ }).click();
		await expect(page.getByRole('alert')).toContainText('Disk full');
		await expect(page).toHaveURL(/\/pages$/);
		expect((await pageIds(page)).length).toBe(before);
		await page.unroute('**/api/pages/starter');
		// the menu still lists all three after the failure
		const again = await starters(page);
		await expect(again.sub.getByRole('menuitem')).toHaveCount(5);
		// offline: the menu is already open, the usual toast, nothing written
		await page.context().setOffline(true);
		await again.sub.getByRole('menuitem', { name: /^Log/ }).click();
		await expect(page.getByRole('alert')).toContainText("You're offline. Not saved.");
		await page.context().setOffline(false);
		expect((await pageIds(page)).length).toBe(before);
	});
});
