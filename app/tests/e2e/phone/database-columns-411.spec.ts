// PR 880: database column settings sheet, Back closing, and fast multi-select on phone (#541 DB-2/DB-3, #666).
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, signIn } from './helpers';

const createdPages: string[] = [];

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

test('#541 DB-2 phone can rename, retype, set Select choices, move, hide, and delete a column in a BottomSheet with 48 dp targets', async ({
	page,
}) => {
	const db = await makeDb(page, 'PhoneCols');
	const pRes = await api(page, 'POST', `/api/databases/${db.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: {},
	});
	expect(pRes.s).toBe(201);
	const propId = (pRes.j as { prop: { id: string } }).prop.id;

	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const colsPanel = page.getByRole('group', { name: 'Columns' });
	await expect(colsPanel).toBeVisible();
	await expectTargets48(page);

	await colsPanel.getByRole('button', { name: 'Edit Status' }).click();
	const sheet = page.getByRole('dialog', { name: 'Status column settings' });
	await expect(sheet).toBeVisible();
	await expectTargets48(page);

	// Set choices
	const choices = sheet.getByLabel('Choices, separated by commas');
	await choices.fill('To do, Doing, Done');
	await choices.blur();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const p = (
				r.j as { database: { props: { id: string; config: { options?: { label: string }[] } }[] } }
			).database.props.find((x) => x.id === propId);
			return p?.config.options?.map((o) => o.label);
		})
		.toEqual(['To do', 'Doing', 'Done']);

	// Rename
	const name = sheet.getByLabel('Name', { exact: true });
	await name.fill('Stage');
	await name.blur();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const p = (r.j as { database: { props: { id: string; name: string }[] } }).database.props.find(
				(x) => x.id === propId,
			);
			return p?.name;
		})
		.toBe('Stage');

	// Back closes sheet without leaving the page (#541 DB-3)
	const url = page.url();
	await page.goBack();
	await expect(sheet).toHaveCount(0);
	expect(page.url()).toBe(url);

	// View settings also closes with Back without leaving the page (#541 DB-3)
	await page.getByRole('button', { name: 'View settings' }).click();
	const vs = page.getByRole('group', { name: 'View settings' });
	await expect(vs).toBeVisible();
	await page.goBack();
	await expect(vs).toHaveCount(0);
	expect(page.url()).toBe(url);

	// Reopen sheet for Move, Hide, Retype, and Delete
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await colsPanel.getByRole('button', { name: 'Edit Stage' }).click();
	const sheet2 = page.getByRole('dialog', { name: 'Stage column settings' });
	await expect(sheet2).toBeVisible();

	// Move left
	await sheet2.getByRole('button', { name: '← Move' }).click();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const v = (
				r.j as { database: { views: { id: string; config: { order?: string[] } }[] } }
			).database.views.find((x) => x.id === db.viewId);
			return v?.config.order?.[0];
		})
		.toBe(propId);

	// Hide (closes sheet)
	await sheet2.getByRole('button', { name: 'Hide' }).click();
	await expect(sheet2).toHaveCount(0);
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const v = (
				r.j as { database: { views: { id: string; config: { hidden?: string[] } }[] } }
			).database.views.find((x) => x.id === db.viewId);
			return v?.config.hidden ?? [];
		})
		.toContain(propId);

	// Reopen, verify button reads Show (not Hide), Retype to text, and Delete
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await colsPanel.getByRole('button', { name: 'Edit Stage' }).click();
	await expect(sheet2).toBeVisible();
	await expect(sheet2.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
	await sheet2.getByLabel('Type').selectOption('text');
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			const p = (r.j as { database: { props: { id: string; type: string }[] } }).database.props.find(
				(x) => x.id === propId,
			);
			return p?.type;
		})
		.toBe('text');
	await sheet2.getByRole('button', { name: 'Delete…' }).click();
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			return (r.j as { database: { props: { id: string }[] } }).database.props.some((x) => x.id === propId);
		})
		.toBe(false);
});

test('#541 DB-2 column settings sheet and Show/hide panel fit 320 px wide with no horizontal overflow or clipping', async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	const db = await makeDb(page, 'Phone320');
	await api(page, 'POST', `/api/databases/${db.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: {},
	});
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	const colsPanel = page.getByRole('group', { name: 'Columns' });
	await expect(colsPanel).toBeVisible();
	const panelClip = await colsPanel.evaluate((el) => {
		const pr = el.getBoundingClientRect();
		const buttons = [...el.querySelectorAll('button')].map((b) => ({
			label: b.getAttribute('aria-label') || b.textContent?.trim() || '',
			right: b.getBoundingClientRect().right,
		}));
		return {
			scrollW: el.scrollWidth,
			clientW: el.clientWidth,
			panelRight: pr.right,
			clipped: buttons.filter((b) => b.right > pr.right + 1),
		};
	});
	expect(panelClip.scrollW).toBeLessThanOrEqual(panelClip.clientW + 1);
	expect(panelClip.clipped).toEqual([]);

	await page.getByRole('button', { name: 'Edit Status' }).click();
	const sheet = page.getByRole('dialog', { name: 'Status column settings' });
	await expect(sheet).toBeVisible();
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	expect(overflow).toBeLessThanOrEqual(1);
});

test('#666 fast second multi-select pick keeps both on phone', async ({ page }) => {
	const db = await makeDb(page, 'PhoneMulti');
	const titleId = db.props[0]!.id;
	const tagsRes = await api(page, 'POST', `/api/databases/${db.id}/properties`, {
		name: 'Tags',
		type: 'multi_select',
		config: {
			options: [
				{ id: 'red', label: 'Red', color: 'exam' },
				{ id: 'blue', label: 'Blue', color: 'work' },
			],
		},
	});
	const tagsId = (tagsRes.j as { prop: { id: string } }).prop.id;
	const recRes = await api(page, 'POST', `/api/databases/${db.id}/records`, {
		values: { [titleId]: 'Item1' },
	});
	const recId = (recRes.j as { row: { id: string } }).row.id;

	await page.route(`**/api/database-records/${recId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			await new Promise((r) => setTimeout(r, 600));
		}
		await route.continue();
	});

	await page.goto(`/pages/${db.pageId}`);
	const summary = page.getByLabel('Tags of Item1');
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
	await page.unroute(`**/api/database-records/${recId}`);
});

test('#541 phone Back saves the typed column name, without an error', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const db = await makeDb(page, 'PhoneTyped');
	await api(page, 'POST', `/api/databases/${db.id}/properties`, { name: 'Notes', type: 'text' });
	await page.goto(`/pages/${db.pageId}`);
	await page.getByRole('button', { name: 'Show/hide columns' }).click();
	await page.getByRole('button', { name: 'Edit Notes' }).click();
	const sheet = page.getByRole('dialog', { name: 'Notes column settings' });
	await sheet.getByLabel('Name', { exact: true }).fill('Stage');
	await page.goBack();
	await expect(sheet).toHaveCount(0);
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/databases/${db.id}`);
			return (r.j as { database: { props: { name: string }[] } }).database.props.map((p) => p.name);
		})
		.toContain('Stage');
	await expect(page).toHaveURL(new RegExp(`/pages/${db.pageId}`));
	expect(errors).toEqual([]);
});
