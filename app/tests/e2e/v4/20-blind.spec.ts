// Blind tests for card 20 (backlinks panel) on desktop, written from its Done-when lines only:
// C2 (panel after the last block under a --rule line, "Linked from (n)" + chevron, open at 1-5, closed
// above 5, hidden at 0), C3 (row = icon + bold title link + one-line snippet with ellipsis, no glyph
// without an icon, plain text with the target title bolded), C4 (archived source greyed, "· archived",
// still opens), C6 (view-only share sees the panel; the partner's private source is never shown; an
// unseen page stays 404), C7 (rows in the page load, no client fetch, refreshed by an editor autosave),
// C9 (opening/collapsing writes no row, no journal entry and no toast), C10 (loading/SSR, empty, error
// page, offline). No builder test was opened.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind20 ';
const BOOKS = '\u{1F4DA}'; // 📚
const LONG = `${'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor '.repeat(4)}fin`;

let page: Page;
let partner: Page;
let partnerUser = '';
const made: string[] = [];
const partnerMade: string[] = [];

async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
		await p.fill('#u', 'jeremy');
		await p.fill('#dn', 'Jeremy');
		await p.fill('#p', PW);
		await p.fill('#cp', PW);
		await p.click('button[type=submit]');
	} else if (p.url().includes('/login')) {
		for (const pw of [PW, RESET_PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

interface Reply {
	status: number;
	json: unknown;
}
async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}

interface DTO {
	id: string;
	title: string;
	parentId: string | null;
	icon: string | null;
	revision: number;
	access: string;
	doc: { type: 'doc'; content: NodeJson[] };
}
interface NodeJson {
	type: string;
	attrs?: Record<string, unknown>;
	content?: NodeJson[];
	text?: string;
	marks?: unknown[];
}
/** a block whose text names the target and carries the pageLink node (what [[ inserts) */
const linked = (text: string, id: string) => ({
	type: 'paragraph',
	content: [
		{ type: 'text', text },
		{ type: 'pageLink', attrs: { pageId: id } },
	],
});
const docOf = (...content: unknown[]) => ({ type: 'doc', content });

async function makePage(
	title: string,
	content?: unknown[],
	p: Page = page,
	keep: string[] = made,
): Promise<DTO> {
	const r = await api(p, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: DTO }).page;
	keep.push(created.id);
	if (content) {
		const saved = await api(p, 'PATCH', `/api/pages/${created.id}`, { revision: 1, doc: docOf(...content) });
		expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	}
	return created;
}
/** target + n source pages, each one block that links it */
async function targetWith(title: string, n: number, p: Page = page, keep: string[] = made) {
	const target = await makePage(title, undefined, p, keep);
	for (let i = 1; i <= n; i++)
		await makePage(`${title} source ${i}`, [linked(`source ${i} text `, target.id)], p, keep);
	return target;
}

function dbRows<T>(sql: string, ...args: unknown[]): T[] {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return db.prepare(sql).all(...args) as T[];
	} finally {
		db.close();
	}
}
const clearJournal = (username: string) => {
	const db = new Database(join(process.env.E2E_DIR as string, 'app.db'));
	try {
		db.prepare('DELETE FROM undo_actions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run(
			username,
		);
	} finally {
		db.close();
	}
};
const journalCount = (username?: string): number =>
	dbRows<{ n: number }>(
		username
			? 'SELECT count(*) AS n FROM undo_actions WHERE user_id = (SELECT id FROM users WHERE username = ?)'
			: 'SELECT count(*) AS n FROM undo_actions',
		...(username ? [username] : []),
	)[0]!.n;

const editor = () => page.getByLabel('Page content');
const panel = (p: Page = page) => p.locator('section.backl');
const toggle = (p: Page = page) => p.locator('.bl-toggle');
const chev = (p: Page = page) => p.locator('.bl-toggle .chev');
const rows = (p: Page = page) => p.locator('.backl li');
const rowFor = (text: string, p: Page = page) => p.locator('.backl li').filter({ hasText: text });
const toast = (p: Page = page) => p.locator('.toast');

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext()).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	if (partner) {
		for (const id of partnerMade.splice(0)) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
		await partner.context().close();
	}
	await page.context().close();
});

test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	for (const id of partnerMade.splice(0)) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
});

