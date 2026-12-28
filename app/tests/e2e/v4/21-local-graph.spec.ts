// Card 21 (FEATURES PG-GRAPH, DESIGN §2.10, D-V4-33): page ⋯ → Local graph. A read-only 900 × 640 dialog of the
// pages around this one (server-filtered), depth 1 | 2, tapping a node opens it, no sigma console error.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { nodePoints } from '../graph-dots';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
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
	expect((await api(page, 'PATCH', '/api/me/prefs', { features: { graph: true } })).s).toBe(200);
}

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
async function mkPage(page: Page, title: string, parentId: string | null = null) {
	const r = await api(page, 'POST', '/api/pages', { parentId, title });
	expect(r.s).toBe(201);
	return (r.j as { page: { id: string } }).page.id;
}
/** save `source` so it links each target from its own paragraph */
async function linkPage(page: Page, source: string, ...targets: string[]) {
	const doc = {
		type: 'doc',
		content: targets.map((pageId) => ({
			type: 'paragraph',
			content: [{ type: 'pageLink', attrs: { pageId } }],
		})),
	};
	expect(
		(
			await api(page, 'PATCH', `/api/pages/${source}`, {
				revision: ((await api(page, 'GET', `/api/pages/${source}`)).j as { page: { revision: number } }).page
					.revision,
				doc,
			})
		).s,
	).toBe(200);
}
/** a second account, the way the e2e suite makes one: invite-only for a moment, one code, then /signup */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `graph${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Graph Owner');
	await p2.fill('#np', 'graph owner phrase');
	await p2.fill('#cp', 'graph owner phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

async function openLocal(page: Page) {
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Show links around this page' }).click();
	return page.getByRole('dialog', { name: /^Links around/ });
}
/** the text twin of the canvas, inside the dialog: one row per drawn node */
const nodeItems = (page: Page) => page.locator('.lg-nodes li');

/**
 * A settled canvas read: sigma draws its nodes over a few frames, so one sample after opening the dialog can
 * catch a single dot on a loaded CI runner. Poll a cheap read until at least `min` dots decode (issue #515),
 * then take the full 2 s settled sample that callers use for clicking / comparing.
 */
async function settledDots(page: Page, canvas: Locator, min: number) {
	await expect
		.poll(
			async () => {
				try {
					return (await nodePoints(page, canvas, 750)).length;
				} catch {
					return 0; // the dialog re-mounts between depth reads: no canvas for a frame
				}
			},
			{ timeout: 10_000 },
		)
		.toBeGreaterThanOrEqual(min);
	return nodePoints(page, canvas);
}

/** sigma must never log its "Container has no width" error (card 21 C7, AGENTS.md known issue 1) */
function watchSigma(page: Page) {
	const errs: string[] = [];
	page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
	page.on('pageerror', (e) => errs.push(e.message));
	const check = () => expect(errs.filter((e) => /sigma|container has no width/i.test(e))).toEqual([]);
	return check;
}
const tokenColor = (page: Page, name: string, prop: 'background' | 'color') =>
	page.evaluate(
		([n, p]) => {
			const d = document.createElement('div');
			(d.style as unknown as Record<string, string>)[p] = `var(${n})`;
			document.body.append(d);
			const c = getComputedStyle(d)[p === 'background' ? 'backgroundColor' : 'color'];
			d.remove();
			return c;
		},
		[name, prop] as const,
	);

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterEach(async ({ page }) => {
	await api(page, 'PATCH', '/api/me/prefs', { features: { graph: false } }).catch(() => {});
});

test('C1 C2 C4 C5 ⋯ → Local graph is a 900 × 640 dialog, depth 2 by default, depth 1 cuts, a node opens its page', async ({
	page,
}) => {
	const sigma = watchSigma(page);
	const tag = stamp();
	const target = await mkPage(page, `Local centre ${tag}`);
	const b = await mkPage(page, `Local one ${tag}`);
	const c = await mkPage(page, `Local two ${tag}`);
	const d = await mkPage(page, `Local three ${tag}`);
	await linkPage(page, b, target, d); // 1 hop; d is one more
	await linkPage(page, c, target);
	await page.goto(`/pages/${target}`);
	// hydration applies the stored theme from AppHeader: wait for it before pinning light (the dot decoder
	// reads light ink), or it flips back to dark right after the attribute and the canvas stays dark
	await page.waitForLoadState('networkidle');
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	const dlg = await openLocal(page);
	await expect(dlg).toBeVisible();
	await expect(dlg.locator('h2')).toHaveText(`Links around Local centre ${tag}`);
	const box = (await dlg.boundingBox())!;
	expect(Math.round(box.width)).toBe(900);
	expect(Math.round(box.height)).toBe(640);
	// D-V4-33: depth 2 by default = this page, its two sources, their one link
	await expect(nodeItems(page)).toHaveCount(4);
	await expect(page.getByRole('button', { name: 'Two steps out' })).toHaveAttribute('aria-pressed', 'true');
	const canvas = dlg.locator('.canvas');
	const dots2 = await settledDots(page, canvas, 4);
	expect(dots2.length, 'four node dots drawn at depth 2').toBeGreaterThanOrEqual(4);
	await page.getByRole('button', { name: 'Nearby' }).click();
	await expect(nodeItems(page)).toHaveCount(3);
	await expect(page.getByRole('button', { name: 'Nearby' })).toHaveAttribute('aria-pressed', 'true');
	// the drawn canvas really changed, not only the text twin (SHOULD 4); both reads are settled
	const dots1 = await settledDots(page, canvas, 3);
	expect(dots1.length, 'three node dots drawn at depth 1').toBeGreaterThanOrEqual(3);
	expect(dots1.length).toBeLessThan(dots2.length);
	await page.getByRole('button', { name: 'Two steps out' }).click();
	await expect(nodeItems(page)).toHaveCount(4);
	// label = icon + title: the icon rides the graph DTO (card 16), the centre is drawn big in --ink by the canvas
	await expect(nodeItems(page).filter({ hasText: `Local three ${tag}` })).toHaveCount(1);
	// tapping a neighbour node opens its page and the dialog closes
	const dots = await settledDots(page, canvas, 4);
	await page.mouse.click(dots[1]!.x, dots[1]!.y);
	await expect(page).toHaveURL(new RegExp(`/pages/(${b}|${c})$`));
	await expect(page.getByRole('dialog')).toHaveCount(0);
	sigma();
});

test('C2 Back closes the dialog before the page and focus returns to the ⋯ button', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Local back ${tag}`);
	const src = await mkPage(page, `Local back src ${tag}`);
	await linkPage(page, src, target);
	await page.goto(`/pages/${target}`);
	const dlg = await openLocal(page);
	await expect(dlg).toBeVisible();
	await page.goBack();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/pages/${target}$`));
	await expect(page.getByRole('button', { name: 'Page menu' })).toBeFocused();
});

test('C6 C7 both themes use the card/ink tokens and the dialog plus /pages/graph log no sigma error', async ({
	page,
}) => {
	const sigma = watchSigma(page);
	const tag = stamp();
	const target = await mkPage(page, `Local theme ${tag}`);
	const src = await mkPage(page, `Local theme src ${tag}`);
	await linkPage(page, src, target);
	await page.goto(`/pages/${target}`);
	const dlg = await openLocal(page);
	await expect(dlg.locator('canvas')).toHaveCount(1);
	const plate = async () => ({
		bg: await dlg.evaluate((n) => getComputedStyle(n).backgroundColor),
		ink: await dlg.locator('h2').evaluate((n) => getComputedStyle(n).color),
	});
	expect(await plate()).toEqual({
		bg: await tokenColor(page, '--card', 'background'),
		ink: await tokenColor(page, '--ink', 'color'),
	});
	await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	// the theme switch fades (app.css): poll through the transition
	const dark = {
		bg: await tokenColor(page, '--card', 'background'),
		ink: await tokenColor(page, '--ink', 'color'),
	};
	await expect.poll(async () => (await plate()).bg).toBe(dark.bg);
	await expect.poll(async () => (await plate()).ink).toBe(dark.ink);
	await page.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	// the width fix is shared with the full graph (GraphView.svelte, D-V4-33)
	await page.goto('/pages/graph');
	await expect(page.locator('.canvas canvas').first()).toBeVisible();
	sigma();
});

test('C8 empty, error with Retry, and offline states', async ({ page }) => {
	const tag = stamp();
	const empty = await mkPage(page, `Local empty ${tag}`);
	await page.goto(`/pages/${empty}`);
	const dlg = await openLocal(page);
	await expect(dlg).toContainText(
		'No links yet. In another page, type [[ and pick this page to link it here.',
	);
	await page.getByRole('button', { name: 'Close' }).click();
	// error: the inline .alert with the server message and Retry (the card's line 163)
	const target = await mkPage(page, `Local error ${tag}`);
	const src = await mkPage(page, `Local error src ${tag}`);
	await linkPage(page, src, target);
	await page.goto(`/pages/${target}`);
	// a real server error: the page is trashed under the open tab, so the graph request 404s (a service worker
	// controls this page, so stubbing the fetch with page.route would be flaky)
	const del = await api(page, 'DELETE', `/api/pages/${target}`);
	expect(del.s).toBe(200);
	const { batch } = del.j as { batch: string };
	await openLocal(page);
	await expect(page.locator('.dlg .alert')).toHaveText('Not found');
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	await page.getByRole('dialog').getByRole('button', { name: 'Retry' }).click();
	await expect(nodeItems(page)).toHaveCount(2);
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
	// offline: "You're offline", no graph
	await page.context().setOffline(true);
	await openLocal(page);
	await expect(page.getByRole('dialog')).toContainText("You're offline");
	await expect(page.getByRole('dialog').locator('canvas')).toHaveCount(0);
	await page.context().setOffline(false);
});

test('C9 Open full graph goes to /pages/graph and closes the dialog', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Local full ${tag}`);
	const src = await mkPage(page, `Local full src ${tag}`);
	await linkPage(page, src, target);
	await page.goto(`/pages/${target}`);
	await openLocal(page);
	await page.getByRole('link', { name: 'Open full graph' }).click();
	await expect(page).toHaveURL(/\/pages\/graph$/);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
});

