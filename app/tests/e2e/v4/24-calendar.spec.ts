// Card 24 (D-V4-36, DESIGN §2.7, §3, boards D-DB2): the database calendar view on desktop — the + picker's
// Calendar row, ⚙ Date property (date props only), the month grid on stored YYYY-MM-DD days, a chip on its day,
// an empty-day click creating the record (with Undo and one record per double click), the 220 px No date rail,
// filter/sort, no planner leaks, and the states in both themes.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const KL = 'Asia/Kuala_Lumpur';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']; // prettier-ignore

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
/** the planner's own today/month rule: Asia/Kuala_Lumpur, as a day key */
const todayKL = () =>
	new Intl.DateTimeFormat('en-CA', {
		timeZone: KL,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(new Date());
const shiftMonth = (ym: string, n: number) => {
	const [y, m] = ym.split('-').map(Number) as [number, number];
	const t = y * 12 + (m - 1) + n;
	return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const labelOf = (ym: string) => {
	const [y, m] = ym.split('-').map(Number) as [number, number];
	return `${MONTHS[m - 1]} ${y}`;
};

type Fixture = {
	dbId: string;
	pageId: string;
	titleId: string;
	day: string;
	note?: string;
	status?: string;
	/** the record ids in creation order */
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
/** a database page with Title + Done on (date) + Note; optional Status select and records */
async function mkDb(
	page: Page,
	records: [string, string | null][] = [],
	o: { status?: boolean } = {},
): Promise<Fixture> {
	const title = `Cal ${stamp()}`;
	const r = await api(page, 'POST', '/api/databases', { title });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const { id: dbId, pageId } = (r.j as { database: { id: string; pageId: string } }).database;
	const g = await api(page, 'GET', `/api/databases/${dbId}`);
	const titleId = (g.j as { database: { props: { id: string }[] } }).database.props[0]?.id as string;
	const day = await addProp(page, dbId, 'Done on', 'date');
	const note = await addProp(page, dbId, 'Note', 'text');
	const status = o.status
		? await addProp(page, dbId, 'Status', 'select', {
				options: [
					{ id: 'o0', label: 'Done', color: 'work' },
					{ id: 'o1', label: 'Todo', color: 'hobby' },
				],
			})
		: undefined;
	const ids: string[] = [];
	for (const [t, d] of records)
		ids.push(await addRecord(page, dbId, { [titleId]: t, ...(d ? { [day]: d } : {}) }));
	return { dbId, pageId, titleId, day, note, status, ids };
}
async function mkCalendar(page: Page, f: Fixture, config: Record<string, unknown> = {}) {
	const r = await api(page, 'POST', `/api/databases/${f.dbId}/views`, { name: 'Calendar', type: 'calendar' });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const id = (r.j as { view: { id: string } }).view.id;
	const c = await api(page, 'PATCH', `/api/database-views/${id}`, { config });
	expect(c.s, JSON.stringify(c.j)).toBe(200);
	return id;
}
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const cell = (page: Page, day: string) => page.locator(`.cal .cell[data-day="${day}"]`);
const chipTexts = async (page: Page, day: string) =>
	(await cell(page, day).locator('.chip').allInnerTexts()).map((s) => s.trim());
const toast = (page: Page, text: string | RegExp) =>
	page.getByRole('status').filter({ hasText: text }).first();
const rows = async (page: Page, dbId: string) =>
	(
		(await api(page, 'GET', `/api/databases/${dbId}?limit=500`)).j as {
			database: { rows: { id: string; values: Record<string, unknown>; pageId: string | null }[] };
		}
	).database.rows;

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 Calendar in the + picker; view_type round trips; ⚙ Date property lists date properties and survives a reload', async ({
	page,
}) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, [['Dated', `${ym}-10`]]);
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
	await pick.getByRole('button', { name: 'Calendar' }).click();
	await pick.getByLabel('View name').fill('Calendar');
	await pick.getByRole('button', { name: 'Add view' }).click();
	await expect(tab(page, 'Calendar')).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('.cal .grid')).toBeVisible();
	// the view type is stored; a reload keeps the tab and renders the calendar again
	const views = (await api(page, 'GET', `/api/databases/${f.dbId}`)).j as {
		database: { views: { name: string; type: string }[] };
	};
	expect(views.database.views.find((v) => v.name === 'Calendar')?.type).toBe('calendar');
	await page.reload();
	await tab(page, '▦ Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	// ⚙: only Date property, and only the date property (Note is text)
	await page.getByRole('button', { name: 'View settings' }).click();
	const settings = page.getByRole('group', { name: 'View settings' });
	await expect(settings.getByLabel('Date property')).toBeVisible();
	await expect(settings.getByLabel('Group by')).toHaveCount(0);
	expect(await settings.getByLabel('Date property').locator('option').allInnerTexts()).toEqual(['Done on']);
	const saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-views/'),
	);
	await settings.getByLabel('Date property').selectOption(f.day);
	expect((await saved).status()).toBe(200);
	await page.reload();
	await tab(page, '▦ Calendar').click();
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByLabel('Date property')).toHaveValue(f.day);
});