/** a second account for C6/C9. Invite only: the open-sign-up route is capped per IP. */
async function ensurePartner() {
	if (partner) return;
	partnerUser = `b20${Date.now().toString(36).slice(-8)}`;
	partner = await (await page.context().browser()!.newContext()).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	await inviteOnly();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	await expect(page.locator('[role="status"] code').first()).toBeVisible();
	const code = (await page.locator('[role="status"] code').first().innerText()).trim();
	expect(code).toMatch(/^INV-/);
	await partner.goto('/signup');
	await partner.fill('#code', code);
	await partner.fill('#nu', partnerUser);
	await partner.fill('#dn', 'Blind partner');
	await partner.fill('#np', PW);
	await partner.fill('#cp', PW);
	await partner.getByRole('button', { name: 'Create account' }).click();
	await partner.waitForURL((u) => u.pathname === '/');
	const skip = partner.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await inviteOnly(); // leave the shared e2e DB invite-only
}

/** the section's top border is the same colour as the --rule token */
async function topRule(locator: Locator) {
	return locator.evaluate((n) => {
		const probe = document.createElement('span');
		probe.style.color = 'var(--rule)';
		document.body.append(probe);
		const want = getComputedStyle(probe).color;
		probe.remove();
		const cs = getComputedStyle(n);
		return { got: cs.borderTopColor, want, width: cs.borderTopWidth, style: cs.borderTopStyle };
	});
}

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: Linked from (n) with a chevron after the last block under a --rule line; open at 1-5, closed above 5, hidden at 0', async () => {
	// 5 rows = the top of the open default
	const five = await targetWith(PREFIX + 'C2 five', 5);
	await page.goto(`/pages/${five.id}`);
	await expect(editor()).toBeVisible();
	await expect(panel()).toBeVisible();
	await expect(toggle()).toContainText('Linked from (5)');
	await expect(toggle()).toHaveAttribute('aria-expanded', 'true');
	await expect(chev()).toHaveText('\u25be'); // ▾
	await expect(rows()).toHaveCount(5);
	// after the last block
	const ed = await editor().boundingBox();
	const sec = await panel().boundingBox();
	expect(sec).not.toBeNull();
	expect(ed).not.toBeNull();
	expect(sec!.y).toBeGreaterThanOrEqual(ed!.y + ed!.height - 1);
	// a --rule line separates it from the blocks
	const rule = await topRule(panel());
	expect(rule.width).toBe('1px');
	expect(rule.style).toBe('solid');
	expect(rule.got).toBe(rule.want);

	// 6 rows = closed above 5
	const six = await targetWith(PREFIX + 'C2 six', 6);
	await page.goto(`/pages/${six.id}`);
	await expect(panel()).toBeVisible();
	await expect(toggle()).toContainText('Linked from (6)');
	await expect(toggle()).toHaveAttribute('aria-expanded', 'false');
	await expect(chev()).toHaveText('\u25b8'); // ▸
	await expect(rows()).toHaveCount(0);
	// the chevron opens it, a second press closes it again
	await toggle().click();
	await expect(toggle()).toHaveAttribute('aria-expanded', 'true');
	await expect(chev()).toHaveText('\u25be');
	await expect(rows()).toHaveCount(6);
	await toggle().click();
	await expect(toggle()).toHaveAttribute('aria-expanded', 'false');
	await expect(rows()).toHaveCount(0);

	// 0 links = no panel at all
	const empty = await makePage(PREFIX + 'C2 empty');
	await page.goto(`/pages/${empty.id}`);
	await expect(editor()).toBeVisible();
	await expect(panel()).toHaveCount(0);
	await expect(page.getByText(/Linked from/)).toHaveCount(0);
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: row = icon + bold title link + one-line snippet with ellipsis; no icon no glyph; plain text with the target title bolded', async () => {
	const target = await makePage(PREFIX + 'C3 target named Alpha');
	const withIcon = await makePage(PREFIX + 'C3 icon source', [linked('See ', target.id)]);
	expect((await api(page, 'PATCH', `/api/pages/${withIcon.id}`, { revision: 2, icon: BOOKS })).status).toBe(
		200,
	);
	const noIcon = await makePage(PREFIX + 'C3 no icon source', [linked(`${LONG} `, target.id)]);
	expect(noIcon.title).toBe(PREFIX + 'C3 no icon source');
	expect(target.id).toBeTruthy();

	await page.goto(`/pages/${target.id}`);
	await expect(panel()).toBeVisible();
	await expect(rows()).toHaveCount(2);

	// icon row: glyph, title link to /pages/<id>, bold title
	const iconRow = rowFor(PREFIX + 'C3 icon source');
	await expect(iconRow.locator('.bl-ic')).toHaveText(BOOKS);
	const iconLink = iconRow.locator('a.bl-a');
	await expect(iconLink).toHaveAttribute('href', `/pages/${withIcon.id}`);
	await expect(iconLink.locator('b')).toHaveText(PREFIX + 'C3 icon source');
	const heavy = await iconLink
		.locator('b')
		.evaluate((n) => Number.parseInt(getComputedStyle(n).fontWeight, 10));
	expect(heavy).toBeGreaterThanOrEqual(600);
	// the snippet is the block's plain text, with this link standing for the target title (bolded)
	const snippet = iconRow.locator('.bl-s');
	await expect(snippet).toHaveText(`See ${PREFIX}C3 target named Alpha`);
	await expect(snippet.locator('b')).toHaveText(PREFIX + 'C3 target named Alpha');
	const snipBold = await snippet
		.locator('b')
		.evaluate((n) => Number.parseInt(getComputedStyle(n).fontWeight, 10));
	expect(snipBold).toBeGreaterThanOrEqual(600);
	// icon/title before the snippet in the row
	const order = await iconRow.evaluate((li) => {
		const a = li.querySelector('a.bl-a');
		const s = li.querySelector('.bl-s');
		return !!a && !!s && !!(a.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING);
	});
	expect(order).toBe(true);

	// no icon row: the title with no glyph
	const plainRow = rowFor(PREFIX + 'C3 no icon source');
	await expect(plainRow.locator('.bl-ic')).toHaveCount(0);
	await expect(plainRow.locator('a.bl-a b')).toHaveText(PREFIX + 'C3 no icon source');

	// a long linking block: one line, clipped, ellipsis
	const long = plainRow.locator('.bl-s');
	const css = await long.evaluate((n) => {
		const cs = getComputedStyle(n);
		return {
			overflow: cs.overflow,
			textOverflow: cs.textOverflow,
			whiteSpace: cs.whiteSpace,
			overflows: n.scrollWidth > n.clientWidth,
			height: n.getBoundingClientRect().height,
			line: parseFloat(cs.lineHeight) || 0,
		};
	});
	expect(css.overflow).toBe('hidden');
	expect(css.textOverflow).toBe('ellipsis');
	expect(css.whiteSpace).toBe('nowrap');
	expect(css.overflows).toBe(true);
	if (css.line) expect(Math.round(css.height)).toBeLessThanOrEqual(Math.ceil(css.line * 1.5)); // one line
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: an archived source is greyed, its title ends with · archived, and the row still opens the page', async () => {
	const target = await makePage(PREFIX + 'C4 target');
	const live = await makePage(PREFIX + 'C4 live source', [linked('live text ', target.id)]);
	const archived = await makePage(PREFIX + 'C4 archived source', [linked('archived text ', target.id)]);
	expect((await api(page, 'POST', `/api/pages/${archived.id}/archive`)).status).toBeLessThan(400);

	await page.goto(`/pages/${target.id}`);
	await expect(panel()).toBeVisible();
	await expect(toggle()).toContainText('Linked from (2)'); // archived does not hide the row
	const archRow = rowFor(PREFIX + 'C4 archived source');
	await expect(archRow).toBeVisible();
	// the row's own class, never the page's `.arch` banner class (a strict `.arch` must stay unique)
	await expect(archRow).toHaveClass(/bl-archived/);
	await expect(page.locator('.arch')).toHaveCount(0);
	await expect(archRow.locator('.bl-arch')).toHaveText(' · archived');
	// the title is followed by the marker (the gap may collapse in the rendered text)
	expect(await archRow.locator('a.bl-a').innerText()).toMatch(
		new RegExp(`${PREFIX}C4 archived source\\s*· archived`),
	);
	await expect(archRow.locator('a.bl-a b')).toHaveText(PREFIX + 'C4 archived source');
	// greyed: the whole row is faded
	const opacity = await archRow.evaluate((n) => Number.parseFloat(getComputedStyle(n).opacity));
	expect(opacity).toBeLessThan(1);
	// the live row is not faded
	const liveOpacity = await rowFor(PREFIX + 'C4 live source').evaluate((n) =>
		Number.parseFloat(getComputedStyle(n).opacity),
	);
	expect(liveOpacity).toBe(1);

	// clicking it still opens the page
	await archRow.locator('a.bl-a').click();
	await expect(page).toHaveURL(new RegExp(`/pages/${archived.id}$`));
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C4 archived source');
	expect(live.id).not.toBe(archived.id);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: a view-only share sees the panel; the partner’s private source is never shown; an unseen page stays a 404', async () => {
	await ensurePartner();
	const target = await makePage(PREFIX + 'C6 partner target', undefined, partner, partnerMade);
	const secret = await makePage(
		PREFIX + 'C6 partner private title',
		[linked('secret words ', target.id)],
		partner,
		partnerMade,
	);
	const shared = await makePage(
		PREFIX + 'C6 partner shared title',
		[linked('shared words ', target.id)],
		partner,
		partnerMade,
	);
	for (const id of [target.id, shared.id]) {
		const s = await api(partner, 'POST', `/api/shares/page/${id}`, {
			username: 'jeremy',
			permission: 'view',
		});
		expect(s.status, JSON.stringify(s.json)).toBe(200);
	}

	await page.goto(`/pages/${target.id}`);
	await expect(page.getByText('Shared with you · view only')).toBeVisible();
	await expect(panel()).toBeVisible();
	await expect(toggle()).toContainText('Linked from (1)'); // only the row the viewer may open
	await expect(rows()).toHaveCount(1);
	await expect(rowFor(PREFIX + 'C6 partner shared title')).toBeVisible();
	await expect(rowFor(PREFIX + 'C6 partner private title')).toHaveCount(0);
	// nothing about the private page leaks into the served page
	expect(await page.content()).not.toContain(PREFIX + 'C6 partner private title');

	// the row it may open does open
	await rows().first().locator('a.bl-a').click();
	await expect(page).toHaveURL(new RegExp(`/pages/${shared.id}$`));
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C6 partner shared title');
	await expect(page.getByText('Shared with you · view only')).toBeVisible();
	await expect(editor()).toHaveAttribute('contenteditable', 'false');

	// the private page id stays a plain 404; no panel is rendered as an oracle for it
	const res = await page.goto(`/pages/${secret.id}`);
	expect(res?.status()).toBe(404);
	await expect(panel()).toHaveCount(0);
	await expect(page.getByText(/Linked from/)).toHaveCount(0);
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: the rows come with the page load (SSR, no client fetch); an editor autosave refreshes them', async () => {
	const target = await makePage(PREFIX + 'C7 target');
	const first = await makePage(PREFIX + 'C7 first source', [linked('first words ', target.id)]);

	// server-rendered: the HTML already carries the heading, row, link and snippet
	const res = await page.request.get(`/pages/${target.id}`);
	expect(res.status()).toBe(200);
	const html = await res.text();
	expect(html).toMatch(/class="backl( |")/);
	expect(html).toContain('Linked from (1)');
	expect(html).toContain(PREFIX + 'C7 first source');
	expect(html).toContain(`/pages/${first.id}`);
	expect(html).toContain('first words');

	// no client fetch for the rows: the page load request is the only source
	const backlinkFetches: string[] = [];
	const watch = (r: { url: () => string }) => {
		if (/backlink/i.test(r.url())) backlinkFetches.push(r.url());
	};
	page.on('request', watch);
	await page.goto(`/pages/${target.id}`);
	await expect(rows()).toHaveCount(1);
	await page.waitForTimeout(500);
	expect(backlinkFetches).toEqual([]);

	// a new source saved while the page is open is not painted yet...
	const second = await makePage(PREFIX + 'C7 second source', [linked('second words ', target.id)]);
	expect(second.title).toBe(PREFIX + 'C7 second source');
	await expect(toggle()).toContainText('Linked from (1)');
	// ...an editor autosave on the open page refreshes the load through $lib/client/refresh
	await editor().click();
	await page.keyboard.type('refresh');
	await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 15_000 });
	await expect(toggle()).toContainText('Linked from (2)', { timeout: 15_000 });
	await expect(rowFor(PREFIX + 'C7 second source')).toBeVisible();
	await expect(rows()).toHaveCount(2);
	await page.off('request', watch);
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: opening or collapsing the panel writes no row, no journal entry and no toast; Ctrl+Z has nothing to undo', async () => {
	await ensurePartner();
	const target = await makePage(PREFIX + 'C9 target', undefined, partner, partnerMade);
	await makePage(PREFIX + 'C9 source', [linked('read only ', target.id)], partner, partnerMade);
	// making the pages is journaled (every change can be undone): empty the partner's list, so what follows
	// is only about the panel
	clearJournal(partnerUser);
	const before = journalCount(partnerUser);
	expect(before).toBe(0);
	const linksBefore = dbRows<{ n: number }>('SELECT count(*) AS n FROM page_links')[0]!.n;
	const blocksBefore = dbRows<{ n: number }>('SELECT count(*) AS n FROM page_blocks')[0]!.n;

	await partner.goto(`/pages/${target.id}`);
	await expect(panel(partner)).toBeVisible();
	await expect(toggle(partner)).toContainText('Linked from (1)');

	await toggle(partner).click();
	await expect(rows(partner)).toHaveCount(0);
	await toggle(partner).click();
	await expect(rows(partner)).toHaveCount(1);
	await partner.waitForTimeout(300);
	expect(journalCount(partnerUser)).toBe(before);
	expect(dbRows<{ n: number }>('SELECT count(*) AS n FROM page_links')[0]!.n).toBe(linksBefore);
	expect(dbRows<{ n: number }>('SELECT count(*) AS n FROM page_blocks')[0]!.n).toBe(blocksBefore);
	await expect(toast(partner)).toHaveCount(0);

	// nothing was journaled, so Ctrl+Z changes nothing and shows no toast
	await partner.keyboard.press('Control+z');
	await partner.waitForTimeout(300);
	expect(journalCount(partnerUser)).toBe(before);
	await expect(toast(partner)).toHaveCount(0);
	await expect(toggle(partner)).toHaveAttribute('aria-expanded', 'true');
	await expect(rows(partner)).toHaveCount(1);
});

