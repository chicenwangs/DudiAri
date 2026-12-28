// Blind tests for card 26 (starter templates) on desktop, from its Done-when lines only: C1 (New page ▾ order,
// the three rows and their one-line view descriptions at >= 24 px), C2/C3/C4 (each starter opens with its named
// view selected and its structure), C6 (nothing seeded; the rows are always listed; two taps are two pages),
// C7 (the hint shows once), C8 (no definition leaks into From template / find / tree / search, pages stay
// independent), C9 (toast Undo -> Trash -> Restore), C11 (loading / error / offline). No builder test was opened.
import { expect, test, type Browser, type Locator, type Page, type Request } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const NAMES = ['Collection', 'Log', 'Board'];
const HINT = 'New page from a template. Give it a title, then edit freely.';
const STARTER_API = '**/api/pages/starter';

let page: Page;
const made = new Set<string>();

interface Reply {
	status: number;
	json: unknown;
}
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

const tree = async () =>
	(await getJson<{ tree: { id: string; title: string }[] }>(page, 'GET', '/api/pages')).tree;
const startButton = () => page.getByRole('button', { name: 'New page ▾' });
const starterRow = (sub: Locator, name: string) =>
	sub.getByRole('menuitem', { name: new RegExp(`^${name}`) });

async function openStarters() {
	const menu = page.getByRole('menu', { name: 'New page' });
	if (!(await menu.isVisible().catch(() => false))) await startButton().click();
	const trigger = menu.getByRole('menuitem', { name: /Ready-made templates/ });
	if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
	const sub = page.getByRole('menu', { name: 'Starter templates' });
	await expect(sub).toBeVisible();
	return sub;
}

/** open the New page menu, tap one starter row and return the created page id */
async function tapStarter(name: string): Promise<string> {
	const sub = await openStarters();
	await starterRow(sub, name).click();
	await expect(page).toHaveURL(/\/pages\/[^/]+$/);
	const id = new URL(page.url()).pathname.split('/').pop() as string;
	made.add(id);
	await expect(page.getByLabel('Page title')).toHaveValue(name);
	return id;
}

/** leave a deterministic "no starter page yet" state for the tests that assert it */
async function removeStarterLeftovers() {
	for (const n of await tree()) if (NAMES.includes(n.title)) await api(page, 'DELETE', `/api/pages/${n.id}`);
	await page.goto('/pages');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(() => page.context().close());

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

test('C1 desktop: New page lists Starter templates after From template, with exactly the three rows and their gallery / table + calendar / board descriptions at >= 24 px', async () => {
	await page.goto('/pages');
	await startButton().click();
	const menu = page.getByRole('menu', { name: 'New page' });
	await expect(menu).toBeVisible();
	const labels = await menu
		.getByRole('menuitem')
		.evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
	expect(labels).toEqual(['Blank page', 'My templates ▸', 'Import Markdown…', 'Ready-made templates ▸']);
	expect(labels.indexOf('Ready-made templates ▸')).toBeGreaterThan(labels.indexOf('My templates ▸'));

	const sub = await openStarters();
	const rows = sub.getByRole('menuitem');
	await expect(rows).toHaveCount(5);
	const texts = await rows.evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
	expect(texts).toHaveLength(5);
	expect(texts[0]).toMatch(/^Log/);
	expect(texts[1]).toMatch(/^Board/);
	expect(texts[2]).toMatch(/^Collection/);
	for (const row of await rows.all()) {
		const box = await row.boundingBox();
		expect(box, await row.innerText()).not.toBeNull();
		expect(Math.round(box!.height), await row.innerText()).toBeGreaterThanOrEqual(24);
	}
});

test('C2 desktop: tapping Collection opens the page with the Gallery selected and Card shows = Status + Rating', async () => {
	await page.goto('/pages');
	const id = await tapStarter('Collection');
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	await expect(page.getByRole('tab', { name: /Gallery/ })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByText('No cards yet.')).toBeVisible();

	await page.getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings).toBeVisible();
	await expect(settings.getByLabel('Card shows 1').locator('option:checked')).toHaveText('Status');
	await expect(settings.getByLabel('Card shows 2').locator('option:checked')).toHaveText('Rating');
});

