// Card 20 (FEATURES PG-BACKLINKS, DESIGN §2.5, D-V4-32): the "Linked from (n)" panel on desktop — after the
// last block under a --rule line, one row per source (icon, bold title link, one-line snippet), open at 1-5
// and closed above, archived marked, trashed gone, viewer-filtered, painted with the page load and refreshed
// on autosave, no mutation.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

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
async function mkPage(page: Page, title: string, parentId: string | null = null, icon?: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (icon) expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, icon })).s).toBe(200);
	return id;
}
/** save `source` so it links `target` from its first block, with the text that becomes the snippet */
async function linkPage(page: Page, source: string, target: string, text = 'see the plan') {
	const doc = {
		type: 'doc',
		content: [
			{
				type: 'paragraph',
				content: [
					{ type: 'text', text },
					{ type: 'pageLink', attrs: { pageId: target } },
				],
			},
		],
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
	const username = `backlink${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Backlink Viewer');
	await p2.fill('#np', 'backlink viewer phrase');
	await p2.fill('#cp', 'backlink viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C2 C3 the panel follows the last block under a --rule line, open at 1-5 rows, with icon, bold link and one-line snippet', async ({
	page,
}) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks target ${tag}`);
	const icon = await mkPage(page, `Backlinks icon ${tag}`, null, '📚');
	const plain = await mkPage(page, `Backlinks plain ${tag}`);
	await linkPage(page, icon, target, 'next:');
	await linkPage(page, plain, target, 'a plain mention');
	await page.goto(`/pages/${target}`);
	const panel = page.locator('.backl');
	await expect(panel).toBeVisible();
	// heading with the visible row count, open by default (1-5)
	await expect(panel.getByRole('button', { name: 'Linked from (2)' })).toHaveAttribute(
		'aria-expanded',
		'true',
	);
	await expect(panel.locator('li')).toHaveCount(2);
	// after the last block, separated by the same --rule line the page bar uses
	const box = (await panel.boundingBox())!;
	const doc = (await page.locator('.pagev .body .doc').boundingBox())!;
	expect(box.y).toBeGreaterThanOrEqual(doc.y + doc.height - 1);
	const rule = (n: Element, side: string) => {
		const s = getComputedStyle(n);
		const w = side === 'top' ? s.borderTopWidth : s.borderBottomWidth;
		const st = side === 'top' ? s.borderTopStyle : s.borderBottomStyle;
		const c = side === 'top' ? s.borderTopColor : s.borderBottomColor;
		return `${w} ${st} ${c}`;
	};
	expect(await panel.evaluate(rule, 'top')).toBe(await page.locator('.pagev .bar').evaluate(rule, 'bottom'));
	// row: source icon, bold source title linking to the page, one line of the linking block
	const iconRow = panel.locator(`a[href="/pages/${icon}"]`);
	await expect(iconRow.locator('.bl-ic')).toHaveText('📚');
	await expect(iconRow.locator('b')).toHaveText(`Backlinks icon ${tag}`);
	expect(await iconRow.locator('b').evaluate((n) => getComputedStyle(n).fontWeight)).toBe('700');
	const iconLi = panel.locator('li').filter({ has: page.locator(`a[href="/pages/${icon}"]`) });
	await expect(iconLi.locator('.bl-s')).toHaveText(`next: Backlinks target ${tag}`);
	// D-V4-32 / SHOULD 1: the link to this page stands for its title in the plain text, bolded in the client
	await expect(iconLi.locator('.bl-s b')).toHaveText(`Backlinks target ${tag}`);
	// a source with no icon shows the title with no glyph
	const plainRow = panel.locator(`a[href="/pages/${plain}"]`);
	await expect(plainRow.locator('b')).toHaveText(`Backlinks plain ${tag}`);
	await expect(plainRow.locator('.bl-ic')).toHaveCount(0);
	// the row opens the source page
	await iconRow.click();
	await expect(page).toHaveURL(new RegExp(`/pages/${icon}$`));
});