test('C2 the month grid: seven columns, weekday header, current month, ‹ Today ›', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, []);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	const cal = page.locator('.cal');
	await expect(cal.locator('.m')).toHaveText(labelOf(ym));
	expect(await cal.locator('.wk span').allInnerTexts()).toEqual([
		'Mon',
		'Tue',
		'Wed',
		'Thu',
		'Fri',
		'Sat',
		'Sun',
	]);
	expect(await cal.locator('.cell').count()).toBe(42); // six weeks, seven columns
	await expect(cal.locator('.chip')).toHaveCount(0); // empty month
	await expect(cal.locator('.rail h3')).toHaveText('No date (0)');
	const seven = await cal
		.locator('.cells')
		.evaluate((n) => getComputedStyle(n).gridTemplateColumns.split(' ').length);
	expect(seven).toBe(7);
	// ‹ › step one month and Today returns to the current month
	await page.getByRole('button', { name: 'Previous month' }).click();
	await expect(cal.locator('.m')).toHaveText(labelOf(shiftMonth(ym, -1)));
	await page.getByRole('button', { name: 'Next month' }).click();
	await page.getByRole('button', { name: 'Next month' }).click();
	await expect(cal.locator('.m')).toHaveText(labelOf(shiftMonth(ym, 1)));
	await page.getByRole('button', { name: 'Today', exact: true }).click();
	await expect(cal.locator('.m')).toHaveText(labelOf(ym));
});