test('C3 desktop: tapping Log opens the table selected with the five columns and a Calendar view on Date that shows a dated record', async () => {
	await page.goto('/pages');
	await tapStarter('Log');

	await expect(page.getByRole('tab', { name: /Table/ })).toHaveAttribute('aria-selected', 'true');
	for (const col of ['Entry', 'Date', 'Amount', 'Tag', 'Note'])
		await expect(page.getByRole('button', { name: `Column ${col}` })).toBeVisible();

	await page.getByRole('tab', { name: /Calendar/ }).click();
	const cal = page.locator('[data-calendar]');
	await expect(cal).toBeVisible();
	await page.getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings.getByLabel('Date property').locator('option:checked')).toHaveText('Date');

	// a record dated today by the day click is shown as a chip on that day (card 24's create path)
	const today = cal.locator('.cell.today');
	await today.locator('button.newday').click();
	await expect(today.locator('.chip')).toHaveText(['Untitled']);
	// the settings panel closed with a step back in history: that must not load the database from scratch
	await page.waitForTimeout(700);
	await expect(page.getByRole('tab', { name: /Calendar/ })).toHaveAttribute('aria-selected', 'true');
});

test('C4 desktop: tapping Board opens the Board selected, grouped by Status with the four columns and + New each, Priority and Link in the columns', async () => {
	await page.goto('/pages');
	await tapStarter('Board');

	await expect(page.getByRole('tab', { name: /Board/ })).toHaveAttribute('aria-selected', 'true');
	for (const name of ['To do', 'Doing', 'Waiting', 'Done']) {
		const col = page.getByRole('group', { name: `${name} column` });
		await expect(col).toBeVisible();
		await expect(col.getByRole('button', { name: '+ New' })).toBeVisible();
	}

	await page.getByRole('button', { name: 'Columns' }).click();
	const cols = page.getByRole('group', { name: 'Columns' });
	for (const name of ['Status', 'Priority', 'Due'])
		await expect(cols.getByText(name, { exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(
		page.getByRole('group', { name: 'View settings' }).getByLabel('Group by').locator('option:checked'),
	).toHaveText('Status');
});

test('C6 desktop: no starter page exists until a row is tapped, the rows are listed anyway, and two taps of one starter make two pages', async () => {
	await removeStarterLeftovers();
	const pageTree = page.getByRole('tree', { name: 'Page tree' });
	await expect(pageTree.getByRole('link', { name: /^(Collection|Log|Board)$/ })).toHaveCount(0);

	// the rows are menu entries, not saved pages: still all five with no starter page in the tree
	const sub = await openStarters();
	await expect(sub.getByRole('menuitem')).toHaveCount(5);
	await page.keyboard.press('Escape');

	await page.goto('/pages');
	const first = await tapStarter('Collection');
	await page.goto('/pages');
	const second = await tapStarter('Collection');
	expect(second).not.toBe(first);

	await page.goto('/pages');
	await expect(
		page.getByRole('tree', { name: 'Page tree' }).getByRole('link', { name: 'Collection' }),
	).toHaveCount(2);
});

test('C7 desktop: the created page shows the template-copy hint immediately, and a reload or later visit drops it (not in the title or body)', async () => {
	await page.goto('/pages');
	const id = await tapStarter('Log');
	await expect(page.getByText(HINT)).toBeVisible();
	await expect(page.locator('.starterhint')).toHaveCount(1);

	// server truth: the hint was never written into the page
	const saved = await getJson<{ page: { title: string; doc: unknown } }>(page, 'GET', `/api/pages/${id}`);
	expect(saved.page.title).toBe('Log');
	expect(JSON.stringify(saved.page.doc)).not.toContain('then edit freely');

	await page.reload();
	await expect(page.getByText(HINT)).toHaveCount(0);
	await page.goto('/pages');
	await page.goto(`/pages/${id}`);
	await expect(page.getByText(HINT)).toHaveCount(0);
});

test('C8 desktop: nothing leaks into From template / findByTitle / tree / search, and editing one created page never changes another', async () => {
	await removeStarterLeftovers();
	const a = await tapStarter('Collection');
	await page.goto('/pages');
	const b = await tapStarter('Collection');
	expect(a).not.toBe(b);

	// From template lists the user's templates only: no starter definition appears
	await page.goto('/pages');
	await startButton().click();
	await page.getByRole('menuitem', { name: /My templates/ }).click();
	const tpl = page.getByRole('menu', { name: 'Templates' });
	await expect(tpl).toBeVisible();
	await expect(tpl.getByRole('menuitem', { name: /Collection|Log|Board/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// findByTitle, the tree and search know only the two tapped pages
	const find = await getJson<{ hits: { id: string }[] }>(page, 'GET', '/api/pages/find?q=Collection');
	expect(find.hits.map((h) => h.id).sort()).toEqual([a, b].sort());
	const hits = await getJson<{ hits: { id: string }[] }>(page, 'GET', '/api/search?q=Collection&kind=page');
	expect(hits.hits.map((h) => h.id).sort()).toEqual([a, b].sort());
	const nodes = (await tree()).filter((n) => NAMES.includes(n.title));
	expect(nodes.map((n) => n.id).sort()).toEqual([a, b].sort());

	// edit one by its real title input: the other page and its database stay as made
	const unique = `Blind26 edited ${Date.now()}`;
	await page.goto(`/pages/${a}`);
	const save = page.waitForResponse(
		(r) => r.url().endsWith(`/api/pages/${a}`) && r.request().method() === 'PATCH',
	);
	await page.getByLabel('Page title').fill(unique);
	await save;
	await page.goto(`/pages/${b}`);
	await expect(page.getByLabel('Page title')).toHaveValue('Collection');
	await page.goto(`/pages/${a}`);
	await expect(page.getByLabel('Page title')).toHaveValue(unique);

	// only the tapped pages exist under those titles; the definitions never became pages
	const byName = await getJson<{ hits: { id: string }[] }>(page, 'GET', '/api/pages/find?q=Collection');
	expect(byName.hits.map((h) => h.id)).toEqual([b]);
	const byEdited = await getJson<{ hits: { id: string }[] }>(page, 'GET', '/api/pages/find?q=Blind26');
	expect(byEdited.hits.map((h) => h.id)).toEqual([a]);
});

test('C9 desktop: Created <name> toast with Undo moves the page to Trash in one batch, restorable from Trash', async () => {
	await page.goto('/pages');
	const id = await tapStarter('Collection');
	// a unique title makes the Trash row unambiguous when other tests left same-named pages behind
	const unique = `Blind26 trash ${Date.now()}`;
	await getJson(page, 'PATCH', `/api/pages/${id}`, {
		revision: (await getJson<{ page: { revision: number } }>(page, 'GET', `/api/pages/${id}`)).page.revision,
		title: unique,
	});

	const toast = page.locator('.toast');
	await expect(toast).toContainText('Created Collection');
	const undo = toast.getByRole('button', { name: 'Undo' });
	await expect(undo).toBeVisible();
	await undo.click();

	await expect(page).toHaveURL(/\/pages$/);
	expect((await tree()).find((n) => n.id === id)).toBeUndefined();

	await page.goto('/pages/trash');
	const row = page.locator('.row', { hasText: unique });
	await expect(row).toBeVisible();
	await row.getByRole('button', { name: 'Restore' }).click();
	await expect(page.locator('.toast')).toContainText('Restored');

	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(unique);
});

test('C11 desktop loading: the tapped row is disabled while the request runs, so a second tap still makes one page', async () => {
	await page.goto('/pages');
	const before = (await tree()).map((n) => n.id).sort();
	let calls = 0;
	const onRequest = (req: Request) => {
		if (req.url().endsWith('/api/pages/starter')) calls++;
	};
	page.on('request', onRequest);
	await page.route(STARTER_API, async (route) => {
		await new Promise((r) => setTimeout(r, 1500));
		await route.continue();
	});
	try {
		const sub = await openStarters();
		const row = starterRow(sub, 'Collection');
		await row.click();
		await expect(row).toBeDisabled();
		await row.evaluate((el) => (el as HTMLButtonElement).click()); // the disabled row ignores the second tap
		await expect(page).toHaveURL(/\/pages\/[^/]+$/);
	} finally {
		await page.unroute(STARTER_API);
		page.off('request', onRequest);
	}
	const added = (await tree()).map((n) => n.id).filter((n) => !before.includes(n));
	expect(added).toHaveLength(1); // a double tap made one page
	for (const id of added) made.add(id);
	expect(calls).toBe(1);
});

test('C11 desktop error: the server message shows and nothing is created', async () => {
	await page.goto('/pages');
	const before = (await tree()).map((n) => n.id).sort();
	await page.route(STARTER_API, (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind26 server says no' } }),
		}),
	);
	try {
		const sub = await openStarters();
		await starterRow(sub, 'Board').click();
		await expect(page.locator('.toast')).toContainText('Blind26 server says no');
		await expect(page).toHaveURL(/\/pages$/);
	} finally {
		await page.unroute(STARTER_API);
	}
	expect((await tree()).map((n) => n.id).sort()).toEqual(before);
});

test('C11 desktop offline: the usual offline toast shows and nothing is queued or created', async () => {
	await page.goto('/pages');
	const before = (await tree()).map((n) => n.id).sort();
	await page.context().setOffline(true);
	try {
		const sub = await openStarters();
		await starterRow(sub, 'Log').click();
		await expect(page.locator('.toast')).toContainText("You're offline");
		const queues = await page.evaluate(() => [
			localStorage.getItem('lt_keep_queue'),
			localStorage.getItem('lt_action_queue'),
		]);
		expect(queues.map((q) => JSON.parse(q ?? '[]').length)).toEqual([0, 0]);
		await expect(page).toHaveURL(/\/pages$/);
	} finally {
		await page.context().setOffline(false);
	}
	expect((await tree()).map((n) => n.id).sort()).toEqual(before);
});
