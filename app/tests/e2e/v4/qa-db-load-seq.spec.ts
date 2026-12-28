// QA Charter 2 #9: unsequenced DatabaseView.load() replies must not overwrite newer view selections
// or revert newer row values/revisions, and write() must apply results to the live row in d.rows.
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

function gate() {
	let open!: () => void;
	const wait = new Promise<void>((resolve) => (open = resolve));
	return { wait, open };
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
	return page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			const j = (await r.json().catch(() => null)) as unknown;
			if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${JSON.stringify(j)}`);
			return j as T;
		},
		[method, path, body] as const,
	);
}

type Fixture = {
	dbId: string;
	pageId: string;
	tableViewId: string;
	boardViewId: string;
	recId: string;
	pA: string;
	pB: string;
};

async function createSortedDb(page: Page): Promise<Fixture> {
	const { database } = await api<{ database: { id: string; pageId: string } }>(
		page,
		'POST',
		'/api/databases',
		{ title: `LoadSeq ${Date.now()}-${Math.random().toString(36).slice(2, 6)}` },
	);
	const tableViewId = (
		await api<{ database: { viewId: string } }>(page, 'GET', `/api/databases/${database.id}`)
	).database.viewId;
	const pA = (
		await api<{ prop: { id: string } }>(page, 'POST', `/api/databases/${database.id}/properties`, {
			name: 'ColA',
			type: 'text',
		})
	).prop.id;
	const pB = (
		await api<{ prop: { id: string } }>(page, 'POST', `/api/databases/${database.id}/properties`, {
			name: 'ColB',
			type: 'text',
		})
	).prop.id;
	await api(page, 'POST', `/api/databases/${database.id}/properties`, {
		name: 'Status',
		type: 'select',
		config: {
			options: [
				{ id: 'o0', label: 'Todo', color: 'work' },
				{ id: 'o1', label: 'Done', color: 'event' },
			],
		},
	});
	// Sort on ColA so editing ColA triggers DatabaseView.load(), while editing ColB does not.
	await api(page, 'PATCH', `/api/database-views/${tableViewId}`, {
		config: { sort: { prop: pA, dir: 'asc' } },
	});
	const boardViewId = (
		await api<{ view: { id: string } }>(page, 'POST', `/api/databases/${database.id}/views`, {
			name: 'Board',
			type: 'board',
		})
	).view.id;
	const recId = (
		await api<{ row: { id: string } }>(page, 'POST', `/api/databases/${database.id}/records`, {
			values: { [pA]: 'a0', [pB]: 'b0' },
		})
	).row.id;
	return {
		dbId: database.id,
		pageId: database.pageId,
		tableViewId,
		boardViewId,
		recId,
		pA,
		pB,
	};
}

async function getRow(page: Page, recId: string) {
	return (
		await api<{ row: { values: Record<string, unknown>; revision: number } }>(
			page,
			'GET',
			`/api/database-records/${recId}`,
		)
	).row;
}

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page }) => signIn(page));

test('out-of-order view switch load() does not overwrite newer active view', async ({ page }) => {
	const f = await createSortedDb(page);
	const boardStarted = gate();
	const releaseBoard = gate();
	let heldBoard = false;

	const dbUrl = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
	await page.route(dbUrl, async (route) => {
		const url = route.request().url();
		if (route.request().method() === 'GET' && url.includes(`view=${f.boardViewId}`) && !heldBoard) {
			heldBoard = true;
			const response = await route.fetch();
			boardStarted.open();
			await releaseBoard.wait;
			await route.fulfill({ response }).catch(() => {});
			return;
		}
		await route.continue();
	});

	try {
		await page.goto(`/pages/${f.pageId}`);
		const tableTab = page.getByRole('tab', { name: /Table/ });
		const boardTab = page.getByRole('tab', { name: /Board/ });
		await expect(tableTab).toHaveAttribute('aria-selected', 'true');

		await boardTab.click();
		await boardStarted.wait;
		// Switch back to Table while the Board GET is still delayed.
		const tableRes = page.waitForResponse(
			(r) =>
				r.request().method() === 'GET' &&
				r.url().includes(`/api/databases/${f.dbId}?`) &&
				r.url().includes(`view=${f.tableViewId}`),
		);
		await tableTab.click();
		await tableRes;
		await expect(tableTab).toHaveAttribute('aria-selected', 'true');

		// Release the stale Board response: active view must remain Table.
		releaseBoard.open();
		await page.waitForTimeout(150);
		await expect(tableTab).toHaveAttribute('aria-selected', 'true');
		await expect(boardTab).toHaveAttribute('aria-selected', 'false');
		await expect(page.getByRole('textbox', { name: 'ColA' }).first()).toBeVisible();
	} finally {
		releaseBoard.open();
		await page.unroute(dbUrl);
		await api(page, 'DELETE', `/api/pages/${f.pageId}`);
	}
});

test('delayed load() after filtered edit does not overwrite newer sorted edit', async ({ page }) => {
	const f = await createSortedDb(page);
	const firstGetHeld = gate();
	const releaseFirstGet = gate();
	let holdNextGet = false;

	const dbUrl = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
	await page.route(dbUrl, async (route) => {
		if (route.request().method() === 'GET' && holdNextGet) {
			holdNextGet = false;
			const response = await route.fetch();
			firstGetHeld.open();
			await releaseFirstGet.wait;
			await route.fulfill({ response }).catch(() => {});
			return;
		}
		await route.continue();
	});

	try {
		await page.goto(`/pages/${f.pageId}`);
		const cellA = page.getByRole('textbox', { name: 'ColA' }).first();
		await expect(cellA).toHaveValue('a0');

		holdNextGet = true;
		await cellA.click();
		await cellA.fill('a1');
		await cellA.press('Tab');
		await firstGetHeld.wait;

		// Second edit on ColA triggers PATCH #2 + GET #2 (which completes before stale GET #1).
		const secondGet = page.waitForResponse(
			(r) => r.request().method() === 'GET' && r.url().includes(`/api/databases/${f.dbId}?`),
		);
		await cellA.click();
		await cellA.fill('a2');
		await cellA.press('Tab');
		await secondGet;
		await expect(cellA).toHaveValue('a2');

		// Release the stale GET carrying ColA='a1': UI must stay at 'a2'.
		releaseFirstGet.open();
		await page.waitForTimeout(150);
		await expect(cellA).toHaveValue('a2');
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);

		const row = await getRow(page, f.recId);
		expect(row.values[f.pA]).toBe('a2');
	} finally {
		releaseFirstGet.open();
		await page.unroute(dbUrl);
		await api(page, 'DELETE', `/api/pages/${f.pageId}`);
	}
});

test('in-flight write() applies revision and value to live row after intermediate load()', async ({
	page,
}) => {
	const f = await createSortedDb(page);
	const firstGetHeld = gate();
	const releaseFirstGet = gate();
	const secondPatchHeld = gate();
	const releaseSecondPatch = gate();
	let holdNextGet = false;
	let holdNextPatch = false;

	const dbUrl = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
	await page.route(dbUrl, async (route) => {
		if (route.request().method() === 'GET' && holdNextGet) {
			holdNextGet = false;
			const response = await route.fetch();
			firstGetHeld.open();
			await releaseFirstGet.wait;
			await route.fulfill({ response }).catch(() => {});
			return;
		}
		await route.continue();
	});
	await page.route(`**/api/database-records/${f.recId}`, async (route) => {
		if (route.request().method() === 'PATCH' && holdNextPatch) {
			holdNextPatch = false;
			const response = await route.fetch();
			secondPatchHeld.open();
			await releaseSecondPatch.wait;
			await route.fulfill({ response }).catch(() => {});
			return;
		}
		await route.continue();
	});

	try {
		await page.goto(`/pages/${f.pageId}`);
		const cellA = page.getByRole('textbox', { name: 'ColA' }).first();
		const cellB = page.getByRole('textbox', { name: 'ColB' }).first();
		await expect(cellA).toHaveValue('a0');

		// 1. Edit sorted ColA -> a1 (PATCH #1 commits rev 2, GET #1 is held with rev 2 / b0).
		holdNextGet = true;
		await cellA.click();
		await cellA.fill('a1');
		await cellA.press('Tab');
		await firstGetHeld.wait;

		// 2. Edit ColB -> b1 (PATCH #2 commits rev 3 on server, reply is held).
		holdNextPatch = true;
		await cellB.click();
		await cellB.fill('b1');
		await cellB.press('Tab');
		await secondPatchHeld.wait;

		// 3. Release GET #1 while PATCH #2 reply is still in flight: d.rows now holds new row objects (rev 2, b0).
		const reloaded = page.waitForResponse(
			(r) => r.request().method() === 'GET' && r.url().includes(`/api/databases/${f.dbId}?`),
		);
		releaseFirstGet.open();
		await reloaded;

		// 4. Release PATCH #2 reply (rev 3, b1): must update the live row in d.rows, not the detached row.
		const patched2 = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().includes(`/api/database-records/${f.recId}`),
		);
		releaseSecondPatch.open();
		await patched2;
		await expect(cellA).toHaveValue('a1');
		await expect(cellB).toHaveValue('b1');

		// 5. Next edit on ColB must send revision 3 (no 409) and save b2.
		const patched3 = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().includes(`/api/database-records/${f.recId}`),
		);
		await cellB.click();
		await cellB.fill('b2');
		await cellB.press('Tab');
		const res3 = await patched3;
		expect(res3.status()).toBe(200);
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);

		const row = await getRow(page, f.recId);
		expect(row.values[f.pA]).toBe('a1');
		expect(row.values[f.pB]).toBe('b2');
	} finally {
		releaseFirstGet.open();
		releaseSecondPatch.open();
		await page.unroute(dbUrl);
		await page.unroute(`**/api/database-records/${f.recId}`);
		await api(page, 'DELETE', `/api/pages/${f.pageId}`);
	}
});

test('delayed load() after unsorted edit resolves does not revert newer row revision or value', async ({
	page,
}) => {
	const f = await createSortedDb(page);
	const firstGetHeld = gate();
	const releaseFirstGet = gate();
	let holdNextGet = false;

	const dbUrl = (url: URL) => url.pathname === `/api/databases/${f.dbId}`;
	await page.route(dbUrl, async (route) => {
		if (route.request().method() === 'GET' && holdNextGet) {
			holdNextGet = false;
			const response = await route.fetch();
			firstGetHeld.open();
			await releaseFirstGet.wait;
			await route.fulfill({ response }).catch(() => {});
			return;
		}
		await route.continue();
	});

	try {
		await page.goto(`/pages/${f.pageId}`);
		const cellA = page.getByRole('textbox', { name: 'ColA' }).first();
		const cellB = page.getByRole('textbox', { name: 'ColB' }).first();
		await expect(cellA).toHaveValue('a0');

		// 1. Edit sorted ColA -> a1 (PATCH #1 rev 2, GET #1 held with rev 2 / b0).
		holdNextGet = true;
		await cellA.click();
		await cellA.fill('a1');
		await cellA.press('Tab');
		await firstGetHeld.wait;

		// 2. Edit unsorted ColB -> b1 and let PATCH #2 finish completely (rev 3, b1).
		const patched2 = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().includes(`/api/database-records/${f.recId}`),
		);
		await cellB.click();
		await cellB.fill('b1');
		await cellB.press('Tab');
		expect((await patched2).status()).toBe(200);
		await expect(cellB).toHaveValue('b1');

		// 3. Now release the delayed GET #1 carrying rev 2 / b0: must NOT revert b1 or revision 3.
		const reloaded = page.waitForResponse(
			(r) => r.request().method() === 'GET' && r.url().includes(`/api/databases/${f.dbId}?`),
		);
		releaseFirstGet.open();
		await reloaded;
		await page.waitForTimeout(100);
		await expect(cellA).toHaveValue('a1');
		await expect(cellB).toHaveValue('b1');

		// 4. Subsequent edit must send revision 3 and succeed with 200 (no 409).
		const patched3 = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().includes(`/api/database-records/${f.recId}`),
		);
		await cellB.click();
		await cellB.fill('b2');
		await cellB.press('Tab');
		expect((await patched3).status()).toBe(200);
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);

		const row = await getRow(page, f.recId);
		expect(row.values[f.pA]).toBe('a1');
		expect(row.values[f.pB]).toBe('b2');
	} finally {
		releaseFirstGet.open();
		await page.unroute(dbUrl);
		await api(page, 'DELETE', `/api/pages/${f.pageId}`);
	}
});
