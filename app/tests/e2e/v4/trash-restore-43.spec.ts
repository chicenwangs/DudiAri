// 4.3 trash and restore: record page identity (#674), record reminders (#688),
// archived child restore (#719), and trashed-archived tree restore (#180 / X10-001).
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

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

const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b === undefined ? undefined : JSON.stringify(b),
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body] as const,
	);

test('#674 trashed record page keeps its identity on reopen and disables Open for a view-only grantee', async ({
	page,
	browser,
}) => {
	await signIn(page);
	const suffix = Date.now().toString(36);
	const dbRes = await api(page, 'POST', '/api/databases', { title: `IdentityDB-${suffix}`, pageId: null });
	expect(dbRes.s).toBe(201);
	const dbId = (dbRes.j as { database: { id: string; pageId: string } }).database.id;
	const dbPageId = (dbRes.j as { database: { id: string; pageId: string } }).database.pageId;
	const dbGet = await api(page, 'GET', `/api/databases/${dbId}`);
	const titleProp = (dbGet.j as { database: { props: { id: string; type: string }[] } }).database.props.find(
		(p) => p.type === 'title',
	)!.id;
	const rec = await api(page, 'POST', `/api/databases/${dbId}/records`, {
		values: { [titleProp]: `Row-${suffix}` },
	});
	const recordId = (rec.j as { row: { id: string } }).row.id;
	const firstPageId = (
		(await api(page, 'POST', `/api/database-records/${recordId}/page`, {})).j as { pageId: string }
	).pageId;

	// invite a view-only grantee via /settings/users invite code
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const codeEl = page.locator('[role="status"] code').first();
	await expect(codeEl).toBeVisible();
	const code = (await codeEl.innerText()).trim();
	const viewerName = `view674_${suffix}`;
	const viewerPw = 'viewer pass phrase 674';
	const vctx = await browser.newContext({ baseURL: new URL(page.url()).origin });
	try {
		const vp = await vctx.newPage();
		await vp.goto('/signup');
		await vp.fill('#code', code);
		await vp.fill('#nu', viewerName);
		await vp.fill('#dn', 'Viewer 674');
		await vp.fill('#np', viewerPw);
		await vp.fill('#cp', viewerPw);
		await vp.getByRole('button', { name: 'Create account' }).click();
		await expect(vp).not.toHaveURL(/\/(signup|login|setup)/);
		const skip = vp.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();

		const shareRes = await api(page, 'POST', `/api/shares/page/${dbPageId}`, {
			username: viewerName,
			permission: 'view',
		});
		expect(shareRes.s).toBe(200);

		await page.goto(`/pages/${firstPageId}`);
		await expect(page.getByLabel('Page content')).toBeVisible();
		await page.getByLabel('Page content').click();
		await page.keyboard.type('identity body marker');
		await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

		// trash the record page via page menu
		await page.getByLabel('Page menu').click();
		const delWait = page.waitForResponse(
			(r) => r.url().endsWith(`/api/pages/${firstPageId}`) && r.request().method() === 'DELETE',
		);
		await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
		expect((await delWait).ok()).toBe(true);

		// view-only grantee sees Open disabled (no 403)
		await vp.goto(`/pages/${dbPageId}`);
		await expect(vp.locator('table tbody tr').first().getByRole('button', { name: /Open/ })).toBeDisabled();
		const direct = await api(vp, 'POST', `/api/database-records/${recordId}/page`, {});
		expect(direct.s).toBe(403);

		// owner reopens the record from the table -> exact same pageId, body text, and Row in section
		await page.goto(`/pages/${dbPageId}`);
		await page.locator('table tbody tr').first().getByRole('button', { name: /Open/ }).click();
		await expect(page).toHaveURL(new RegExp(`/pages/${firstPageId}$`));
		await expect(page.locator('article').first()).toContainText('Row in');
		await expect(page.getByLabel('Page content')).toContainText('identity body marker');
	} finally {
		await vctx.close();
		await api(page, 'DELETE', `/api/pages/${dbPageId}`);
	}
});

