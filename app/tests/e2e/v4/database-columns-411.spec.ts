// PR 880: database columns and choices (#726, #752, #541, #666, #725, #764, D-X164-2) on desktop.
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const createdPages: string[] = [];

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

	// both records use Work, so the rename is asked first
	await page.getByRole('alertdialog').getByRole('button', { name: 'Rename' }).click();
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

test('#752 UI adding a filter or removing one stale filter drops stale filters and saves 200', async ({
	page,
}) => {
	const db = await makeDb(page, 'StaleFilterUI');
	const titleId = db.props[0]!.id;
	const old1 = await addProp(page, db.id, 'OldOne', 'text');
	const old2 = await addProp(page, db.id, 'OldTwo', 'number');
	const setFilters = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
		config: {
			filters: [
				{ prop: old1, op: 'contains', value: 'x' },
				{ prop: old2, op: 'gt', value: 1 },
			],
		},
	});
	expect(setFilters.s, JSON.stringify(setFilters.j)).toBe(200);
	expect((await api(page, 'DELETE', `/api/database-properties/${old1}?confirm=1`)).s).toBe(200);
	expect((await api(page, 'DELETE', `/api/database-properties/${old2}?confirm=1`)).s).toBe(200);

	await page.goto(`/pages/${db.pageId}`);
	const statuses: number[] = [];
	page.on('response', (res) => {
		if (res.url().includes(`/api/database-views/${db.viewId}`) && res.request().method() === 'PATCH')
			statuses.push(res.status());
	});

	// Remove one of two stale filter pills -> must return 200, not 400
	await page
		.getByRole('button', { name: /Remove filter: removed column/ })
		.first()
		.click();
	await expect.poll(() => statuses.length).toBe(1);
	expect(statuses[0]).toBe(200);

	// Now add a new valid filter via UI (inject a stale filter again first to prove addFilter strips too)
	const old3 = await addProp(page, db.id, 'OldThree', 'text');
	expect(
		(
			await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
				config: { filters: [{ prop: old3, op: 'contains', value: 'z' }] },
			})
		).s,
	).toBe(200);
	expect((await api(page, 'DELETE', `/api/database-properties/${old3}?confirm=1`)).s).toBe(200);
	await page.reload();
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(titleId);
	await page.getByLabel('Filter value').fill('keep');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect.poll(() => statuses.length).toBe(2);
	expect(statuses[1]).toBe(200);
});

test('#725 typing duplicate labels in Choices preview causes zero page errors and deduplicates chips', async ({
	page,
}) => {
	const db = await makeDb(page, 'DupPreview');
	await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Alpha', color: 'work' }],
	});
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	await choices.fill('Alpha, Alpha');
	await expect(page.locator('.prev .pchip')).toHaveCount(1);
	expect(errors).toEqual([]);
	// Closing with Escape clears draft preview chips on reopen
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Column Status' }).click();
	await expect(page.locator('.prev .pchip')).toHaveCount(0);
});

test('#764 slow failing view PATCH 1 is not silently applied by queued PATCH 2', async ({ page }) => {
	const db = await makeDb(page, 'FailQueue');
	const notesId = await addProp(page, db.id, 'Notes', 'text');
	const extraId = await addProp(page, db.id, 'Extra', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const panel = page.getByRole('group', { name: 'Columns' });
	const notes = panel.locator('label', { hasText: 'Notes' }).locator('input[type=checkbox]');
	const extra = panel.locator('label', { hasText: 'Extra' }).locator('input[type=checkbox]');

	let patchNum = 0;
	await page.route(`**/api/database-views/${db.viewId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			patchNum++;
			if (patchNum === 1) {
				await new Promise((r) => setTimeout(r, 400));
				await route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'internal', message: 'Failed view save' } }),
				});
				return;
			}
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
				return v?.config.hidden ?? [];
			},
			{ timeout: 10_000 },
		)
		.toEqual([extraId]);
	expect((await api(page, 'GET', `/api/databases/${db.id}`)).j).toBeTruthy();
	await expect(notes).toBeChecked();
	await expect(extra).not.toBeChecked();
	await page.reload();
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await expect(panel.locator('label', { hasText: 'Notes' }).locator('input[type=checkbox]')).toBeChecked();
	await expect(
		panel.locator('label', { hasText: 'Extra' }).locator('input[type=checkbox]'),
	).not.toBeChecked();
	expect(notesId).not.toBe(extraId);
	await page.unroute(`**/api/database-views/${db.viewId}`);
});

test('#666 Retry button stays clickable while multi-select dropdown is open after a failed save', async ({
	page,
}) => {
	const db = await makeDb(page, 'MultiRetry');
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', {
		options: [
			{ id: 'red', label: 'Red', color: 'exam' },
			{ id: 'blue', label: 'Blue', color: 'work' },
		],
	});
	const recId = await addRecord(page, db.id, { [titleId]: 'Row1' });

	let patchNum = 0;
	await page.route(`**/api/database-records/${recId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			patchNum++;
			if (patchNum === 1) {
				await new Promise((r) => setTimeout(r, 400));
				await route.continue();
				return;
			}
			if (patchNum === 2) {
				await route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'internal', message: 'Failed save' } }),
				});
				return;
			}
		}
		await route.continue();
	});

	await page.goto(`/pages/${db.pageId}`);
	const summary = page.getByLabel('Tags of Row1');
	await summary.click();
	const cell = summary.locator('..').locator('..');
	await cell.getByRole('checkbox', { name: 'Red' }).check();
	await cell.getByRole('checkbox', { name: 'Blue' }).check();
	const retryBtn = cell.getByRole('button', { name: 'Retry' });
	await expect(retryBtn).toBeVisible();
	// Click Retry while dropdown is STILL open — must not be covered by .pick
	await retryBtn.click();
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