// ---- C10 ---------------------------------------------------------------------------------------------------
test('C10 desktop: loading is server-rendered with no skeleton, 0 links hides the panel, a failed load is the page 404, offline keeps the loaded rows and the link navigates', async () => {
	const target = await makePage(PREFIX + 'C10 target');
	const source = await makePage(PREFIX + 'C10 source', [linked('offline words ', target.id)]);

	// loading: the server-rendered HTML already carries the rows; no skeleton is shown
	const ssr = await page.request.get(`/pages/${target.id}`);
	const html = await ssr.text();
	expect(html).toContain('Linked from (1)');
	expect(html).toContain(PREFIX + 'C10 source');
	await page.goto(`/pages/${target.id}`);
	await expect(panel()).toBeVisible();
	await expect(page.locator('.skeleton, .spinner, [aria-busy="true"]')).toHaveCount(0);

	// empty
	const empty = await makePage(PREFIX + 'C10 empty');
	await page.goto(`/pages/${empty.id}`);
	await expect(panel()).toHaveCount(0);
	await expect(page.getByText(/Linked from/)).toHaveCount(0);

	// error: a missing id is the page's own 404, never a half-rendered panel
	const missing = await page.goto('/pages/pg_0000000000000000');
	expect(missing?.status()).toBe(404);
	await expect(panel()).toHaveCount(0);
	await expect(page.getByText(/Linked from/)).toHaveCount(0);

	// offline: waiting for the SW, cache the target and the source, then follow the row without a network
	await page.evaluate(() => navigator.serviceWorker?.ready);
	await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
	await page.goto(`/pages/${source.id}`);
	await page.goto(`/pages/${target.id}`);
	await expect(panel()).toBeVisible();
	// one online click caches the source page data for the offline one
	await rows().first().locator('a.bl-a').click();
	await expect(page).toHaveURL(new RegExp(`/pages/${source.id}$`));
	await page.goto(`/pages/${target.id}`);
	await expect(rows()).toHaveCount(1);

	await page.context().setOffline(true);
	await expect(panel()).toBeVisible();
	await expect(rows()).toHaveCount(1);
	const href = await rows().first().locator('a.bl-a').getAttribute('href');
	expect(href).toBe(`/pages/${source.id}`);
	await rows().first().locator('a.bl-a').click();
	await expect(page).toHaveURL(new RegExp(`/pages/${source.id}$`), { timeout: 15_000 });
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C10 source');
	await page.context().setOffline(false);
});
