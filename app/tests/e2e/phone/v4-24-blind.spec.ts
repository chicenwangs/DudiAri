// Blind tests for card 24 (database calendar view) on the phone projects, from C10 only: dots instead of
// chips, a day tap lists that day's records under the grid, No date is a chip at the bottom, day cells / day
// rows / the chip are >= 48 dp, Back leaves the view as before, and no desktop wording is shown or read out.
// Runs in both phone projects (portrait + landscape). No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, expectTappable, noDesktopHints, signIn, setHints, HINTS } from './helpers';

const PREFIX = 'Blind24p ';
const TZ = 'Asia/Kuala_Lumpur';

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
const todayKey = () =>
	new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); // prettier-ignore
const dayIn = (day: number) => `${todayKey().slice(0, 8)}${String(day).padStart(2, '0')}`;

interface DbProp {
	id: string;
	name: string;
	type: string;
}
async function makeDbPage(label: string) {
	const p = await api(page, 'POST', '/api/pages', { parentId: null, title: PREFIX + label });
	expect(p.status, JSON.stringify(p.json)).toBe(201);
	const pageId = (p.json as { page: { id: string } }).page.id;
	made.add(pageId);
	const created = await api(page, 'POST', '/api/databases', { pageId, title: PREFIX + 'db ' + label });
	expect(created.status, JSON.stringify(created.json)).toBe(201);
	const dbId = (created.json as { database: { id: string } }).database.id;
	const doc = { type: 'doc', content: [{ type: 'database', attrs: { databaseId: dbId } }] };
	expect((await api(page, 'PATCH', `/api/pages/${pageId}`, { doc, revision: 1 })).status).toBe(200);
	const prop = await api(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Day',
		type: 'date',
		config: {},
	});
	expect(prop.status, JSON.stringify(prop.json)).toBe(201);
	const day = (prop.json as { prop: DbProp }).prop.id;
	const d = (await api(page, 'GET', `/api/databases/${dbId}`)).json as {
		database: { props: DbProp[] };
	};
	const titleProp = d.database.props.find((x) => x.type === 'title')!.id;
	const view = await api(page, 'POST', `/api/databases/${dbId}/views`, {
		name: 'Calendar',
		type: 'calendar',
	});
	expect(view.status, JSON.stringify(view.json)).toBe(201);
	const viewId = (view.json as { view: { id: string } }).view.id;
	expect((await api(page, 'PATCH', `/api/database-views/${viewId}`, { config: { dateProp: day } })).status).toBe(200); // prettier-ignore
	const rec = (values: Record<string, unknown>) =>
		api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	return { pageId, dbId, day, titleProp, rec };
}

const cal = () => page.locator('.cal');
const grid = () => cal().locator('.grid');
const cell = (day: string) => grid().locator(`.cell[data-day="${day}"]`);
const boxOf = async (l: import('@playwright/test').Locator) => (await l.boundingBox())!;
/** document-relative box: a phone page scrolls, so a viewport y from before a tap cannot be compared after it */
const docBox = (l: import('@playwright/test').Locator) =>
	l.evaluate((n) => {
		const r = n.getBoundingClientRect();
		return { top: r.top + window.scrollY, bottom: r.bottom + window.scrollY, height: r.height };
	});

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	await setHints(page, HINTS);
});

test.afterAll(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

test('C10 phone: dots not chips, a day tap lists that day, No date is a bottom chip, 48 dp, Back, no desktop words', async () => {
	const dayKey = dayIn(7);
	const f = await makeDbPage('C10');
	expect((await f.rec({ [f.titleProp]: PREFIX + 'C10 on the day', [f.day]: dayKey })).status).toBe(201);
	expect((await f.rec({ [f.titleProp]: PREFIX + 'C10 undated' })).status).toBe(201);

	// Back leaves the view as before: /pages -> the page -> the calendar -> Back
	await page.goto('/pages');
	await page.goto(`/pages/${f.pageId}`);
	await expect(page.locator('section.dbv')).toBeVisible();
	await page.getByRole('tab', { name: /Calendar/ }).click();
	await expect(cal()).toBeVisible();

	// dots instead of chips
	const dated = cell(dayKey);
	await expect(dated.locator('.dots')).toBeVisible();
	await expect(dated.locator('.dot')).toHaveCount(1);
	await expect(dated.locator('.chips')).toBeHidden();
	await expect(cal().locator('.chip').first()).toBeHidden();

	// a day tap lists that day's records under the grid
	await dated.getByRole('button', { name: /^Show records on/ }).click();
	const list = cal().locator('.daylist');
	await expect(list).toBeVisible();
	await expect(list).toHaveAttribute('aria-label', /^Records on /);
	const g1 = await docBox(grid());
	const l1 = await docBox(list);
	expect(l1.top).toBeGreaterThanOrEqual(g1.bottom - 1);
	const row = list.locator('.dayrow');
	await expect(row).toHaveText(PREFIX + 'C10 on the day');
	expect(Math.round((await boxOf(row)).height)).toBeGreaterThanOrEqual(48);
	await expectTappable(row);

	// No date is a chip at the bottom, 48 dp, and opens the undated records
	const noDate = cal().locator('.nodate');
	await expect(noDate).toBeVisible();
	await expect(noDate).toHaveText('No date (1)');
	expect(await noDate.evaluate((n) => getComputedStyle(n).borderRadius)).toBe('999px');
	const nd = await docBox(noDate);
	expect(nd.top).toBeGreaterThanOrEqual(g1.bottom - 1);
	expect(Math.round(nd.height)).toBeGreaterThanOrEqual(48);
	await noDate.click();
	await expect(cal().locator('.daylist h3')).toHaveText('No date');
	await expect(cal().locator('.daylist .dayrow')).toHaveText(PREFIX + 'C10 undated');

	// day cells, day rows and the chip are >= 48 dp; no "Ctrl"/"Click"/Esc wording, visible or read out
	const cellBox = await boxOf(dated);
	expect(Math.round(cellBox.height)).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);
	await noDesktopHints(page);

	// Back leaves the view: no layer opened, so the app's Back is the browser's Back
	await page.goBack();
	await expect(page).toHaveURL(/\/pages$/);
});
