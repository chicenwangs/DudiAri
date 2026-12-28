// Blind tests for card 19 ([[ page picker) on desktop, from its Done-when lines only:
// C1 ([[ in paragraph/heading/list/to-do, not in code; Esc and deleting back leave plain text), C2 (Recent
// header, icon + title + faint parent, last opened first, the edited page absent), C3 (Pages header, filter,
// bold match, archived marker), C4 (No page called that + create row), C5 (create row hidden when empty,
// trimmed title, child of the edited page, page_links row), C6 (arrows, Enter, Esc, footer hint), C7 (chip
// icon + title, opens the page, old links alike, unavailable), C8 (slash Link to page = the same picker,
// no old dialog), C9 (caller-scoped, shared page: my pages, no create row), C11 (page undo before/after
// save, no journal row, toast Undo trashes the new page and drops the node, view page has neither),
// C12 (loading, empty, error, offline). No builder test was opened.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind19 ';
const BOOKS = '\u{1F4DA}'; // 📚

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
	links: Record<string, { title: string; icon: string | null; archived: boolean } | null>;
	doc: { type: 'doc'; content: NodeJson[] };
}
interface NodeJson {
	type: string;
	attrs?: Record<string, unknown>;
	content?: NodeJson[];
	text?: string;
	marks?: unknown[];
}
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const docOf = (...content: unknown[]) => ({ type: 'doc', content });

async function makePage(
	title: string,
	content?: unknown[],
	parentId: string | null = null,
	p: Page = page,
	keep: string[] = made,
): Promise<DTO> {
	const r = await api(p, 'POST', '/api/pages', { parentId, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: DTO }).page;
	keep.push(created.id);
	if (content) {
		const saved = await api(p, 'PATCH', `/api/pages/${created.id}`, { revision: 1, doc: docOf(...content) });
		expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	}
	return created;
}
async function getPage(p: Page, id: string): Promise<DTO> {
	const r = await api(p, 'GET', `/api/pages/${id}`);
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return (r.json as { page: DTO }).page;
}
/** the last doc the server holds (autosave is 600 ms; poll until it matches) */
async function docWhere(id: string, ok: (d: NodeJson[]) => boolean): Promise<NodeJson[]> {
	let content: NodeJson[] = [];
	await expect
		.poll(
			async () => {
				content = (await getPage(page, id)).doc.content;
				return ok(content);
			},
			{ message: 'the page save never reached the server' },
		)
		.toBe(true);
	return content;
}
async function waitSaved(id: string, ok: (d: NodeJson[]) => boolean = () => true) {
	return docWhere(id, ok);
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
/** undo journal rows straight from the e2e DB (the screen cannot show "no row was written") */
function journalCount(): number {
	return dbRows<{ n: number }>('SELECT count(*) AS n FROM undo_actions')[0]!.n;
}

const editor = () => page.getByLabel('Page content');
const picker = () => page.locator('[data-page-mention] [role="listbox"]');
const options = () => page.locator('[data-page-mention] [role="option"]');
const header = () => page.locator('[data-page-mention] .h');
const none = () => page.locator('[data-page-mention] .none');
const createRow = () => options().filter({ hasText: 'Create new page' });
const chip = (l: Locator = editor()) => l.locator('a.pl');
const toast = () => page.locator('.toast');

/** click on the first characters of a block, not the empty space to the right of its text */
async function clickText(locator: Locator) {
	const box = await locator.boundingBox();
	expect(box).not.toBeNull();
	await page.mouse.click(box!.x + 8, box!.y + box!.height / 2);
	// ProseMirror syncs a DOM selection on selectionchange; typing before it lands keeps the doc-start selection
	await page.waitForTimeout(150);
}
/** caret at the end of a block, then " [[" — the space is the allowed prefix the "/" menu also uses */
async function openPicker() {
	await editor().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' [[', { delay: 20 });
	await expect(picker()).toBeVisible();
}
async function closePicker() {
	await page.keyboard.press('Escape');
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
}
/** DESIGN §2.4 phone C10 later, but the desktop footer hint is part of C6 */
const HINT = '\u2191\u2193 move \u00b7 Enter link \u00b7 Esc cancel';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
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

/** a second account for C9/C11. Invite only: the open-sign-up route is capped per IP and the full desktop
 * run has used it before this file. */