test('D-X164-2 legacy duplicate option ids in SQLite do not crash Table, Filter, Column menu, Board, or Record page', async ({
	page,
}) => {
	const db = await makeDb(page, 'LegacyDup');
	const titleId = db.props[0]!.id;
	const statusId = await addProp(page, db.id, 'Status', 'select', {
		options: [
			{ id: 'o1', label: 'One', color: 'work' },
			{ id: 'o2', label: 'Two', color: 'hobby' },
		],
	});
	const recId = await addRecord(page, db.id, { [titleId]: 'Item1', [statusId]: 'o1' });
	const recPage = await api(page, 'POST', `/api/database-records/${recId}/page`);
	const recPageId = (recPage.j as { pageId: string }).pageId;
	expect((await api(page, 'POST', `/api/databases/${db.id}/views`, { name: 'Board', type: 'board' })).s).toBe(
		201,
	);

	// Bypass API validation to inject legacy duplicate option ids directly into SQLite
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const sql = new Database(join(dir, 'app.db'));
	try {
		sql.prepare('UPDATE database_properties SET config_json = ? WHERE id = ?').run(
			JSON.stringify({
				options: [
					{ id: 'dup', label: 'First', color: 'work' },
					{ id: 'dup', label: 'Second', color: 'hobby' },
				],
			}),
			statusId,
		);
	} finally {
		sql.close();
	}

	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`/pages/${db.pageId}`);
	await expect(page.getByRole('button', { name: 'Column Status' })).toBeVisible();
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption(statusId);
	await page.getByRole('button', { name: 'Column Status' }).click();
	await expect(page.getByRole('group', { name: 'Status column settings' })).toBeVisible();
	// Switching to Board tab also closes the desktop column menu (#541)
	await page.getByRole('tab', { name: /Board/ }).click();
	await expect(page.getByRole('group', { name: 'Status column settings' })).toHaveCount(0);
	await page.goto(`/pages/${recPageId}`);
	await expect(page.getByLabel('Status')).toBeVisible();
	expect(errors).toEqual([]);
});

test('#541 desktop Edit from Show/hide columns anchors to live control, restores focus on Esc, and closes menu on toolbar panel open', async ({
	page,
}) => {
	const db = await makeDb(page, 'AnchorCols');
	await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Todo', color: 'work' }],
	});
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await page.getByRole('button', { name: 'Edit Status' }).click();
	const menu = page.getByRole('group', { name: 'Status column settings' });
	await expect(menu).toBeVisible();
	const box = await menu.boundingBox();
	expect(box).not.toBeNull();
	expect(box!.y).toBeGreaterThanOrEqual(8);
	// Press Esc -> focus must return to a visible button, not BODY
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
	expect(focusedTag).toBe('BUTTON');
	// Opening Show/hide columns closes an already-open column menu
	await page.getByRole('button', { name: 'Column Status' }).click();
	await expect(menu).toBeVisible();
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await expect(menu).toHaveCount(0);
});

test('#541 at exactly 700 px width Edit opens desktop column menu (not modal missing close button)', async ({
	page,
}) => {
	await page.setViewportSize({ width: 700, height: 900 });
	const db = await makeDb(page, 'Width700');
	await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Todo', color: 'work' }],
	});
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await page.getByRole('button', { name: 'Edit Status' }).click();
	await expect(page.getByRole('group', { name: 'Status column settings' })).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Status column settings' })).toHaveCount(0);
});

test('#764 failed view toggle while offline reverts instead of staying stuck unchecked', async ({ page }) => {
	const db = await makeDb(page, 'OfflineToggle');
	await addProp(page, db.id, 'Notes', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const notes = page
		.getByRole('group', { name: 'Columns' })
		.locator('label', { hasText: 'Notes' })
		.locator('input[type=checkbox]');
	await expect(notes).toBeChecked();

	await page.context().setOffline(true);
	try {
		await notes.click();
		await expect(notes).toBeChecked();
	} finally {
		await page.context().setOffline(false);
	}
});

test('#726 duplicate stale multi-select ids in SQLite render safely without each_key_duplicate', async ({
	page,
}) => {
	const db = await makeDb(page, 'DupStale');
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', {
		options: [{ id: 't1', label: 'Alpha', color: 'work' }],
	});
	const recId = await addRecord(page, db.id, { [titleId]: 'Item1' });
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const sql = new Database(join(dir, 'app.db'));
	try {
		sql
			.prepare(
				'INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(record_id, property_id) DO UPDATE SET value_json = excluded.value_json',
			)
			.run(recId, tagsId, JSON.stringify(['t2', 't2']), new Date().toISOString());
	} finally {
		sql.close();
	}
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`/pages/${db.pageId}`);
	const summary = page.getByLabel('Tags of Item1');
	await expect(summary).toBeVisible();
	await summary.click();
	await expect(summary.locator('..').locator('label.stale')).toHaveCount(1);
	expect(errors).toEqual([]);
});

test('D-X164-2 legacy empty-string option id in SQLite does not crash Board view', async ({ page }) => {
	const db = await makeDb(page, 'LegacyEmpty');
	const titleId = db.props[0]!.id;
	const statusId = await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'One', color: 'work' }],
	});
	await addRecord(page, db.id, { [titleId]: 'Item1' });
	expect((await api(page, 'POST', `/api/databases/${db.id}/views`, { name: 'Board', type: 'board' })).s).toBe(
		201,
	);
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const sql = new Database(join(dir, 'app.db'));
	try {
		sql
			.prepare('UPDATE database_properties SET config_json = ? WHERE id = ?')
			.run(JSON.stringify({ options: [{ id: '', label: 'Blank1', color: 'work' }] }), statusId);
	} finally {
		sql.close();
	}
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('tab', { name: /Board/ }).click();
	await expect(page.getByRole('group', { name: 'Board' })).toBeVisible();
	expect(errors).toEqual([]);
});

test('#541 DB-1 & DB-3 opening column menu focuses inside menu and closes open toolbar panel', async ({
	page,
}) => {
	const db = await makeDb(page, 'MenuFocus');
	await addProp(page, db.id, 'Status', 'select', {
		options: [{ id: 'o1', label: 'Todo', color: 'work' }],
	});
	await page.goto(`/pages/${db.pageId}`);
	// Open View settings, then click column header -> View settings must close
	await page.getByRole('button', { name: 'View settings' }).click();
	await expect(page.getByRole('group', { name: 'View settings' })).toBeVisible();
	await page.getByRole('button', { name: 'Column Status' }).click();
	const menu = page.getByRole('group', { name: 'Status column settings' });
	await expect(menu).toBeVisible();
	await expect(page.getByRole('group', { name: 'View settings' })).toHaveCount(0);
	// Focus must move into the opened menu (Name input) so Tab walks menu controls first
	const inMenu = await page.evaluate(() => {
		const el = document.activeElement;
		return !!el && !!el.closest('.pmenu');
	});
	expect(inMenu).toBe(true);
});

