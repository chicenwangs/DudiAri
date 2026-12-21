// PR 880: database columns and choices (#726, #752, #541, #666, #725, #764, D-X164-2) on desktop.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const createdPages: string[] = [];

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

const api = async (page: Page, method: string, path: string, data?: unknown) => {
	const origin = new URL(page.url()).origin;
	const res = await page.request.fetch(path, {
		method,
		data,
		headers: data !== undefined || method !== 'GET' ? { Origin: origin } : undefined,
	});
	const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
	return { s: res.status(), j };
};

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

async function makeDb(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/databases', { title: `${title} ${stamp()}` });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	const created = (r.j as { database: { id: string; pageId: string } }).database;
	createdPages.push(created.pageId);
	const g = await api(page, 'GET', `/api/databases/${created.id}`);
	expect(g.s, JSON.stringify(g.j)).toBe(200);
	return (g.j as { database: { id: string; pageId: string; viewId: string; props: { id: string }[] } })
		.database;
}

async function addProp(
	page: Page,
	dbId: string,
	name: string,
	type: string,
	config: Record<string, unknown> = {},
) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/properties`, { name, type, config });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { prop: { id: string } }).prop.id;
}

async function addRecord(page: Page, dbId: string, values: Record<string, unknown>) {
	const r = await api(page, 'POST', `/api/databases/${dbId}/records`, { values });
	expect(r.s, JSON.stringify(r.j)).toBe(201);
	return (r.j as { row: { id: string } }).row.id;
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterAll(async ({ browser }) => {
	if (!createdPages.length) return;
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await signIn(page);
	for (const id of createdPages.splice(0)) {
		await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	}
	await ctx.close();
});

test('#726 deleting a multi-select option keeps raw value with warning until edited, then cell saves cleanly', async ({
	page,
}) => {
	const db = await makeDb(page, 'MultiDel');
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', {
		options: [
			{ id: 't1', label: 'Alpha', color: 'work' },
			{ id: 't2', label: 'Beta', color: 'hobby' },
			{ id: 't3', label: 'Gamma', color: 'event' },
		],
	});
	const rec1 = await addRecord(page, db.id, { [titleId]: 'Rec1', [tagsId]: ['t1', 't2'] });
	const rec2 = await addRecord(page, db.id, { [titleId]: 'Rec2', [tagsId]: ['t1', 't2'] });
	await page.goto(`/pages/${db.pageId}`);

	// delete Beta via column menu Choices box (409 confirm)
	await page.getByRole('button', { name: 'Column Tags' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	await choices.fill('Alpha, Gamma');
	await choices.blur();
	await page.getByRole('button', { name: 'Go ahead' }).click();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const p = (
				r.j as { database: { props: { id: string; config: { options?: { id: string }[] } }[] } }
			).database.props.find((x) => x.id === tagsId);
			return p?.config.options?.map((o) => o.id);
		})
		.toEqual(['t1', 't3']);
	// close the column menu so Rec1's cell is clickable even before #541 is fixed
	await page.getByRole('button', { name: 'Column Tags' }).click();

	// raw values kept and marked invalid before editing
	const before = await api(page, 'GET', `/api/database-records/${rec1}`);
	expect(
		(before.j as { row: { values: Record<string, unknown>; invalid?: string[] } }).row.values[tagsId],
	).toEqual(['t1', 't2']);
	expect((before.j as { row: { invalid?: string[] } }).row.invalid).toContain(tagsId);

	// Rec1: open picker and uncheck Alpha -> PATCH succeeds, stale t2 dropped, invalid cleared
	const patchStatuses1: number[] = [];
	page.on('response', (res) => {
		if (res.url().includes(`/api/database-records/${rec1}`) && res.request().method() === 'PATCH')
			patchStatuses1.push(res.status());
	});
	const summary1 = page.getByLabel('Tags of Rec1');
	await summary1.click();
	const cell1 = summary1.locator('..');
	await cell1.getByRole('checkbox', { name: 'Alpha' }).uncheck();
	await expect.poll(() => patchStatuses1.length).toBeGreaterThanOrEqual(1);
	expect(patchStatuses1[patchStatuses1.length - 1]).toBe(200);
	const after1 = await api(page, 'GET', `/api/database-records/${rec1}`);
	expect(
		(after1.j as { row: { values: Record<string, unknown>; invalid?: string[] } }).row.values[tagsId],
	).toBeUndefined();
	expect((after1.j as { row: { invalid?: string[] } }).row.invalid ?? []).not.toContain(tagsId);
	await summary1.click(); // close Rec1's picker before clicking Rec2 below it

	// Rec2: open picker and check Gamma -> PATCH succeeds with [t1, t3], stale t2 dropped
	const summary2 = page.getByLabel('Tags of Rec2');
	await summary2.click();
	const cell2 = summary2.locator('..');
	await cell2.getByRole('checkbox', { name: 'Gamma' }).check();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/database-records/${rec2}`);
			return (r.j as { row: { values: Record<string, unknown> } }).row.values[tagsId];
		})
		.toEqual(['t1', 't3']);
});