async function ensurePartner() {
	if (partner) return;
	partnerUser = `b19${Date.now().toString(36).slice(-8)}`;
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

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: [[ opens the picker in a paragraph, heading, list and to-do but not in a code block; Esc and deleting back leave "[[text" as plain text', async () => {
	const p = await makePage(PREFIX + 'C1', [
		para('para'),
		{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'head' }] },
		{ type: 'bulletList', content: [{ type: 'listItem', content: [para('item')] }] },
		{
			type: 'taskList',
			content: [{ type: 'taskItem', attrs: { checked: false }, content: [para('todo')] }],
		},
		{ type: 'codeBlock', content: [{ type: 'text', text: 'code' }] },
	]);
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();

	const openIn = async (l: Locator) => {
		await clickText(l);
		await page.keyboard.press('End');
		await page.keyboard.type(' [[', { delay: 20 });
		await expect(picker()).toBeVisible();
	};

	// paragraph
	await openIn(editor().locator('p').first());
	await closePicker();
	await expect(editor().locator('p').first()).toHaveText('para [[');

	// heading
	await openIn(editor().locator('h1'));
	await closePicker();
	await expect(editor().locator('h1')).toHaveText('head [[');

	// bullet list
	await openIn(editor().locator('li p').first());
	await closePicker();
	await expect(editor().locator('li p').first()).toHaveText('item [[');

	// to-do list
	await openIn(editor().locator('li[data-checked] p').first());
	await closePicker();
	await expect(editor().locator('li[data-checked] p').first()).toHaveText('todo [[');

	// code block: the same allow guard as the "/" menu, so nothing opens
	await clickText(editor().locator('pre'));
	await page.keyboard.press('End');
	await page.keyboard.type(' [[', { delay: 20 });
	await page.waitForTimeout(400);
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
	await expect(editor().locator('pre')).toContainText('code [[');

	// the brackets survive the save as plain text in their own block types
	const content = await waitSaved(p.id, (d) => {
		const s = JSON.stringify(d);
		return ['para [[', 'head [[', 'item [[', 'todo [[', 'code [['].every((t) => s.includes(t));
	});
	const byType = (t: string) => content.find((n) => n.type === t);
	expect(byType('paragraph')!.content![0]!.text).toBe('para [[');
	expect(byType('heading')!.attrs).toMatchObject({ level: 1 });
	expect(byType('heading')!.content![0]!.text).toBe('head [[');
	expect(byType('bulletList')!.content![0]!.content![0]!.content![0]!.text).toBe('item [[');
	expect(byType('taskList')!.content![0]!.content![0]!.content![0]!.text).toBe('todo [[');
	expect(byType('codeBlock')!.content![0]!.text).toBe('code [[');

	// deleting back below "[[" closes it and leaves the first bracket as plain text
	const p2 = await makePage(PREFIX + 'C1 delete');
	await page.goto(`/pages/${p2.id}`);
	await expect(editor()).toBeVisible();
	await editor().click();
	await page.keyboard.type(' [[ab', { delay: 20 });
	await expect(picker()).toBeVisible();
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace'); // "[[ab" -> "["
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
	await expect(editor().locator('p').first()).toHaveText(' [');
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: empty query = header Recent, icon + title + faint parent, last opened first, the page being edited absent', async () => {
	const parent = await makePage(PREFIX + 'C2 parent');
	const child = await makePage(PREFIX + 'C2 child', undefined, parent.id);
	expect((await api(page, 'PATCH', `/api/pages/${child.id}`, { revision: 1, icon: BOOKS })).status).toBe(200);
	const current = await makePage(PREFIX + 'C2 current');

	// open parent, then child, then the page we edit: Recent order = child, parent (the editor page is left out)
	await page.goto(`/pages/${parent.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C2 parent');
	await page.goto(`/pages/${child.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C2 child');
	await page.goto(`/pages/${current.id}`);
	await expect(editor()).toBeVisible();
	await openPicker();

	await expect(header()).toHaveText('Recent');
	await expect(options().first()).toBeVisible();
	expect(await options().count()).toBeLessThanOrEqual(10);

	// the child is first: icon, title, and the parent title in --faint
	await expect(options().nth(0)).toContainText(PREFIX + 'C2 child');
	await expect(options().nth(0).locator('.ic')).toHaveText(BOOKS);
	await expect(options().nth(0).locator('.tt')).toHaveText(PREFIX + 'C2 child');
	await expect(options().nth(0).locator('small')).toHaveText(PREFIX + 'C2 parent');
	// the parent title uses --faint (row 0 is the highlighted one, so move the highlight first)
	await page.keyboard.press('ArrowDown');
	const faint = await options()
		.nth(0)
		.locator('small')
		.evaluate((n) => {
			const probe = document.createElement('span');
			probe.style.color = 'var(--faint)';
			document.body.append(probe);
			const want = getComputedStyle(probe).color;
			probe.remove();
			return { got: getComputedStyle(n).color, want };
		});
	expect(faint.got).toBe(faint.want);

	// the parent is second: no parent line at top level
	await expect(options().nth(1).locator('.tt')).toHaveText(PREFIX + 'C2 parent');
	await expect(options().nth(1).locator('small')).toHaveCount(0);

	// never the page being edited, and no create row while the query is empty
	await expect(options().filter({ hasText: PREFIX + 'C2 current' })).toHaveCount(0);
	await expect(createRow()).toHaveCount(0);
	await closePicker();
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: typing = header Pages, the matched part bolded, archived marker, the page being edited absent', async () => {
	const current = await makePage(PREFIX + 'Alpha current');
	await makePage(PREFIX + 'Alpha older');
	const archived = await makePage(PREFIX + 'Beta archived');
	expect((await api(page, 'POST', `/api/pages/${archived.id}/archive`)).status).toBeLessThan(400);

	await page.goto(`/pages/${current.id}`);
	await expect(editor()).toBeVisible();
	await editor().click();
	await page.keyboard.type(' [[Alpha', { delay: 25 });
	await expect(picker()).toBeVisible();
	await expect(header()).toHaveText('Pages');
	await expect(options().filter({ hasText: PREFIX + 'Alpha older' })).toHaveCount(1);

	const hit = options()
		.filter({ hasText: PREFIX + 'Alpha older' })
		.first();
	await expect(hit.locator('b')).toHaveText('Alpha');
	const weight = await hit.locator('b').evaluate((n) => Number.parseInt(getComputedStyle(n).fontWeight, 10));
	expect(weight).toBeGreaterThanOrEqual(600);
	// the match is the typed part only
	await expect(hit.locator('.tt')).toHaveText(PREFIX + 'Alpha older');
	// the page being edited is not offered to itself
	await expect(options().filter({ hasText: PREFIX + 'Alpha current' })).toHaveCount(0);
	await expect(options().first()).toBeVisible();
	expect(await options().count()).toBeLessThanOrEqual(10);

	// an archived match keeps its marker
	await closePicker();
	await page.keyboard.press('Enter');
	await page.keyboard.type(' [[Beta', { delay: 25 });
	await expect(picker()).toBeVisible();
	await expect(header()).toHaveText('Pages');
	const arch = options()
		.filter({ hasText: PREFIX + 'Beta archived' })
		.first();
	await expect(arch).toContainText('archived');
	await expect(arch.locator('small.arch')).toHaveText('archived');
	await closePicker();
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: no match = one line "No page called that" plus the create row', async () => {
	const p = await makePage(PREFIX + 'C4');
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();
	await editor().click();
	await page.keyboard.type(' [[zzzz no such page', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(header()).toHaveText('Pages');
	await expect(none()).toHaveText('No page called that');
	await expect(none()).toHaveCount(1);
	await expect(options().filter({ hasText: PREFIX })).toHaveCount(0);
	await expect(createRow()).toHaveCount(1);
	await expect(createRow().locator('.tt')).toHaveText('Create new page "zzzz no such page"');
	await expect(options().last()).toHaveText('Create new page "zzzz no such page"');
	await closePicker();
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: the create row (hidden while the query is empty) makes a trimmed child page and links it', async () => {
	const p = await makePage(PREFIX + 'C5 source');
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();
	await editor().click();
	// leading and trailing spaces are trimmed off the new title
	await page.keyboard.type(' [[  Blind19 Spaced child  ', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(createRow().locator('.tt')).toHaveText('Create new page "Blind19 Spaced child"');

	await createRow().click();
	await expect(toast()).toContainText('Created "Blind19 Spaced child"');
	await expect(chip().first()).toBeVisible();
	await expect(chip().first()).toHaveText('\u2197 Blind19 Spaced child'); // no icon: the ↗ glyph

	// the new page is a child of the page being edited
	const found = (await api(page, 'GET', `/api/pages/find?q=${encodeURIComponent('Blind19 Spaced child')}`))
		.json as { hits: { id: string; title: string }[] };
	const createdId = found.hits.find((h) => h.title === 'Blind19 Spaced child')?.id;
	expect(createdId, JSON.stringify(found)).toBeTruthy();
	made.push(createdId!);
	expect((await getPage(page, createdId!)).parentId).toBe(p.id);

	// the inserted node is a pageLink, and the next save writes the projection row
	await waitSaved(p.id, (d) => JSON.stringify(d).includes('pageLink'));
	const doc = (await getPage(page, p.id)).doc.content;
	expect(JSON.stringify(doc)).toContain(`"pageId":"${createdId}"`);
	const links = dbRows<{ target_page_id: string; source_block_id: string }>(
		'SELECT target_page_id, source_block_id FROM page_links WHERE source_page_id = ?',
		p.id,
	);
	expect(links.map((l) => l.target_page_id)).toContain(createdId);
	const blockIds = dbRows<{ id: string }>('SELECT id FROM page_blocks WHERE page_id = ?', p.id).map(
		(b) => b.id,
	);
	expect(blockIds).toContain(links.find((l) => l.target_page_id === createdId)!.source_block_id);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: arrows move the highlight, Enter picks it, Esc closes; the footer hint names them', async () => {
	const first = await makePage(PREFIX + 'C6 first');
	const second = await makePage(PREFIX + 'C6 second');
	const current = await makePage(PREFIX + 'C6 current');
	// open first, then second: Recent = [second, first], the edited page left out
	await page.goto(`/pages/${first.id}`);
	await page.goto(`/pages/${second.id}`);
	await page.goto(`/pages/${current.id}`);
	await expect(editor()).toBeVisible();
	await openPicker();

	await expect(page.locator('[data-page-mention] .keys')).toHaveText(HINT);
	await expect(page.locator('[data-page-mention] .keys')).toBeVisible();
	// arrow keys move aria-selected
	await expect(options().nth(0)).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('ArrowDown');
	await expect(options().nth(1)).toHaveAttribute('aria-selected', 'true');
	await expect(options().nth(0)).toHaveAttribute('aria-selected', 'false');
	await page.keyboard.press('ArrowUp');
	await expect(options().nth(0)).toHaveAttribute('aria-selected', 'true');

	// Esc closes without inserting
	await closePicker();
	await expect(chip()).toHaveCount(0);

	// Enter links the highlighted row (the first = "second", opened most recently)
	await openPicker();
	await page.keyboard.press('Enter');
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
	await expect(chip().first()).toHaveText('\u2197 ' + PREFIX + 'C6 second');
	await expect(chip().first()).toHaveAttribute('href', `/pages/${second.id}`);
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: the chip shows the target icon + title and opens it; a stored old link renders alike; a trashed target is Unavailable page', async () => {
	const target = await makePage(PREFIX + 'C7 target');
	expect((await api(page, 'PATCH', `/api/pages/${target.id}`, { revision: 1, icon: BOOKS })).status).toBe(
		200,
	);
	const current = await makePage(PREFIX + 'C7 current');
	await page.goto(`/pages/${current.id}`);
	await expect(editor()).toBeVisible();
	await openPicker();
	await page.keyboard.press('Enter'); // the most recently created live page is the target
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
	await expect(chip().first()).toHaveText(BOOKS + ' ' + PREFIX + 'C7 target');
	await expect(chip().first()).toHaveAttribute('href', `/pages/${target.id}`);
	await waitSaved(current.id, (d) => JSON.stringify(d).includes(target.id));

	// the chip opens the page
	await chip().first().click();
	await expect(page).toHaveURL(new RegExp(`/pages/${target.id}$`));

	// an old link (only the id is stored) resolves the icon too
	const old = await makePage(PREFIX + 'C7 old link', [
		{ type: 'paragraph', content: [{ type: 'pageLink', attrs: { pageId: target.id } }] },
	]);
	await page.goto(`/pages/${old.id}`);
	await expect(chip().first()).toBeVisible();
	await expect(chip().first()).toHaveText(BOOKS + ' ' + PREFIX + 'C7 target');
	expect((await getPage(page, old.id)).links[target.id]).toEqual({
		title: PREFIX + 'C7 target',
		icon: BOOKS,
		archived: false,
	});

	// a target trashed after insertion renders Unavailable page
	expect((await api(page, 'DELETE', `/api/pages/${target.id}`)).status).toBe(200);
	made.splice(made.indexOf(target.id), 1);
	await page.reload();
	await expect(chip().first()).toBeVisible();
	await expect(chip().first()).toHaveText('Unavailable page');
	await expect(chip().first()).not.toHaveAttribute('href');
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: slash "Link to page" inserts [[ and opens the same Recent picker; the old separate dialog is gone', async () => {
	const recentPage = await makePage(PREFIX + 'C8 recent');
	const p = await makePage(PREFIX + 'C8');
	await page.goto(`/pages/${recentPage.id}`);
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();
	await editor().click();
	await page.keyboard.type('/link', { delay: 40 });
	const slash = page.getByRole('listbox', { name: 'Insert block' });
	await expect(slash).toBeVisible();
	await expect(slash.getByText('Link to page')).toBeVisible();
	await page.keyboard.press('Enter');

	// the same picker on its empty (Recent) query, inserted at the caret
	await expect(picker()).toBeVisible();
	await expect(picker()).toHaveAttribute('aria-label', 'Link to page');
	await expect(header()).toHaveText('Recent');
	await expect(editor().locator('p').first()).toHaveText('[[');
	// the old click-path dialog is not there: no dialog at all, one picker only
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page.locator('[data-page-mention] [role="listbox"]')).toHaveCount(1);
	await expect(page.locator('[data-page-mention]')).toHaveCount(1);
	await closePicker();
	await expect(editor().locator('p').first()).toHaveText('[[');
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: the picker is caller-scoped; on a page shared with me it lists my pages and hides the create row', async () => {
	await ensurePartner();
	// the page is the partner's and shared TO me: "a page shared with me"
	const shared = await makePage(PREFIX + 'C9 shared', undefined, null, partner, partnerMade);
	const shareReply = await api(partner, 'POST', `/api/shares/page/${shared.id}`, {
		username: 'jeremy',
		permission: 'edit',
	});
	expect(shareReply.status, JSON.stringify(shareReply.json)).toBe(200);
	const theirs = await makePage(PREFIX + 'C9 partner secret', undefined, null, partner, partnerMade);
	const mine = await makePage(PREFIX + 'C9 mine');

	// the other user's page id never reaches my picker, and neither does the shared page (not mine)
	await page.goto(`/pages/${shared.id}`);
	await expect(page.getByText('Shared with you \u00b7 you can edit')).toBeVisible();
	await expect(editor()).toBeVisible();
	await openPicker();
	await expect(options().filter({ hasText: PREFIX + 'C9 partner secret' })).toHaveCount(0);
	await expect(options().filter({ hasText: PREFIX + 'C9 shared' })).toHaveCount(0);
	await expect(options().filter({ hasText: PREFIX + 'C9 mine' })).toHaveCount(1);
	await closePicker();

	// their title is not searchable here either, and a shared page has no create row
	await page.keyboard.press('Enter');
	await page.keyboard.type(' [[Blind19 C9 partner', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(none()).toHaveText('No page called that');
	await expect(createRow()).toHaveCount(0);
	// my own page is still offered
	await closePicker();
	await page.keyboard.press('Enter');
	await page.keyboard.type(' [[Blind19 C9 mine', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(options().filter({ hasText: PREFIX + 'C9 mine' })).toHaveCount(1);
	await expect(createRow()).toHaveCount(0);
	await closePicker();
	// and directly: the find route never returns their id for me (the card's "no owner parameter")
	const hits = (await api(page, 'GET', `/api/pages/find?q=${encodeURIComponent('Blind19 C9 partner')}`))
		.json as { hits: { id: string }[] };
	expect(hits.hits.map((h) => h.id)).not.toContain(theirs.id);
	expect(mine.id).not.toBe(theirs.id);
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 desktop: the page’s own undo removes the link before/after the save with no journal row; toast Undo trashes the created page and the node; view pages have neither', async () => {
	// a link that is saved, then undone by the page's own history
	const target = await makePage(PREFIX + 'C11 target');
	const p = await makePage(PREFIX + 'C11');
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();
	const journal = journalCount();
	await openPicker();
	await page.keyboard.press('Enter'); // row 0 = the target (the newest live page that is not this one)
	await expect(chip().first()).toBeVisible();
	await waitSaved(p.id, (d) => JSON.stringify(d).includes(target.id));
	expect(journalCount()).toBe(journal); // inserting a link is an editor transaction, not a journal entry

	await page.keyboard.press('Control+z');
	await expect(chip()).toHaveCount(0);
	await waitSaved(p.id, (d) => !JSON.stringify(d).includes(target.id));

	// the create row's toast Undo trashes the new page and removes the node
	await openPicker();
	await page.keyboard.type('Blind19 C11 child', { delay: 20 });
	await expect(createRow()).toBeVisible();
	await createRow().click();
	await expect(toast()).toContainText('Created "Blind19 C11 child"');
	await expect(chip().first()).toBeVisible();
	const found = (await api(page, 'GET', `/api/pages/find?q=${encodeURIComponent('Blind19 C11 child')}`))
		.json as { hits: { id: string }[] };
	const childId = found.hits[0]!.id;
	await waitSaved(p.id, (d) => JSON.stringify(d).includes(childId));

	await toast().getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await api(page, 'GET', `/api/pages/${childId}`)).status).toBe(404); // trashed, recoverable from Trash
	await expect(chip()).toHaveCount(0);
	await waitSaved(p.id, (d) => !JSON.stringify(d).includes(childId));

	// a page I may only view (the partner's, shared to me): no editor entry, so neither undo path exists
	await ensurePartner();
	const view = await makePage(PREFIX + 'C11 view', undefined, null, partner, partnerMade);
	const viewShare = await api(partner, 'POST', `/api/shares/page/${view.id}`, {
		username: 'jeremy',
		permission: 'view',
	});
	expect(viewShare.status, JSON.stringify(viewShare.json)).toBe(200);
	await page.goto(`/pages/${view.id}`);
	await expect(page.getByText('Shared with you \u00b7 view only')).toBeVisible();
	const readOnly = page.getByLabel('Page content');
	await expect(readOnly).toHaveAttribute('contenteditable', 'false');
	await readOnly.click();
	await page.keyboard.type(' [[Blind19 C11 mine', { delay: 20 });
	await expect(page.locator('[data-page-mention]')).toHaveCount(0);
	await page.keyboard.press('Control+z');
	await expect(readOnly).toHaveText('');
});

// ---- C12 ---------------------------------------------------------------------------------------------------
test('C12 desktop: loading shows the header only, empty the D-V4-31 line, error the toast with the rows kept, offline one line and no request', async () => {
	const p = await makePage(PREFIX + 'C12');
	const other = await makePage(PREFIX + 'C12 other');
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();

	// loading: header is there, no rows, no blocking spinner
	await page.route('**/api/pages/recent*', async (route) => {
		await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	});
	await editor().click();
	await page.keyboard.type(' [[', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(header()).toHaveText('Recent');
	await expect(options()).toHaveCount(0);
	await expect(page.locator('[role="progressbar"], .spinner, [aria-busy="true"]')).toHaveCount(0);
	await expect(options().first()).toBeVisible(); // the response lands, the rows appear
	await expect(options().filter({ hasText: other.title })).toHaveCount(1);
	await closePicker();
	await page.unroute('**/api/pages/recent*');

	// empty
	await page.route('**/api/pages/recent*', (route) =>
		route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pages: [] }) }),
	);
	await page.keyboard.press('Enter');
	await page.keyboard.type(' [[', { delay: 20 });
	await expect(picker()).toBeVisible();
	await expect(header()).toHaveText('Recent');
	await expect(options()).toHaveCount(0);
	await expect(none()).toHaveText('No pages yet. Type a title to create one.');
	await closePicker();
	await page.unroute('**/api/pages/recent*');

	// error: the existing error toast, the rows stay, no inline alert/Retry
	const kept = await (async () => {
		await page.keyboard.press('Enter');
		await page.keyboard.type(' [[', { delay: 20 });
		await expect(picker()).toBeVisible();
		await expect(options().first()).toBeVisible();
		return options().count();
	})();
	await page.route('**/api/pages/find*', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Search is down' } }),
		}),
	);
	await page.keyboard.type('x', { delay: 20 });
	await expect(toast()).toHaveText(/Search is down/);
	await expect(toast()).toHaveClass(/error/);
	expect(await options().count()).toBe(kept); // the last good rows are still on screen
	await expect(picker().locator('[role="alert"], button')).toHaveCount(0); // no inline alert, no Retry
	await closePicker();
	await page.unroute('**/api/pages/find*');
	if (
		await toast()
			.isVisible()
			.catch(() => false)
	)
		await toast().getByRole('button', { name: 'Close' }).click();

	// offline: one line, and the search never leaves the device
	const fired: string[] = [];
	const watch = (r: { url: () => string }) => {
		if (/\/api\/pages\/(find|recent)/.test(r.url())) fired.push(r.url());
	};
	page.on('request', watch);
	await page.context().setOffline(true);
	await openPicker();
	await expect(none()).toHaveText("You're offline");
	await expect(options()).toHaveCount(0);
	await expect(header()).toHaveCount(0);
	await page.waitForTimeout(400);
	expect(fired).toEqual([]);
	await closePicker();
	await page.context().setOffline(false);
	page.off('request', watch);
});