test('C1 an archived page and a page shared with me both offer Local graph; an id I cannot see is a 404', async ({
	page,
	browser,
}) => {
	const tag = stamp();
	// my archived page keeps the read-only action
	const arch = await mkPage(page, `Local arch ${tag}`);
	expect((await api(page, 'POST', `/api/pages/${arch}/archive`)).s).toBe(200);
	await page.goto(`/pages/${arch}`);
	await expect(page.locator('.arch')).toBeVisible();
	const archDlg = await openLocal(page);
	await expect(archDlg).toBeVisible();
	await expect(archDlg).toContainText('No links yet.');
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
	// a page shared with me: the centre plus my linked page, never the owner's private page
	const owner = await partner(browser, page);
	try {
		const shared = await mkPage(owner.p, `Local shared ${tag}`);
		const priv = await mkPage(owner.p, `Local private ${tag}`);
		await linkPage(owner.p, shared, priv);
		const mine = await mkPage(page, `Local mine ${tag}`);
		await linkPage(page, mine, shared);
		expect(
			(await api(owner.p, 'POST', `/api/shares/page/${shared}`, { username: 'jeremy', permission: 'view' }))
				.s,
		).toBe(200);
		const r = await api(page, 'GET', `/api/graph?around=${shared}&depth=2`);
		expect(r.s).toBe(200);
		const g = (await api(page, 'GET', `/api/graph?around=${shared}&depth=2`)).j as {
			nodes: { id: string; title: string }[];
		};
		expect(g.nodes.map((n) => n.title).sort()).toEqual([`Local mine ${tag}`, `Local shared ${tag}`].sort());
		expect(JSON.stringify(g)).not.toContain(`Local private ${tag}`);
		// the id exists but is not mine: 404 (an id is never proof)
		expect((await api(page, 'GET', `/api/graph?around=${priv}&depth=1`)).s).toBe(404);
		expect((await api(page, 'GET', `/api/graph?around=pg_nope&depth=1`)).s).toBe(404);
		// and the dialog itself is built from it
		await page.goto(`/pages/${shared}`);
		const dlg = await openLocal(page);
		await expect(dlg).toContainText(`Local shared ${tag}`);
		await expect(nodeItems(page)).toHaveCount(2);
		await expect(dlg).not.toContainText(`Local private ${tag}`);
	} finally {
		await owner.ctx.close();
	}
});

