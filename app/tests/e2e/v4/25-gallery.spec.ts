// Card 25 (D-V4-41, DESIGN §2.7 line 120, §3): the database gallery view on desktop — the + picker's Gallery
// row, ⚙ Card size S/M/L + Card shows, cards at 180/240/320 px with a 16:9 cover, the page icon/glyph fallbacks,
// title + two asText chips, the card as the open control (click and Enter), filter/sort, the 500-row ask with
// "Showing N of M", the empty/filtered-empty states, and loading/error/offline/read-only in both themes.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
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
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

const OPTIONS = [
	{ id: 'o0', label: 'Backlog', color: 'work' },
	{ id: 'o1', label: 'Doing', color: 'hobby' },
	{ id: 'o2', label: 'Done', color: 'event' },
];

type Fixture = {
	dbId: string;
	pageId: string;
	titleId: string;
	status: string;
	note: string;
	ids: string[];
};

async function addProp(page: Page, dbId: string, name: string, type: string, config: unknown = {}) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/properties`, { name, type, config });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { prop: { id: string } }).prop.id;
}
async function addRecord(page: Page, dbId: string, values: Record<string, unknown>) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { row: { id: string } }).row.id;
}
/** a database page with Title + Status (3 options) + Note; records in creation order */
async function mkDb(page: Page, records: [string, string | null, string][] = []): Promise<Fixture> {
	const title = `Gallery ${stamp()}`;
	const r = await api(page, 'POST', '/api/databases', { title });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const { id: dbId, pageId } = (r.j as { database: { id: string; pageId: string } }).database;
	const g = await api(page, 'GET', `/api/databases/${dbId}`);
	const titleId = (g.j as { database: { props: { id: string }[] } }).database.props[0]?.id as string;
	const status = await addProp(page, dbId, 'Status', 'select', { options: OPTIONS });
	const note = await addProp(page, dbId, 'Note', 'text');
	const ids: string[] = [];
	for (const [t, s, n] of records)
		ids.push(
			await addRecord(page, dbId, {
				[titleId]: t,
				...(s ? { [status]: s } : {}),
				...(n ? { [note]: n } : {}),
			}),
		);
	return { dbId, pageId, titleId, status, note, ids };
}
/** a gallery view through the API (tests that do not exercise the picker itself) */
async function mkGallery(page: Page, f: Fixture, config: Record<string, unknown> = {}) {
	const r = await api(page, 'POST', `/api/databases/${f.dbId}/views`, { name: 'Gallery', type: 'gallery' });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const id = (r.j as { view: { id: string } }).view.id;
	const c = await api(page, 'PATCH', `/api/database-views/${id}`, { config });
	expect(c.s, JSON.stringify(c.j)).toBe(200);
	return id;
}
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const gallery = (page: Page) => page.locator('.gal');
const cards = (page: Page) => page.locator('.gal .gcard');
const card = (page: Page, title: string) => page.getByRole('button', { name: `Open ${title}`, exact: true });
const viewsOf = async (page: Page, dbId: string) =>
	(
		(await api(page, 'GET', `/api/databases/${dbId}`)).j as {
			database: { views: { id: string; name: string; type: string; config: Record<string, unknown> }[] };
		}
	).database.views;

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 Gallery in the + picker; view_type round trips; ⚙ has exactly Card size and Card shows, saved and reload-stable', async ({
	page,
}) => {
	const f = await mkDb(page, [['Dune', 'o0', 'Part two']]);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Table').click();
	await page.getByRole('button', { name: '+ Add view' }).click();
	const pick = page.getByRole('group', { name: 'New view' });
	expect(await pick.locator('.types button').allInnerTexts()).toEqual([
		'Table',
		'Board',
		'Calendar',
		'Gallery',
	]);
	await pick.getByRole('button', { name: 'Gallery' }).click();
	await pick.getByLabel('View name').fill('Gallery');
	await pick.getByRole('button', { name: 'Add view' }).click();
	await expect(tab(page, 'Gallery')).toHaveAttribute('aria-selected', 'true');
	await expect(gallery(page)).toBeVisible();
	await expect(cards(page)).toHaveCount(1);
	// the view type is a real column: a reload lists and opens the gallery again
	const views = await viewsOf(page, f.dbId);
	expect(views.find((v) => v.name === 'Gallery')?.type).toBe('gallery');
	await page.reload();
	await tab(page, '▧ Gallery').click();
	await expect(cards(page)).toHaveCount(1);
	// ⚙: exactly Card size and Card shows (two pickers); no Group by, no Date property
	await page.getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings.getByLabel('Card size')).toBeVisible();
	await expect(settings.getByLabel('Card shows 1')).toBeVisible();
	await expect(settings.getByLabel('Card shows 2')).toBeVisible();
	await expect(settings.getByLabel('Group by')).toHaveCount(0);
	await expect(settings.getByLabel('Date property')).toHaveCount(0);
	expect(await settings.locator('label').allInnerTexts()).toHaveLength(2);
	await expect(settings).toContainText('Card size');
	await expect(settings).toContainText('Card shows');
	expect(await settings.getByLabel('Card size').locator('option').allInnerTexts()).toEqual(['S', 'M', 'L']);
	// defaults: M and the first two non-title properties (Status, Note)
	await expect(settings.getByLabel('Card size')).toHaveValue('m');
	await expect(settings.getByLabel('Card shows 1')).toHaveValue(f.status);
	await expect(settings.getByLabel('Card shows 2')).toHaveValue(f.note);
	// Card size S -> L saves through PATCH and the card follows at once
	const saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Card size').selectOption('l');
	expect((await saved).status()).toBe(200);
	await expect(cards(page).first()).toHaveJSProperty('offsetWidth', 320);
	// Card shows: the second pick changes the second chip
	const saved2 = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Card shows 1').selectOption(f.note);
	expect((await saved2).status()).toBe(200);
	await expect(cards(page).first().locator('.chip')).toHaveText(['Part two', 'Backlog']);
	await expect(page.getByRole('alert')).toHaveCount(0); // a setting save is not an error
	await expect(page.getByRole('status').filter({ hasText: 'Undo' })).toHaveCount(0); // C11: no undo entry
	// the saved config survives a reload (only the shared keys)
	const cfg = (await viewsOf(page, f.dbId)).find((v) => v.type === 'gallery')?.config;
	expect(cfg).toEqual({ cardSize: 'l', cardProps: [f.note, f.status] });
	await page.reload();
	await tab(page, '▧ Gallery').click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Card size')).toHaveValue('l');
	await expect(page.getByLabel('Card shows 1')).toHaveValue(f.note);
	await expect(cards(page).first()).toHaveJSProperty('offsetWidth', 320);
});

test('C1 Card size still saves when a saved Card shows property was deleted', async ({ page }) => {
	const f = await mkDb(page, [['Stale', 'o0', 'kept']]);
	const extra = await addProp(page, f.dbId, 'Extra', 'text');
	await mkGallery(page, f, { cardProps: [extra] }); // the only shown property
	// the property is deleted: its id stays in the stored config until the next config save
	expect((await api(page, 'DELETE', `/api/database-properties/${extra}?confirm=1`)).s).toBe(200);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(1); // the dead pick is ignored, the view renders
	await page.getByRole('button', { name: 'View settings' }).click();
	const saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await page.getByLabel('Card size').selectOption('l');
	expect((await saved).status()).toBe(200); // sanitised with the size, so no "unknown card property" 400
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(cards(page).first()).toHaveJSProperty('offsetWidth', 320);
	const cfg = (await viewsOf(page, f.dbId)).find((v) => v.type === 'gallery')?.config;
	expect(cfg?.cardSize).toBe('l');
	expect(cfg?.cardProps).toEqual([]); // the dead id is written out of the config
	await page.reload();
	await tab(page, '▧ Gallery').click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Card size')).toHaveValue('l');
	await expect(cards(page).first()).toHaveJSProperty('offsetWidth', 320);
});

test('C2 cards are 180 / 240 / 320 px wide with a 16:9 cover and the grid has no visible scrollbar', async ({
	page,
}) => {
	const f = await mkDb(page, [
		['Small', 'o0', 'a'],
		['Medium', 'o1', 'b'],
		['Large', 'o2', 'c'],
	]);
	const v = await mkGallery(page, f, {});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(3);
	for (const [size, width] of [
		['s', 180],
		['m', 240],
		['l', 320],
	] as const) {
		expect((await api(page, 'PATCH', `/api/database-views/${v}`, { config: { cardSize: size } })).s).toBe(
			200,
		);
		await page.reload();
		await tab(page, 'Gallery').click();
		const box = await cards(page).first().boundingBox();
		expect(Math.round(box?.width ?? 0)).toBe(width);
		// 16:9 cover area
		const cover = await cards(page).first().locator('.cover').boundingBox();
		expect(Math.abs((cover?.height ?? 0) / (cover?.width ?? 1) - 9 / 16)).toBeLessThan(0.02);
	}
	// the grid scrolls without a visible scrollbar
	expect(await gallery(page).evaluate((n) => getComputedStyle(n).scrollbarWidth)).toBe('none');
	// no colour is invented: the card, cover and chip all resolve their token
	const colors = await page.evaluate(() => {
		const resolve = (token: string) => {
			const probe = document.createElement('div');
			probe.style.background = `var(${token})`;
			document.body.append(probe);
			const out = getComputedStyle(probe).backgroundColor;
			probe.remove();
			return out;
		};
		const el = (s: string) => document.querySelector(s) as HTMLElement;
		return {
			card: getComputedStyle(el('.gcard')).backgroundColor,
			cover: getComputedStyle(el('.cover')).backgroundColor,
			chip: getComputedStyle(el('.chip')).backgroundColor,
			cardToken: resolve('--card'),
			coverToken: resolve('--ground'),
			chipToken: resolve('--pill'),
		};
	});
	expect(colors.card).toBe(colors.cardToken);
	expect(colors.cover).toBe(colors.coverToken);
	expect(colors.chip).toBe(colors.chipToken);
});

test('C3 cover fallbacks: the page icon otherwise a neutral glyph; rows carry the icon so no card fetches a page', async ({
	page,
}) => {
	const f = await mkDb(page, [
		['No page', 'o0', ''],
		['With icon', 'o1', ''],
	]);
	await mkGallery(page, f, {});
	// the owner opens the second record's page and gives it an icon
	const pageRes = await api(page, 'POST', `/api/database-records/${f.ids[1]}/page`);
	expect(pageRes.s, JSON.stringify(pageRes.j)).toBe(200);
	const recPage = (pageRes.j as { pageId: string }).pageId;
	expect((await api(page, 'PATCH', `/api/pages/${recPage}`, { revision: 1, icon: '🍿' })).s).toBe(200);
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { id: string; icon: string | null; coverId: string | null; pageId: string | null }[] };
	};
	expect(rows.database.rows.find((r) => r.id === f.ids[0])).toMatchObject({
		pageId: null,
		icon: null,
		coverId: null,
	});
	expect(rows.database.rows.find((r) => r.id === f.ids[1])).toMatchObject({ pageId: recPage, icon: '🍿' });
	// no per-card page fetches while the gallery renders
	const pageGets: string[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (r.method() === 'GET' && /^\/api\/pages\/pg_/.test(path)) pageGets.push(path);
	});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(2);
	await expect(card(page, 'No page').locator('.glyph')).toBeVisible();
	await expect(card(page, 'With icon').locator('.ico')).toHaveText('🍿');
	expect(pageGets).toEqual([]);
});

test('C4 a card = title (2 lines) + two asText chips; click or Enter opens the record page', async ({
	page,
}) => {
	const longTitle = `Dune part two ${'a very long title '.repeat(8)}`.trim();
	const f = await mkDb(page, [
		[longTitle, 'o1', 'Part two'],
		['Short', 'o2', 'Done note'],
	]);
	await mkGallery(page, f, { cardProps: [f.status, f.note] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(2);
	// the two chips are asText: the select option label and the raw text
	await expect(card(page, longTitle).locator('.chip')).toHaveText(['Doing', 'Part two']);
	// the title clamps at two lines
	const clamp = await card(page, longTitle)
		.locator('.ttl')
		.evaluate((n) => getComputedStyle(n).webkitLineClamp);
	expect(clamp).toBe('2');
	// a real focusable control whose name contains the title
	await expect(card(page, longTitle)).toHaveAttribute('type', 'button');
	// click the card body
	await card(page, longTitle).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue(longTitle);
	// Back to the database page: Enter on a focused card opens the record too
	await page.goBack();
	await tab(page, 'Gallery').click();
	await card(page, 'Short').focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue('Short');
});

test('C5 the view filter and sort decide the cards', async ({ page }) => {
	const f = await mkDb(page, [
		['Beta', 'o0', ''],
		['Alpha', 'o0', ''],
		['Hidden', 'o2', ''],
	]);
	await mkGallery(page, f, {});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(3);
	// filter: only Backlog cards
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(f.status);
	await page.getByLabel('Filter value').selectOption('o0');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cards(page)).toHaveCount(2);
	await expect(page.getByText('Hidden', { exact: true })).toHaveCount(0);
	// sort: Name ascending orders the cards the same way the table does
	await page.getByRole('button', { name: '+ Sort' }).click();
	await page.getByLabel('Sort column').selectOption({ label: 'Name' });
	await page.getByLabel('Sort direction').selectOption('asc');
	await page.getByRole('button', { name: 'Sort', exact: true }).click();
	await expect(page.locator('.gal .ttl')).toHaveText(['Alpha', 'Beta']);
});

test('C7 empty: No records yet. + the toolbar New record; a filtered-empty view keeps its filter pills', async ({
	page,
}) => {
	// a real record first, so "filtered-empty" is a filter doing it, not an empty database
	const f = await mkDb(page, [['Will hide', 'o0', '']]);
	await mkGallery(page, f, {});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(1);
	// a filter that excludes the only record: the card goes, same copy, and the pill can still be removed
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption({ label: 'Name' });
	await page.getByLabel('Filter rule').selectOption('is_empty');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cards(page)).toHaveCount(0);
	await expect(page.getByText('No cards yet.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Remove filter: Name is empty' }).click();
	await expect(cards(page)).toHaveCount(1); // the pill really was removable
	// an empty database says the same line and keeps the toolbar action
	const empty = await mkDb(page, []);
	await mkGallery(page, empty, {});
	await page.goto(`/pages/${empty.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(page.getByText('No cards yet.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record', exact: true })).toBeVisible();
	await expect(cards(page)).toHaveCount(0);
});

