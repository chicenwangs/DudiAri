// Card 23 (D-V4-35, DESIGN §2.7, §3, boards D-DB1 / D-DB4): database board view on desktop — the + view picker
// (Table · Board only), ⚙ view settings (Group by + Card shows saved in config_json), columns in option order +
// a last "No value", card chips, ⋯ Open / Move to ▸ / Delete, + New, drag and ⋯ both moving with an undo, the
// view's filter deciding the cards, the 500-row ask with "Showing N of M", and the empty, error, read-only and
// edit-share states in both themes.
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
const PRIOS = [
	{ id: 'p0', label: 'High', color: 'exam' },
	{ id: 'p1', label: 'Low', color: 'none' },
];

type Fixture = {
	dbId: string;
	pageId: string;
	title: string;
	titleId: string;
	status: string;
	prio: string;
	note: string;
};

async function addProp(
	page: Page,
	dbId: string,
	name: string,
	type: string,
	options?: { id: string; label: string; color: string }[],
) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/properties`, {
		name,
		type,
		config: options ? { options } : {},
	});
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { prop: { id: string } }).prop.id;
}
async function addRecord(page: Page, dbId: string, values: Record<string, unknown>) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { row: { id: string } }).row.id;
}
/** a database page with Title + Status (3 options) + Priority (2) + Note; the first view is the table */
async function mkDb(
	page: Page,
	records: [string, string | null, string | null, string][] = [],
): Promise<Fixture> {
	const title = `Board ${stamp()}`;
	const r = await api(page, 'POST', '/api/databases', { title });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const { id: dbId, pageId } = (r.j as { database: { id: string; pageId: string } }).database;
	const g = await api(page, 'GET', `/api/databases/${dbId}`);
	const titleId = (g.j as { database: { props: { id: string }[] } }).database.props[0]?.id as string;
	const status = await addProp(page, dbId, 'Status', 'select', OPTIONS);
	const prio = await addProp(page, dbId, 'Priority', 'select', PRIOS);
	const note = await addProp(page, dbId, 'Note', 'text');
	for (const [t, s, p, n] of records)
		await addRecord(page, dbId, {
			[titleId]: t,
			...(s ? { [status]: s } : {}),
			...(p ? { [prio]: p } : {}),
			...(n ? { [note]: n } : {}),
		});
	return { dbId, pageId, title, titleId, status, prio, note };
}
/** a board view through the API (tests that do not exercise the picker itself) */
async function mkBoard(page: Page, f: Fixture, config: Record<string, unknown> = {}) {
	const r = await api(page, 'POST', `/api/databases/${f.dbId}/views`, { name: 'Board', type: 'board' });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const id = (r.j as { view: { id: string } }).view.id;
	const c = await api(page, 'PATCH', `/api/database-views/${id}`, { config });
	expect(c.s, JSON.stringify(c.j)).toBe(200);
	return id;
}
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const col = (page: Page, label: string) => page.locator(`.col[data-column="${label}"]`);
const cards = (page: Page, label: string) => col(page, label).locator('article.card');
const count = (page: Page, label: string) => col(page, label).locator('.n');
const toast = (page: Page, text: string | RegExp) =>
	page.getByRole('status').filter({ hasText: text }).first();

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 + opens a Table · Board picker; the chosen type is stored and the tab survives a reload', async ({
	page,
}) => {
	const f = await mkDb(page, [['Offline sync', 'o0', 'p0', 'sync']]);
	await page.goto(`/pages/${f.pageId}`);
	await expect(page.locator('.col article.card')).toHaveCount(0); // table view
	await expect(page.getByRole('table')).toBeVisible();
	// the picker: name field + exactly Table and Board (D-V4-35: calendar/gallery come in cards 24/25)
	await page.getByRole('button', { name: '+ Add view' }).click();
	const pick = page.getByRole('group', { name: 'New view' });
	await expect(pick).toBeVisible();
	await expect(pick.getByRole('button', { name: 'Table' })).toBeVisible();
	await expect(pick.getByRole('button', { name: 'Board' })).toBeVisible();
	await expect(pick.getByRole('button', { name: 'Calendar' })).toBeVisible(); // card 24 joins the picker
	await expect(pick.getByRole('button')).toHaveCount(5); // Table, Board, Calendar, Gallery, Add view
	await expect(pick.getByLabel('View name')).toBeVisible();
	await pick.getByRole('button', { name: 'Board' }).click();
	await pick.getByLabel('View name').fill('Board');
	await pick.getByRole('button', { name: 'Add view' }).click();
	// the view's type decides the layout
	await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true');
	await expect(col(page, 'Backlog')).toBeVisible();
	await expect(col(page, 'No value')).toBeVisible();
	// the type is a real column: a reload still lists (and opens) the board
	await page.reload();
	await expect(tab(page, '▦ Board')).toBeVisible();
	const db = (await api(page, 'GET', `/api/databases/${f.dbId}`)).j as {
		database: { views: { name: string; type: string }[] };
	};
	expect(db.database.views.find((v) => v.name === 'Board')?.type).toBe('board');
	await tab(page, '▦ Board').click();
	await expect(col(page, 'Doing')).toBeVisible();
	// switching back is still the table
	await tab(page, '▤ Table').click();
	await expect(page.getByRole('table')).toBeVisible();
	await expect(page.locator('.col article.card')).toHaveCount(0);
});

test('C2 ⚙ has Group by (selects only) and Card shows (two picks); both save in config_json and survive a reload', async ({
	page,
}) => {
	const f = await mkDb(page, [['Task', 'o0', 'p0', 'hello']]);
	const view = await mkBoard(page, f);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(col(page, 'Backlog')).toBeVisible();
	await page.getByRole('button', { name: 'View settings' }).click();
	const panel = page.getByRole('group', { name: 'View settings' });
	await expect(panel).toBeVisible();
	await expect(panel.getByLabel('Group by')).toBeVisible();
	await expect(panel.getByLabel('Card shows 1')).toBeVisible();
	await expect(panel.getByLabel('Card shows 2')).toBeVisible();
	// select properties only, in property order
	expect(await panel.getByLabel('Group by').locator('option').allInnerTexts()).toEqual([
		'Status',
		'Priority',
	]);
	// defaults: first select + the first two non-title properties
	expect(await panel.getByLabel('Group by').inputValue()).toBe(f.status);
	expect(await panel.getByLabel('Card shows 1').inputValue()).toBe(f.status);
	expect(await panel.getByLabel('Card shows 2').inputValue()).toBe(f.prio);
	// change both: the columns regroup and the chips follow, no reload of the page
	await panel.getByLabel('Group by').selectOption(f.prio);
	await expect(col(page, 'High')).toBeVisible();
	await expect(col(page, 'Backlog')).toHaveCount(0);
	await panel.getByLabel('Card shows 1').selectOption(f.note);
	await expect(cards(page, 'High').first()).toContainText('hello');
	const saved = (await api(page, 'GET', `/api/databases/${f.dbId}`)).j as {
		database: { views: { id: string; config: Record<string, unknown> }[] };
	};
	const cfg = saved.database.views.find((v) => v.id === view)?.config;
	expect(cfg?.groupBy).toBe(f.prio);
	expect(cfg?.cardProps).toEqual([f.note, f.prio]);
	// a real reload shows the same settings
	await page.reload();
	await tab(page, 'Board').click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Group by')).toHaveValue(f.prio);
	await expect(page.getByLabel('Card shows 1')).toHaveValue(f.note);
});

test('C3 one column per option in property order + a last No value, header dot/name/count, 260 px, no scrollbar', async ({
	page,
}) => {
	const f = await mkDb(page, [
		['A', 'o0', 'p0', ''],
		['B', 'o0', 'p1', ''],
		['C', 'o1', 'p0', ''],
		['D', null, null, ''],
	]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio, f.note] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(col(page, 'Backlog')).toBeVisible();
	expect(await page.locator('.ch .nm').allInnerTexts()).toEqual(['Backlog', 'Doing', 'Done', 'No value']);
	expect(await page.locator('.ch .n').allInnerTexts()).toEqual(['2', '1', '0', '1']);
	// header = colour dot + name + count
	const dot = col(page, 'Backlog').locator('.dot');
	expect(await dot.evaluate((n) => getComputedStyle(n).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
	expect(await col(page, 'Backlog').locator('.ch').innerText()).toContain('Backlog');
	// 260 px columns, horizontal scrolling and no visible scrollbar
	const box = await col(page, 'Backlog').boundingBox();
	expect(Math.round(box?.width ?? 0)).toBe(260);
	const bar = await page.locator('.cols').evaluate((n) => getComputedStyle(n).scrollbarWidth);
	expect(bar).toBe('none');
});

test('C4 a card = title + the two chips; ⋯ = Open · Move to ▸ · Delete; Open opens the record page', async ({
	page,
}) => {
	const f = await mkDb(page, [['Ship it', 'o1', 'p0', 'urgent']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio, f.note] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	const card = cards(page, 'Doing').first();
	await expect(card.getByRole('button', { name: 'Open Ship it' })).toBeVisible();
	await expect(card.locator('.chip')).toHaveText(['High', 'urgent']);
	// the menu order: Open, Move to ▸, Delete
	await card.getByRole('button', { name: 'Card actions for Ship it' }).click();
	const menu = page.getByRole('menu', { name: 'Card Ship it' });
	await expect(menu).toBeVisible();
	expect((await menu.getByRole('menuitem').allInnerTexts()).map((s) => s.trim())).toEqual([
		'Open',
		'Move to ▸',
		'Delete',
	]);
	// Open opens the record page (the same path the table uses)
	await menu.getByRole('menuitem', { name: 'Open' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/(?!${f.pageId}$)pg_`));
	await expect(page.getByLabel('Page title')).toHaveValue('Ship it');
});

