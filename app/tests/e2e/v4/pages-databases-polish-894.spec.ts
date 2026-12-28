// PR #894 regression & polish tests (desktop):
// #697 (500-row cap + New + Load more), #593 (lost reply on new record across Table/Board/Calendar),
// #778 (graph buttons & labels match for eyes and screen readers), #549 (PAGES-6, PAGES-15, PAGES-28),
// #550 (DB-7, DB-11, DB-13, DB-14), #555 (DB-19).
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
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

const apiPost = async <T>(page: Page, url: string, data: unknown): Promise<T> => {
	const r = await page.request.post(url, { data, headers: { Origin: new URL(page.url()).origin } });
	expect(r.ok(), `POST ${url} -> ${r.status()}`).toBe(true);
	return (await r.json()) as T;
};

const apiGet = async <T>(page: Page, url: string): Promise<T> => {
	const r = await page.request.get(url);
	expect(r.ok(), `GET ${url} -> ${r.status()}`).toBe(true);
	return (await r.json()) as T;
};

test.beforeEach(async ({ page }) => signIn(page));

test('#697 table at 500-row cap: + New then Load more shows every record once without each_key_duplicate', async ({
	page,
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error' && m.text().includes('each_key_duplicate')) errors.push(m.text());
	});

	const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
		title: `Cap500 ${Date.now()}`,
	});
	const dto = (
		await apiGet<{ database: { props: { id: string; type: string }[] } }>(
			page,
			`/api/databases/${database.id}`,
		)
	).database;
	const tp = dto.props.find((x) => x.type === 'title')!;

	// Seed 501 records fast in-page
	await page.evaluate(
		async ({ dbId, tpId }) => {
			for (let i = 0; i < 501; i++) {
				const r = await fetch(`/api/databases/${dbId}/records`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ values: { [tpId]: `rec-${String(i).padStart(3, '0')}` } }),
				});
				if (!r.ok) throw new Error(`seed ${i} -> ${r.status}`);
			}
		},
		{ dbId: database.id, tpId: tp.id },
	);

	try {
		await page.goto(`/pages/${database.pageId}`);
		const foot = page.locator('.hint.foot');
		await expect(foot).toContainText('Showing 100 of 501');

		for (let i = 0; i < 4; i++) {
			await page.getByRole('button', { name: /Load \d+ more/ }).click();
			await expect(page.locator('tbody tr td.ttl')).toHaveCount((i + 2) * 100);
		}
		await expect(foot).toContainText('Showing 500 of 501');

		await page.getByRole('button', { name: '+ New' }).click();
		await expect(page.locator('tbody tr td.ttl')).toHaveCount(501);
		await expect(foot).toContainText('Showing 501 of 502');

		await page.getByRole('button', { name: /Load \d+ more/ }).click();
		await expect(page.locator('tbody tr td.ttl')).toHaveCount(502);
		await expect(foot).toContainText('502 rows');

		const titles = await page
			.locator('tbody tr td.ttl input')
			.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value.trim() || 'Untitled'));
		expect(titles).toContain('rec-500');
		expect(titles.filter((t) => t === 'rec-500')).toHaveLength(1);
		expect(errors).toEqual([]);
	} finally {
		await page.request.delete(`/api/pages/${database.pageId}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});

for (const drops of [false, true])
	test(`#593 table: retrying New record after a lost reply does not duplicate, next click adds a second${drops ? ' (connection gone)' : ''}`, async ({
		page,
	}) => {
		const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
			title: `LostReplyTable ${Date.now()}`,
		});
		const total = async () =>
			(await apiGet<{ database: { total: number } }>(page, `/api/databases/${database.id}?limit=100`))
				.database.total;

		let faulted = false;
		await page.route(`**/api/databases/${database.id}/records`, async (route) => {
			if (route.request().method() !== 'POST') return route.fallback();
			if (!faulted) {
				faulted = true;
				await route.fetch(); // server commits
				if (drops) await page.context().setOffline(true);
				return route.abort(); // reply lost
			}
			return route.fallback();
		});

		try {
			await page.goto(`/pages/${database.pageId}`);
			const newBtn = page.getByRole('button', { name: 'New record' });
			await expect(newBtn).toBeVisible();

			await newBtn.click();
			await expect(
				page.locator('.toast').filter({ hasText: drops ? 'offline' : 'No reply from the server' }),
			).toBeVisible();
			await page.context().setOffline(false);
			expect(await total()).toBe(1);

			// Retry after lost reply -> must still be 1 record!
			await newBtn.click();
			await page.waitForTimeout(600);
			expect(await total()).toBe(1);
			await expect(page.locator('tbody tr td.ttl')).toHaveCount(1);

			// A fresh third click after the retry succeeded -> now 2 records
			await newBtn.click();
			await expect(page.locator('tbody tr td.ttl')).toHaveCount(2);
			expect(await total()).toBe(2);
		} finally {
			await page.unroute(`**/api/databases/${database.id}/records`);
			await page.request.delete(`/api/pages/${database.pageId}`, {
				headers: { Origin: new URL(page.url()).origin },
			});
		}
	});