const values = async (page: Page, recId: string) =>
	(
		(await api(page, 'GET', `/api/database-records/${recId}`)).j as {
			row: { values: Record<string, unknown> };
		}
	).row.values;

const viewConfig = async (page: Page, db: { id: string; viewId: string }) =>
	(
		(await api(page, 'GET', `/api/databases/${db.id}`)).j as {
			database: {
				views: {
					id: string;
					config: { hidden?: string[]; conj?: string; filters?: { value?: unknown }[] };
				}[];
			};
		}
	).database.views.find((v) => v.id === db.viewId)!.config;

/** the first view PATCH waits, then answers 500; `sent` counts the PATCHes that got an answer */
async function failFirstViewPatch(page: Page, viewId: string) {
	const state = { n: 0, done: 0 };
	page.on('response', (res) => {
		if (res.url().includes(`/api/database-views/${viewId}`) && res.request().method() === 'PATCH')
			state.done++;
	});
	await page.route(`**/api/database-views/${viewId}`, async (route) => {
		if (route.request().method() === 'PATCH' && ++state.n === 1) {
			await new Promise((r) => setTimeout(r, 800));
			return route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: { code: 'internal', message: 'Failed view save' } }),
			});
		}
		await route.continue();
	});
	return state;
}

test('#725 removing choices never hands an old id to a new label: records keep their value', async ({
	page,
}) => {
	const db = await makeDb(page, 'NoReuse');
	const propId = await addProp(page, db.id, 'Status', 'select', {
		options: [
			{ id: 'o1', label: 'Work', color: 'work' },
			{ id: 'o2', label: 'Home', color: 'hobby' },
			{ id: 'o3', label: 'Gym', color: 'event' },
		],
	});
	const onWork = await addRecord(page, db.id, { [propId]: 'o1' });
	const onHome = await addRecord(page, db.id, { [propId]: 'o2' });

	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const input = page.getByLabel('Choices, separated by commas');
	await input.fill('Gym, Swim');
	await input.blur();
	const ask = page.getByRole('alertdialog');
	await expect(ask).toContainText('2 ');
	await page.getByRole('button', { name: 'Go ahead' }).click();
	await expect(page.locator('.toast', { hasText: 'Saved' })).toBeVisible();

	expect((await values(page, onWork))[propId]).toBe('o1');
	expect((await values(page, onHome))[propId]).toBe('o2');
	const options = (
		(await api(page, 'GET', `/api/databases/${db.id}`)).j as {
			database: { props: { id: string; config: { options?: { id: string; label: string }[] } }[] };
		}
	).database.props.find((p) => p.id === propId)!.config.options!;
	const swim = options.find((o) => o.label === 'Swim')!.id;
	expect(['o1', 'o2']).not.toContain(swim);
});

test('#725 the Choices preview shows the colour that gets saved for a renamed choice', async ({ page }) => {
	const db = await makeDb(page, 'PrevColor');
	await addProp(page, db.id, 'Status', 'select', {
		options: [
			{ id: 'o1', label: 'Work', color: 'work' },
			{ id: 'o2', label: 'Home', color: 'hobby' },
		],
	});
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	await page.getByLabel('Choices, separated by commas').fill('Work, House');
	await expect(page.locator('.prev .pchip', { hasText: 'House' })).toHaveAttribute('style', /--hobby-bg/);
});

/** two records of one database, each with its own page; a link click inside the app goes between them */
async function twoRecordPages(page: Page, title: string) {
	const db = await makeDb(page, title);
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', {
		options: [
			{ id: 'red', label: 'Red', color: 'exam' },
			{ id: 'green', label: 'Green', color: 'hobby' },
			{ id: 'blue', label: 'Blue', color: 'work' },
		],
	});
	const make = async (values: Record<string, unknown>) => {
		const id = await addRecord(page, db.id, values);
		const p = await api(page, 'POST', `/api/database-records/${id}/page`);
		return { id, pageId: (p.j as { pageId: string }).pageId };
	};
	const a = await make({ [titleId]: 'RecA' });
	const b = await make({ [titleId]: 'RecB', [tagsId]: ['green'] });
	return { tagsId, a, b };
}

async function clientGoto(page: Page, pageId: string) {
	await page.evaluate((href) => {
		(window as unknown as { sameDoc: boolean }).sameDoc = true;
		const a = document.createElement('a');
		a.href = href;
		a.textContent = 'go';
		document.querySelector('.rec')!.append(a);
		a.click();
		a.remove();
	}, `/pages/${pageId}`);
	await expect(page).toHaveURL(new RegExp(`/pages/${pageId}$`));
}

