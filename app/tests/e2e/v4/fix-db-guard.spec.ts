// Owner bug (v4 review 2026-12-01): a click inside a database block node-selected it, and the next key
// (Backspace, Delete, a letter) replaced the whole block; autosave then stored the page without it.
// Now only the block menu's Delete (or undo/redo) may remove a database from a page.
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

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return {
				s: r.status,
				j: (await r.json().catch(() => null)) as { page: { id: string; doc: unknown } } | null,
			};
		},
		[m, p, b] as const,
	);

/** a page whose body is one paragraph and one database block */
async function pageWithDatabase(page: Page) {
	const made = await api(page, 'POST', '/api/pages', { title: `DB guard ${Date.now()}`, parentId: null });
	const pageId = made.j?.page.id as string;
	await page.goto(`/pages/${pageId}`);
	await page.locator('.pm').click();
	await page.keyboard.type('Intro');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/database');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: 'New record' }).first()).toBeVisible();
	return pageId;
}
const savedHasDb = async (page: Page, id: string) =>
	JSON.stringify((await api(page, 'GET', `/api/pages/${id}`)).j?.page.doc).includes('"database"');

test.beforeEach(async ({ page }) => signIn(page));

test('keys after a click inside the database never remove it', async ({ page }) => {
	const id = await pageWithDatabase(page);
	const block = page.locator('.pm > div[contenteditable=false]').first();
	const box = (await block.boundingBox())!;
	for (const key of ['Backspace', 'Delete', 'x', 'Enter', 'Control+a', 'Backspace']) {
		// empty space at the block's right edge, then the key the owner hit
		await page.mouse.click(box.x + box.width - 4, box.y + 6);
		await page.keyboard.press(key);
	}
	await page.mouse.click(box.x + box.width - 4, box.y + 6, { clickCount: 3 });
	await page.keyboard.type('awawawa');
	await expect.poll(() => savedHasDb(page, id), { timeout: 5000 }).toBe(true);
	await page.reload();
	await expect(page.getByRole('button', { name: 'New record' }).first()).toBeVisible();
	expect(await savedHasDb(page, id)).toBe(true);
});

test('the block menu removes it after a confirm, and Cancel keeps it', async ({ page }) => {
	const id = await pageWithDatabase(page);
	const handle = page.getByRole('button', { name: /^Move or edit/ }).nth(1);
	await page.locator('.pm > div[contenteditable=false]').first().hover();
	await handle.click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByRole('button', { name: 'New record' }).first()).toBeVisible();

	await page.locator('.pm > div[contenteditable=false]').first().hover();
	await handle.click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('button', { name: 'Remove' }).click();
	await expect(page.getByRole('button', { name: 'New record' })).toHaveCount(0);
	await expect.poll(() => savedHasDb(page, id), { timeout: 5000 }).toBe(false);
});