test('C3 a chip on its stored day; a record from another month shows nothing', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const next = shiftMonth(ym, 1);
	const f = await mkDb(page, [
		['On the tenth', `${ym}-10`],
		['Next month', `${next}-10`],
		['Undated', null],
	]);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	expect(await chipTexts(page, `${ym}-10`)).toEqual(['On the tenth']);
	await expect(page.getByText('Next month', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Undated', { exact: true })).toHaveCount(1); // the No date rail only
});

test('C4/C9 the corner + of a day creates the record there (not opened); Undo deletes it; a double click makes one', async ({
	page,
}) => {
	const ym = todayKL().slice(0, 7);
	const day = `${ym}-15`;
	const dbl = `${ym}-16`;
	const f = await mkDb(page, []);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	const url = page.url();
	await cell(page, day)
		.locator('.newday')
		.click({ position: { x: 6, y: 6 } });
	await expect(toast(page, 'Created')).toBeVisible();
	await expect(cell(page, day).locator('.chip')).toHaveCount(1);
	expect(page.url()).toBe(url); // the record is not opened
	await expect(toast(page, 'Created').getByRole('button', { name: 'Undo' })).toBeVisible();
	// a quick click on another day still creates: the double-click guard is per day
	const quick = `${ym}-17`;
	await cell(page, quick)
		.locator('.newday')
		.click({ position: { x: 6, y: 6 } });
	await expect(cell(page, quick).locator('.chip')).toHaveCount(1);
	// both stay after a reload
	await page.reload();
	await tab(page, 'Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	await expect(cell(page, day).locator('.chip')).toHaveCount(1);
	await expect(cell(page, quick).locator('.chip')).toHaveCount(1);
	let all = await rows(page, f.dbId);
	expect(all.filter((r) => r.values[f.day] === day)).toHaveLength(1);
	expect(all.filter((r) => r.values[f.day] === quick)).toHaveLength(1);
	// Undo deletes the created record (click a spot the existing chip does not cover)
	await cell(page, day)
		.locator('.newday')
		.click({ position: { x: 6, y: 6 } });
	await expect(toast(page, 'Created')).toBeVisible();
	await toast(page, 'Created').getByRole('button', { name: 'Undo' }).click();
	await expect(cell(page, day).locator('.chip')).toHaveCount(1); // the earlier one stays
	all = await rows(page, f.dbId);
	expect(all.filter((r) => r.values[f.day] === day)).toHaveLength(1);
	// a double click is one record (wait out the 400 ms same-day guard of the previous click first)
	await page.waitForTimeout(450);
	await cell(page, dbl).locator('.newday').dblclick(); // owner review: only the corner + creates
	await expect(toast(page, 'Created')).toBeVisible();
	await expect(cell(page, dbl).locator('.chip')).toHaveCount(1);
	all = await rows(page, f.dbId);
	expect(all.filter((r) => r.values[f.day] === dbl)).toHaveLength(1);
	// a plain click on a day's empty space creates nothing (owner review: it used to)
	const plain = `${ym}-18`;
	const n = all.length;
	await cell(page, plain).click({ position: { x: 8, y: 40 } });
	await page.waitForTimeout(500);
	expect((await rows(page, f.dbId)).length).toBe(n);
});

test('C4 an out-of-month day cannot create a record (no chip could ever show it)', async ({ page }) => {
	const f = await mkDb(page, []);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	const out = page.locator('.cal .cell.out').first();
	await expect(out).toBeVisible();
	await expect(out.locator('.newday')).toHaveCount(0); // no create overlay on the other month
	const before = (await rows(page, f.dbId)).length;
	await out.click();
	await expect(page.getByRole('status').filter({ hasText: 'Created' })).toHaveCount(0);
	expect((await rows(page, f.dbId)).length).toBe(before);
});

test('C5 the 220 px No date rail: count and rows open the record page', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, [
		['Dated', `${ym}-10`],
		['No day', null],
	]);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	const rail = page.locator('.cal .rail');
	await expect(rail.locator('h3')).toHaveText('No date (1)');
	expect(Math.round((await rail.boundingBox())!.width)).toBe(220);
	await expect(rail.locator('.ndrow')).toHaveText(['No day']);
	await rail.locator('.ndrow').click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue('No day');
});

test('C5 the No date rail scrolls instead of growing without limit', async ({ page }) => {
	const f = await mkDb(page, []);
	await mkCalendar(page, f, { dateProp: f.day });
	// 30 undated records: more than the 60 vh rail can show at once
	await page.evaluate(
		async ([dbId, titleId]) => {
			for (let i = 1; i <= 30; i++)
				await fetch(`/api/databases/${dbId as string}/records`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ values: { [titleId as string]: `Undated ${i}` } }),
				});
		},
		[f.dbId, f.titleId] as const,
	);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	const rail = page.locator('.cal .rail');
	await expect(rail.locator('.ndrow')).toHaveCount(30);
	const box = await rail.evaluate((n) => ({
		client: n.clientHeight,
		scroll: n.scrollHeight,
		overflow: getComputedStyle(n).overflowY,
	}));
	expect(box.overflow).toBe('auto');
	expect(box.scroll).toBeGreaterThan(box.client);
});

test('C6 another month appears only after a nav and Today brings the current one back', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const next = shiftMonth(ym, 1);
	const f = await mkDb(page, [['Next month rec', `${next}-10`]]);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	await expect(page.getByText('Next month rec', { exact: true })).toHaveCount(0);
	await page.getByRole('button', { name: '› Next month' }).click();
	expect(await chipTexts(page, `${next}-10`)).toEqual(['Next month rec']);
	await page.getByRole('button', { name: 'Today', exact: true }).click();
	await expect(page.getByText('Next month rec', { exact: true })).toHaveCount(0);
});

test('C7 database records never leak into the planner or the native feed', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const title = `Cal leak ${stamp()}`;
	const f = await mkDb(page, [[title, `${ym}-12`]]);
	await mkCalendar(page, f, { dateProp: f.day });
	for (const url of ['/month', '/week', `/today?d=${ym}-12`]) {
		await page.goto(url);
		await expect(page.getByText(title, { exact: true })).toHaveCount(0);
	}
	const native = await page.evaluate(async () => (await fetch('/api/native')).text());
	expect(native).not.toContain(title);
});