test('C2 more than five links start closed and a page with none draws no panel', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks six ${tag}`);
	for (let i = 1; i <= 6; i++) {
		const src = await mkPage(page, `Backlinks six source ${i} ${tag}`);
		await linkPage(page, src, target, `mention ${i}`);
	}
	await page.goto(`/pages/${target}`);
	const head = page.getByRole('button', { name: 'Linked from (6)' });
	await expect(head).toHaveAttribute('aria-expanded', 'false');
	await expect(page.locator('.backl li')).toHaveCount(0);
	await head.click();
	await expect(head).toHaveAttribute('aria-expanded', 'true');
	await expect(page.locator('.backl li')).toHaveCount(6);
	// 0 links: no panel at all
	const empty = await mkPage(page, `Backlinks none ${tag}`);
	await page.goto(`/pages/${empty}`);
	await expect(page.locator('.backl')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /Linked from/ })).toHaveCount(0);
});

test('C4 an archived source is greyed, marked "· archived" and still opens', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks arch target ${tag}`);
	const src = await mkPage(page, `Backlinks arch source ${tag}`);
	await linkPage(page, src, target, 'old note');
	expect((await api(page, 'POST', `/api/pages/${src}/archive`)).s).toBe(200);
	await page.goto(`/pages/${target}`);
	// MUST 1: the row's own class, not the page's `.arch` banner (strict `.arch` stays 0 here)
	await expect(page.locator('.arch')).toHaveCount(0);
	const link = page.locator(`.backl a[href="/pages/${src}"]`);
	await expect(link).toContainText('· archived');
	expect(await link.evaluate((n) => getComputedStyle(n.closest('li')!).opacity)).toBe('0.55');
	await link.click();
	await expect(page).toHaveURL(new RegExp(`/pages/${src}$`));
	// the opened archived page has exactly one `.arch` banner, so a strict locator is unambiguous
	await expect(page.locator('.arch')).toHaveCount(1);
	await expect(page.locator('.backl li.bl-archived')).toHaveCount(0);
});

test('C5 a re-saved source keeps its row and a trashed source drops it', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks keep target ${tag}`);
	const src = await mkPage(page, `Backlinks keep source ${tag}`);
	await linkPage(page, src, target, 'first');
	await linkPage(page, src, target, 'after a second save');
	await page.goto(`/pages/${target}`);
	await expect(page.locator('.backl li')).toHaveCount(1);
	await expect(page.locator('.backl .bl-s')).toHaveText(`after a second save Backlinks keep target ${tag}`);
	expect((await api(page, 'DELETE', `/api/pages/${src}`)).s).toBe(200);
	await page.reload();
	await expect(page.locator('.backl')).toHaveCount(0);
});

test('C6 a view-only share sees the panel, and a source they cannot open is never shown', async ({
	page,
	browser,
}) => {
	const tag = stamp();
	const owner = await partner(browser, page);
	const target = await mkPage(owner.p, `Shared backlinks target ${tag}`);
	const priv = await mkPage(owner.p, `Private source ${tag}`);
	await linkPage(owner.p, priv, target, 'the private note');
	try {
		// the target is shared with me, the source is not: no panel (no title, snippet or count leaks)
		expect(
			(await api(owner.p, 'POST', `/api/shares/page/${target}`, { username: 'jeremy', permission: 'view' }))
				.s,
		).toBe(200);
		const html = await (await page.request.get(`/pages/${target}`)).text();
		expect(html).not.toContain(`Private source ${tag}`);
		await page.goto(`/pages/${target}`);
		await expect(page.locator('.backl')).toHaveCount(0);
		// once the source is shared too, view-only sees the row and can open it
		expect(
			(await api(owner.p, 'POST', `/api/shares/page/${priv}`, { username: 'jeremy', permission: 'view' })).s,
		).toBe(200);
		await page.goto(`/pages/${target}`);
		const row = page.locator(`.backl a[href="/pages/${priv}"]`);
		await expect(row).toContainText(`Private source ${tag}`);
		await row.click();
		await expect(page).toHaveURL(new RegExp(`/pages/${priv}$`));
	} finally {
		await owner.ctx.close();
	}
});

test('C7 the rows paint with the page load and an editor autosave refreshes them', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks ssr target ${tag}`);
	const src = await mkPage(page, `Backlinks ssr source ${tag}`);
	await linkPage(page, src, target, 'server rendered');
	// no client fetch: the server HTML already carries the panel and its row
	const html = await (await page.request.get(`/pages/${target}`)).text();
	expect(html).toContain('Linked from (');
	expect(html).toContain(`Backlinks ssr source ${tag}`);
	await page.goto(`/pages/${target}`);
	await expect(page.locator('.backl li')).toHaveCount(1);
	// a new source arrives, then editing this page autosaves: the panel catches up without a reload
	const fresh = await mkPage(page, `Backlinks fresh source ${tag}`);
	await linkPage(page, fresh, target, 'added while open');
	await expect(page.getByRole('button', { name: 'Linked from (1)' })).toBeVisible();
	await page.locator('.pm').click();
	await page.keyboard.type('x');
	await expect(page.getByRole('button', { name: 'Linked from (2)' })).toBeVisible({ timeout: 5000 });
	await expect(page.locator(`.backl a[href="/pages/${fresh}"]`)).toHaveCount(1);
});