test('C11 opening, changing depth and closing write no row, no journal entry and no toast', async ({
	page,
}) => {
	const tag = stamp();
	const target = await mkPage(page, `Local quiet ${tag}`);
	const src = await mkPage(page, `Local quiet src ${tag}`);
	await linkPage(page, src, target);
	// a known newest journal entry: archiving the source
	expect((await api(page, 'POST', `/api/pages/${src}/archive`)).s).toBe(200);
	const read = async () =>
		(await api(page, 'GET', `/api/pages/${target}`)).j as { page: { revision: number; updatedAt: string } };
	const before = await read();
	await page.goto(`/pages/${target}`);
	await openLocal(page);
	await page.getByRole('button', { name: 'Nearby' }).click();
	await page.getByRole('button', { name: 'Two steps out' }).click();
	await page.getByRole('button', { name: 'Close' }).click();
	await expect(page.locator('.toast')).toHaveCount(0);
	const after = await read();
	expect(after.page.revision).toBe(before.page.revision);
	expect(after.page.updatedAt).toBe(before.page.updatedAt);
	expect((await api(page, 'POST', '/api/undo', {})).s).toBe(200);
	const restored = (await api(page, 'GET', `/api/pages/${src}`)).j as { page: { archived: boolean } };
	expect(restored.page.archived).toBe(false);
});