test('#688 database_record reminder disappears from /api/native after its page is trashed', async ({
	page,
}) => {
	await signIn(page);
	const suffix = Date.now().toString(36);
	const dbRes = await api(page, 'POST', '/api/databases', { title: `RemDB-${suffix}`, pageId: null });
	const dbId = (dbRes.j as { database: { id: string; pageId: string } }).database.id;
	const dbPageId = (dbRes.j as { database: { id: string; pageId: string } }).database.pageId;
	try {
		const rec = await api(page, 'POST', `/api/databases/${dbId}/records`, { values: {} });
		const recId = (rec.j as { row: { id: string } }).row.id;
		const recPage = (
			(await api(page, 'POST', `/api/database-records/${recId}/page`, {})).j as { pageId: string }
		).pageId;
		const at = new Date(Date.now() + 90 * 60_000).toISOString().slice(0, 19) + 'Z';
		const remRes = await api(page, 'POST', '/api/reminders', {
			source: 'database_record',
			sourceId: recId,
			at,
		});
		expect(remRes.s).toBe(201);

		const before = ((await api(page, 'GET', '/api/native')).j as { reminders: { sourceId: string }[] })
			.reminders;
		expect(before.some((r) => r.sourceId === recId)).toBe(true);

		const delRes = await api(page, 'DELETE', `/api/pages/${recPage}`);
		expect(delRes.s).toBe(200);

		const after = ((await api(page, 'GET', '/api/native')).j as { reminders: { sourceId: string }[] })
			.reminders;
		expect(after.some((r) => r.sourceId === recId)).toBe(false);
	} finally {
		await api(page, 'DELETE', `/api/pages/${dbPageId}`);
	}
});

test('#719 restoring one archived child from Archive leaves its parent archived', async ({ page }) => {
	await signIn(page);
	const suffix = Date.now().toString(36);
	const pId = (
		(await api(page, 'POST', '/api/pages', { parentId: null, title: `ArcP-${suffix}` })).j as {
			page: { id: string };
		}
	).page.id;
	const cId = (
		(await api(page, 'POST', '/api/pages', { parentId: pId, title: `ArcC-${suffix}` })).j as {
			page: { id: string };
		}
	).page.id;
	try {
		await api(page, 'POST', `/api/pages/${pId}/archive`, {});
		await page.goto('/pages/archive');
		await page
			.locator('.row')
			.filter({ has: page.getByRole('link', { name: `ArcC-${suffix}`, exact: true }) })
			.getByRole('button', { name: 'Restore' })
			.click();
		await expect(page.getByRole('status').filter({ hasText: /Restored 1 page/ })).toBeVisible();

		const pAfter = (await api(page, 'GET', `/api/pages/${pId}`)).j as { page: { archived: boolean } };
		const cAfter = (await api(page, 'GET', `/api/pages/${cId}`)).j as {
			page: { archived: boolean; parentId: string | null };
		};
		expect(pAfter.page.archived).toBe(true);
		expect(cAfter.page.archived).toBe(false);
		expect(cAfter.page.parentId).toBeNull();
	} finally {
		await api(page, 'DELETE', `/api/pages/${pId}`);
		await api(page, 'DELETE', `/api/pages/${cId}`);
	}
});

test('#180 X10-001 trashing an archived child, restoring from Trash, then Archive keeps the tree', async ({
	page,
}) => {
	await signIn(page);
	const suffix = Date.now().toString(36);
	const pId = (
		(await api(page, 'POST', '/api/pages', { parentId: null, title: `X10P-${suffix}` })).j as {
			page: { id: string };
		}
	).page.id;
	const cId = (
		(await api(page, 'POST', '/api/pages', { parentId: pId, title: `X10C-${suffix}` })).j as {
			page: { id: string };
		}
	).page.id;
	const gId = (
		(await api(page, 'POST', '/api/pages', { parentId: cId, title: `X10G-${suffix}` })).j as {
			page: { id: string };
		}
	).page.id;
	try {
		await page.goto(`/pages/${pId}`);
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
		await expect(page.getByRole('status').filter({ hasText: /Archived/ })).toBeVisible();

		await page.goto(`/pages/${cId}`);
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
		await expect(page).toHaveURL(/\/pages$/);

		await page.goto('/pages/trash');
		await page
			.locator('.row', { hasText: `X10C-${suffix}` })
			.getByRole('button', { name: 'Restore' })
			.click();
		await expect(page.getByRole('status').filter({ hasText: `Restored "X10C-${suffix}"` })).toBeVisible();

		await page.goto('/pages/archive');
		await page
			.locator('.row')
			.filter({ has: page.getByRole('link', { name: `X10P-${suffix}`, exact: true }) })
			.getByRole('button', { name: 'Restore' })
			.click();
		await expect(page.getByRole('status').filter({ hasText: /Restored 3 pages/ })).toBeVisible();

		const tree = (
			(await api(page, 'GET', '/api/pages')).j as { tree: { id: string; parentId: string | null }[] }
		).tree;
		expect(tree.find((n) => n.id === pId)?.parentId).toBeNull();
		expect(tree.find((n) => n.id === cId)?.parentId).toBe(pId);
		expect(tree.find((n) => n.id === gId)?.parentId).toBe(cId);
	} finally {
		await api(page, 'DELETE', `/api/pages/${pId}`);
		await api(page, 'DELETE', `/api/pages/${cId}`);
		await api(page, 'DELETE', `/api/pages/${gId}`);
	}
});
