// Blind tests for card 24 (database calendar view) on desktop, from its Done-when lines only:
// C1 (Calendar in the + picker, view_type 'calendar' survives a reload, ⚙ offers only Date property with date
// properties only, the pick saves to config_json, no date property offers Add a date property), C2 (seven
// columns, weekday header, month title + ‹ Today ›, current month on open), C3 (a chip on its stored day, another
// month absent, an impossible date is refused), C4 (an empty-day click creates a record dated that day, chip
// appears, the record is not opened), C5 (220 px No date rail, rows open the record page), C6 (‹ Today › steps
// months, chips re-render, a create lands in the shown month), C7 (no leak into /month /week /today, the calendar
// API or /api/native), C8 (filter and sort decide the chips and the No date count), C9 (Created · Undo deletes,
// a double click is one record), C11 (loading, empty, no date property, stale property, unavailable, offline,
// read-only), C12 (tokens only, a light and a dark screenshot). No builder test was opened.
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { tryLogin } from '../signin';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind24 ';
const TZ = 'Asia/Kuala_Lumpur';

let page: Page;
let partner: Page;
let partnerUser = '';
const made = new Set<string>();
const partnerMade = new Set<string>();

// ---------- dates (pure, Asia/Kuala_Lumpur, never new Date('YYYY-MM-DD')) ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']; // prettier-ignore
const todayKey = () =>
	new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); // prettier-ignore
const ymd = (d: string) => d.split('-').map(Number) as [number, number, number];
const makeDate = (y: number, m: number, d: number) =>
	new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
function addMonths(date: string, n: number): string {
	const [y, m, d] = ymd(date);
	const total = y * 12 + (m - 1) + n;
	const ty = Math.floor(total / 12);
	const tm = total - ty * 12;
	const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
	return makeDate(ty, tm + 1, Math.min(d, last));
}
const monthKey = (d: string) => d.slice(0, 7);
const monthLabel = (d: string) => {
	const [y, m] = ymd(d);
	return `${MONTHS[m - 1]} ${y}`;
};
const dayIn = (monthBase: string, day: number) => {
	const [y, m] = ymd(monthBase);
	return makeDate(y, m, day);
};

// ---------- API ----------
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
interface DbProp {
	id: string;
	name: string;
	type: string;
}
interface DbView {
	id: string;
	name: string;
	type: string;
	config: { dateProp?: string; filters?: unknown[]; sort?: unknown };
}
interface Db {
	id: string;
	pageId: string;
	props: DbProp[];
	views: DbView[];
	viewId: string;
	rows: { id: string; pageId: string | null; values: Record<string, unknown> }[];
	total: number;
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

async function makePage(title: string, p: Page = page): Promise<{ id: string; title: string }> {
	const r = await api(p, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: { id: string; title: string } }).page;
	made.add(created.id);
	return created;
}
const getDb = async (dbId: string): Promise<Db> =>
	((await api(page, 'GET', `/api/databases/${dbId}`)).json as { database: Db }).database;

/** a page holding one database block, with the named properties; returns the ids the tests drive */
async function dbPage(label: string, props: { name: string; type: string }[] = []) {
	const p = await makePage(PREFIX + label);
	const created = await api(page, 'POST', '/api/databases', { pageId: p.id, title: PREFIX + 'db ' + label });
	expect(created.status, JSON.stringify(created.json)).toBe(201);
	const dbId = (created.json as { database: { id: string } }).database.id;
	// creating on a page does not add the block; write it into the page doc
	const doc = { type: 'doc', content: [{ type: 'database', attrs: { databaseId: dbId } }] };
	const saved = await api(page, 'PATCH', `/api/pages/${p.id}`, { revision: 1, doc });
	expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	const ids: Record<string, DbProp> = {};
	for (const pr of props) {
		const a = await api(page, 'POST', `/api/databases/${dbId}/properties`, {
			name: pr.name,
			type: pr.type,
			config: {},
		});
		expect(a.status, JSON.stringify(a.json)).toBe(201);
		ids[pr.name] = (a.json as { prop: DbProp }).prop;
	}
	const d = await getDb(dbId);
	return { pageId: p.id, dbId, props: ids, titleProp: d.props.find((x) => x.type === 'title')?.id as string };
}
async function addRecord(dbId: string, values: Record<string, unknown>) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	return (r.json as { row: { id: string; values: Record<string, unknown> } }).row;
}
/** a calendar view through the API (the picker is C1's job), optionally pointing at a date property */
async function calView(dbId: string, dateProp?: string): Promise<DbView> {
	const r = await api(page, 'POST', `/api/databases/${dbId}/views`, { name: 'Calendar', type: 'calendar' });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const view = (r.json as { view: DbView }).view;
	if (dateProp) {
		const set = await api(page, 'PATCH', `/api/database-views/${view.id}`, { config: { dateProp } });
		expect(set.status, JSON.stringify(set.json)).toBe(200);
	}
	return view;
}

