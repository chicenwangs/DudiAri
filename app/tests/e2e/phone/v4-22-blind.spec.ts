// Blind tests for card 22 (page templates) on the phone projects, from C10 (and C11's view-only state):
// Make/Stop is a ≥ 48 dp row in the page actions sheet and the template pill renders on the page; the Add
// sheet's Page tab lists Blank page + my templates at ≥ 48 dp; Back closes the sheet before the page; no
// desktop wording; on a view-only share neither Make template nor the template row is offered while the
// shared template still shows its pill. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { HINTS, bottomBar, expectTargets48, expectTappable, noDesktopHints, setHints } from './helpers';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // a desktop reset in the same run must not block this file
const PREFIX = 'Blind22 ';
const PILL = "This is a template. Changing it won't change pages already made from it.";
const EMPTY = 'No templates yet. Open a page, then choose ⋯ › Save as template.';

let page: Page;
let partner: Page;
let partnerUser = '';
const made = new Set<string>();
const partnerMade = new Set<string>();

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
	await setHints(p, HINTS);
}

interface Node {
	id: string;
	title: string;
	parentId: string | null;
}
async function makePage(title: string, opts: { p?: Page; keep?: Set<string> } = {}): Promise<Node> {
	const p = opts.p ?? page;
	const r = await api(p, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: Node }).page;
	(opts.keep ?? made).add(created.id);
	return created;
}
async function tree(p: Page = page): Promise<Node[]> {
	return ((await api(p, 'GET', '/api/pages')).json as { tree: Node[] }).tree;
}
async function makeTemplate(title: string): Promise<Node> {
	const p = await makePage(title);
	const r = await api(page, 'POST', `/api/pages/${p.id}/template`, { on: true });
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return p;
}
const pageMenuButton = (p: Page = page) => p.getByRole('button', { name: 'Page menu' });
const menuRow = (p: Page, name: string | RegExp) => p.getByRole('menuitem', { name });
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);

	// a second account for the view-only state. Invite only: the open route is capped per IP.
	partnerUser = `b22p${Date.now().toString(36).slice(-8)}`;
	partner = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		const codeEl = page.locator('[role="status"] code').first();
		await expect(codeEl).toBeVisible();
		const code = (await codeEl.innerText()).trim();
		expect(code).toMatch(/^INV-/);
		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind22 phone partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		const skip = partner.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
		await setHints(partner, HINTS);
	} finally {
		await inviteOnly().catch(() => {}); // leave the shared e2e DB invite-only
	}
});

test.afterAll(async () => {
	await page.context().close();
	await partner.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
	for (const id of [...partnerMade]) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
	partnerMade.clear();
});