test('C8 the view filter and sort decide chips and the No date count', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(
		page,
		[
			['Beta', `${ym}-10`],
			['Alpha', `${ym}-10`],
			['Hidden', `${ym}-11`],
			['Undated kept', null],
			['Undated hidden', null],
		],
		{ status: true },
	);
	const status = async (id: string, v: string) =>
		expect((await api(page, 'PATCH', `/api/database-records/${id}`, { values: { [f.status!]: v } })).s).toBe(
			200,
		);
	await status(f.ids[0]!, 'o0'); // Beta: done
	await status(f.ids[1]!, 'o0'); // Alpha: done
	await status(f.ids[2]!, 'o1'); // Hidden: todo
	await status(f.ids[3]!, 'o0'); // Undated kept: done
	await status(f.ids[4]!, 'o1'); // Undated hidden: todo
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	// only the view's filter decides the chips and the rail count
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(f.status!);
	await page.getByLabel('Filter value').selectOption('o0');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cell(page, `${ym}-10`).locator('.chip')).toHaveText(['Beta', 'Alpha']);
	await expect(page.getByText('Hidden', { exact: true })).toHaveCount(0);
	await expect(page.locator('.cal .rail h3')).toHaveText('No date (1)');
	await expect(page.locator('.cal .ndrow')).toHaveText(['Undated kept']);
	// sort: Name ascending reorders the chips inside the day
	await page.getByRole('button', { name: '+ Sort' }).click();
	await page.getByLabel('Sort column').selectOption({ label: 'Name' });
	await page.getByLabel('Sort direction').selectOption('asc');
	await page.getByRole('button', { name: 'Sort', exact: true }).click();
	await expect(cell(page, `${ym}-10`).locator('.chip')).toHaveText(['Alpha', 'Beta']);
});

test('C11 no date property: the empty state and Add a Date column adds it in one click', async ({ page }) => {
	const title = `Cal bare ${stamp()}`;
	const r = await api(page, 'POST', '/api/databases', { title });
	const { id: dbId, pageId } = (r.j as { database: { id: string; pageId: string } }).database;
	const v = await api(page, 'POST', `/api/databases/${dbId}/views`, { name: 'Calendar', type: 'calendar' });
	expect(v.s).toBe(201);
	await page.goto(`/pages/${pageId}`);
	await tab(page, 'Calendar').click();
	await expect(page.getByText('A calendar needs a column with dates.')).toBeVisible();
	await expect(page.locator('.cal')).toHaveCount(0);
	await page.getByRole('button', { name: 'Add a Date column' }).click();
	await expect(page.locator('.cal .grid')).toBeVisible();
});

test('C11 a retyped date property says it is gone', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, [['Was dated', `${ym}-10`]]);
	await mkCalendar(page, f, { dateProp: f.day });
	// the property is no longer a date: D-19 keeps the values, the calendar has no usable day
	expect(
		(await api(page, 'PATCH', `/api/database-properties/${f.day}`, { type: 'text', confirm: true })).s,
	).toBe(200);
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	await expect(
		page.getByText('The date property is gone. Pick another one in the view settings.'),
	).toBeVisible();
	await expect(page.locator('.cal')).toHaveCount(0);
	// a deleted property (not only a retyped one) gives the same state
	expect((await api(page, 'DELETE', `/api/database-properties/${f.day}?confirm=1`)).s).toBe(200);
	await page.reload();
	await tab(page, 'Calendar').click();
	await expect(
		page.getByText('The date property is gone. Pick another one in the view settings.'),
	).toBeVisible();
	// a filter save in the stale state drops the dead dateProp instead of failing with the calendar message
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption({ label: 'Name' });
	await page.getByLabel('Filter rule').selectOption('is_empty');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(page.getByRole('button', { name: 'Remove filter: Name is empty' })).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
	const saved = (await api(page, 'GET', `/api/databases/${f.dbId}`)).j as {
		database: { views: { type: string; config: Record<string, unknown> }[] };
	};
	const cfg = saved.database.views.find((v) => v.type === 'calendar')?.config;
	expect(cfg?.dateProp).toBeUndefined();
});

