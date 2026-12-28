// PR 896: Search opens and runs what you typed (#672, #673, #736, #765).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './phone/helpers';

let page: Page;
const tag = `SP896${Date.now().toString(36)}`;
const itemTitle = `${tag}Gym`;
const pageTitle = `${tag}StalePage`;
const retryPageTitle = `${tag}GiraffePage`;
const wifiTitle = `${tag}Wifi`;
const createdItems: string[] = [];
const createdPages: string[] = [];

const pal = () => page.getByRole('dialog', { name: 'Search and go' });
const searchInput = () => pal().getByRole('combobox', { name: 'Search' });

test.beforeAll(async ({ browser }) => {
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	page = await ctx.newPage();
	await signIn(page);

	const created = await page.evaluate(
		async ({ itemTitle, pageTitle, retryPageTitle, wifiTitle }) => {
			const post = (u: string, b: unknown) =>
				fetch(u, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(b),
				}).then((r) => r.json());
			const it = await post('/api/items', { title: itemTitle, date: '2030-05-01' });
			const wf = await post('/api/items', { title: wifiTitle, date: '2030-05-02' });
			const pg = await post('/api/pages', { parentId: null, title: pageTitle });
			const pg2 = await post('/api/pages', { parentId: null, title: retryPageTitle });
			return {
				items: [it.item?.id, wf.item?.id].filter(Boolean) as string[],
				pages: [pg.page?.id, pg2.page?.id].filter(Boolean) as string[],
			};
		},
		{ itemTitle, pageTitle, retryPageTitle, wifiTitle },
	);
	createdItems.push(...created.items);
	createdPages.push(...created.pages);
});

test.beforeEach(async () => {
	await page.context().unrouteAll();
	await page.goto('/today');
	await page.waitForLoadState('networkidle');
});

test.afterAll(async () => {
	await page
		.context()
		.unrouteAll()
		.catch(() => {});
	await page
		.evaluate(
			async ({ items, pages }) => {
				for (const id of items) await fetch(`/api/items/${id}`, { method: 'DELETE' }).catch(() => {});
				for (const id of pages) await fetch(`/api/pages/${id}`, { method: 'DELETE' }).catch(() => {});
			},
			{ items: createdItems, pages: createdPages },
		)
		.catch(() => {});
	await page.context().close();
});

test('#672: arrowing down past new async result count clamps selection and Enter runs row', async () => {
	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();
	await expect(pal().getByRole('option')).toHaveCount(9); // Graph is off on a new account

	// Delay the search response so ArrowDown runs against the 9 action rows before the 1-row result lands
	await page.context().route('**/api/search**', async (route) => {
		await new Promise((r) => setTimeout(r, 300));
		await route.continue();
	});

	await searchInput().pressSequentially(wifiTitle, { delay: 0 });
	for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');

	// Wait until the single matching item replaces the initial actions
	await expect(pal().getByRole('option')).toHaveCount(1);
	await expect(pal().getByRole('option').first()).toContainText(wifiTitle);

	const state = await page.evaluate(() => {
		const input = document.querySelector<HTMLInputElement>('input[aria-label="Search"]');
		const activeId = input?.getAttribute('aria-activedescendant') ?? '';
		const activeEl = activeId ? document.getElementById(activeId) : null;
		return {
			selected: document.querySelectorAll('#cmdk-list [role="option"][aria-selected="true"]').length,
			activeId,
			activeExists: Boolean(activeEl),
		};
	});
	expect(state.selected).toBe(1);
	expect(state.activeExists).toBe(true);
	expect(state.activeId).toBe('cmdk-0');

	await page.keyboard.press('Enter');
	await expect(pal()).toBeHidden();
	await expect(page.locator('.iv')).toContainText(wifiTitle);
});

