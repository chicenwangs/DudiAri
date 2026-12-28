// Card 19 (PG-LINK, D-V4-31, DESIGN §2.4): the `[[` page picker on desktop — Recent 10 with icon + parent,
// type-to-search with the match bolded, the create row (child page + Undo), arrows/Enter/Esc, the page-link
// chip, the slash "Link to page" path replacing the old dialog, shared pages and the states.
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

/** the page save runs 600 ms after the edit: wait for the PATCH, then for the state line */
async function savedAfter(page: Page, id: string, act: () => Promise<unknown>) {
	const req = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/pages/${id}`));
	await act();
	await req;
	await expect(page.locator('.pagev .state')).toContainText('Saved');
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
	const username = `mention${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Mention Viewer');
	await p2.fill('#np', 'mention viewer phrase');
	await p2.fill('#cp', 'mention viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

const menu = (page: Page) => page.getByRole('listbox', { name: 'Link to page' });
const options = (page: Page) => menu(page).getByRole('option');

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 [[ opens the picker in a paragraph, heading, list and to-do, but not in a code block; Esc leaves the text', async ({
	page,
}) => {
	const id = await mkPage(page, `Mention open ${stamp()}`);
	await page.goto(`/pages/${id}`);
	// paragraph
	await page.locator('.pm').click();
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu(page)).toBeHidden();
	await expect(page.locator('.pm')).toContainText('[[');
	// heading
	await page.keyboard.type(' /head');
	await page.keyboard.press('Enter');
	await page.keyboard.press('End');
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Escape');
	// bullet list and to-do
	for (const block of ['/bullet', '/todo']) {
		await page.keyboard.type(` ${block}`);
		await page.keyboard.press('Enter');
		await page.keyboard.press('End');
		await page.keyboard.type('[[');
		await expect(menu(page)).toBeVisible();
		await page.keyboard.press('Escape');
	}
	// deleting back below "[[" closes it too (a fresh line, so no older "[[" is left in front)
	await page.keyboard.press('Enter');
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await expect(menu(page)).toBeHidden();
	// not inside a code block
	await page.keyboard.type(' /code');
	await page.keyboard.press('Enter');
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeHidden();
});

test('C2 an empty query shows Recent with the icon and the parent title, last opened first', async ({
	page,
}) => {
	const tag = stamp();
	const homeId = await mkPage(page, `Homelab ${tag}`, null, '🖥️');
	await mkPage(page, `Network map ${tag}`, homeId, '🗺️');
	await mkPage(page, `Inbox ${tag}`);
	const here = await mkPage(page, `Here ${tag}`);
	await page.goto(`/pages/${here}`);
	await page.locator('.pm').click();
	await page.keyboard.type('[[');
	await expect(menu(page).locator('.h')).toHaveText('Recent');
	// rows: icon + title, parent page in faint (selected by its exact title span, not a substring)
	const rowOf = (title: string) =>
		options(page).filter({ has: page.locator('.tt', { hasText: new RegExp(`^${title}$`) }) });
	const child = rowOf(`Network map ${tag}`);
	await expect(child).toHaveCount(1);
	await expect(child).toContainText('🗺️');
	await expect(child.locator('small')).toHaveText(`Homelab ${tag}`);
	const home = rowOf(`Homelab ${tag}`);
	await expect(home).toHaveCount(1);
	await expect(home).toContainText('🖥️');
	await expect(home.locator('small')).toHaveCount(0); // nothing at top level
	// D-V4-56: the page being edited is never offered in Recent either
	await expect(rowOf(`Here ${tag}`)).toHaveCount(0);
	// last opened first: the newest other page leads, and nothing past 10
	await expect(options(page).first()).toContainText(`Inbox ${tag}`);
	expect(await options(page).count()).toBeLessThanOrEqual(10);
});

test('C3 typing filters through findByTitle: the match is bolded, the current page is out, an archived match is marked', async ({
	page,
}) => {
	const tag = stamp();
	await mkPage(page, `Network map ${tag}`, null, '🗺️');
	const old = await mkPage(page, `Netflix queue ${tag}`);
	await api(page, 'POST', `/api/pages/${old}/archive`);
	const here = await mkPage(page, `Net hub ${tag}`);
	await page.goto(`/pages/${here}`);
	await page.locator('.pm').click();
	await page.keyboard.type('[[');
	await expect(menu(page).locator('.h')).toHaveText('Recent');
	await page.keyboard.type('net');
	await expect(menu(page).locator('.h')).toHaveText('Pages');
	const rows = options(page);
	await expect(rows.filter({ hasText: `Network map ${tag}` }).locator('b')).toHaveText('Net');
	// the page being edited is never listed
	await expect(rows.filter({ hasText: `Net hub ${tag}` })).toHaveCount(0);
	// an archived match keeps its marker
	await expect(rows.filter({ hasText: `Netflix queue ${tag}` })).toContainText('archived');
});

test('C4 no match: one line "No page called that" plus the create row', async ({ page }) => {
	const id = await mkPage(page, `Mention none ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type('[[zzzz-no-such-page');
	await expect(menu(page)).toContainText('No page called that');
	await expect(options(page)).toHaveCount(1); // only the create row
	await expect(options(page).first()).toContainText('Create new page "zzzz-no-such-page"');
});

test('C6 arrows move the highlight, Enter links the row, the footer hint shows and Esc keeps the text', async ({
	page,
}) => {
	const tag = stamp();
	await mkPage(page, `Pick one ${tag}`);
	await mkPage(page, `Pick two ${tag}`);
	await mkPage(page, `Pick three ${tag}`);
	await page.goto(`/pages/${await mkPage(page, `Pick here ${tag}`)}`);
	await page.locator('.pm').click();
	await page.keyboard.type('See [[pi');
	await expect(menu(page)).toBeVisible();
	await expect(menu(page).locator('.keys')).toHaveText('↑↓ move · Enter link · Esc cancel');
	await expect(options(page).nth(2)).toBeVisible(); // the fetch resolved before the keys arrive
	await expect(options(page).first()).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await expect(options(page).nth(2)).toHaveAttribute('aria-selected', 'true');
	const picked = (await options(page).nth(2).locator('.tt').innerText()).trim();
	await page.keyboard.press('Enter');
	await expect(menu(page)).toBeHidden();
	await expect(page.locator('a.pl')).toHaveCount(1);
	await expect(page.locator('a.pl')).toContainText(picked);
	await expect(page.locator('.pm')).not.toContainText('[[');
	// Esc leaves "[[text" as typed
	await page.keyboard.press('End');
	await page.keyboard.type(' [[pick');
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu(page)).toBeHidden();
	await expect(page.locator('.pm')).toContainText('[[pick');
});

test('C5 the create row makes a child of this page, links it, and the toast Undo trashes it and drops the node', async ({
	page,
}) => {
	const id = await mkPage(page, `Parent page ${stamp()}`);
	const title = `Made by mention ${stamp()}`;
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type(`[[${title}`);
	await expect(options(page)).toHaveCount(1);
	await expect(options(page).first()).toContainText(`Create new page "${title}"`);
	await savedAfter(page, id, () => page.keyboard.press('Enter'));
	const chip = page.locator('a.pl');
	await expect(chip).toHaveCount(1);
	await expect(chip).toContainText(title);
	// it exists as a child of this page
	const tree = (await api(page, 'GET', '/api/pages')).j as {
		tree: { id: string; parentId: string | null; title: string }[];
	};
	const made = tree.tree.find((n) => n.title === title);
	expect(made?.parentId).toBe(id);
	await expect(page.locator('.toast')).toContainText(`Created "${title}"`);
	// Undo: the page is trashed and the inserted link node is gone
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(chip).toHaveCount(0);
	await expect.poll(async () => (await api(page, 'GET', `/api/pages/${made!.id}`)).s).toBe(404);
	await expect(page.locator('.pm')).not.toContainText('[[');
});

test('C7 the chip shows the target icon + title, opens /pages/<id>, survives a reload, and a trashed target is unavailable', async ({
	page,
}) => {
	const tag = stamp();
	const target = await mkPage(page, `Chip target ${tag}`, null, '📚');
	const id = await mkPage(page, `Chip source ${tag}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type(`[[Chip target ${tag}`);
	await expect(options(page).first()).toContainText(`Chip target ${tag}`);
	await savedAfter(page, id, () => page.keyboard.press('Enter'));
	const chip = page.locator('a.pl');
	await expect(chip).toHaveText(`📚 Chip target ${tag}`);
	await expect(chip).toHaveAttribute('href', `/pages/${target}`);
	await page.reload();
	await expect(page.locator('a.pl')).toHaveText(`📚 Chip target ${tag}`);
	// a target trashed after insertion renders "Unavailable page"
	const gone = await mkPage(page, `Trashed target ${tag}`);
	const doc = {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text: 'See' }] },
			{ type: 'paragraph', content: [{ type: 'pageLink', attrs: { pageId: gone } }] },
		],
	};
	expect(
		(
			await api(page, 'PATCH', `/api/pages/${id}`, {
				revision: ((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { revision: number } }).page
					.revision,
				doc,
			})
		).s,
	).toBe(200);
	expect((await api(page, 'DELETE', `/api/pages/${gone}`)).s).toBe(200);
	await page.reload();
	await expect(page.locator('a.pl.gone')).toHaveText('Unavailable page');
});