test('#666 a pick still saving on one record page never lands on another record', async ({ page }) => {
	const { tagsId, a, b } = await twoRecordPages(page, 'RecKeyPick');
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	await page.route(`**/api/database-records/${a.id}`, async (route) => {
		if (route.request().method() === 'PATCH') await held;
		await route.continue();
	});

	await page.goto(`/pages/${b.pageId}`);
	const summary = page.getByLabel('Tags', { exact: true });
	const pick = summary.locator('..');
	await expect(summary).toContainText('Green');
	await clientGoto(page, a.pageId);
	await expect(summary).not.toContainText('Green');
	await summary.click();
	await pick.getByRole('checkbox', { name: 'Red' }).check();

	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/pages/${b.pageId}$`));
	await expect(page.getByLabel('Page title')).toHaveValue('RecB');
	if (!(await pick.getByRole('checkbox', { name: 'Blue' }).isVisible())) await summary.click();
	await pick.getByRole('checkbox', { name: 'Blue' }).check();
	await expect.poll(async () => (await values(page, b.id))[tagsId]).toContain('blue');
	release();
	await expect.poll(async () => (await values(page, a.id))[tagsId]).toEqual(['red']);
	expect((await values(page, b.id))[tagsId]).toEqual(['green', 'blue']);
	expect(await page.evaluate(() => (window as unknown as { sameDoc?: boolean }).sameDoc)).toBe(true);
});

test('#666 a failed save on one record page does not show its error on another record', async ({ page }) => {
	const { a, b } = await twoRecordPages(page, 'RecKeyErr');
	await page.route(`**/api/database-records/${a.id}`, async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue();
		await route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'internal', message: 'Failed save' } }),
		});
	});
	await page.goto(`/pages/${a.pageId}`);
	const summary = page.getByLabel('Tags', { exact: true });
	await summary.click();
	// click, not check(): the failed save unticks the box again
	await summary.locator('..').getByRole('checkbox', { name: 'Red' }).click();
	const retry = page.locator('.rec').getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	await clientGoto(page, b.pageId);
	await expect(summary).toContainText('Green');
	await expect(retry).toHaveCount(0);
});

test('#764 hide then show at once, first save fails: the column stays visible', async ({ page }) => {
	const db = await makeDb(page, 'HideShow');
	const notesId = await addProp(page, db.id, 'Notes', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const notes = page
		.getByRole('group', { name: 'Columns' })
		.locator('label', { hasText: 'Notes' })
		.locator('input[type=checkbox]');
	const state = await failFirstViewPatch(page, db.viewId);
	await notes.click();
	await notes.click();
	await expect.poll(() => state.done).toBe(2);
	await expect(notes).toBeChecked();
	expect((await viewConfig(page, db)).hidden ?? []).not.toContain(notesId);
});

test('#764 removing two filters, first save fails: the first stays and the second is gone', async ({
	page,
}) => {
	const db = await makeDb(page, 'TwoFilters');
	const titleId = db.props[0]!.id;
	const set = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
		config: {
			filters: [
				{ prop: titleId, op: 'contains', value: 'first' },
				{ prop: titleId, op: 'contains', value: 'second' },
			],
		},
	});
	expect(set.s, JSON.stringify(set.j)).toBe(200);
	await page.goto(`/pages/${db.pageId}`);
	const state = await failFirstViewPatch(page, db.viewId);
	await page.getByRole('button', { name: /Remove filter: .* first$/ }).click();
	await page.getByRole('button', { name: /Remove filter: .* second$/ }).click();
	await expect.poll(() => state.done).toBe(2);
	expect((await viewConfig(page, db)).filters?.map((f) => f.value)).toEqual(['first']);
	await expect(page.getByRole('button', { name: /Remove filter: .* first$/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /Remove filter: .* second$/ })).toHaveCount(0);
});

test('#764 removing one of two identical filters leaves the other', async ({ page }) => {
	const db = await makeDb(page, 'SameFilters');
	const f = { prop: db.props[0]!.id, op: 'contains', value: 'same' };
	const set = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, { config: { filters: [f, f] } });
	expect(set.s, JSON.stringify(set.j)).toBe(200);
	await page.goto(`/pages/${db.pageId}`);
	const pills = page.getByRole('button', { name: /Remove filter: .* same$/ });
	await expect(pills).toHaveCount(2);
	await pills.first().click();
	await expect.poll(async () => (await viewConfig(page, db)).filters?.length).toBe(1);
	await expect(pills).toHaveCount(1);
});

test('#764 And/Or clicked twice, first save fails: the second click wins', async ({ page }) => {
	const db = await makeDb(page, 'AndOr');
	const titleId = db.props[0]!.id;
	const set = await api(page, 'PATCH', `/api/database-views/${db.viewId}`, {
		config: {
			filters: [
				{ prop: titleId, op: 'contains', value: 'a' },
				{ prop: titleId, op: 'contains', value: 'b' },
			],
		},
	});
	expect(set.s, JSON.stringify(set.j)).toBe(200);
	await page.goto(`/pages/${db.pageId}`);
	const state = await failFirstViewPatch(page, db.viewId);
	const conj = page.getByTitle('Switch how filters combine');
	await conj.click();
	await expect(conj).toHaveText('Any filter can match');
	await conj.click();
	await expect.poll(() => state.done).toBe(2);
	await expect(conj).toHaveText('All filters must match');
	expect((await viewConfig(page, db)).conj ?? 'and').toBe('and');
});

const storedProp = async (page: Page, dbId: string, propId: string) =>
	(
		(await api(page, 'GET', `/api/databases/${dbId}`)).j as {
			database: { props: { id: string; name: string; config: { options?: { label: string }[] } }[] };
		}
	).database.props.find((p) => p.id === propId)!;

const workHome = {
	options: [
		{ id: 'o1', label: 'Work', color: 'work' },
		{ id: 'o2', label: 'Home', color: 'hobby' },
	],
};

test('renaming a Select column through the menu keeps its choices and the record value', async ({ page }) => {
	const db = await makeDb(page, 'RenameCol');
	const propId = await addProp(page, db.id, 'Status', 'select', workHome);
	const recId = await addRecord(page, db.id, { [propId]: 'o2' });
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const name = page.getByRole('group', { name: 'Status column settings' }).getByLabel('Name');
	await name.fill('State');
	await name.blur();
	await expect.poll(async () => (await storedProp(page, db.id, propId)).name).toBe('State');
	expect((await storedProp(page, db.id, propId)).config).toEqual(workHome);
	expect((await values(page, recId))[propId]).toBe('o2');
});

test('#725 replacing a used choice asks first; Cancel saves nothing, Rename saves', async ({ page }) => {
	const db = await makeDb(page, 'AskRename');
	const propId = await addProp(page, db.id, 'Status', 'select', workHome);
	const recId = await addRecord(page, db.id, { [propId]: 'o2' });
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	const ask = page.getByRole('alertdialog');
	await choices.fill('Work, Dentist');
	await choices.blur();
	await expect(ask).toContainText('Rename "Home" to "Dentist"? 1 record uses it and will show the new name.');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(choices).toHaveValue('Work, Home');
	expect((await storedProp(page, db.id, propId)).config).toEqual(workHome);

	await choices.fill('Work, Dentist');
	await choices.blur();
	await ask.getByRole('button', { name: 'Rename' }).click();
	await expect(page.locator('.toast', { hasText: 'Saved' })).toBeVisible();
	await expect(ask).toHaveCount(0);
	expect((await storedProp(page, db.id, propId)).config.options?.map((o) => o.label)).toEqual([
		'Work',
		'Dentist',
	]);
	expect((await values(page, recId))[propId]).toBe('o2');
});

test('#541 with two databases on one page, Edit opens the menu at its own header', async ({ page }) => {
	const first = await makeDb(page, 'TwoDbA');
	const made = await api(page, 'POST', '/api/databases', {
		pageId: first.pageId,
		title: `TwoDbB ${stamp()}`,
	});
	expect(made.s, JSON.stringify(made.j)).toBe(201);
	const second = (made.j as { database: { id: string } }).database.id;
	await addProp(page, first.id, 'Notes', 'text');
	await addProp(page, second, 'Notes', 'text');
	const got = await api(page, 'GET', `/api/pages/${first.pageId}`);
	const revision = (got.j as { page: { revision: number } }).page.revision;
	const content = [first.id, second].map((databaseId) => ({ type: 'database', attrs: { databaseId } }));
	const saved = await api(page, 'PATCH', `/api/pages/${first.pageId}`, {
		revision,
		doc: { type: 'doc', content },
	});
	expect(saved.s, JSON.stringify(saved.j)).toBe(200);
	await page.goto(`/pages/${first.pageId}`);
	const own = page.locator(`section[data-db="${second}"]`);
	await own.getByRole('button', { name: 'Show/hide columns' }).click();
	await own.getByRole('button', { name: 'Edit Notes' }).click();
	await expect(page.getByRole('group', { name: 'Notes column settings' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(own.getByRole('button', { name: 'Column Notes' })).toBeFocused();
});

test('#541 a press outside a panel released inside it does not close it', async ({ page }) => {
	const db = await makeDb(page, 'DragIn');
	await addProp(page, db.id, 'Notes', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const panel = page.getByRole('group', { name: 'Columns' });
	const box = (await panel.boundingBox())!;
	await page.mouse.move(10, 10);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
	await page.mouse.up();
	await expect(panel).toBeVisible();
	// a plain outside click still closes it
	await page.mouse.click(10, 10);
	await expect(panel).toHaveCount(0);
});

for (const button of ['right', 'middle'] as const) {
	test(`#541 a ${button} click outside does not close the panel on a later keyboard click`, async ({
		page,
	}) => {
		const db = await makeDb(page, 'OtherButton');
		await addProp(page, db.id, 'Notes', 'text');
		await page.goto(`/pages/${db.pageId}`);
		await page.getByRole('button', { name: 'Show/hide columns' }).click();
		const panel = page.getByRole('group', { name: 'Columns' });
		const notes = panel.locator('label', { hasText: 'Notes' }).locator('input[type=checkbox]');
		if (button === 'right') await page.mouse.click(10, 10, { button });
		// a real middle click starts Chromium's autoscroll, which can swallow the next key
		else await page.locator('body').dispatchEvent('pointerdown', { button: 1 });
		await notes.press('Space');
		await expect(notes).not.toBeChecked();
		await expect(panel).toBeVisible();
	});
}