test('C11 offline disables the day create and shows the helper', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, []);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	const before = (await rows(page, f.dbId)).length;
	await page.context().setOffline(true);
	await expect(page.locator('.cal').getByText("You're offline")).toBeVisible();
	await expect(cell(page, `${ym}-15`).locator('.newday')).toBeDisabled();
	await page.context().setOffline(false);
	await expect(page.locator('.cal').getByText("You're offline")).toHaveCount(0);
	expect((await rows(page, f.dbId)).length).toBe(before);
});

/** a second account with the invite code flow */
async function partner(browser: import('@playwright/test').Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `calpartner${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Cal Partner');
	await p2.fill('#np', 'cal partner phrase');
	await p2.fill('#cp', 'cal partner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test('C11 a view-only share: no day create, chips open only, the settings are read-only', async ({
	page,
	browser,
}) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, [['Shared day', `${ym}-10`]]);
	await mkCalendar(page, f, { dateProp: f.day });
	// the owner opens the record page first: a view-only viewer can only open an existing page
	const row = (await rows(page, f.dbId))[0]!;
	const rec = (await api(page, 'POST', `/api/database-records/${row.id}/page`)).j as { pageId: string };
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
		await them.p.getByRole('tab', { name: 'Calendar' }).click();
		const cal = them.p.locator('.cal');
		await expect(cal.locator('.grid')).toBeVisible();
		await expect(cal.locator('.newday')).toHaveCount(0); // no create
		await expect(them.p.getByRole('button', { name: 'New record', exact: true })).toHaveCount(0);
		await expect(them.p.getByRole('button', { name: '+ Add view' })).toHaveCount(0);
		// chips open only: the existing record page opens with read-only values
		await cal.locator(`.cell[data-day="${ym}-10"] .chip`).click();
		await expect(them.p).toHaveURL(new RegExp(`/pages/${rec.pageId}$`));
		await expect(them.p.getByLabel('Page title')).toHaveValue('Shared day');
		await expect(them.p.getByRole('textbox', { name: 'Note' })).toHaveCount(0);
		// settings stay visible but read-only
		await them.p.goto(`/pages/${f.pageId}`);
		await them.p.getByRole('tab', { name: 'Calendar' }).click();
		await them.p.getByRole('button', { name: 'View settings' }).click();
		await expect(them.p.getByLabel('Date property')).toBeDisabled();
	} finally {
		await them.ctx.close();
	}
});

test.describe('route-mocked states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C11 a missing database says it is unavailable', async ({ page }) => {
		const f = await mkDb(page, []);
		await mkCalendar(page, f, { dateProp: f.day });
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
	});
});

async function calColors(page: Page) {
	return page.evaluate(() => {
		const cellEl = document.querySelector('.cal .cell') as HTMLElement;
		const chip = document.querySelector('.cal .chip') as HTMLElement | null;
		const rail = document.querySelector('.cal .rail') as HTMLElement;
		return {
			cell: getComputedStyle(cellEl).backgroundColor,
			rail: getComputedStyle(rail).backgroundColor,
			chip: chip ? getComputedStyle(chip).backgroundColor : '',
		};
	});
}

test('C12 every colour is a token: the calendar renders in light and dark', async ({ page }) => {
	const ym = todayKL().slice(0, 7);
	const f = await mkDb(page, [
		['Theme day', `${ym}-10`],
		['No day', null],
	]);
	await mkCalendar(page, f, { dateProp: f.day });
	await page.goto(`/pages/${f.pageId}`);
	await tab(page, 'Calendar').click();
	await expect(page.locator('.cal .grid')).toBeVisible();
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.locator('.cal').screenshot({ path: 'test-results/v4-24-calendar-light.png' });
	const light = await calColors(page);
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await page.locator('.cal').screenshot({ path: 'test-results/v4-24-calendar-dark.png' });
	const dark = await calColors(page);
	expect(light.cell).not.toBe(dark.cell);
	expect(light.rail).not.toBe(dark.rail);
	expect(light.chip).not.toBe(dark.chip);
});
