// Card 22 (D-V4-34, DESIGN §0, §2.6, board M-P5): page templates on the phone — the page actions row, the pill,
// Back closing the sheet first, and the Add sheet's Page tab (Blank page + my templates) at 48 dp.
import { expect, test, type Page } from '@playwright/test';
import { bottomBar, expectTargets48, noDesktopHints, signIn } from './helpers';

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);
async function mkPage(page: Page, title: string, text?: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	const id = (r.j as { page: { id: string } }).page.id;
	if (text)
		await api(page, 'PATCH', `/api/pages/${id}`, {
			revision: 1,
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
		});
	return id;
}
const menu = (page: Page) => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Page actions' });
const flipRow = (page: Page) =>
	page.getByRole('menuitem', { name: /^(Save as template|Turn back into a page)$/ });
const pill = (page: Page) =>
	page.getByText("This is a template. Changing it won't change pages already made from it.");
const plus = (page: Page) => bottomBar(page).locator('button.add');

test.describe.configure({ mode: 'serial' });
let page: Page;
let tplTitle = '';
let tplId = '';

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	tplTitle = `Phone tpl ${info.project.name} ${stamp()}`;
	tplId = await mkPage(page, tplTitle, 'Phone template words');
	expect((await api(page, 'POST', `/api/pages/${tplId}/template`, { on: true })).s).toBe(200);
});

test.afterAll(() => page.context().close());

test('C10 Make template is a 48 dp page-actions row; the pill shows; Undo flips it back', async () => {
	const title = `Phone flip ${stamp()}`;
	const id = await mkPage(page, title);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	await expect(sheet(page)).toBeVisible();
	await expect(page.locator('.menu')).toHaveCount(0); // the shared BottomSheet, not the desktop popover
	await expect(flipRow(page)).toBeVisible();
	await expect(flipRow(page)).toBeEnabled();
	const box = (await flipRow(page).boundingBox())!;
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);
	await noDesktopHints(page);
	await flipRow(page).click();
	const toast = page.getByRole('status').filter({ hasText: 'Saved as template' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await expect(pill(page)).toBeVisible();
	await noDesktopHints(page);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(pill(page)).toHaveCount(0);
});

test('C10 Back closes the page actions sheet before the page', async () => {
	const title = `Phone back ${stamp()}`;
	const id = await mkPage(page, title);
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	await expect(sheet(page)).toBeVisible();
	await page.goBack();
	await expect(sheet(page)).toBeHidden();
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
});

test('C10 the Add sheet Page tab lists Blank page and my templates, 48 dp; Put under places the copy', async () => {
	const parentTitle = `Phone tpl parent ${stamp()}`;
	const parent = await mkPage(page, parentTitle);
	const secondTitle = `Phone tpl second ${stamp()}`;
	const second = await mkPage(page, secondTitle);
	expect((await api(page, 'POST', `/api/pages/${second}/template`, { on: true })).s).toBe(200);
	await page.goto('/today');
	await plus(page).click();
	const add = page.getByRole('dialog', { name: 'Add' });
	await expect(add).toBeVisible();
	// landscape: switch the tab without waiting for the intro to settle. A scaled (grow) intro would
	// report the rows at ~38 px here — CI caught exactly that, so the short screen must rise instead.
	if ((page.viewportSize()?.height ?? 0) <= 500)
		await add.getByRole('tab', { name: 'Page' }).dispatchEvent('click');
	else await add.getByRole('tab', { name: 'Page' }).click();
	const blank = add.getByRole('button', { name: 'Blank page' });
	const tpl = add.getByRole('button', { name: tplTitle });
	const tpl2 = add.getByRole('button', { name: secondTitle });
	await expect(blank).toBeVisible();
	await expect(tpl).toBeVisible();
	await expect(tpl2).toBeVisible();
	// every row (Blank + 2 templates) and the Put under select keep 48 dp, in landscape too
	for (const row of [blank, tpl, tpl2]) {
		const b = (await row.boundingBox())!;
		expect(Math.round(b.height)).toBeGreaterThanOrEqual(48);
	}
	const put = add.getByLabel('Put under');
	await expect(put).toBeVisible();
	expect(Math.round((await put.boundingBox())!.height)).toBeGreaterThanOrEqual(48);
	await put.selectOption(parent);
	await expectTargets48(page);
	await noDesktopHints(page);
	await tpl.click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const copyId = new URL(page.url()).pathname.split('/').pop() as string;
	const copy = (await api(page, 'GET', `/api/pages/${copyId}`)).j as { page: { parentId: string | null } };
	expect(copy.page.parentId).toBe(parent);
	await expect(page.getByLabel('Page title')).toHaveValue(`Untitled ${tplTitle}`);
	await expect(page.getByLabel('Page content')).toContainText('Phone template words');
	await expect(pill(page)).toHaveCount(0);
	await noDesktopHints(page);
});

test('C10 Back closes the Add sheet before the page', async () => {
	await page.goto('/today');
	await plus(page).click();
	const add = page.getByRole('dialog', { name: 'Add' });
	await add.getByRole('tab', { name: 'Page' }).click();
	await expect(add.getByRole('button', { name: 'Blank page' })).toBeVisible();
	await page.goBack();
	await expect(add).toBeHidden();
	expect(new URL(page.url()).pathname).toBe('/today');
});