test('#764 move a column left then right, first save fails: the last click wins', async ({ page }) => {
	const db = await makeDb(page, 'MoveFail');
	for (const n of ['Notes', 'Extra', 'Last']) await addProp(page, db.id, n, 'text');
	await page.goto(`/pages/${db.pageId}`);
	const heads = page.locator('section.dbv th button.th[aria-label^="Column "]');
	await expect(heads).toHaveText(['Name', 'Notes', 'Extra', 'Last']);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const state = await failFirstViewPatch(page, db.viewId);
	await page.getByRole('button', { name: 'Move Extra left' }).click();
	await expect(heads).toHaveText(['Name', 'Extra', 'Notes', 'Last']);
	await page.getByRole('button', { name: 'Move Extra right' }).click();
	await expect.poll(() => state.done).toBe(2);
	await expect(heads).toHaveText(['Name', 'Notes', 'Extra', 'Last']);
	await page.reload();
	await expect(heads).toHaveText(['Name', 'Notes', 'Extra', 'Last']);
});

test('#725 Cancel on one column’s rename question leaves the other column’s box alone', async ({ page }) => {
	const db = await makeDb(page, 'TwoSelects');
	const statusId = await addProp(page, db.id, 'Status', 'select', workHome);
	await addProp(page, db.id, 'Area', 'select', {
		options: [
			{ id: 'n', label: 'North', color: 'work' },
			{ id: 's', label: 'South', color: 'hobby' },
		],
	});
	await addRecord(page, db.id, { [statusId]: 'o1' });
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	await choices.fill('Job, Home');
	await page.getByRole('button', { name: 'Column Area' }).click();
	const ask = page.getByRole('alertdialog');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(ask).toHaveCount(0);
	await expect(page.getByRole('group', { name: 'Area column settings' })).toBeVisible();
	await expect(choices).toHaveValue('North, South');
});

for (const how of ['the server answers 500', 'the connection drops after Rename']) {
	test(`#725 typed choices stay in the box when ${how}`, async ({ page }) => {
		const db = await makeDb(page, 'KeepTyped');
		const propId = await addProp(page, db.id, 'Status', 'select', workHome);
		await addRecord(page, db.id, { [propId]: 'o2' });
		await page.goto(`/pages/${db.pageId}`);
		const rename = how.endsWith('Rename');
		await page.route(`**/api/database-properties/${propId}`, async (route) => {
			if (rename && !route.request().postDataJSON().confirm) return route.continue();
			if (rename) return route.abort();
			await route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: { code: 'internal', message: 'Failed save' } }),
			});
		});
		await page.getByRole('button', { name: 'Column Status' }).click();
		const choices = page.getByLabel('Choices, separated by commas');
		const typed = rename ? 'Work, Dentist' : 'Work, Home, Gym';
		await choices.fill(typed);
		await choices.blur();
		if (rename) await page.getByRole('alertdialog').getByRole('button', { name: 'Rename' }).click();
		await expect(page.locator('.toast')).toBeVisible();
		await expect(choices).toHaveValue(typed);
		expect((await storedProp(page, db.id, propId)).config).toEqual(workHome);
	});
}

test('#541 the column menu is placed again when it grows', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 630 });
	const db = await makeDb(page, 'Grow');
	await addProp(page, db.id, 'Notes', 'text');
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Notes' }).click();
	const menu = page.getByRole('group', { name: 'Notes column settings' });
	const remove = menu.getByRole('button', { name: 'Delete…' });
	await expect(remove).toBeInViewport({ ratio: 1 });
	await menu.getByLabel('Type').selectOption('select');
	await expect(menu.getByLabel('Choices, separated by commas')).toBeAttached();
	await expect(remove).toBeInViewport({ ratio: 1 });
});