test('#593 board and calendar: retrying add after a lost reply does not duplicate', async ({ page }) => {
	const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
		title: `LostReplyViews ${Date.now()}`,
	});
	await apiPost(page, `/api/databases/${database.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: { options: [{ id: 'todo', label: 'Todo', color: 'grey' }] },
	});
	await apiPost(page, `/api/databases/${database.id}/properties`, {
		name: 'Due',
		type: 'date',
	});
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Board', type: 'board' });
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Calendar', type: 'calendar' });

	const total = async () =>
		(await apiGet<{ database: { total: number } }>(page, `/api/databases/${database.id}?limit=100`)).database
			.total;

	let faultNext = false;
	await page.route(`**/api/databases/${database.id}/records`, async (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		if (faultNext) {
			faultNext = false;
			await route.fetch();
			return route.abort();
		}
		return route.fallback();
	});

	try {
		await page.goto(`/pages/${database.pageId}`);
		await page.getByRole('tab', { name: /Board/ }).click();
		faultNext = true;
		const boardNew = page.locator('[data-column="Todo"]').getByRole('button', { name: '+ New' });
		await boardNew.click();
		await expect(page.locator('.toast').filter({ hasText: 'No reply from the server' })).toBeVisible();
		expect(await total()).toBe(1);

		await boardNew.click();
		await page.waitForTimeout(600);
		expect(await total()).toBe(1);

		// Calendar view
		await page.getByRole('tab', { name: /Calendar/ }).click();
		faultNext = true;
		const dayCell = page.locator('.cell:not(.out)').first();
		await dayCell.hover();
		const plusBtn = dayCell.locator('button.newday');
		await plusBtn.click();
		await expect(page.locator('.toast').filter({ hasText: 'No reply from the server' })).toBeVisible();
		expect(await total()).toBe(2);

		await page.waitForTimeout(500); // past CalendarView's 400 ms double-click guard
		await dayCell.hover();
		await plusBtn.click();
		await page.waitForTimeout(600);
		expect(await total()).toBe(2);
	} finally {
		await page.unroute(`**/api/databases/${database.id}/records`);
		await page.request.delete(`/api/pages/${database.pageId}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});