test('C9 opening and collapsing writes no row, no journal entry and no toast', async ({ page }) => {
	const tag = stamp();
	const target = await mkPage(page, `Backlinks undo target ${tag}`);
	const src = await mkPage(page, `Backlinks undo source ${tag}`);
	await linkPage(page, src, target, 'nothing to journal');
	// a known newest journal entry: archiving the source
	expect((await api(page, 'POST', `/api/pages/${src}/archive`)).s).toBe(200);
	const read = async () =>
		(await api(page, 'GET', `/api/pages/${target}`)).j as {
			page: { revision: number; updatedAt: string };
		};
	const before = await read();
	await page.goto(`/pages/${target}`);
	const head = page.getByRole('button', { name: 'Linked from (1)' });
	await head.click();
	await expect(head).toHaveAttribute('aria-expanded', 'false');
	await head.click();
	await expect(head).toHaveAttribute('aria-expanded', 'true');
	await expect(page.locator('.toast')).toHaveCount(0);
	const after = await read();
	expect(after.page.revision).toBe(before.page.revision);
	expect(after.page.updatedAt).toBe(before.page.updatedAt);
	// the newest journal entry is still the archive: Undo restores the source, never the panel
	expect((await api(page, 'POST', '/api/undo', {})).s).toBe(200);
	const restored = (await api(page, 'GET', `/api/pages/${src}`)).j as { page: { archived: boolean } };
	expect(restored.page.archived).toBe(false);
});

test('C10 empty, error and offline states', async ({ page }) => {
	const tag = stamp();
	// 0 links hides the whole panel (no client fetch to flip it later)
	const empty = await mkPage(page, `Backlinks empty ${tag}`);
	await page.goto(`/pages/${empty}`);
	await expect(page.locator('.backl')).toHaveCount(0);
	// offline: the panel renders from the loaded data and its link keeps its target
	const target = await mkPage(page, `Backlinks offline target ${tag}`);
	const src = await mkPage(page, `Backlinks offline source ${tag}`);
	await linkPage(page, src, target, 'offline row');
	await page.goto(`/pages/${target}`);
	await expect(page.locator('.backl li')).toHaveCount(1);
	await page.context().setOffline(true);
	await expect(page.locator('.backl')).toBeVisible();
	await expect(page.locator(`.backl a[href="/pages/${src}"]`)).toHaveCount(1);
	await page.context().setOffline(false);
	// an unseen id stays the page's own 404, never a half-rendered panel
	const res = await page.goto('/pages/pg-does-not-exist');
	expect(res?.status()).toBe(404);
	await expect(page.locator('.backl')).toHaveCount(0);
});