test('#725 the Type box shows the saved type again when a type change is cancelled or fails', async ({
	page,
}) => {
	const db = await makeDb(page, 'TypeBox');
	const propId = await addProp(page, db.id, 'Status', 'select', workHome);
	await addRecord(page, db.id, { [propId]: 'o2' });
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const type = page.getByRole('group', { name: 'Status column settings' }).getByLabel('Type');
	await type.selectOption('number');
	const ask = page.getByRole('alertdialog');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(ask).toHaveCount(0);
	await expect(type).toHaveValue('select');
	await page.route(`**/api/database-properties/${propId}`, (r) => r.abort());
	await type.selectOption('number');
	await expect(page.locator('.toast')).toBeVisible();
	await expect(type).toHaveValue('select');
});

const twoTags = {
	options: [
		{ id: 'red', label: 'Red', color: 'exam' },
		{ id: 'blue', label: 'Blue', color: 'work' },
	],
};

/** a multi-select row, on the table or its record page; `plan` says what each PATCH does in turn */
async function retryRow(page: Page, where: 'table' | 'record', plan: ('fail' | 'slow' | 'ok')[]) {
	const db = await makeDb(page, 'RetryPick');
	const titleId = db.props[0]!.id;
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', twoTags);
	const recId = await addRecord(page, db.id, { [titleId]: 'Row1' });
	const recPage = await api(page, 'POST', `/api/database-records/${recId}/page`);
	const state = { sent: 0, done: 0 };
	await page.route(`**/api/database-records/${recId}`, async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue();
		const step = plan[state.sent++] ?? 'ok';
		if (step === 'fail')
			await route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: { code: 'internal', message: 'Failed save' } }),
			});
		else {
			if (step === 'slow') await new Promise((r) => setTimeout(r, 2000));
			await route.fulfill({ response: await route.fetch() });
		}
		state.done++;
	});
	await page.goto(`/pages/${where === 'table' ? db.pageId : (recPage.j as { pageId: string }).pageId}`);
	const summary = page.getByLabel(where === 'table' ? 'Tags of Row1' : 'Tags', { exact: true });
	await summary.click();
	const cell = summary.locator('..').locator('..');
	const box = (name: string) => cell.getByRole('checkbox', { name });
	const retry = cell.getByRole('button', { name: 'Retry' });
	const stored = async () =>
		(
			(await api(page, 'GET', `/api/database-records/${recId}`)).j as {
				row: { values: Record<string, unknown> };
			}
		).row.values[tagsId] ?? [];
	/** every request answered: the screen and the database agree on `want` */
	const settled = async (n: number, want: string[], names = ['Red', 'Blue']) => {
		await expect.poll(() => state.done).toBe(n);
		await expect.poll(stored).toEqual(want);
		for (const name of names)
			await expect(box(name)).toBeChecked({ checked: want.includes(name.toLowerCase()) });
	};
	return { db, tagsId, state, box, retry, settled };
}

for (const where of ['table', 'record'] as const) {
	test(`#666 a tick while Retry runs keeps both picks (${where})`, async ({ page }) => {
		const { box, retry, settled } = await retryRow(page, where, ['fail', 'slow']);
		await box('Red').click();
		await retry.click();
		await box('Blue').check();
		await settled(3, ['red', 'blue']);
		await expect(retry).toHaveCount(0);
	});

	test(`#666 untick while Retry runs stores nothing (${where})`, async ({ page }) => {
		const { box, retry, settled } = await retryRow(page, where, ['fail', 'slow']);
		await box('Red').click();
		await retry.click();
		// ticked while the retry is still running, not only once it lands
		await expect(box('Red')).toBeChecked({ timeout: 1000 });
		await box('Red').uncheck();
		await settled(3, []);
		await expect(retry).toHaveCount(0);
	});
}

test('#666 a failed pick, then another pick without Retry: screen and store agree', async ({ page }) => {
	const { box, retry, settled } = await retryRow(page, 'table', ['fail']);
	await box('Red').click();
	await expect(retry).toBeVisible();
	await box('Blue').check();
	await settled(2, ['blue']);
	await expect(retry).toHaveCount(0);
});

test('#666 two failed picks, then Retry saves what Retry stands for', async ({ page }) => {
	const { box, retry, settled } = await retryRow(page, 'table', ['fail', 'fail']);
	await box('Red').click();
	await expect(retry).toBeVisible();
	await box('Blue').click();
	await settled(2, []);
	await retry.click();
	await settled(3, ['blue']);
	await expect(retry).toHaveCount(0);
});

test('#666 Retry fails again, then a pick: screen and store agree', async ({ page }) => {
	const { box, retry, settled } = await retryRow(page, 'table', ['fail', 'fail']);
	await box('Red').click();
	await retry.click();
	await settled(2, []);
	await expect(retry).toBeVisible();
	await box('Blue').check();
	await settled(3, ['blue']);
	await expect(retry).toHaveCount(0);
});