test('#666 multi-select keeps both picks clicked quickly while the first PATCH is delayed', async ({
	page,
}) => {
	const db = await makeDb(page, 'FastMulti');
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', {
		options: [
			{ id: 'red', label: 'Red', color: 'exam' },
			{ id: 'blue', label: 'Blue', color: 'work' },
		],
	});
	const recId = await addRecord(page, db.id, { [titleId]: 'Row1' });
	const recPage = await api(page, 'POST', `/api/database-records/${recId}/page`);
	const recPageId = (recPage.j as { pageId: string }).pageId;

	await page.route(`**/api/database-records/${recId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			await new Promise((r) => setTimeout(r, 600));
		}
		await route.continue();
	});

	// 1. Table view
	await page.goto(`/pages/${db.pageId}`);
	const summary = page.getByLabel('Tags of Row1');
	await summary.click();
	const pick = summary.locator('..');
	await pick.getByRole('checkbox', { name: 'Red' }).check();
	await pick.getByRole('checkbox', { name: 'Blue' }).check();
	await expect
		.poll(
			async () => {
				const r = await api(page, 'GET', `/api/database-records/${recId}`);
				return (r.j as { row: { values: Record<string, unknown> } }).row.values[tagsId];
			},
			{ timeout: 10_000 },
		)
		.toEqual(['red', 'blue']);
	await expect(summary).toContainText('Red');
	await expect(summary).toContainText('Blue');

	// 2. Record page (reset value first)
	await api(page, 'PATCH', `/api/database-records/${recId}`, { values: { [tagsId]: null } });
	await page.goto(`/pages/${recPageId}`);
	const rSummary = page.getByLabel('Tags');
	await rSummary.click();
	const rPick = rSummary.locator('..');
	await rPick.getByRole('checkbox', { name: 'Red' }).check();
	await rPick.getByRole('checkbox', { name: 'Blue' }).check();
	await expect
		.poll(
			async () => {
				const r = await api(page, 'GET', `/api/database-records/${recId}`);
				return (r.j as { row: { values: Record<string, unknown> } }).row.values[tagsId];
			},
			{ timeout: 10_000 },
		)
		.toEqual(['red', 'blue']);
	await page.unroute(`**/api/database-records/${recId}`);
});

test('#725 renaming a select choice keeps its id, color, and every record value', async ({ page }) => {
	const db = await makeDb(page, 'RenameChoice');
	const propId = await addProp(page, db.id, 'Status', 'select', {
		options: [
			{ id: 'o1', label: 'Work', color: 'work' },
			{ id: 'o2', label: 'Home', color: 'hobby' },
		],
	});
	await addRecord(page, db.id, { [propId]: 'o1' });
	await addRecord(page, db.id, { [propId]: 'o1' });
	await addRecord(page, db.id, { [propId]: 'o2' });

	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const input = page.getByLabel('Choices, separated by commas');
	await input.fill('Works, Home');
	await input.blur();

	// Should NOT need a 409 values_lost confirm dialog
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const p = (
				r.j as {
					database: {
						props: { id: string; config: { options?: { id: string; label: string; color: string }[] } }[];
					};
				}
			).database.props.find((x) => x.id === propId);
			return p?.config.options;
		})
		.toEqual([
			{ id: 'o1', label: 'Works', color: 'work' },
			{ id: 'o2', label: 'Home', color: 'hobby' },
		]);

	const after = (await api(page, 'GET', `/api/databases/${db.id}`)).j as {
		database: { rows: { invalid?: string[] }[] };
	};
	expect(after.database.rows.filter((r) => (r.invalid ?? []).includes(propId))).toHaveLength(0);
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('D-X164-2 API rejects duplicate option ids with 400 on create and patch', async ({ page }) => {
	const db = await makeDb(page, 'DupOpts');
	const dupConfig = {
		options: [
			{ id: 'same', label: 'One', color: 'work' },
			{ id: 'same', label: 'Two', color: 'hobby' },
		],
	};
	const createRes = await api(page, 'POST', `/api/databases/${db.id}/properties`, {
		name: 'Bad',
		type: 'select',
		config: dupConfig,
	});
	expect(createRes.s).toBe(400);

	const okProp = await addProp(page, db.id, 'Good', 'select', {
		options: [{ id: 'o1', label: 'One', color: 'work' }],
	});
	const patchRes = await api(page, 'PATCH', `/api/database-properties/${okProp}`, {
		config: dupConfig,
	});
	expect(patchRes.s).toBe(400);
});

test('#752 deleting grouped-by or sorted-by column does not block later view saves', async ({ page }) => {
	const db = await makeDb(page, 'StaleView');
	const titleId = db.props[0]!.id;
	const statusId = await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Todo', color: 'work' }],
	});
	const setGroup = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
		config: { groupBy: statusId, cardProps: [] },
	});
	expect(setGroup.s).toBe(200);
	const delProp = await api(page, 'DELETE', `/api/database-properties/${statusId}?confirm=1`);
	expect(delProp.s).toBe(200);

	const saveSort = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
		config: { sort: { prop: titleId, dir: 'asc' } },
	});
	expect(saveSort.s, JSON.stringify(saveSort.j)).toBe(200);
});

test('#764 two quick show/hide toggles both apply and survive reload', async ({ page }) => {
	const db = await makeDb(page, 'QuickHide');
	await addProp(page, db.id, 'Notes', 'text');
	await addProp(page, db.id, 'Extra', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const panel = page.getByRole('group', { name: 'Columns' });
	const notes = panel.locator('label', { hasText: 'Notes' }).locator('input[type=checkbox]');
	const extra = panel.locator('label', { hasText: 'Extra' }).locator('input[type=checkbox]');
	await expect(notes).toBeChecked();
	await expect(extra).toBeChecked();

	let first = true;
	await page.route(`**/api/database-views/${db.viewId}`, async (route) => {
		if (route.request().method() === 'PATCH' && first) {
			first = false;
			await new Promise((r) => setTimeout(r, 800));
		}
		await route.continue();
	});
	await notes.uncheck();
	await extra.uncheck();
	await expect
		.poll(
			async () => {
				const r = await api(page, 'GET', `/api/databases/${db.id}`);
				const v = (
					r.j as { database: { views: { id: string; config: { hidden?: string[] } }[] } }
				).database.views.find((x) => x.id === db.viewId);
				return v?.config.hidden?.length ?? 0;
			},
			{ timeout: 10_000 },
		)
		.toBe(2);
	await expect(notes).not.toBeChecked();
	await expect(extra).not.toBeChecked();
	await page.reload();
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await expect(
		panel.locator('label', { hasText: 'Notes' }).locator('input[type=checkbox]'),
	).not.toBeChecked();
	await expect(
		panel.locator('label', { hasText: 'Extra' }).locator('input[type=checkbox]'),
	).not.toBeChecked();
	await page.unroute(`**/api/database-views/${db.viewId}`);
});

test('#541 DB-1 & DB-3 column menu is unclipped with few rows and closes on Esc, outside click, and Back; View settings too', async ({
	page,
}) => {
	const db = await makeDb(page, 'ColMenu');
	const statusId = await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Todo', color: 'work' }],
	});
	await addRecord(page, db.id, { [statusId]: 'o1' });
	await page.goto(`/pages/${db.pageId}`);

	// DB-1: open column menu with only 1 row — all controls must be completely visible & unclipped
	await page.getByRole('button', { name: 'Column Status' }).click();
	const menu = page.getByRole('group', { name: 'Status column settings' });
	await expect(menu).toBeVisible();
	const clipCheck = await menu.evaluate((el) => {
		const mr = el.getBoundingClientRect();
		const scroll = document.querySelector('.scroll')?.getBoundingClientRect();
		const vh = window.innerHeight;
		const vw = window.innerWidth;
		const btns = [...el.querySelectorAll('button, input, select')].map((c) => {
			const cr = c.getBoundingClientRect();
			const hit = document.elementFromPoint(cr.x + cr.width / 2, cr.y + cr.height / 2);
			return {
				label: (c.textContent || c.getAttribute('aria-label') || c.tagName).trim(),
				top: cr.top,
				bottom: cr.bottom,
				right: cr.right,
				hitInside: !!hit && (c === hit || c.contains(hit)),
			};
		});
		return { mr: { bottom: mr.bottom, right: mr.right }, scrollBottom: scroll?.bottom ?? 0, vh, vw, btns };
	});
	expect(clipCheck.mr.bottom).toBeLessThanOrEqual(clipCheck.vh);
	expect(clipCheck.mr.right).toBeLessThanOrEqual(clipCheck.vw);
	for (const b of clipCheck.btns) {
		expect(b.hitInside, `control "${b.label}" should not be clipped or covered`).toBe(true);
	}

	// DB-3: Escape closes column menu
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);

	// DB-3: outside click closes column menu
	await page.getByRole('button', { name: 'Column Status' }).click();
	await expect(menu).toBeVisible();
	await page.mouse.click(10, 10);
	await expect(menu).toHaveCount(0);

	// DB-3: Back closes column menu without leaving page
	const url = page.url();
	await page.getByRole('button', { name: 'Column Status' }).click();
	await expect(menu).toBeVisible();
	await page.goBack();
	await expect(menu).toHaveCount(0);
	expect(page.url()).toBe(url);

	// DB-3: View settings panel closes on Esc, outside click, and Back
	const vsBtn = page.getByRole('button', { name: 'View settings' });
	const vsPanel = page.getByRole('group', { name: 'View settings' });
	await vsBtn.click();
	await expect(vsPanel).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(vsPanel).toHaveCount(0);

	await vsBtn.click();
	await expect(vsPanel).toBeVisible();
	await page.mouse.click(10, 10);
	await expect(vsPanel).toHaveCount(0);

	await vsBtn.click();
	await expect(vsPanel).toBeVisible();
	await page.goBack();
	await expect(vsPanel).toHaveCount(0);
	expect(page.url()).toBe(url);
});