test('C9 offline: New record is disabled with the helper and the gallery still renders', async ({ page }) => {
	const f = await mkDb(page, [['Offline card', 'o0', '']]);
	await mkGallery(page, f, {});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(1);
	await page.context().setOffline(true);
	await expect(page.getByRole('status').filter({ hasText: "You're offline" })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record', exact: true })).toBeDisabled();
	await expect(cards(page)).toHaveCount(1); // still rendered from the loaded data
	await page.context().setOffline(false);
	await expect(page.getByRole('button', { name: 'New record', exact: true })).toBeEnabled();
});

/** a second account with the invite code flow */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `galpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Gallery Partner');
	await p2.fill('#np', 'gal partner phrase');
	await p2.fill('#cp', 'gal partner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test('C9 a view-only share: no New record, no settings write, cards open only', async ({ page, browser }) => {
	const f = await mkDb(page, [['Shared card', 'o0', 'read me']]);
	await mkGallery(page, f, {});
	// the owner opens the record page first: a view-only viewer can only open an existing page
	const rec = (await api(page, 'POST', `/api/database-records/${f.ids[0]}/page`)).j as { pageId: string };
	expect(rec.pageId).toMatch(/^pg_/);
	const them = await partner(browser, page);
	try {
		expect(
			(
				await api(page, 'POST', `/api/shares/page/${f.pageId}`, {
					username: them.username,
					permission: 'view',
				})
			).s,
		).toBe(200);
		await them.p.goto(`/pages/${f.pageId}`);
		await them.p.getByText('Shared with you').waitFor();
		await them.p.getByRole('tab', { name: 'Gallery' }).click();
		await expect(them.p.locator('.gal .gcard')).toHaveCount(1);
		await expect(them.p.getByRole('button', { name: 'New record', exact: true })).toHaveCount(0);
		await expect(them.p.getByRole('button', { name: '+ Add view' })).toHaveCount(0);
		// settings stay visible but read-only
		await them.p.getByRole('button', { name: 'View settings' }).click();
		await expect(them.p.getByLabel('Card size')).toBeDisabled();
		await expect(them.p.getByLabel('Card shows 1')).toBeDisabled();
		// the card opens only
		await them.p.getByRole('button', { name: 'Open Shared card', exact: true }).click();
		await expect(them.p).toHaveURL(new RegExp(`/pages/${rec.pageId}$`));
		await expect(them.p.getByLabel('Page title')).toHaveValue('Shared card');
	} finally {
		await them.ctx.close();
	}
});

test.describe('route-mocked states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C6 the gallery asks for the 500-row cap and says Showing N of M when the view has more', async ({
		page,
	}) => {
		const f = await mkDb(page, [
			['One', 'o0', ''],
			['Two', 'o1', ''],
			['Three', 'o2', ''],
		]);
		await mkGallery(page, f, {});
		let saw500 = false;
		await page.route(
			(url) => url.pathname === `/api/databases/${f.dbId}`,
			async (route) => {
				const res = await route.fetch();
				const body = (await res.json()) as { database?: { total: number } };
				if (body.database && new URL(route.request().url()).searchParams.get('limit') === '500') {
					saw500 = true;
					body.database.total += 100; // a view larger than the window, without making 100 records
				}
				await route.fulfill({ response: res, json: body });
			},
		);
		await page.goto(`/pages/${f.pageId}`);
		await tab(page, 'Gallery').click();
		await expect(cards(page)).toHaveCount(3);
		expect(saw500).toBe(true);
		await expect(page.getByText('Showing 3 of 103')).toBeVisible();
	});

	test('C3 a cover image comes from /api/attachments/<id>; a 404 cover falls back to the icon', async ({
		page,
	}) => {
		const f = await mkDb(page, [['With cover', 'o0', '']]);
		const rec = (await api(page, 'POST', `/api/database-records/${f.ids[0]}/page`)).j as {
			pageId: string;
		};
		expect((await api(page, 'PATCH', `/api/pages/${rec.pageId}`, { revision: 1, icon: '🍿' })).s).toBe(200);
		await mkGallery(page, f, {});
		const cover = 'att_2222222222222222';
		// card 31 sets pages.cover_attachment_id; this card only draws it, so inject it into the DTO
		await page.route(
			(url) => url.pathname === `/api/databases/${f.dbId}`,
			async (route) => {
				const res = await route.fetch();
				const body = (await res.json()) as { database?: { rows: { coverId: string | null }[] } };
				if (body.database?.rows[0]) body.database.rows[0].coverId = cover;
				await route.fulfill({ response: res, json: body });
			},
		);
		const coverPath = (url: URL) => url.pathname === `/api/attachments/${cover}`;
		const png = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64',
		);
		await page.route(coverPath, (route) =>
			route.fulfill({ status: 200, contentType: 'image/png', body: png }),
		);
		await page.goto(`/pages/${f.pageId}`);
		await tab(page, 'Gallery').click();
		const img = cards(page).first().locator('img');
		await expect(img).toHaveAttribute('src', `/api/attachments/${cover}`);
		await expect(img).toHaveAttribute('loading', 'lazy');
		await expect(img).toBeVisible();
		// the same card with a refused cover: no broken image, the --ground + page icon fallback shows
		await page.unroute(coverPath);
		await page.route(coverPath, (route) =>
			route.fulfill({
				status: 404,
				contentType: 'application/json',
				body: '{"error":{"code":"not_found","message":"Not found"}}',
			}),
		);
		await page.reload();
		await tab(page, 'Gallery').click();
		await expect(cards(page).first().locator('img')).toHaveCount(0);
		await expect(cards(page).first().locator('.ico')).toHaveText('🍿');
	});

	test('C9 loading says Loading database…, a missing database is unavailable, other failures toast', async ({
		page,
	}) => {
		const f = await mkDb(page, [['Gone', 'o0', '']]);
		await mkGallery(page, f, {});
		const dbPath = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
		// loading: the ask is slow, so the state is on screen
		const slow = (route: import('@playwright/test').Route) =>
			new Promise((r) => setTimeout(r, 1200)).then(() => route.continue());
		await page.route(dbPath, slow);
		await page.goto(`/pages/${f.pageId}`);
		await expect(page.getByText('Loading database…')).toBeAttached(); // screen-reader status beside the skeleton (UX #533);
		await expect(page.getByRole('table')).toBeVisible(); // the default Table view arrives
		await page.unroute(dbPath, slow);
		await tab(page, 'Gallery').click();
		await expect(page.locator('.gal')).toBeVisible();
		// missing database
		const notFound = (route: import('@playwright/test').Route) =>
			route.fulfill({
				status: 404,
				contentType: 'application/json',
				body: '{"error":{"code":"not_found","message":"Not found"}}',
			});
		await page.route(dbPath, notFound);
		await page.reload();
		await expect(page.getByText('This database is unavailable.')).toBeVisible();
		await page.unroute(dbPath, notFound);
		// any other failure keeps the loaded page and shows the server message
		const broken = (route: import('@playwright/test').Route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: '{"error":{"code":"boom","message":"Disk full"}}',
			});
		await page.route(dbPath, broken);
		await page.reload();
		await expect(page.getByRole('alert')).toContainText('Disk full');
		await page.unroute(dbPath, broken);
	});
});

test('C10 every colour is a token: the gallery renders in light and dark', async ({ page }) => {
	const f = await mkDb(page, [
		['Light card', 'o0', 'one'],
		['Dark card', 'o1', 'two'],
	]);
	await mkGallery(page, f, {});
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Gallery').click();
	await expect(cards(page)).toHaveCount(2);
	const colors = () =>
		page.evaluate(() => {
			const el = (s: string) => document.querySelector(s) as HTMLElement;
			return {
				card: getComputedStyle(el('.gcard')).backgroundColor,
				cover: getComputedStyle(el('.cover')).backgroundColor,
				chip: getComputedStyle(el('.chip')).backgroundColor,
			};
		});
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.locator('.gal').screenshot({ path: 'test-results/v4-25-gallery-light.png' });
	const light = await colors();
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await page.locator('.gal').screenshot({ path: 'test-results/v4-25-gallery-dark.png' });
	const dark = await colors();
	expect(light.card).not.toBe(dark.card);
	expect(light.cover).not.toBe(dark.cover);
	expect(light.chip).not.toBe(dark.chip);
});