// ---- C10 ---------------------------------------------------------------------------------------------------
test('C10 phone: Make template / Stop being a template is a ≥ 48 dp page actions row and the pill renders on the page', async () => {
	const p = await makePage(PREFIX + 'C10 row');
	await page.goto(`/pages/${p.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C10 row');

	await pageMenuButton().click();
	const row = menuRow(page, 'Save as template');
	await expect(row).toBeVisible();
	const box = (await row.boundingBox())!;
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(48);
	await expectTappable(row);
	await expectTargets48(page);
	await noDesktopHints(page);

	const done = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith(`/api/pages/${p.id}/template`),
	);
	await row.click();
	expect((await done).status()).toBe(200);
	await expect(page.getByText(PILL, { exact: true })).toBeVisible();
	await expect(page.locator('.toast')).toContainText('Saved as template');
	await expectTargets48(page);
	await noDesktopHints(page);

	await pageMenuButton().click();
	const stop = menuRow(page, 'Turn back into a page');
	await expect(stop).toBeVisible();
	expect(Math.round((await stop.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
	await stop.click();
	await expect(page.getByText(PILL, { exact: true })).toHaveCount(0);
});

test('C10 phone: the Add sheet Page tab lists Blank page and my templates at ≥ 48 dp; Back closes the sheet first', async () => {
	await makeTemplate(PREFIX + 'C10 sheet');

	await page.goto('/today');
	await bottomBar(page).getByRole('button', { name: 'Add' }).click();
	const add = dialog(page, 'Add');
	await expect(add).toBeVisible();
	await add.getByRole('tab', { name: 'Page' }).click();
	const blank = add.getByRole('button', { name: 'Blank page' });
	const row = add.getByRole('button', { name: new RegExp(esc(PREFIX + 'C10 sheet')) });
	await expect(blank).toBeVisible();
	await expect(row).toBeVisible();
	for (const el of [blank, row]) {
		expect(Math.round((await el.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
		await expectTappable(el);
	}
	await expectTargets48(page);
	await noDesktopHints(page);

	// tapping a template makes "Untitled <name>" and opens it
	const done = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/from-template'),
	);
	await row.click();
	expect((await done).status()).toBe(201);
	await expect(page).toHaveURL(/\/pages\/pg_[0-9a-z]+$/);
	const copyId = new URL(page.url()).pathname.split('/').pop()!;
	made.add(copyId);
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${PREFIX}C10 sheet`);
	await expect(page.getByLabel('Page content')).toBeVisible();
	await expect(page.locator('.toast')).toContainText('Created from template');

	// Back closes the Add sheet before the page
	await page.goto('/today');
	await bottomBar(page).getByRole('button', { name: 'Add' }).click();
	await expect(add).toBeVisible();
	await page.goBack();
	await expect(add).toBeHidden();
	await expect(page).toHaveURL(/\/today/);

	// Back closes the page actions sheet before the page too
	const plain = await makePage(PREFIX + 'C10 back');
	await page.goto(`/pages/${plain.id}`);
	await pageMenuButton().click();
	await expect(menuRow(page, 'Save as template')).toBeVisible();
	await page.goBack();
	await expect(menuRow(page, 'Save as template')).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`/pages/${plain.id}$`));
});

test('C10 phone: on a view-only share no Make template row and no template entry are offered, but the pill still shows', async () => {
	const tpl = await makeTemplate(PREFIX + 'C10 shared');
	const share = await api(page, 'POST', `/api/shares/page/${tpl.id}`, {
		username: partnerUser,
		permission: 'view',
	});
	expect(share.status, JSON.stringify(share.json)).toBe(200);

	await partner.goto(`/pages/${tpl.id}`);
	await expect(partner.getByLabel('Page title')).toHaveValue(PREFIX + 'C10 shared');
	await expect(partner.getByText(PILL, { exact: true })).toBeVisible();
	await pageMenuButton(partner).click();
	await expect(menuRow(partner, 'Duplicate')).toBeVisible();
	await expect(menuRow(partner, /Save as template|Turn back into a page/)).toHaveCount(0);
	await noDesktopHints(partner);
	await expectTargets48(partner);
	await dialog(partner, 'Page actions').getByRole('button', { name: 'Close' }).click();
	await expect(menuRow(partner, 'Duplicate')).toBeHidden();

	// the owner's template is not in the viewer's Add sheet Page tab
	await partner.goto('/today');
	await bottomBar(partner).getByRole('button', { name: 'Add' }).click();
	const add = dialog(partner, 'Add');
	await expect(add).toBeVisible();
	await add.getByRole('tab', { name: 'Page' }).click();
	await expect(add.getByText(EMPTY, { exact: true })).toBeVisible();
	await expect(add.getByRole('button', { name: new RegExp(esc(PREFIX + 'C10 shared')) })).toHaveCount(0);
	await noDesktopHints(partner);
	await expectTargets48(partner);
	await partner.goBack();
	await expect(add).toBeHidden();

	// the viewer's tree never had it either
	expect((await tree(partner)).map((n) => n.id)).not.toContain(tpl.id);
});