test('C8 "Link to page" inserts [[ and opens the same picker; no click path opens the old dialog', async ({
	page,
}) => {
	const id = await mkPage(page, `Slash link ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type('/link');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(menu(page)).toBeVisible();
	await expect(menu(page).locator('.h')).toHaveText('Recent');
	await expect(page.locator('.pm')).toContainText('[[');
	// the old separate dialog (its search box) is gone for good
	await expect(page.getByLabel('Search your pages')).toHaveCount(0);
	await expect(page.getByRole('dialog', { name: 'Link to page' })).toHaveCount(0);
});

test('C9 C12 a shared page offers my own pages only, hides the create row and shows the empty copy; view-only has none', async ({
	page,
	browser,
}) => {
	const id = await mkPage(page, `Shared mention ${stamp()}`);
	const owner = await partner(browser, page);
	const share = (permission: string) =>
		api(page, 'POST', `/api/shares/page/${id}`, { username: owner.username, permission });
	try {
		// view-only: the editor is read-only, so [[ never opens a picker and no create path exists
		expect((await share('view')).s).toBe(200);
		await owner.p.goto(`/pages/${id}`);
		await owner.p.getByLabel('Page content').click();
		await owner.p.keyboard.type('[[');
		await expect(owner.p.getByRole('listbox', { name: 'Link to page' })).toHaveCount(0);
		// edit: they can type; their own (empty) account is what the picker offers
		expect((await share('edit')).s).toBe(200);
		await owner.p.goto(`/pages/${id}`);
		await owner.p.getByLabel('Page content').click();
		await owner.p.keyboard.type('[[');
		const theirs = owner.p.getByRole('listbox', { name: 'Link to page' });
		await expect(theirs).toContainText('No pages yet. Type a title to create one.');
		await owner.p.keyboard.type('Own');
		await expect(theirs).toContainText('No page called that');
		await expect(owner.p.getByRole('option').filter({ hasText: 'Create new page' })).toHaveCount(0);
		// with one page of their own, the owner's pages never show and the create row stays hidden
		await owner.p.evaluate(() =>
			fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Mine only' }),
			}),
		);
		await owner.p.goto(`/pages/${id}`);
		await owner.p.getByLabel('Page content').click();
		await owner.p.keyboard.type('[[');
		await expect(theirs).toContainText('Mine only');
		await expect(theirs).not.toContainText('Shared mention');
		await owner.p.keyboard.type('Shared mention');
		await expect(theirs).toContainText('No page called that');
		await expect(owner.p.getByRole('option').filter({ hasText: 'Create new page' })).toHaveCount(0);
	} finally {
		await owner.ctx.close();
	}
});

test('C11 the page own undo removes an inserted link after the save; a link insert writes no journal toast', async ({
	page,
}) => {
	const tag = stamp();
	await mkPage(page, `Undo target ${tag}`);
	const id = await mkPage(page, `Undo source ${tag}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type(`[[Undo target ${tag}`);
	await expect(options(page).first()).toContainText(`Undo target ${tag}`);
	await savedAfter(page, id, () => page.keyboard.press('Enter'));
	await expect(page.locator('a.pl')).toHaveCount(1);
	await expect(page.locator('.toast')).toHaveCount(0); // no undo toast / journal row for a link insert
	await savedAfter(page, id, () => page.keyboard.press('Control+z')); // the save drops the page_links row
	await expect(page.locator('a.pl')).toHaveCount(0);
	await expect(page.locator('.pm')).not.toContainText('Undo target'); // the link and its query text are gone
});

test('C5 leaving the page mid-create still makes the child, and the toast says no link was added', async ({
	page,
}) => {
	const id = await mkPage(page, `Nav mid ${stamp()}`);
	const title = `Nav mid child ${stamp()}`;
	await page.goto(`/pages/${id}`);
	// hold the create POST: the response lands after the user has already left the page
	let release!: () => void;
	const gate = new Promise<void>((ok) => (release = ok));
	let held = false;
	await page.route('**/api/pages', async (r) => {
		if (r.request().method() !== 'POST') return r.continue();
		held = true;
		await gate;
		await r.continue();
	});
	await page.locator('.pm').click();
	await page.keyboard.type(`[[${title}`);
	await expect(options(page).first()).toContainText('Create new page');
	await page.keyboard.press('Enter');
	await expect.poll(() => held).toBe(true);
	// leave the page (client-side) while the POST is still in flight
	await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pages' }).click();
	await expect(page).toHaveURL(/\/pages$/);
	release();
	await expect(page.locator('.toast')).toContainText(`Created "${title}" · no link (you left the page)`);
	// the child exists under the source page, and the source never got a link node
	const tree = (await api(page, 'GET', '/api/pages')).j as {
		tree: { id: string; parentId: string | null; title: string }[];
	};
	expect(tree.tree.find((n) => n.title === title)?.parentId).toBe(id);
	const saved = (await api(page, 'GET', `/api/pages/${id}`)).j as { page: { doc: unknown } };
	expect(JSON.stringify(saved.page.doc)).not.toContain('pageLink');
	await page.unroute('**/api/pages');
});

test('C5 Undo after leaving the page also drops the saved link (no lingering "Unavailable page")', async ({
	page,
}) => {
	const id = await mkPage(page, `Nav undo ${stamp()}`);
	const title = `Nav undo child ${stamp()}`;
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type(`[[${title}`);
	await expect(options(page).first()).toContainText('Create new page');
	await savedAfter(page, id, () => page.keyboard.press('Enter'));
	await expect(page.locator('a.pl')).toContainText(title);
	// the link is on the saved page before we leave
	const before = (await api(page, 'GET', `/api/pages/${id}`)).j as { page: { doc: unknown } };
	expect(JSON.stringify(before.page.doc)).toContain('pageLink');
	// leave the page, then use the app-level toast Undo (no editor is mounted any more)
	await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pages' }).click();
	await expect(page).toHaveURL(/\/pages$/);
	const unlinked = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${id}`) && r.ok(),
	);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await unlinked; // the server-side node removal landed before we look again
	// back on the source: the node is gone from the saved doc, so no chip and no "Unavailable page"
	await page.goto(`/pages/${id}`);
	await expect(page.locator('a.pl')).toHaveCount(0);
	await expect(page.locator('.pm')).not.toContainText('Unavailable page');
	const after = (await api(page, 'GET', `/api/pages/${id}`)).j as { page: { doc: unknown } };
	expect(JSON.stringify(after.page.doc)).not.toContain('pageLink');
});

test('C12 a connection drop after [[ opened shows the offline line and sends nothing', async ({ page }) => {
	const id = await mkPage(page, `Drop mention ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type('[[');
	await expect(options(page).first()).toBeVisible(); // Recent is loaded
	let fired = 0;
	page.on('request', (r) => /\/api\/pages\/(find|recent)/.test(r.url()) && fired++);
	await page.context().setOffline(true);
	await expect(menu(page)).toContainText("You're offline");
	await expect(options(page)).toHaveCount(0);
	await page.keyboard.type('abc');
	await page.waitForTimeout(300);
	expect(fired).toBe(0); // no search leaves the device
	await page.context().setOffline(false);
	await page.keyboard.type('x'); // back online: the search runs again
	await expect(options(page).first()).toBeVisible();
	await expect(menu(page)).not.toContainText("You're offline");
});

test.describe('C12 loading and error states', () => {
	// page.route must see the API fetches; the app's shell service worker would answer them itself
	test.use({ serviceWorkers: 'block' });

	test('C12 loading shows the header and no rows; a failed query uses the toast and keeps the rows', async ({
		page,
	}) => {
		const tag = stamp();
		await mkPage(page, `Delay target ${tag}`);
		await page.goto(`/pages/${await mkPage(page, `Delay here ${tag}`)}`);
		// hold the Recent response: the header is there, the list is empty (no spinner)
		let release!: () => void;
		const gate = new Promise<void>((ok) => (release = ok));
		await page.route('**/api/pages/recent*', async (r) => {
			await gate;
			await r.continue();
		});
		await page.locator('.pm').click();
		await page.keyboard.type('[[');
		await expect(menu(page)).toBeVisible();
		await expect(menu(page).locator('.h')).toHaveText('Recent');
		await expect(options(page)).toHaveCount(0);
		await expect(menu(page).locator('.none')).toHaveCount(0); // no empty copy while loading either
		release();
		await expect(options(page).filter({ hasText: `Delay target ${tag}` })).toHaveCount(1, { timeout: 5000 });
		await page.unroute('**/api/pages/recent*');
		// a failed search shows the usual error toast, no inline alert, and the rows stay
		const settled = page.waitForResponse(
			(r) =>
				r.url().includes('/api/pages/find') && new URL(r.url()).searchParams.get('q') === 'Delay' && r.ok(),
		);
		await page.keyboard.type('Delay');
		await settled;
		await expect(options(page).filter({ hasText: `Delay target ${tag}` })).toHaveCount(1);
		await expect(options(page).filter({ hasText: 'Create new page "Delay"' })).toHaveCount(1);
		const before = await options(page).allInnerTexts(); // the match + the create row
		const failed = page.waitForResponse(
			(r) =>
				r.url().includes('/api/pages/find') &&
				new URL(r.url()).searchParams.get('q') === 'Delayx' &&
				r.status() === 500,
		);
		await page.route('**/api/pages/find*', (r) => r.fulfill({ status: 500, body: '{}' }));
		await page.keyboard.type('x');
		await failed;
		await expect(page.locator('.toast')).toContainText('The server had a problem. Try again.');
		await expect(menu(page).locator('.alert, [role=alert]')).toHaveCount(0); // no inline alert or Retry in the picker
		await expect(menu(page)).toBeVisible();
		// the page rows stay as they were; the create row follows the visible "[[Delayx", never "Delay"
		const after = await options(page).allInnerTexts();
		expect(after.filter((t) => !t.includes('Create new page'))).toEqual(
			before.filter((t) => !t.includes('Create new page')),
		);
		await expect(options(page).filter({ hasText: 'Create new page' })).toContainText(
			'Create new page "Delayx"',
		);
		await page.unroute('**/api/pages/find*');
		// and it really makes the page it names
		await options(page).filter({ hasText: 'Create new page' }).click();
		await expect(page.locator('.toast')).toContainText('Created "Delayx"');
	});
});

test('C12 offline: one line "You\'re offline" and no search request', async ({ page }) => {
	const id = await mkPage(page, `Offline mention ${stamp()}`);
	await page.goto(`/pages/${id}`);
	let asked = 0;
	page.on('request', (r) => r.url().includes('/api/pages/find') && asked++);
	await page.context().setOffline(true);
	await page.locator('.pm').click();
	await page.keyboard.type('[[');
	await expect(menu(page)).toContainText("You're offline");
	await expect(options(page)).toHaveCount(0);
	await page.keyboard.type('abc');
	await page.waitForTimeout(300);
	expect(asked).toBe(0);
	await page.context().setOffline(false);
});
