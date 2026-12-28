// PR #894 regression & polish tests (phone):
// #690 (phone graph Selected panel / Open page visible), #778 (local graph button names match visible text),
// #549 (PAGES-15 legend & Show outside seg, PAGES-16 48 dp checkboxes & pluralized links, PAGES-22 left-aligned slash),
// #550 (DB-10 48 dp checkbox hit target, DB-16 board opens on first non-empty column).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const apiPost = async <T>(page: Page, url: string, data: unknown): Promise<T> => {
	const r = await page.request.post(url, { data, headers: { Origin: new URL(page.url()).origin } });
	expect(r.ok(), `POST ${url} -> ${r.status()}`).toBe(true);
	return (await r.json()) as T;
};

test.beforeEach(async ({ page }) => signIn(page));

test('#690 & #549 PAGES-16: phone graph shows Selected panel with Open page, 48 dp checkboxes and singular link count', async ({
	page,
}) => {
	const p1 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `PGraphA ${Date.now()}`,
			parentId: null,
		})
	).page.id;
	const p2 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `PGraphB ${Date.now()}`,
			parentId: null,
		})
	).page.id;
	// Link p1 -> p2 so list view has "1 link out"
	await page.request.patch(`/api/pages/${p1}`, {
		headers: { Origin: new URL(page.url()).origin },
		data: {
			revision: 1,
			doc: {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'pageLink', attrs: { pageId: p2 } }] }],
			},
		},
	});

	try {
		await page.goto('/pages/graph');
		await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();

		// PAGES-16: pluralization in list view
		const listBtn = page.getByRole('button', { name: /Show graph|Show as list instead/ });
		if ((await listBtn.textContent())?.includes('Show as list')) await listBtn.tap();
		await expect(page.getByRole('list', { name: 'Pages and their links' })).toContainText('1 link out');
		await expect(page.getByRole('list', { name: 'Pages and their links' })).not.toContainText('1 links out');

		// PAGES-16: checkbox labels >= 48 dp tall
		const labelBox = await page.locator('fieldset.show label').first().boundingBox();
		expect(labelBox, 'checkbox label').not.toBeNull();
		expect(Math.round(labelBox!.height)).toBeGreaterThanOrEqual(48);

		// #690: switch to graph, select a node -> aside.sel with Open page is visible and no horizontal overflow
		await page.getByRole('button', { name: 'Show graph' }).tap();
		await page.locator('canvas').waitFor();
		await page.waitForTimeout(400);
		await page.locator('[role=application]').focus();
		await page.keyboard.press('ArrowRight');

		const openLink = page.locator('aside.sel').getByRole('link', { name: 'Open page' });
		await expect(openLink).toBeVisible();
		const openBox = await openLink.boundingBox();
		expect(Math.round(openBox!.height)).toBeGreaterThanOrEqual(48);
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
		expect(overflow).toBe(false);
	} finally {
		await page.request.delete(`/api/pages/${p1}`, { headers: { Origin: new URL(page.url()).origin } });
		await page.request.delete(`/api/pages/${p2}`, { headers: { Origin: new URL(page.url()).origin } });
	}
});

test('#778 & #549 PAGES-15: phone local graph depth buttons match visible text', async ({ page }) => {
	// new accounts start with Graph off
	await page.request.patch('/api/me/prefs', {
		headers: { Origin: new URL(page.url()).origin },
		data: { features: { graph: true } },
	});
	const p1 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `PLocalA ${Date.now()}`,
			parentId: null,
		})
	).page.id;
	const p2 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `PLocalB ${Date.now()}`,
			parentId: p1,
		})
	).page.id;
	try {
		await page.goto(`/pages/${p2}`);
		await page.getByRole('button', { name: 'Page menu' }).tap();
		await page.getByRole('menuitem', { name: 'Show links around this page' }).tap();
		const dlg = page.getByRole('dialog');
		await expect(dlg).toBeVisible();
		const d1 = dlg.getByRole('button', { name: 'Nearby', exact: true });
		const d2 = dlg.getByRole('button', { name: 'Two steps out', exact: true });
		await expect(d1).toBeVisible();
		await expect(d2).toBeVisible();
		expect(Math.round((await d1.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
		expect(Math.round((await d2.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
		await expect(dlg.locator('.legend')).toContainText('Page links');
	} finally {
		await page.request.delete(`/api/pages/${p1}`, { headers: { Origin: new URL(page.url()).origin } });
	}
});

test('#550 DB-10 & DB-16: phone checkbox has 48 dp hit target and board opens on first non-empty column', async ({
	page,
}) => {
	const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
		title: `PhoneDB894 ${Date.now()}`,
	});
	const doneProp = (
		await apiPost<{ prop: { id: string } }>(page, `/api/databases/${database.id}/properties`, {
			name: 'Done',
			type: 'checkbox',
		})
	).prop.id;
	await apiPost(page, `/api/databases/${database.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: {
			options: [
				{ id: 'todo', label: 'Todo', color: 'grey' },
				{ id: 'doing', label: 'Doing', color: 'yellow' },
			],
		},
	});
	const dto = await page.request.get(`/api/databases/${database.id}`).then((r) => r.json());
	const statusId = dto.database.props.find((p: { name: string }) => p.name === 'Status').id;
	const tpId = dto.database.props.find((p: { type: string }) => p.type === 'title').id;
	await apiPost(page, `/api/databases/${database.id}/records`, {
		values: { [tpId]: 'Task1', [doneProp]: false, [statusId]: 'doing' },
	});
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Board', type: 'board' });

	try {
		await page.goto(`/pages/${database.pageId}`);
		// DB-10: tapping inside a 48x48 box around the checkbox toggles it
		const chk = page.getByRole('checkbox', { name: 'Done of Task1' });
		const wrap = page.locator('label.chk').first();
		await expect(wrap).toBeVisible();
		await wrap.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
		const wb = (await wrap.boundingBox())!;
		expect(Math.round(wb.width)).toBeGreaterThanOrEqual(48);
		expect(Math.round(wb.height)).toBeGreaterThanOrEqual(48);
		await page.touchscreen.tap(wb.x + wb.width - 6, wb.y + wb.height / 2);
		await expect(chk).toBeChecked();

		// DB-16: switching to Board opens on Doing (1), not empty Todo (0)
		await page.getByRole('tab', { name: /Board/ }).tap();
		await expect(page.getByRole('tab', { name: 'Doing 1' })).toHaveAttribute('aria-selected', 'true');
	} finally {
		await page.request.delete(`/api/pages/${database.pageId}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});

test('#549 PAGES-22: phone slash menu rows are left-aligned', async ({ page }) => {
	const p = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `Slash894 ${Date.now()}`,
			parentId: null,
		})
	).page.id;
	try {
		await page.goto(`/pages/${p}`);
		await page.locator('.pm').tap();
		await page.keyboard.type('/');
		const opt = page.locator('.slash [role="option"]').first();
		await expect(opt).toBeVisible();
		const justify = await opt.evaluate((el) => getComputedStyle(el).justifyContent);
		expect(justify).not.toBe('center');
	} finally {
		await page.request.delete(`/api/pages/${p}`, { headers: { Origin: new URL(page.url()).origin } });
	}
});