test('C4 the whole card body opens the record; a chip is a label, not a link', async ({ page }) => {
	const f = await mkDb(page, [['Body click', 'o0', 'p0', 'chip']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio, f.note] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	const card = cards(page, 'Backlog').first();
	// the card's own padding, outside the title button: D-V4-35 "clicking the card body opens the record page"
	await card.click({ position: { x: 3, y: 3 } });
	await expect(page).toHaveURL(new RegExp(`/pages/(?!${f.pageId}$)pg_`));
	await expect(page.getByLabel('Page title')).toHaveValue('Body click');
	// a chip stays a label: no navigation
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await cards(page, 'Backlog').first().locator('.chip').first().click();
	await expect(page).toHaveURL(new RegExp(`/pages/${f.pageId}$`));
});

test('C4 Delete keeps the table confirm and Trash behaviour', async ({ page }) => {
	const f = await mkDb(page, [['Doomed', 'o1', 'p1', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	// make its page first, so the Trash claim is real
	await cards(page, 'Doing').first().getByRole('button', { name: 'Card actions for Doomed' }).click();
	await page.getByRole('menuitem', { name: 'Open' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/(?!${f.pageId}$)pg_`));
	await page.getByLabel('Page title').waitFor();
	await page.goBack();
	await tab(page, 'Board').click();
	await cards(page, 'Doing').first().getByRole('button', { name: 'Card actions for Doomed' }).click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	const dlg = page.getByRole('alertdialog');
	await expect(dlg).toContainText('Delete "Doomed"?');
	await expect(dlg).toContainText('goes to Trash');
	await dlg.getByRole('button', { name: 'Delete' }).click();
	await expect(cards(page, 'Doing')).toHaveCount(0);
	await page.goto('/pages/trash');
	await expect(page.getByText('Doomed').first()).toBeVisible();
});

test('C5 + New at a column bottom creates a record with that option, and the card shows without a reload', async ({
	page,
}) => {
	const f = await mkDb(page, []);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	const url = page.url();
	await col(page, 'Doing').getByRole('button', { name: '+ New' }).click();
	await expect(cards(page, 'Doing')).toHaveCount(1);
	await expect(cards(page, 'Doing').first()).toContainText('Untitled');
	await expect(count(page, 'Doing')).toHaveText('1');
	expect(page.url()).toBe(url); // no navigation, no reload
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows[0]?.values[f.status]).toBe('o1');
	// "No value" leaves the property empty
	await col(page, 'No value').getByRole('button', { name: '+ New' }).click();
	await expect(cards(page, 'No value')).toHaveCount(1);
});

test('C6 ⋯ Move to ▸ writes the select value, both counts change and the toast reads Moved to Doing', async ({
	page,
}) => {
	const f = await mkDb(page, [['Move me', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await cards(page, 'Backlog').first().getByRole('button', { name: 'Card actions for Move me' }).click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: 'Move to Doing' }).click();
	await expect(toast(page, 'Moved to Doing')).toBeVisible();
	await expect(cards(page, 'Doing')).toHaveCount(1);
	await expect(cards(page, 'Backlog')).toHaveCount(0);
	await expect(count(page, 'Backlog')).toHaveText('0');
	await expect(count(page, 'Doing')).toHaveText('1');
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows[0]?.values[f.status]).toBe('o1');
});

test('C7 dragging a card onto another column performs the same write and toast', async ({ page }) => {
	const f = await mkDb(page, [['Drag me', 'o0', 'p1', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await cards(page, 'Backlog').first().dragTo(col(page, 'Done'));
	await expect(toast(page, 'Moved to Done')).toBeVisible();
	await expect(cards(page, 'Done')).toHaveCount(1);
	await expect(count(page, 'Backlog')).toHaveText('0');
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows[0]?.values[f.status]).toBe('o2');
});

test('C8 Undo puts the old value back and restores the counts; + New Undo removes the created card', async ({
	page,
}) => {
	const f = await mkDb(page, [['Come back', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await cards(page, 'Backlog').first().getByRole('button', { name: 'Card actions for Come back' }).click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
	await expect(cards(page, 'Done')).toHaveCount(1);
	await toast(page, 'Moved to Done').getByRole('button', { name: 'Undo' }).click();
	await expect(cards(page, 'Backlog')).toHaveCount(1);
	await expect(cards(page, 'Done')).toHaveCount(0);
	await expect(count(page, 'Backlog')).toHaveText('1');
	// + New shows Undo too, and Undo removes the card
	await col(page, 'Doing').getByRole('button', { name: '+ New' }).click();
	await expect(cards(page, 'Doing')).toHaveCount(1);
	await toast(page, 'Item added').getByRole('button', { name: 'Undo' }).click();
	await expect(cards(page, 'Doing')).toHaveCount(0);
	await expect(count(page, 'Doing')).toHaveText('0');
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows).toHaveLength(1);
	expect(rows.database.rows[0]?.values[f.status]).toBe('o0');
});

test('C8 Undo still restores a move after the board reloaded in between', async ({ page }) => {
	const f = await mkDb(page, [['Reloaded', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await cards(page, 'Backlog').first().getByRole('button', { name: 'Card actions for Reloaded' }).click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
	await expect(cards(page, 'Done')).toHaveCount(1);
	// any reload (a tab switch re-reads the database) replaces the row objects the toast closed over
	await tab(page, 'Table').click();
	await tab(page, 'Board').click();
	await expect(cards(page, 'Done')).toHaveCount(1);
	await toast(page, 'Moved to Done').getByRole('button', { name: 'Undo' }).click();
	await expect(cards(page, 'Backlog')).toHaveCount(1);
	await expect(cards(page, 'Done')).toHaveCount(0);
	await expect(count(page, 'Backlog')).toHaveText('1');
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows[0]?.values[f.status]).toBe('o0');
});

test('C8 undoing a move whose stored option is stale puts the stored value back', async ({ page }) => {
	const f = await mkDb(page, [['Stale', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	// drop the option the record still stores: D-19 flags the value and the card joins "No value"
	const cut = await api(page, 'PATCH', `/api/database-properties/${f.status}`, {
		config: { options: [OPTIONS[1], OPTIONS[2]] },
		confirm: true,
	});
	expect(cut.s, JSON.stringify(cut.j)).toBe(200);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(cards(page, 'No value')).toHaveCount(1);
	await cards(page, 'No value').first().getByRole('button', { name: 'Card actions for Stale' }).click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
	await expect(cards(page, 'Done')).toHaveCount(1);
	// the old value is no longer an option: Undo restores the row exactly, still in No value
	await toast(page, 'Moved to Done').getByRole('button', { name: 'Undo' }).click();
	await expect(cards(page, 'No value')).toHaveCount(1);
	await expect(cards(page, 'Done')).toHaveCount(0);
	await expect(page.getByRole('alert')).toHaveCount(0);
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows[0]?.values[f.status]).toBe('o0');
});

test('C9 the view filter decides which cards exist and every count equals its visible cards', async ({
	page,
}) => {
	const f = await mkDb(page, [
		['High one', 'o0', 'p0', ''],
		['Low one', 'o0', 'p1', ''],
		['High two', 'o1', 'p0', ''],
	]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(page.locator('.col article.card')).toHaveCount(3);
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(f.prio);
	await page.getByLabel('Filter value').selectOption('p0');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(page.locator('.col article.card')).toHaveCount(2);
	await expect(cards(page, 'Backlog')).toHaveCount(1);
	await expect(cards(page, 'Doing')).toHaveCount(1);
	await expect(cards(page, 'Done')).toHaveCount(0);
	expect(await page.locator('.ch .n').allInnerTexts()).toEqual(['1', '1', '0', '0']);
});

test('C9 a card moved out of the view filter leaves the board and the counts stay honest', async ({
	page,
}) => {
	const f = await mkDb(page, [
		['Stays', 'o0', 'p0', ''],
		['Leaves', 'o0', 'p0', ''],
	]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(f.status);
	await page.getByLabel('Filter value').selectOption('o0');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cards(page, 'Backlog')).toHaveCount(2);
	await cards(page, 'Backlog')
		.filter({ hasText: 'Leaves' })
		.getByRole('button', { name: 'Card actions for Leaves' })
		.click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: 'Move to Done' }).click();
	await expect(toast(page, 'Moved to Done')).toBeVisible();
	// the write re-reads the filtered view: the moved card no longer matches, so it gets no card anywhere
	await expect(cards(page, 'Backlog')).toHaveCount(1);
	await expect(cards(page, 'Done')).toHaveCount(0);
	await expect(cards(page, 'No value')).toHaveCount(0);
	await expect(count(page, 'Backlog')).toHaveText('1');
	await expect(count(page, 'Done')).toHaveText('0');
	const rows = (await api(page, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
		database: { rows: { values: Record<string, unknown> }[] };
	};
	expect(rows.database.rows.find((r) => r.values[f.status] === 'o2')).toBeTruthy();
});

// the offline service worker answers /api/ GETs itself, so page.route never sees them; only the two
// route-mocked state tests block it, every other test runs the shipped service worker
test.describe('route-mocked states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C10 the board asks for the 500-row cap and says Showing N of M when the view has more', async ({
		page,
	}) => {
		const f = await mkDb(page, [
			['One', 'o0', 'p0', ''],
			['Two', 'o1', 'p0', ''],
			['Three', null, 'p0', ''],
		]);
		await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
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
		await tab(page, 'Board').click();
		await expect(col(page, 'Backlog')).toBeVisible();
		expect(saw500).toBe(true);
		await expect(page.getByText('Showing 3 of 103')).toBeVisible();
	});

	test('C12 a missing database says it is unavailable; another failure shows the error toast', async ({
		page,
	}) => {
		const f = await mkDb(page, [['Gone', 'o0', 'p0', '']]);
		await mkBoard(page, f, { groupBy: f.status });
		const dbPath = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
		const notFound = (route: import('@playwright/test').Route) =>
			route.fulfill({
				status: 404,
				contentType: 'application/json',
				body: '{"error":{"code":"not_found","message":"Not found"}}',
			});
		await page.route(dbPath, notFound);
		await page.goto(`/pages/${f.pageId}`);
		await expect(page.getByText('This database is unavailable.')).toBeVisible();
		await page.unroute(dbPath, notFound);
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

	test('#569 a failed load shows the message and Retry, and Retry loads it', async ({ page }) => {
		const f = await mkDb(page, [['One', 'o0', 'p0', '']]);
		const dbPath = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
		const broken = (route: import('@playwright/test').Route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: '{"error":{"code":"boom","message":"Disk full"}}',
			});
		await page.route(dbPath, broken);
		await page.goto(`/pages/${f.pageId}`);
		await expect(page.locator('.dbv.alert')).toContainText('Disk full');
		await page.unroute(dbPath, broken);
		await page.getByRole('button', { name: 'Retry' }).click();
		await expect(page.getByRole('table')).toBeVisible();
	});

	test('#593 a new record whose reply was lost is visible before another click', async ({ page }) => {
		const f = await mkDb(page, [['One', 'o0', 'p0', '']]);
		await mkBoard(page, f, { groupBy: f.status });
		let once = true;
		await page.route('**/api/databases/*/records', async (route) => {
			if (route.request().method() !== 'POST' || !once) return route.continue();
			once = false;
			await route.fetch(); // the row is created on the server
			await route.abort(); // ... but the reply never arrives
		});
		await page.goto(`/pages/${f.pageId}`);
		await tab(page, 'Board').click();
		await col(page, 'Backlog').getByRole('button', { name: '+ New' }).click();
		await expect(page.locator('.toast')).toBeVisible(); // the error toast
		const rows = ((await api(page, 'GET', `/api/databases/${f.dbId}`)).j as { database: { rows: unknown[] } })
			.database.rows.length;
		expect(rows).toBe(2); // the server did create it
		await expect(cards(page, 'Backlog')).toHaveCount(2); // the reload shows the row that was created
	});

	test('#602 editing a filtered cell re-applies the filter', async ({ page }) => {
		const f = await mkDb(page, [
			['One', 'o0', 'p0', ''],
			['Two', 'o0', 'p0', ''],
		]);
		const db = (await api(page, 'GET', `/api/databases/${f.dbId}`)).j as {
			database: { viewId: string };
		};
		await api(page, 'PATCH', `/api/database-views/${db.database.viewId}`, {
			config: { filters: [{ prop: f.titleId, op: 'is', value: 'One' }] },
		});
		await page.goto(`/pages/${f.pageId}`);
		await expect(page.locator('td.ttl input')).toHaveCount(1);
		const cell = page.locator('td.ttl input').first();
		await cell.fill('Three');
		await cell.press('Enter');
		await expect(page.locator('td.ttl input')).toHaveCount(0); // no longer matches "is One"
	});
});

test('C12 no select property: the copy and Add a Status column, which adds it in one click', async ({
	page,
}) => {
	const title = `Board ${stamp()}`;
	const r = await api(page, 'POST', '/api/databases', { title });
	const { id: dbId, pageId } = (r.j as { database: { id: string; pageId: string } }).database;
	await mkBoard(page, { dbId, pageId, title, titleId: '', status: '', prio: '', note: '' });
	await page.goto(`/pages/${pageId}`);
	await tab(page, 'Board').click();
	await expect(page.getByText('A board needs a column to sort cards by, like Status.')).toBeVisible();
	await expect(col(page, 'No value')).toHaveCount(0);
	await page.getByRole('button', { name: 'Add a Status column' }).click();
	// the new select becomes the group: one "No value" column with the record-free count
	await expect(col(page, 'No value')).toBeVisible();
	await expect(count(page, 'No value')).toHaveText('0');
});

test('C12 offline disables + New, the drag and Move to; the helper says You are offline', async ({
	page,
}) => {
	const f = await mkDb(page, [['Cold', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(cards(page, 'Backlog')).toHaveCount(1);
	// the real service worker is in charge here (this file only blocks it for the route-mocked states)
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
	await page.context().setOffline(true);
	await expect(page.getByText("You're offline")).toBeVisible();
	await expect(col(page, 'Backlog').getByRole('button', { name: '+ New' })).toBeDisabled();
	await cards(page, 'Backlog').first().getByRole('button', { name: 'Card actions for Cold' }).click();
	await expect(page.getByRole('menuitem', { name: 'Open' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Move to ▸' })).toHaveCount(0);
	await page.context().setOffline(false);
	await expect(page.getByText("You're offline")).toHaveCount(0);
	await expect(col(page, 'Backlog').getByRole('button', { name: '+ New' })).toBeEnabled();
});

/** a second account, the way the e2e suite makes one: invite-only for a moment, one code, then /signup */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `bdpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Board Partner');
	await p2.fill('#np', 'board partner phrase');
	await p2.fill('#cp', 'board partner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test('C12 a view-only share has no database write control; Open lights up only for a record that already has a page', async ({
	page,
	browser,
}) => {
	const f = await mkDb(page);
	const opened = await addRecord(page, f.dbId, {
		[f.titleId]: 'Opened card',
		[f.status]: 'o0',
		[f.prio]: 'p0',
	});
	await addRecord(page, f.dbId, { [f.titleId]: 'Never card', [f.status]: 'o0' });
	// the owner opens one record's page; a view-only viewer cannot create one (the route needs edit)
	const rec = (await api(page, 'POST', `/api/database-records/${opened}/page`)).j as { pageId: string };
	expect(rec.pageId).toMatch(/^pg_/);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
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
		const db = them.p.locator('section.dbv').first();
		await expect(db).toBeVisible();
		// the database title is text, not an input
		await expect(db.getByLabel('Database name')).toHaveCount(0);
		await expect(db.locator('p.dbtitle')).toHaveText(f.title);
		// no view or schema control
		for (const name of ['+ Add view', 'Rename view', 'Delete view']) {
			await expect(db.getByRole('button', { name })).toHaveCount(0);
		}
		for (const name of ['+ Filter', '+ Sort', '+ Column', 'Show/hide columns', 'New record']) {
			await expect(db.getByRole('button', { name, exact: true })).toHaveCount(0);
		}
		// the table: no cell editors, no row delete; Open only where the record already has a page
		await db.getByRole('tab', { name: /Table/ }).click();
		await expect(db.locator('table')).toBeVisible();
		await expect(db.getByLabel('Name of Opened card')).toHaveCount(0);
		await expect(db.getByLabel('Status of Opened card')).toHaveCount(0);
		await expect(db.getByRole('button', { name: 'Column Name' })).toHaveCount(0);
		await expect(db.getByRole('button', { name: 'Add property' })).toHaveCount(0);
		await expect(db.getByRole('button', { name: 'Delete Opened card' })).toHaveCount(0);
		await expect(db.getByRole('button', { name: 'Open Opened card as page' })).toBeEnabled();
		await expect(db.getByRole('button', { name: 'Open Never card as page' })).toBeDisabled();
		await expect(db.getByText('+ New record')).toHaveCount(0);
		// the board: a never-opened record has no enabled Open (title, card body, ⋯); settings read-only
		await db.getByRole('tab', { name: /Board/ }).click();
		const openedCard = them.p.locator('.col article.card').filter({ hasText: 'Opened card' });
		const neverCard = them.p.locator('.col article.card').filter({ hasText: 'Never card' });
		await expect(them.p.locator('.col article.card')).toHaveCount(2);
		await expect(them.p.getByRole('button', { name: '+ New' })).toHaveCount(0);
		await expect(openedCard).toHaveAttribute('draggable', 'false');
		await expect(openedCard.getByRole('button', { name: 'Open Opened card' })).toBeEnabled();
		await expect(neverCard.getByRole('button', { name: 'Open Never card' })).toBeDisabled();
		await neverCard.getByRole('button', { name: 'Card actions for Never card' }).click();
		const neverMenu = them.p.getByRole('menu', { name: 'Card Never card' });
		expect(await neverMenu.getByRole('menuitem').allInnerTexts()).toEqual(['Open']);
		await expect(neverMenu.getByRole('menuitem', { name: 'Open' })).toBeDisabled();
		await them.p.keyboard.press('Escape');
		// a click on the card body of a never-opened record stays put
		await neverCard.click({ position: { x: 3, y: 3 } });
		await expect(them.p).toHaveURL(new RegExp(`/pages/${f.pageId}$`));
		await db.getByRole('button', { name: 'View settings' }).click();
		await expect(them.p.getByLabel('Group by')).toBeDisabled();
		await expect(them.p.getByLabel('Card shows 1')).toBeDisabled();
		await expect(them.p.getByLabel('Card shows 2')).toBeDisabled();
		// the record page the owner already made opens for real, with the same read-only values
		await openedCard.getByRole('button', { name: 'Open Opened card' }).click();
		await expect(them.p).toHaveURL(new RegExp(`/pages/${rec.pageId}$`));
		await expect(them.p.getByLabel('Page title')).toHaveValue('Opened card');
		await expect(them.p.getByRole('combobox', { name: 'Status' })).toHaveCount(0);
		await expect(them.p.getByRole('combobox', { name: 'Priority' })).toHaveCount(0);
		await expect(them.p.getByRole('textbox', { name: 'Note' })).toHaveCount(0);
		await expect(them.p.getByText('Backlog', { exact: true })).toBeVisible();
	} finally {
		await them.ctx.close();
	}
});

test('C12 an edit share writes records but not the view or the schema', async ({ page, browser }) => {
	const f = await mkDb(page, [['Edit me', 'o0', 'p0', '']]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio] });
	const them = await partner(browser, page);
	try {
		expect(
			(
				await api(page, 'POST', `/api/shares/page/${f.pageId}`, {
					username: them.username,
					permission: 'edit',
				})
			).s,
		).toBe(200);
		await them.p.goto(`/pages/${f.pageId}`);
		await them.p.getByText('you can edit').waitFor();
		const db = them.p.locator('section.dbv').first();
		await expect(db).toBeVisible();
		// view/schema writes are owner-only, so their controls are gone
		await expect(db.getByLabel('Database name')).toHaveCount(0);
		for (const name of ['+ Add view', 'Rename view', 'Delete view', 'View settings']) {
			await expect(db.getByRole('button', { name })).toHaveCount(0);
		}
		for (const name of ['+ Filter', '+ Sort', '+ Column', 'Show/hide columns']) {
			await expect(db.getByRole('button', { name, exact: true })).toHaveCount(0);
		}
		// records are writable: a cell edits and saves
		await db.getByRole('tab', { name: /Table/ }).click();
		await expect(db.getByRole('button', { name: 'New record', exact: true })).toBeVisible();
		await expect(db.getByRole('button', { name: 'Delete Edit me' })).toBeVisible();
		const cell = db.getByLabel('Name of Edit me');
		await cell.fill('Edited by share');
		await cell.press('Enter');
		await expect
			.poll(async () => {
				const r = (await api(them.p, 'GET', `/api/databases/${f.dbId}?limit=500`)).j as {
					database: { rows: { values: Record<string, unknown> }[] };
				};
				return r.database.rows.map((row) => row.values[f.titleId]);
			})
			.toEqual(['Edited by share']);
		// the board writes too: + New exists and ⋯ Move to ▸ moves the card
		await db.getByRole('tab', { name: /Board/ }).click();
		await expect(them.p.getByRole('button', { name: '+ New' }).first()).toBeVisible();
		await them.p
			.locator('.col[data-column="Backlog"] article.card')
			.getByRole('button', { name: 'Card actions for Edited by share' })
			.click();
		const menu = them.p.getByRole('menu', { name: 'Card Edited by share' });
		await menu.getByRole('menuitem', { name: 'Move to ▸' }).click();
		await menu.getByRole('menuitem', { name: 'Move to Done' }).click();
		await expect(them.p.getByRole('status').filter({ hasText: 'Moved to Done' }).first()).toBeVisible();
		await expect(them.p.locator('.col[data-column="Done"] article.card')).toHaveCount(1);
	} finally {
		await them.ctx.close();
	}
});

async function cardColors(page: Page) {
	return page.evaluate(() => {
		const card = document.querySelector('.col .card') as HTMLElement;
		const col = document.querySelector('.col') as HTMLElement;
		return {
			card: getComputedStyle(card).backgroundColor,
			col: getComputedStyle(col).backgroundColor,
		};
	});
}

test('C13 every colour is a token: the board renders in light and dark', async ({ page }) => {
	const f = await mkDb(page, [
		['Light card', 'o0', 'p0', 'chip'],
		['Dark card', 'o1', 'p1', 'chip'],
	]);
	await mkBoard(page, f, { groupBy: f.status, cardProps: [f.prio, f.note] });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Board').click();
	await expect(col(page, 'Backlog')).toBeVisible();
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.screenshot({ path: 'test-results/v4-23-board-light.png' });
	const light = await cardColors(page);
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await page.screenshot({ path: 'test-results/v4-23-board-dark.png' });
	const dark = await cardColors(page);
	// the card and the column paint from tokens, so the two themes differ
	expect(light.card).not.toBe(dark.card);
	expect(light.col).not.toBe(dark.col);
});