test('#620 Tab between cells with delayed PATCH saves both in table and record page', async ({ page }) => {
	const dbRes = await page.evaluate(async () => {
		const r = await fetch('/api/databases', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: `TabQueue ${Date.now()}` }),
		});
		const { database } = (await r.json()) as { database: { id: string; pageId: string } };
		const p1 = (
			(await (
				await fetch(`/api/databases/${database.id}/properties`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ name: 'ColA', type: 'text' }),
				})
			).json()) as { prop: { id: string } }
		).prop.id;
		const p2 = (
			(await (
				await fetch(`/api/databases/${database.id}/properties`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ name: 'ColB', type: 'text' }),
				})
			).json()) as { prop: { id: string } }
		).prop.id;
		const rec = (
			(await (
				await fetch(`/api/databases/${database.id}/records`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ values: { [p1]: 'a0', [p2]: 'b0' } }),
				})
			).json()) as { row: { id: string } }
		).row;
		const recPage = (
			(await (await fetch(`/api/database-records/${rec.id}/page`, { method: 'POST' })).json()) as {
				pageId: string;
			}
		).pageId;
		return { dbPageId: database.pageId, recId: rec.id, recPageId: recPage, p1, p2 };
	});

	await page.route(`**/api/database-records/${dbRes.recId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			await new Promise((r) => setTimeout(r, 200));
		}
		return route.continue();
	});

	try {
		// 1. Table view: type in ColA, Tab to ColB, type, blur -> both saved
		await page.goto(`/pages/${dbRes.dbPageId}`);
		const cellA = page.getByRole('textbox', { name: 'ColA' }).first();
		const cellB = page.getByRole('textbox', { name: 'ColB' }).first();
		await cellA.click();
		await cellA.fill('a1');
		await cellA.press('Tab');
		await cellB.fill('b1');
		await cellB.press('Tab');
		await expect
			.poll(async () => {
				const r = await page.evaluate(
					async (id) =>
						(
							(await (await fetch(`/api/database-records/${id}`)).json()) as {
								row: { values: Record<string, unknown> };
							}
						).row.values,
					dbRes.recId,
				);
				return [r[dbRes.p1], r[dbRes.p2]];
			})
			.toEqual(['a1', 'b1']);
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);

		// 2. Record page: type in ColA, Tab to ColB, type, blur -> both saved
		await page.goto(`/pages/${dbRes.recPageId}`);
		const rA = page.getByRole('textbox', { name: 'ColA' }).first();
		const rB = page.getByRole('textbox', { name: 'ColB' }).first();
		await rA.click();
		await rA.fill('a2');
		await rA.press('Tab');
		await rB.fill('b2');
		await rB.press('Tab');
		await expect
			.poll(async () => {
				const r = await page.evaluate(
					async (id) =>
						(
							(await (await fetch(`/api/database-records/${id}`)).json()) as {
								row: { values: Record<string, unknown> };
							}
						).row.values,
					dbRes.recId,
				);
				return [r[dbRes.p1], r[dbRes.p2]];
			})
			.toEqual(['a2', 'b2']);
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
	} finally {
		await page.unroute(`**/api/database-records/${dbRes.recId}`);
		await api(page, 'DELETE', `/api/pages/${dbRes.dbPageId}`);
	}
});

test('#620 queued record-page save stays on row one after in-app navigation to row two', async ({ page }) => {
	const dbRes = await page.evaluate(async () => {
		const r = await fetch('/api/databases', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: `NavQueue ${Date.now()}` }),
		});
		const { database } = (await r.json()) as { database: { id: string; pageId: string } };
		const mkProp = async (name: string) =>
			(
				(await (
					await fetch(`/api/databases/${database.id}/properties`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ name, type: 'text' }),
					})
				).json()) as { prop: { id: string } }
			).prop.id;
		const p1 = await mkProp('ColA');
		const p2 = await mkProp('ColB');
		const mkRow = async (a: string, b: string) => {
			const row = (
				(await (
					await fetch(`/api/databases/${database.id}/records`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ values: { [p1]: a, [p2]: b } }),
					})
				).json()) as { row: { id: string } }
			).row;
			const pageId = (
				(await (await fetch(`/api/database-records/${row.id}/page`, { method: 'POST' })).json()) as {
					pageId: string;
				}
			).pageId;
			return { recId: row.id, pageId };
		};
		const row1 = await mkRow('a0', 'b0');
		const row2 = await mkRow('x0', 'y0');
		// Give row two one earlier edit so its revision lines up with row one after row one's first PATCH
		await fetch(`/api/database-records/${row2.recId}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ values: { [p1]: 'x1' } }),
		});
		return { dbPageId: database.pageId, row1, row2, p1, p2 };
	});

	await page.route(`**/api/database-records/${dbRes.row1.recId}`, async (route) => {
		if (route.request().method() === 'PATCH') {
			await new Promise((r) => setTimeout(r, 2500));
		}
		return route.continue();
	});

	try {
		await page.goto(`/pages/${dbRes.row1.pageId}`);
		const rA = page.getByRole('textbox', { name: 'ColA' }).first();
		const rB = page.getByRole('textbox', { name: 'ColB' }).first();
		await rA.click();
		await rA.fill('a-ONE');
		await rA.press('Tab');
		await rB.fill('b-ONE');
		await rB.press('Tab');

		// Navigate to row two via an in-app link (SvelteKit reuses the /pages/[id] component)
		await page.evaluate((href) => {
			const a = document.createElement('a');
			a.id = 'nav-row-two';
			a.href = href;
			a.textContent = 'Go row two';
			document.body.append(a);
		}, `/pages/${dbRes.row2.pageId}`);
		await page.locator('#nav-row-two').click();
		await expect(page).toHaveURL(new RegExp(`/pages/${dbRes.row2.pageId}$`));
		await expect(page.getByRole('textbox', { name: 'ColA' }).first()).toHaveValue('x1');

		const readRow = (id: string) =>
			page.evaluate(
				async (rid) =>
					(
						(await (await fetch(`/api/database-records/${rid}`)).json()) as {
							row: { values: Record<string, unknown> };
						}
					).row.values,
				id,
			);

		// Wait for both delayed PATCHes on row one to finish (2 x 2.5s)
		await expect
			.poll(
				async () => {
					const v = await readRow(dbRes.row1.recId);
					return [v[dbRes.p1], v[dbRes.p2]];
				},
				{ timeout: 10000 },
			)
			.toEqual(['a-ONE', 'b-ONE']);

		// Row two must remain completely untouched
		const v2 = await readRow(dbRes.row2.recId);
		expect([v2[dbRes.p1], v2[dbRes.p2]]).toEqual(['x1', 'y0']);
	} finally {
		await page.unroute(`**/api/database-records/${dbRes.row1.recId}`);
		await api(page, 'DELETE', `/api/pages/${dbRes.dbPageId}`);
	}
});