test('#593 switching groupBy/dateProp after a lost reply sends a fresh idempotency key', async ({ page }) => {
	const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
		title: `LostReplySwitch ${Date.now()}`,
	});
	const status1 = (
		await apiPost<{ prop: { id: string } }>(page, `/api/databases/${database.id}/properties`, {
			name: 'Status',
			type: 'select',
			config: { options: [{ id: 'o0', label: 'Todo', color: 'grey' }] },
		})
	).prop.id;
	const status2 = (
		await apiPost<{ prop: { id: string } }>(page, `/api/databases/${database.id}/properties`, {
			name: 'Priority',
			type: 'select',
			config: { options: [{ id: 'o0', label: 'High', color: 'red' }] },
		})
	).prop.id;
	const date1 = (
		await apiPost<{ prop: { id: string } }>(page, `/api/databases/${database.id}/properties`, {
			name: 'Due',
			type: 'date',
		})
	).prop.id;
	const date2 = (
		await apiPost<{ prop: { id: string } }>(page, `/api/databases/${database.id}/properties`, {
			name: 'Start',
			type: 'date',
		})
	).prop.id;
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Board', type: 'board' });
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Calendar', type: 'calendar' });

	const total = async () =>
		(await apiGet<{ database: { total: number } }>(page, `/api/databases/${database.id}?limit=100`)).database
			.total;

	const seenKeys: { key: string | null; body: Record<string, unknown> }[] = [];
	let faultNext = false;
	await page.route(`**/api/databases/${database.id}/records`, async (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		const body = (route.request().postDataJSON() ?? {}) as { values?: Record<string, unknown> };
		seenKeys.push({
			key: route.request().headers()['x-idempotency-key'] ?? null,
			body: body.values ?? {},
		});
		if (faultNext) {
			faultNext = false;
			await route.fetch();
			return route.abort();
		}
		return route.fallback();
	});

	try {
		await page.goto(`/pages/${database.pageId}`);

		// Board: lost reply on Status=o0, switch groupBy to Priority (same option id o0!) -> fresh key, new row
		await page.getByRole('tab', { name: /Board/ }).click();
		faultNext = true;
		await page.locator('[data-column="Todo"]').getByRole('button', { name: '+ New' }).click();
		await expect(page.locator('.toast').filter({ hasText: 'No reply from the server' })).toBeVisible();
		expect(await total()).toBe(1);

		await page.getByRole('button', { name: 'View settings' }).click();
		await page.getByLabel('Group by').selectOption(status2);
		await expect(page.locator('[data-column="High"]')).toBeVisible();
		await page.locator('[data-column="High"]').getByRole('button', { name: '+ New' }).click();
		await expect.poll(total).toBe(2);
		expect(seenKeys[0]?.key).toBeTruthy();
		expect(seenKeys[1]?.key).toBeTruthy();
		expect(seenKeys[1]?.key).not.toBe(seenKeys[0]?.key);
		expect(seenKeys[0]?.body).toEqual({ [status1]: 'o0' });
		expect(seenKeys[1]?.body).toEqual({ [status2]: 'o0' });

		// Calendar: lost reply on Due=day, switch dateProp to Start -> fresh key, new row on same day
		await page.getByRole('tab', { name: /Calendar/ }).click();
		faultNext = true;
		const dayCell = page.locator('.cell:not(.out)').first();
		await dayCell.hover();
		await dayCell.locator('button.newday').click();
		await expect(page.locator('.toast').filter({ hasText: 'No reply from the server' })).toBeVisible();
		expect(await total()).toBe(3);

		await page.getByRole('button', { name: 'View settings' }).click();
		await page.getByLabel('Date property').selectOption(date2);
		await page.waitForTimeout(500);
		await dayCell.hover();
		await dayCell.locator('button.newday').click();
		await expect.poll(total).toBe(4);
		expect(seenKeys[2]?.key).toBeTruthy();
		expect(seenKeys[3]?.key).toBeTruthy();
		expect(seenKeys[3]?.key).not.toBe(seenKeys[2]?.key);
		expect(Object.keys(seenKeys[2]?.body ?? {})).toEqual([date1]);
		expect(Object.keys(seenKeys[3]?.body ?? {})).toEqual([date2]);
	} finally {
		await page.unroute(`**/api/databases/${database.id}/records`);
		await page.request.delete(`/api/pages/${database.pageId}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});

test('#778 & #549 PAGES-15: local graph and full graph labels match visible text and Show sits outside seg', async ({
	page,
}) => {
	// new accounts start with Graph off
	await page.request.patch('/api/me/prefs', {
		headers: { Origin: new URL(page.url()).origin },
		data: { features: { graph: true } },
	});
	const p1 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `GraphA ${Date.now()}`,
			parentId: null,
		})
	).page.id;
	const p2 = (
		await apiPost<{ page: { id: string } }>(page, '/api/pages', {
			title: `GraphB ${Date.now()}`,
			parentId: p1,
		})
	).page.id;

	try {
		await page.goto(`/pages/${p2}`);
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: 'Show links around this page' }).click();
		const dlg = page.getByRole('dialog');
		await expect(dlg).toBeVisible();

		// WCAG 2.5.3 Label in Name: accessible name contains visible text
		const d1 = dlg.getByRole('button', { name: 'Nearby', exact: true });
		const d2 = dlg.getByRole('button', { name: 'Two steps out', exact: true });
		await expect(d1).toBeVisible();
		await expect(d2).toBeVisible();
		await expect(d2).toHaveAttribute('aria-pressed', 'true');
		// PAGES-15: Show label sits outside the bordered .seg box
		const showInSeg = await dlg.evaluate(() => !!document.querySelector('.seg .lb'));
		expect(showInSeg).toBe(false);
		// PAGES-15: legend explains line colours
		await expect(dlg.locator('.legend')).toContainText('Page links');
		await expect(dlg.locator('.legend')).toContainText('Parent / child');

		// Full graph: Pages select accessible name matches visible label "Pages" (not "Scope")
		await page.goto('/pages/graph');
		await expect(page.getByRole('combobox', { name: 'Pages', exact: true })).toBeVisible();
		await expect(page.getByLabel('Scope')).toHaveCount(0);
	} finally {
		await page.request.delete(`/api/pages/${p1}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});