test('#666 a choice removed between the failure and Retry is left out of the retry', async ({ page }) => {
	const { db, tagsId, box, retry, settled } = await retryRow(page, 'table', ['ok', 'fail']);
	await box('Red').check();
	await settled(1, ['red']);
	await box('Blue').click();
	await expect(retry).toBeVisible();
	await page.getByRole('button', { name: 'Column Tags' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	await choices.fill('Red');
	await choices.blur();
	await expect.poll(async () => (await storedProp(page, db.id, tagsId)).config.options?.length).toBe(1);
	await expect(box('Blue')).toHaveCount(0);
	// the menu lies over the cell's Retry button
	await page.keyboard.press('Escape');
	await retry.click();
	await expect(retry).toHaveCount(0);
	await expect(box('Red')).toBeChecked();
	await settled(3, ['red'], ['Red']);
});

/** two database blocks on one page, both with a Notes column */
async function twoBlocks(page: Page) {
	const first = await makeDb(page, 'BlockA');
	const made = await api(page, 'POST', '/api/databases', {
		pageId: first.pageId,
		title: `BlockB ${stamp()}`,
	});
	const second = (made.j as { database: { id: string } }).database.id;
	await addProp(page, first.id, 'Notes', 'text');
	await addProp(page, second, 'Notes', 'text');
	const got = await api(page, 'GET', `/api/pages/${first.pageId}`);
	const revision = (got.j as { page: { revision: number } }).page.revision;
	const content = [first.id, second].map((databaseId) => ({ type: 'database', attrs: { databaseId } }));
	await api(page, 'PATCH', `/api/pages/${first.pageId}`, { revision, doc: { type: 'doc', content } });
	await page.goto(`/pages/${first.pageId}`);
	const a = page.locator(`section[data-db="${first.id}"]`);
	const b = page.locator(`section[data-db="${second}"]`);
	await expect(a.getByRole('button', { name: 'Column Notes' })).toBeVisible();
	await expect(b.getByRole('button', { name: 'Column Notes' })).toBeVisible();
	return { a, b, pageId: first.pageId };
}

test('#541 a click in another database closes this database’s column menu', async ({ page }) => {
	const { a, b, pageId } = await twoBlocks(page);
	const menus = page.getByRole('group', { name: 'Notes column settings' });
	await b.getByRole('button', { name: 'Column Notes' }).click();
	await expect(b.getByRole('group', { name: 'Notes column settings' })).toBeVisible();
	await a.getByRole('button', { name: 'Column Notes' }).click();
	await expect(a.getByRole('group', { name: 'Notes column settings' })).toBeVisible();
	await expect(menus).toHaveCount(1);
	await page.goBack();
	await expect(menus).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/pages/${pageId}`));
	// a toolbar tool too
	await b.getByRole('button', { name: 'Column Notes' }).click();
	await a.getByRole('button', { name: '+ Filter' }).click();
	await expect(menus).toHaveCount(0);
});

test('#541 a click in another database closes this database’s toolbar panel', async ({ page }) => {
	const { a, b } = await twoBlocks(page);
	await b.getByRole('button', { name: 'Show/hide columns' }).click();
	await expect(b.getByRole('group', { name: 'Columns' })).toBeVisible();
	await a.getByRole('button', { name: 'Column Notes' }).click();
	await expect(b.getByRole('group', { name: 'Columns' })).toHaveCount(0);
	await expect(a.getByRole('group', { name: 'Notes column settings' })).toBeVisible();
});

for (const how of ['Esc', 'Back'] as const) {
	test(`#541 ${how} saves the typed column name and choices, without an error`, async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const db = await makeDb(page, 'TypedClose');
		const propId = await addProp(page, db.id, 'Status', 'select', workHome);
		await page.goto(`/pages/${db.pageId}`);
		const close = () => (how === 'Esc' ? page.keyboard.press('Escape') : page.goBack());

		await page.getByRole('button', { name: 'Column Status' }).click();
		const choices = page.getByLabel('Choices, separated by commas');
		await choices.fill('Work, Home, Gym');
		await close();
		await expect(choices).toHaveCount(0);
		expect.soft(errors, 'page errors after closing on choices').toEqual([]);
		await expect
			.poll(async () => (await storedProp(page, db.id, propId)).config.options?.map((o) => o.label))
			.toEqual(['Work', 'Home', 'Gym']);

		await page.getByRole('button', { name: 'Column Status' }).click();
		await page.getByRole('group', { name: 'Status column settings' }).getByLabel('Name').fill('Stage');
		await close();
		await expect(page.getByRole('button', { name: 'Column Stage' })).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/pages/${db.pageId}`));
		expect(errors).toEqual([]);
	});

	test(`#725 ${how} with a typed rename of a used choice asks, and Rename saves it`, async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const db = await makeDb(page, 'TypedAsk');
		const propId = await addProp(page, db.id, 'Status', 'select', workHome);
		await addRecord(page, db.id, { [propId]: 'o2' });
		await page.goto(`/pages/${db.pageId}`);
		await page.getByRole('button', { name: 'Column Status' }).click();
		await page.getByLabel('Choices, separated by commas').fill('Work, Dentist');
		if (how === 'Esc') await page.keyboard.press('Escape');
		else await page.goBack();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Rename' }).click();
		await expect
			.poll(async () => (await storedProp(page, db.id, propId)).config.options?.map((o) => o.label))
			.toEqual(['Work', 'Dentist']);
		await expect(page.getByRole('button', { name: 'Column Status' })).toBeVisible();
		await expect(page.locator('.toast')).toHaveText(/Saved/);
		expect(errors).toEqual([]);
	});
}

test('a removed choice reads "Removed choice", never its id', async ({ page }) => {
	const db = await makeDb(page, 'RemovedName');
	const titleId = db.props[0]!.id;
	const ids = ['13a7715f', 'o1'];
	const config = {
		options: [
			{ id: ids[0], label: 'Gone', color: 'exam' },
			{ id: ids[1], label: 'Also gone', color: 'work' },
		],
	};
	const oneId = await addProp(page, db.id, 'One', 'select', config);
	const manyId = await addProp(page, db.id, 'Many', 'multi_select', config);
	const textId = await addProp(page, db.id, 'Was text', 'text');
	await addRecord(page, db.id, {
		[titleId]: 'Row1',
		[oneId]: ids[0],
		[manyId]: ids,
		[textId]: 'My own words',
	});
	for (const prop of [oneId, manyId]) {
		const r = await api(page, 'PATCH', `/api/database-properties/${prop}`, {
			config: { options: [] },
			confirm: true,
		});
		expect(r.s).toBe(200);
	}
	// typed text that no longer fits is not a removed choice: it stays as is (D-19)
	await api(page, 'PATCH', `/api/database-properties/${textId}`, { type: 'select', confirm: true });
	await page.goto(`/pages/${db.pageId}`);
	const one = page.getByLabel('One of Row1');
	await expect(one.locator('option:checked')).toHaveText('Removed choice');
	await expect(page.getByLabel('Was text of Row1').locator('option:checked')).toContainText('My own words');
	await page.getByLabel('Many of Row1').click();
	await expect(page.locator('label.stale')).toHaveText(['Removed choice', 'Removed choice']);
	const row = page.locator('section.dbv tbody tr').first();
	for (const id of ids) await expect(row).not.toContainText(id);
});

test('#725 the choices box shows the saved choices after a save that changes nothing', async ({ page }) => {
	const db = await makeDb(page, 'NoOp');
	await addProp(page, db.id, 'Status', 'select', workHome);
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Column Status' }).click();
	const choices = page.getByLabel('Choices, separated by commas');
	await choices.fill('  Work ,Home, Work,, ');
	await choices.blur();
	await expect(page.locator('.toast')).toHaveText(/Saved/);
	await expect(choices).toHaveValue('Work, Home');
});

/** 101 rows and one multi-select column with choice A: the last row is behind "Load more" */
async function longTable(page: Page) {
	const db = await makeDb(page, 'LoadMore');
	const titleId = db.props[0]!.id;
	const a = { id: 'a', label: 'A', color: 'work' };
	const tagsId = await addProp(page, db.id, 'Tags', 'multi_select', { options: [a] });
	for (let i = 1; i <= 100; i++) await addRecord(page, db.id, { [titleId]: `Row${i}` });
	const last = await addRecord(page, db.id, { [titleId]: 'Row101' });
	const addChoice = async () => {
		const r = await api(page, 'PATCH', `/api/database-properties/${tagsId}`, {
			config: { options: [a, { id: 'n', label: 'New', color: 'hobby' }] },
		});
		expect(r.s, JSON.stringify(r.j)).toBe(200);
	};
	const stored = async () =>
		(
			(await api(page, 'GET', `/api/database-records/${last}`)).j as {
				row: { values: Record<string, unknown> };
			}
		).row.values[tagsId];
	return { db, tagsId, last, addChoice, stored };
}

test('#726 a choice added elsewhere survives a tick on a row brought in by Load more', async ({ page }) => {
	const { db, tagsId, last, addChoice, stored } = await longTable(page);
	await page.goto(`/pages/${db.pageId}`);
	await expect(page.getByRole('button', { name: 'Load 1 more' })).toBeVisible();
	// another tab adds the choice and ticks it on the row this tab has not loaded
	await addChoice();
	const r = await api(page, 'PATCH', `/api/database-records/${last}`, { values: { [tagsId]: ['n'] } });
	expect(r.s, JSON.stringify(r.j)).toBe(200);
	await page.getByRole('button', { name: 'Load 1 more' }).click();
	const summary = page.getByLabel('Tags of Row101');
	await summary.click();
	await summary.locator('..').getByRole('checkbox', { name: 'A', exact: true }).check();
	await expect.poll(stored).toEqual(['n', 'a']);
});

test.describe('held reply', () => {
	// the service worker would answer the GET past page.route
	test.use({ serviceWorkers: 'block' });

	test('#726 a late Load more reply never puts back the older choices', async ({ page }) => {
		const { db } = await longTable(page);
		let release = () => {};
		const held = new Promise<void>((r) => (release = r));
		let answered = false;
		await page.route(/\/api\/databases\/.*offset=100/, async (route) => {
			const response = await route.fetch(); // answered now, with the columns of now
			answered = true;
			await held;
			await route.fulfill({ response });
		});
		await page.goto(`/pages/${db.pageId}`);
		await page.getByRole('button', { name: 'Load 1 more' }).click();
		await expect.poll(() => answered).toBe(true);
		// this tab adds a choice while the reply is still on its way
		await page.getByRole('button', { name: 'Column Tags' }).click();
		const choices = page.getByLabel('Choices, separated by commas');
		await choices.fill('A, New');
		await choices.blur();
		await expect(page.locator('.toast')).toHaveText(/Saved/);
		await page.keyboard.press('Escape');
		const delivered = page.waitForResponse((r) => r.url().includes('offset=100'));
		release();
		await delivered;
		await expect(page.locator('tbody .lt-skel')).toHaveCount(0); // the reply has been handled
		const summary = page.getByLabel('Tags of Row1', { exact: true });
		await summary.click();
		await expect(summary.locator('..').getByRole('checkbox', { name: 'New' })).toBeVisible();
	});
});

test.describe('touch tablet', () => {
	test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });
	// the on-screen keyboard shrinks the layout (interactive-widget=resizes-content)
	const keyboardUp = { width: 1280, height: 420 };

	async function notesDb(page: Page) {
		const db = await makeDb(page, 'Tablet');
		await addProp(page, db.id, 'Notes', 'text');
		await page.goto(`/pages/${db.pageId}`);
		return db;
	}

	test('#541 the keyboard does not turn the open column menu into a sheet; the next one follows the screen', async ({
		page,
	}) => {
		await notesDb(page);
		await page.getByRole('button', { name: 'Column Notes' }).tap();
		const menu = page.getByRole('group', { name: 'Notes column settings' });
		const name = menu.getByLabel('Name');
		await name.tap();
		await name.press('End');
		await page.setViewportSize(keyboardUp);
		await expect(menu).toBeVisible();
		await expect(name).toBeFocused();
		await expect(name).toBeInViewport();
		await page.keyboard.type(' more');
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Column Notes more' })).toBeVisible();
		// still short: a menu opened now is the sheet
		await page.getByRole('button', { name: 'Column Notes more' }).tap();
		await expect(page.getByRole('dialog', { name: 'Notes more column settings' })).toBeVisible();
	});

	test('#541 an open column sheet stays when the screen grows, and keeps the typed name', async ({
		page,
	}) => {
		await notesDb(page);
		await page.setViewportSize(keyboardUp);
		await page.getByRole('button', { name: 'Column Notes' }).tap();
		const sheet = page.getByRole('dialog', { name: 'Notes column settings' });
		const name = sheet.getByLabel('Name');
		await name.fill('Notes more');
		await page.setViewportSize({ width: 1280, height: 800 });
		await expect(sheet).toBeVisible();
		await expect(name).toBeFocused();
		await expect(name).toHaveValue('Notes more');
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Column Notes more' })).toBeVisible();
		// tall again: a menu opened now is the popup
		await page.getByRole('button', { name: 'Column Notes more' }).tap();
		await expect(page.getByRole('group', { name: 'Notes more column settings' })).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});

	test('#541 the keyboard leaves an open toolbar panel and its typed text alone', async ({ page }) => {
		await notesDb(page);
		await page.getByRole('button', { name: '+ Column' }).tap();
		const name = page.getByLabel('Property name');
		await name.fill('Due');
		await page.setViewportSize(keyboardUp);
		await expect(name).toBeFocused();
		await expect(name).toHaveValue('Due');
	});
});