// ---------- the calendar on screen ----------
const cal = () => page.locator('.cal').first();
const grid = () => cal().locator('.grid');
const cell = (day: string) => grid().locator(`.cell[data-day="${day}"]`);
const rail = () => cal().locator('.rail');
const monthTitle = () => cal().locator('.top b');
const calTab = (p: Page = page, name: RegExp = /Calendar/) => p.getByRole('tab', { name });
const dbSection = (p: Page = page) => p.locator('section.dbv');

async function openCal(pageId: string, p: Page = page) {
	await p.goto(`/pages/${pageId}`);
	await expect(dbSection(p)).toBeVisible();
	await calTab(p).click();
	await expect(cal()).toBeVisible();
}
const chipTexts = (day: string) => cell(day).locator('.chip').allInnerTexts();

function repoText(rel: string): string {
	const file = [join(process.cwd(), rel), join(process.cwd(), '..', rel)].find((f) => existsSync(f));
	expect(file, rel).toBeTruthy();
	return readFileSync(file!, 'utf8');
}
/** a token's colour as the browser paints it, so a computed style can be compared to it */
async function tokenRgb(name: string): Promise<string> {
	return page.evaluate((n) => {
		const d = document.createElement('div');
		d.style.backgroundColor = `var(${n})`;
		document.body.append(d);
		const c = getComputedStyle(d).backgroundColor;
		d.remove();
		return c;
	}, name);
}
async function forceTheme(theme: 'light' | 'dark') {
	const r = await api(page, 'PATCH', '/api/me/prefs', { themeMode: theme });
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	await page.reload();
	await expect(dbSection(page)).toBeVisible();
	await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);

	// a second account for the read-only share. Invite only: the open route is capped per IP.
	partnerUser = `b24${Date.now().toString(36).slice(-8)}`;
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
		await partner.fill('#dn', 'Blind24 partner');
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
	for (const id of [...partnerMade]) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
	partnerMade.clear();
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: + offers Calendar, the view and its Date property setting survive a reload, no date property offers Add a date property', async () => {
	const f = await dbPage('C1', [
		{ name: 'Day', type: 'date' },
		{ name: 'Due', type: 'date' },
		{ name: 'Notes', type: 'text' },
	]);
	await page.goto(`/pages/${f.pageId}`);
	await expect(dbSection()).toBeVisible();
	await expect(page.getByRole('tab')).toHaveCount(1); // only the default Table so far

	// the picker built in card 23 now lists Calendar and Gallery (card 25)
	await page.getByRole('button', { name: '+ Add view' }).click();
	const panel = page.getByRole('group', { name: 'New view' });
	await expect(panel).toBeVisible();
	expect(await panel.locator('.types button').allInnerTexts()).toEqual([
		'Table',
		'Board',
		'Calendar',
		'Gallery',
	]);
	await panel.locator('.types button').filter({ hasText: 'Calendar' }).click();
	await panel.getByLabel('View name').fill('Blind24 Cal');
	await panel.getByRole('button', { name: 'Add view' }).click();

	// created as view_type 'calendar', shown as a tab, and the grid is the open view
	await expect(calTab(page, /Blind24 Cal/)).toBeVisible();
	const d = await getDb(f.dbId);
	const view = d.views.find((v) => v.name === 'Blind24 Cal');
	expect(view?.type).toBe('calendar');
	await expect(cal()).toBeVisible();

	await page.reload();
	await expect(dbSection()).toBeVisible();
	await expect(calTab(page, /Blind24 Cal/)).toBeVisible(); // survives a reload
	await calTab(page, /Blind24 Cal/).click();
	await expect(cal()).toBeVisible();

	// ⚙ shows only Date property, and offers date properties only
	await page.getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings).toBeVisible();
	await expect(settings.locator('select')).toHaveCount(1);
	await expect(settings.getByLabel('Group by')).toHaveCount(0);
	await expect(settings.getByLabel('Card shows 1')).toHaveCount(0);
	const pick = settings.getByLabel('Date property');
	expect(await pick.locator('option').allInnerTexts()).toEqual(['Day', 'Due']);

	// the choice lands in config_json and survives a reload
	const chose = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/'),
	);
	await pick.selectOption(f.props['Due']!.id);
	expect((await chose).status()).toBe(200);
	await expect
		.poll(async () => (await getDb(f.dbId)).views.find((v) => v.id === view!.id)?.config.dateProp)
		.toBe(f.props['Due']!.id);
	await page.reload();
	await expect(dbSection()).toBeVisible();
	await calTab(page, /Blind24 Cal/).click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Date property')).toHaveValue(f.props['Due']!.id);

	// no date property: the settings offer Add a date property (D-V4-36); the empty state is C11
	const plain = await dbPage('C1 plain');
	await page.goto(`/pages/${plain.pageId}`);
	await expect(dbSection()).toBeVisible();
	await page.getByRole('button', { name: '+ Add view' }).click();
	const p2 = page.getByRole('group', { name: 'New view' });
	await p2.locator('.types button').filter({ hasText: 'Calendar' }).click();
	await p2.getByRole('button', { name: 'Add view' }).click();
	await expect(page.getByText('A calendar needs a column with dates.')).toBeVisible();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(
		page.getByRole('group', { name: 'View settings' }).getByRole('button', { name: 'Add a Date column' }),
	).toBeVisible();
	expect((await getDb(plain.dbId)).views.some((v) => v.type === 'calendar')).toBe(true);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: seven columns, a weekday header, the month title with ‹ Today ›, and the current month on open', async () => {
	const today = todayKey();
	const f = await dbPage('C2', [{ name: 'Day', type: 'date' }]);
	await calView(f.dbId, f.props['Day']!.id);
	await openCal(f.pageId);

	await expect(monthTitle()).toHaveText(monthLabel(today)); // the current month on open, from todayLocal
	expect(await cal().locator('.wk span').allInnerTexts()).toEqual([
		'Mon',
		'Tue',
		'Wed',
		'Thu',
		'Fri',
		'Sat',
		'Sun',
	]);
	expect(await grid().locator('.cells .cell').count()).toBe(42);
	// seven equal columns (the MonthCalendar look, not its FullCalendar data code)
	const cols = await grid()
		.locator('.cells')
		.evaluate((n) => getComputedStyle(n).gridTemplateColumns.split(' ').length);
	expect(cols).toBe(7);
	// the nav group: ‹ Today › in that order
	const nav = cal().locator('.nav');
	expect(await nav.locator('button').allInnerTexts()).toEqual(['‹', 'Today', '›']);
	await expect(nav.getByRole('button', { name: '‹ Previous month' })).toBeVisible();
	await expect(nav.getByRole('button', { name: '› Next month' })).toBeVisible();
	await expect(nav.getByRole('button', { name: 'Today' })).toBeVisible();
	// the day number comes from the day key's tail (no timezone reparse that could shift it)
	expect(await cell(today).locator('.num').innerText()).toBe(String(Number(today.slice(8))));
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: a record is a chip with its title on its stored day, another month is absent, an impossible date is refused', async () => {
	const today = todayKey();
	const onDay = dayIn(today, 10);
	const otherMonth = addMonths(onDay, 1);
	const f = await dbPage('C3', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	const a = await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C3 on its day', [day]: onDay });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C3 other month', [day]: otherMonth });

	// the API stores the YYYY-MM-DD string and refuses an impossible day (checkValue), so a chip can never
	// land on a date that does not exist
	expect(a.values[day]).toBe(onDay);
	const bad = await api(page, 'POST', `/api/databases/${f.dbId}/records`, {
		values: { [day]: '2026-02-30' },
	});
	expect(bad.status).toBe(400);

	await openCal(f.pageId);
	await expect(monthTitle()).toHaveText(monthLabel(today));
	await expect(cell(onDay).locator('.chip')).toHaveText(PREFIX + 'C3 on its day');
	// nothing at all for the record dated in another month
	await expect(cal().getByText(PREFIX + 'C3 other month')).toHaveCount(0);
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: clicking an empty day creates a record dated that day, the chip appears and stays, the record is not opened', async () => {
	const today = todayKey();
	const dayKey = dayIn(today, 20);
	const f = await dbPage('C4', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await openCal(f.pageId);
	await expect(cell(dayKey).locator('.chip')).toHaveCount(0);

	const url = page.url();
	const created = page.waitForResponse(
		(r) =>
			r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/databases/${f.dbId}/records`,
	);
	await cell(dayKey).locator('.newday').click();
	const res = await created;
	expect(res.status(), await res.text()).toBe(201);
	const row = ((await res.json()) as { row: { id: string; values: Record<string, unknown> } }).row;
	expect(row.values[day]).toBe(dayKey);

	// the chip appears on that day and the toast offers Undo; the record page is not opened
	await expect(cell(dayKey).locator('.chip')).toHaveCount(1);
	await expect(cell(dayKey).locator('.chip')).toHaveText('Untitled');
	await expect(page.locator('.toast')).toContainText('Created');
	await expect(page.locator('.toast').getByRole('button', { name: 'Undo' })).toBeVisible();
	expect(page.url()).toBe(url);
	const d = await getDb(f.dbId);
	expect(d.total).toBe(1);
	expect(d.rows.find((r) => r.id === row.id)?.values[day]).toBe(dayKey);
	await expect(cell(dayKey).locator('.chip')).toHaveText('Untitled'); // stays after the load
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: the No date rail is 220 px, counts undated records, and each row opens the record page', async () => {
	const today = todayKey();
	const f = await dbPage('C5', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C5 dated', [day]: dayIn(today, 5) });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C5 no date one' });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C5 no date two' });
	await openCal(f.pageId);

	const r = rail();
	await expect(r).toHaveAttribute('aria-label', 'No date');
	expect(Math.round((await r.boundingBox())!.width)).toBe(220);
	await expect(r.locator('h3')).toHaveText('No date (2)');
	expect(await r.locator('.ndrow').allInnerTexts()).toEqual([
		PREFIX + 'C5 no date one',
		PREFIX + 'C5 no date two',
	]);

	// a row opens the record page
	const opened = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/page'));
	await r
		.locator('.ndrow')
		.filter({ hasText: PREFIX + 'C5 no date one' })
		.click();
	const pageId = ((await (await opened).json()) as { pageId: string }).pageId;
	await expect(page).toHaveURL(new RegExp(`/pages/${pageId}$`));
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C5 no date one');
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: ‹ Today › steps a month and returns, the chips re-render, and a create lands in the shown month', async () => {
	const today = todayKey();
	const next = addMonths(today, 1);
	const prev = addMonths(today, -1);
	const f = await dbPage('C6', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C6 here', [day]: dayIn(today, 8) });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C6 next', [day]: dayIn(next, 9) });
	await openCal(f.pageId);

	await expect(monthTitle()).toHaveText(monthLabel(today));
	await expect(cell(dayIn(today, 8)).locator('.chip')).toHaveText(PREFIX + 'C6 here');

	// forward: next month's chip only
	await cal().getByRole('button', { name: '› Next month' }).click();
	await expect(monthTitle()).toHaveText(monthLabel(next));
	await expect(cell(dayIn(next, 9)).locator('.chip')).toHaveText(PREFIX + 'C6 next');
	await expect(cell(dayIn(today, 8)).locator('.chip')).toHaveCount(0);

	// a create while next month is shown appears there and stays after leaving and returning
	const created = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().includes(`/api/databases/${f.dbId}/records`),
	);
	await cell(dayIn(next, 15)).locator('.newday').click();
	const res = await created;
	expect(res.status()).toBe(201);
	const row = ((await res.json()) as { row: { values: Record<string, unknown> } }).row;
	expect(row.values[day]).toBe(dayIn(next, 15));
	await expect(cell(dayIn(next, 15)).locator('.chip')).toHaveText('Untitled');
	await cal().getByRole('button', { name: 'Today' }).click();
	await expect(monthTitle()).toHaveText(monthLabel(today));
	await cal().getByRole('button', { name: '› Next month' }).click();
	await expect(cell(dayIn(next, 15)).locator('.chip')).toHaveText('Untitled');

	// back and today
	await cal().getByRole('button', { name: '‹ Previous month' }).click();
	await expect(monthTitle()).toHaveText(monthLabel(today));
	await cal().getByRole('button', { name: '‹ Previous month' }).click();
	await expect(monthTitle()).toHaveText(monthLabel(prev));
	await cal().getByRole('button', { name: 'Today' }).click();
	await expect(monthTitle()).toHaveText(monthLabel(today));
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: database records never appear on /month, /week, /today, the calendar API or /api/native', async () => {
	const today = todayKey();
	const f = await dbPage('C7', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C7 planner leak probe', [day]: today });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C7 planner leak undated' });

	for (const route of ['/month', '/week', '/today']) {
		await page.goto(route);
		await expect(page.getByText(PREFIX + 'C7 planner leak', { exact: false })).toHaveCount(0);
	}
	const from = `${monthKey(today)}-01`;
	const to = addMonths(from, 1);
	const payload = (await api(page, 'GET', `/api/calendar?from=${from}&to=${to}`)).json;
	expect(JSON.stringify(payload)).not.toContain('Blind24 C7');
	const native = (await api(page, 'GET', '/api/native')).json;
	expect(JSON.stringify(native)).not.toContain('Blind24 C7');
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: the view filter and sort decide the chips and the No date count', async () => {
	const today = todayKey();
	const sameDay = dayIn(today, 12);
	const f = await dbPage('C8', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C8 keep A', [day]: sameDay });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C8 keep Z', [day]: sameDay });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C8 drop dated', [day]: dayIn(today, 13) });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C8 keep undated' });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C8 drop undated' });
	await openCal(f.pageId);

	await expect(cell(sameDay).locator('.chip')).toHaveCount(2);
	await expect(rail().locator('h3')).toHaveText('No date (2)');

	// + Filter → Name contains "keep": the drop records lose their chip and leave the No date count
	await page.getByRole('button', { name: '+ Filter' }).click();
	const fp = page.locator('form.panel');
	await fp.getByLabel('Filter column').selectOption(f.titleProp);
	await fp.getByLabel('Filter value').fill('keep');
	await fp.getByRole('button', { name: 'Add filter' }).click();
	await expect(page.getByRole('button', { name: /Remove filter/ })).toBeVisible();
	await expect(cell(sameDay).locator('.chip')).toHaveCount(2);
	await expect(cell(dayIn(today, 13)).locator('.chip')).toHaveCount(0);
	await expect(rail().locator('h3')).toHaveText('No date (1)');
	await expect(cal().getByText(PREFIX + 'C8 drop undated')).toHaveCount(0);

	// + Sort → Name ascending: the same day's chips follow the view's sort
	expect(await chipTexts(sameDay)).toEqual([PREFIX + 'C8 keep A', PREFIX + 'C8 keep Z']);
	await page.getByRole('button', { name: '+ Sort' }).click();
	const sp = page.locator('form.panel');
	await sp.getByLabel('Sort column').selectOption(f.titleProp);
	await sp.getByLabel('Sort direction').selectOption('desc');
	await sp.getByRole('button', { name: 'Sort' }).click();
	await expect.poll(() => chipTexts(sameDay)).toEqual([PREFIX + 'C8 keep Z', PREFIX + 'C8 keep A']);
	// the filter survived the sort change
	await expect(rail().locator('h3')).toHaveText('No date (1)');
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: a day click shows Created · Undo, Undo deletes the record and restores the count; a double click is one record', async () => {
	const today = todayKey();
	const f = await dbPage('C9', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await openCal(f.pageId);
	const dayKey = dayIn(today, 22);

	// create + toast
	const first = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().includes(`/api/databases/${f.dbId}/records`),
	);
	await cell(dayKey).locator('.newday').click();
	expect((await first).status()).toBe(201);
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Created');
	await expect(cell(dayKey).locator('.chip')).toHaveCount(1);
	expect((await getDb(f.dbId)).total).toBe(1);

	// the toast Undo deletes it: the chip goes and the total returns
	const undone = page.waitForResponse(
		(r) => r.request().method() === 'DELETE' && r.url().includes('/api/database-records/'),
	);
	await toast.getByRole('button', { name: 'Undo' }).click();
	expect((await undone).status()).toBe(200);
	await expect(cell(dayKey).locator('.chip')).toHaveCount(0);
	await expect(toast).toHaveCount(0);
	expect((await getDb(f.dbId)).total).toBe(0);

	// a double click is one record (no second POST, however fast the second tap)
	const dayKey2 = dayIn(today, 23);
	await page.waitForTimeout(500); // past the first create's guard window
	const posting: string[] = [];
	const spy = (r: import('@playwright/test').Request) => {
		if (r.method() === 'POST' && r.url().includes(`/api/databases/${f.dbId}/records`)) posting.push(r.url());
	};
	page.on('request', spy);
	const button = cell(dayKey2).locator('.newday');
	await button.dispatchEvent('click');
	await button.dispatchEvent('click');
	await expect(cell(dayKey2).locator('.chip')).toHaveCount(1);
	await page.waitForTimeout(400); // past the client's double-click guard window
	expect(posting).toHaveLength(1);
	expect((await getDb(f.dbId)).total).toBe(1);
	await expect(cell(dayKey2).locator('.chip')).toHaveCount(1);
	page.off('request', spy);
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 desktop: loading, empty, no date property, stale property, unavailable, offline and read-only states', async () => {
	// loading: the database request is slow -> the placeholder shows
	const f1 = await dbPage('C11 loading', [{ name: 'Day', type: 'date' }]);
	await calView(f1.dbId, f1.props['Day']!.id);
	let slowed = false;
	let release = () => {};
	const held = new Promise<void>((r) => (release = r)); // until the text was seen: a fixed time is too short on a busy computer
	const slow = async (route: Route) => {
		// only the first read is held; a later navigation must not abort a pending route
		if (!slowed && route.request().method() === 'GET' && route.request().url().includes('/api/databases/')) {
			slowed = true;
			await held;
		}
		await route.continue().catch(() => {});
	};
	const loaded = page.waitForResponse(
		(r) => r.request().method() === 'GET' && r.url().includes('/api/databases/'),
	);
	await page.route('**/api/databases/**', slow);
	try {
		// domcontentloaded, not load: a slow machine must not spend the held fetch before the assertion starts
		await page.goto(`/pages/${f1.pageId}`, { waitUntil: 'domcontentloaded' });
		await expect(page.getByText('Loading database…')).toBeAttached(); // screen-reader status beside the skeleton (UX #533);
		release();
		await loaded;
	} finally {
		release();
		await page.unroute('**/api/databases/**', slow);
	}
	await expect(dbSection()).toBeVisible();

	// empty: a month with no chips and No date (0)
	await openCal(f1.pageId);
	await expect(grid()).toBeVisible();
	await expect(cal().locator('.chip')).toHaveCount(0);
	await expect(rail().locator('h3')).toHaveText('No date (0)');

	// no date property: the empty state plus the card 23 + Property flow
	const plain = await dbPage('C11 plain');
	await calView(plain.dbId);
	await page.goto(`/pages/${plain.pageId}`);
	await expect(dbSection()).toBeVisible();
	await calTab().click();
	await expect(page.getByText('A calendar needs a column with dates.')).toBeVisible();
	const madeDate = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith('/properties'),
	);
	await page.getByRole('button', { name: 'Add a Date column' }).click();
	expect((await madeDate).status()).toBe(201);
	await expect(grid()).toBeVisible(); // a date property exists now: the grid renders
	expect((await getDb(plain.dbId)).props.some((p) => p.type === 'date')).toBe(true);

	// stale: the configured property is deleted -> the view says it is gone
	const stale = await dbPage('C11 stale', [{ name: 'Day', type: 'date' }]);
	const sv = await calView(stale.dbId, stale.props['Day']!.id);
	expect((await api(page, 'DELETE', `/api/database-properties/${stale.props['Day']!.id}`)).status).toBe(200);
	await page.goto(`/pages/${stale.pageId}`);
	await expect(dbSection()).toBeVisible();
	await page.getByRole('tab', { name: new RegExp(sv.name) }).click();
	await expect(
		page.getByText('The date property is gone. Pick another one in the view settings.'),
	).toBeVisible();

	// unavailable: a block pointing at a database that does not exist
	const gonePage = await makePage(PREFIX + 'C11 gone');
	const goneDoc = {
		type: 'doc',
		content: [{ type: 'database', attrs: { databaseId: 'pdb_0000000000000000' } }],
	};
	expect((await api(page, 'PATCH', `/api/pages/${gonePage.id}`, { revision: 1, doc: goneDoc })).status).toBe(
		200,
	);
	await page.goto(`/pages/${gonePage.id}`);
	await expect(page.getByText('This database is unavailable.')).toBeVisible();

	// other failures go through showError (the error toast), not the unavailable copy
	const errDb = await dbPage('C11 error', [{ name: 'Day', type: 'date' }]);
	await calView(errDb.dbId, errDb.props['Day']!.id);
	const boom = (r: Route) =>
		r.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind24 calendar failed.' } }),
		});
	await page.route('**/api/databases/**', boom);
	try {
		await page.goto(`/pages/${errDb.pageId}`);
		const alert = page.locator('.toast.error');
		await expect(alert).toBeVisible();
		await expect(alert).toContainText('Blind24 calendar failed.');
	} finally {
		await page.unroute('**/api/databases/**', boom);
	}

	// offline: day clicks disabled with the helper
	const off = await dbPage('C11 offline', [{ name: 'Day', type: 'date' }]);
	await calView(off.dbId, off.props['Day']!.id);
	await openCal(off.pageId);
	const dayKey = dayIn(todayKey(), 18);
	await page.context().setOffline(true);
	try {
		await expect(cal().getByRole('status')).toHaveText("You're offline");
		await expect(cell(dayKey).locator('.newday')).toBeDisabled();
		await expect(cell(dayKey).locator('.sel')).toBeDisabled();
	} finally {
		await page.context().setOffline(false);
	}
	await expect(cal().getByRole('status')).toHaveCount(0);
	await expect(cell(dayKey).locator('.newday')).toBeEnabled();

	// read-only share: no day-click create, the chip only opens the record page
	const shared = await dbPage('C11 shared', [{ name: 'Day', type: 'date' }]);
	const day = shared.props['Day']!.id;
	await calView(shared.dbId, day);
	const row = await addRecord(shared.dbId, { [shared.titleProp]: PREFIX + 'C11 shared chip', [day]: dayIn(todayKey(), 6) }); // prettier-ignore
	// a record page must exist for a view-only share to open the chip (D-V4-35)
	const rp = await api(page, 'POST', `/api/database-records/${row.id}/page`);
	expect(rp.status, JSON.stringify(rp.json)).toBe(200);
	expect(
		(
			await api(page, 'POST', `/api/shares/page/${shared.pageId}`, {
				username: partnerUser,
				permission: 'view',
			})
		).status,
	).toBe(200);
	await partner.goto(`/pages/${shared.pageId}`);
	await expect(dbSection(partner)).toBeVisible();
	await calTab(partner).click();
	await expect(partner.locator('.cal')).toBeVisible();
	await expect(partner.locator('.cal .newday')).toHaveCount(0);
	await expect(partner.getByRole('button', { name: 'New record' })).toHaveCount(0);
	await expect(partner.getByRole('button', { name: '+ Filter' })).toHaveCount(0);
	const chip = partner.locator('.cal .chip', { hasText: PREFIX + 'C11 shared chip' });
	await expect(chip).toBeVisible();
	const opened = partner.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/page'));
	await chip.click();
	const openedId = ((await (await opened).json()) as { pageId: string }).pageId;
	await expect(partner).toHaveURL(new RegExp(`/pages/${openedId}$`));
	await expect(partner.getByLabel('Page title')).toHaveValue(PREFIX + 'C11 shared chip');
});

// ---- C12 ---------------------------------------------------------------------------------------------------
test('C12 desktop: every colour comes from a token, with a light and a dark screenshot', async () => {
	const today = todayKey();
	const f = await dbPage('C12', [{ name: 'Day', type: 'date' }]);
	const day = f.props['Day']!.id;
	await calView(f.dbId, day);
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C12 chip', [day]: today });
	await addRecord(f.dbId, { [f.titleProp]: PREFIX + 'C12 undated' });
	await openCal(f.pageId);

	// the view's own CSS names no colour: tokens only
	const src = repoText('app/src/lib/database/CalendarView.svelte');
	const style = src.slice(src.indexOf('<style>'));
	expect(style).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);

	const colours = async () =>
		cal().evaluate((n) => {
			const g = (sel: string) => n.querySelector(sel) as HTMLElement;
			const cs = (el: Element) => getComputedStyle(el);
			return {
				cell: cs(g('.cell:not(.out)')).backgroundColor,
				out: cs(g('.cell.out')).backgroundColor,
				grid: cs(g('.grid')).borderTopColor,
				chipBg: cs(g('.chip')).backgroundColor,
				chipInk: cs(g('.chip')).color,
				rail: cs(g('.rail')).backgroundColor,
				wk: cs(g('.wk')).backgroundColor,
			};
		});

	const seen: Record<string, Record<string, string>> = {};
	for (const theme of ['light', 'dark'] as const) {
		await forceTheme(theme);
		await calTab().click();
		await expect(cal()).toBeVisible();
		const [card, ground, ink, pill, pillInk] = await Promise.all(
			['--card', '--ground', '--ink', '--pill', '--pill-ink'].map(tokenRgb),
		);
		const c = await colours();
		expect(c.cell, `${theme} cell`).toBe(card);
		expect(c.out, `${theme} out-of-month cell`).toBe(ground);
		expect(c.grid, `${theme} grid edge`).toBe(ink);
		expect(c.chipBg, `${theme} chip fill`).toBe(pill);
		expect(c.chipInk, `${theme} chip ink`).toBe(pillInk);
		expect(c.rail, `${theme} rail fill`).toBe(ground);
		expect(c.wk, `${theme} weekday strip`).toBe(ground);
		seen[theme] = c;
		await test.info().attach(`calendar-${theme}.png`, {
			body: await cal().screenshot(),
			contentType: 'image/png',
		});
	}
	// both themes really changed (no colour leaking from one)
	expect(seen['light']!.cell).not.toBe(seen['dark']!.cell);
	expect(seen['light']!.chipBg).not.toBe(seen['dark']!.chipBg);
});