test('#672: arrow keys on empty results keep selection valid (never negative)', async () => {
	const missing = `${tag}NoSuchThing999`;
	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();
	await searchInput().fill(missing);
	await expect(pal().getByRole('option')).toHaveCount(0);
	await expect(pal().getByText(`Nothing found for "${missing}".`)).toBeVisible();

	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await expect(searchInput()).not.toHaveAttribute('aria-activedescendant', /-\d/);
	await searchInput().fill(wifiTitle);
	await expect(pal().getByRole('option')).toHaveCount(1);
	await expect(pal().getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
	await expect(searchInput()).toHaveAttribute('aria-activedescendant', 'cmdk-0');
});

test('#673: Ctrl+K inside focused quick-add input opens Search and preserves draft', async () => {
	const opener = page.locator('button.opener');
	await opener.click();
	const quickAdd = page.getByRole('dialog', { name: 'Quick add' });
	const qaInput = quickAdd.locator('input').first();
	await expect(qaInput).toBeFocused();
	await qaInput.fill('Draft dentist tomorrow 3pm');

	await page.keyboard.press('Control+k');
	await expect(pal()).toBeVisible();
	await expect(searchInput()).toBeFocused();
	await expect(quickAdd).toBeHidden();

	await page.keyboard.press('Escape');
	await expect(pal()).toBeHidden();
	await expect(opener).toBeFocused();

	// Draft text stays intact if the user goes back to Quick add
	await opener.click();
	await expect(qaInput).toHaveValue('Draft dentist tomorrow 3pm');
	await qaInput.fill('');
	await page.keyboard.press('Escape');
});

test('#765: typing query and pressing Enter before 150 ms runs the query result, not Quick add', async () => {
	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();

	// Type and immediately press Enter with zero pause
	await page.keyboard.type(itemTitle, { delay: 0 });
	await page.keyboard.press('Enter');

	await expect(page.getByRole('dialog', { name: 'Quick add' })).toHaveCount(0);
	await expect(page.locator('.iv')).toContainText(itemTitle);
});

test('#765: closing or editing after Enter during in-flight search ignores the stale response', async () => {
	let release: (() => void) | null = null;
	const hit = new Promise<void>((r) => (release = r));
	let seen = 0;

	await page.context().route('**/api/search**', async (route) => {
		const url = route.request().url();
		if (url.includes(encodeURIComponent(itemTitle))) {
			seen++;
			await hit;
		}
		await route.continue();
	});

	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();
	await page.keyboard.type(itemTitle, { delay: 0 });
	await page.keyboard.press('Enter');
	await expect.poll(() => seen).toBe(1);

	// Close before the server answers: the late reply must not open the item peek
	await page.keyboard.press('Escape');
	await expect(pal()).toBeHidden();
	release!();
	await page.waitForTimeout(300);
	await expect(page.locator('.iv')).toHaveCount(0);

	// Also verify editing after Enter cancels the previous Enter action
	let release2: (() => void) | null = null;
	const gate2 = new Promise<void>((r) => (release2 = r));
	let seen2 = 0;
	await page.context().unrouteAll();
	await page.context().route('**/api/search**', async (route) => {
		const url = route.request().url();
		if (url.includes(encodeURIComponent(itemTitle))) {
			seen2++;
			await gate2;
		}
		await route.continue();
	});

	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();
	await page.keyboard.type(itemTitle, { delay: 0 });
	await page.keyboard.press('Enter');
	await expect.poll(() => seen2).toBe(1);
	await searchInput().fill(wifiTitle);
	release2!();
	await expect(pal()).toBeVisible();
	await expect(pal().getByRole('option').first()).toContainText(wifiTitle);
	await expect(page.locator('.iv')).toHaveCount(0);
});

test('#736: failed search clears previous results, shows inline error + Retry, and Retry recovers', async () => {
	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();

	// 1. Successful search populates the list
	await searchInput().fill(pageTitle);
	await expect(pal().getByRole('option').filter({ hasText: pageTitle })).toHaveCount(1);

	// 2. Next search fails with network abort
	let fail = true;
	await page.context().route('**/api/search**', (route) => (fail ? route.abort('failed') : route.continue()));

	await searchInput().fill(retryPageTitle);
	await expect(pal().getByRole('alert')).toBeVisible();
	await expect(pal().getByRole('option')).toHaveCount(0);
	await expect(pal().getByText(pageTitle)).toHaveCount(0);
	await expect(pal().getByRole('button', { name: 'Retry' })).toBeVisible();

	// 3. Recovery via Retry loads the new query's result
	fail = false;
	await pal().getByRole('button', { name: 'Retry' }).click();
	await expect(pal().getByRole('alert')).toHaveCount(0);
	await expect(pal().getByRole('option').filter({ hasText: retryPageTitle })).toHaveCount(1);
});

test('#736: server 500 clears previous results and never leaks a stale error after recovery', async () => {
	await page.keyboard.press('Control+k');
	await expect(searchInput()).toBeVisible();

	await searchInput().fill(pageTitle);
	await expect(pal().getByRole('option').filter({ hasText: pageTitle })).toHaveCount(1);

	await page.context().route('**/api/search**', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'server', message: 'Search broke' } }),
		}),
	);

	await searchInput().fill(retryPageTitle);
	await expect(pal().getByRole('alert')).toContainText('Search broke');
	await expect(pal().getByRole('option')).toHaveCount(0);
	await expect(pal().getByText(pageTitle)).toHaveCount(0);
	await expect(pal().getByRole('button', { name: 'Retry' })).toBeVisible();

	await page.context().unrouteAll();
	await pal().getByLabel('Include archived').check();
	await expect(pal().getByRole('alert')).toHaveCount(0);
	await expect(pal().getByRole('option').filter({ hasText: retryPageTitle })).toHaveCount(1);
});

test('a row that is on screen can be clicked while the search still runs', async () => {
	await page.context().route('**/api/search**', async (r) => {
		await new Promise((ok) => setTimeout(ok, 3000));
		await r.continue().catch(() => {});
	});
	await page.keyboard.press('Control+k');
	await searchInput().fill('new');
	await expect(pal().getByText('Searching…')).toBeVisible();
	await pal().getByRole('option', { name: 'New note' }).click({ timeout: 2000 });
	await expect(pal()).toBeHidden();
	await page.context().unrouteAll({ behavior: 'ignoreErrors' });
});