test('#549 PAGES-6 & PAGES-28, #550 DB-7/DB-11/DB-13/DB-14, #555 DB-19 desktop polish', async ({ page }) => {
	const { database } = await apiPost<{ database: { id: string; pageId: string } }>(page, '/api/databases', {
		title: `PolishDB ${Date.now()}`,
	});
	const dto = (
		await apiGet<{ database: { props: { id: string; type: string }[] } }>(
			page,
			`/api/databases/${database.id}`,
		)
	).database;
	const tp = dto.props.find((x) => x.type === 'title')!;
	await apiPost(page, `/api/databases/${database.id}/records`, { values: { [tp.id]: 'Alpha' } });
	await apiPost(page, `/api/databases/${database.id}/records`, { values: { [tp.id]: 'Beta' } });
	await apiPost(page, `/api/databases/${database.id}/properties`, { name: 'When', type: 'date' });
	await apiPost(page, `/api/databases/${database.id}/views`, { name: 'Calendar', type: 'calendar' });

	try {
		// PAGES-6: Pages tab active on /pages/<id>, /pages/graph, /pages/shared
		for (const route of [`/pages/${database.pageId}`, '/pages/graph', '/pages/shared']) {
			await page.goto(route);
			await expect(
				page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pages' }),
				route,
			).toHaveAttribute('aria-current', 'page');
		}

		// PAGES-28: Ready-made template description on its own line
		await page.goto(`/pages/${database.pageId}`);
		await page.getByRole('button', { name: 'New page ▾' }).click();
		await page.getByRole('menuitem', { name: /Ready-made templates/ }).click();
		const descDisplay = await page
			.getByRole('menu', { name: 'Starter templates' })
			.locator('small')
			.first()
			.evaluate((el) => getComputedStyle(el).display);
		expect(descDisplay).toBe('block');
		await page.keyboard.press('Escape');

		// DB-7: Open button visible without hover
		const openBtn = page.getByRole('button', { name: 'Open Alpha as page' });
		const openOpacity = await openBtn.evaluate((el) => Number(getComputedStyle(el).opacity));
		expect(openOpacity).toBeGreaterThan(0);

		// DB-14: title column min-width >= 200px
		const ttlMinW = await page
			.locator('tbody tr td.ttl')
			.first()
			.evaluate((el) => parseFloat(getComputedStyle(el).minWidth));
		expect(ttlMinW).toBeGreaterThanOrEqual(200);

		// DB-13: + Column type buttons stay compact (not 260px tall)
		await page.getByRole('button', { name: '+ Column' }).click();
		const btnH = await page
			.getByRole('group', { name: 'Add property' })
			.locator('.types button')
			.first()
			.evaluate((el) => el.getBoundingClientRect().height);
		expect(btnH).toBeLessThan(60);
		await page.keyboard.press('Escape');

		// DB-11: singular filter count grammar "1 row matches the filters"
		await page.getByRole('button', { name: '+ Filter' }).click();
		await page.getByLabel('Filter column').selectOption(tp.id);
		await page.getByLabel('Filter rule').selectOption('contains');
		await page.getByLabel('Filter value').fill('Alpha');
		await page.getByRole('button', { name: 'Add filter' }).click();
		await expect(page.locator('.hint.foot')).toContainText('1 row matches the filters');

		// DB-19: today's cell "+" visible on desktop without hover
		await page.getByRole('tab', { name: /Calendar/ }).click();
		const todayPlusOpacity = await page
			.locator('.cell.today .newday')
			.evaluate((el) => Number(getComputedStyle(el).opacity));
		expect(todayPlusOpacity).toBeGreaterThan(0);
	} finally {
		await page.request.delete(`/api/pages/${database.pageId}`, {
			headers: { Origin: new URL(page.url()).origin },
		});
	}
});
