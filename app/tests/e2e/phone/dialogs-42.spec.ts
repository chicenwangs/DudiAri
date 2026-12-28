// Dialogs, sheets and menus behave the same: phone sheets (focus, one stack, where a layer goes next).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { listCaretTests } from '../dialogs-42-shared';
import * as k from '../keep-editor-helpers';
import { signIn } from './helpers';

let page: Page;
test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

const api = (method: string, url: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return r.json().catch(() => ({}));
		},
		[method, url, body] as const,
	);
let n = 0;
const uniq = (s: string) => `${s} ${Date.now().toString(36)}${n++}`;
const today = () => page.evaluate(() => new Date().toLocaleDateString('en-CA'));
const focusIn = (layer: Locator) => layer.evaluate((d) => d.contains(document.activeElement));
const expectFocusIn = (layer: Locator) => expect.poll(() => focusIn(layer)).toBe(true);
const sheet = (name: string) => page.getByRole('dialog', { name, exact: true });
async function todayItem() {
	const title = uniq('D42 item');
	await api('POST', '/api/items', { title, date: await today(), time: '23:00' });
	await page.goto('/today');
	await page.waitForLoadState('networkidle');
	return title;
}

test('#279 the Today ⋯ sheet keeps Tab inside, Escape closes it and focus returns', async () => {
	const title = await todayItem();
	const more = page.getByRole('button', { name: `Actions for ${title}` });
	await more.focus();
	await page.keyboard.press('Enter');
	const dlg = sheet(`Actions for ${title}`);
	await expectFocusIn(dlg);
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('Tab');
		expect(await focusIn(dlg), `Tab ${i + 1}`).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await expect(more).toBeFocused();
});

test('#279 opening a note moves focus into it without raising the keyboard', async () => {
	const title = uniq('D42 phone note');
	await api('POST', '/api/keep/notes', { title, body: 'x' });
	await page.goto('/notes');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: `Open note ${title}` }).tap();
	const note = sheet(title);
	await expectFocusIn(note);
	expect(await page.evaluate(() => document.activeElement?.matches('input, textarea, [contenteditable="true"]'))).toBe(false); // prettier-ignore
});

test('#582 Escape on the page ⋯ sheet returns focus to the ⋯ button', async () => {
	const id = (await api('POST', '/api/pages', { parentId: null, title: uniq('D42 menu') })).page.id;
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
	const more = page.getByRole('button', { name: 'Page menu' });
	await more.focus();
	await page.keyboard.press('Enter');
	await expectFocusIn(sheet('Page actions'));
	await page.keyboard.press('Escape');
	await expect(sheet('Page actions')).toHaveCount(0);
	await expect(more).toBeFocused();
});

async function itemSheet() {
	const title = await todayItem();
	await page.locator('.ent', { hasText: title }).getByText(title).tap();
	const dlg = sheet('Item');
	await expect(dlg).toBeVisible();
	await dlg.locator('summary', { hasText: 'More' }).tap(); // 4.2 sheet: Postpone lives there
	await dlg.getByRole('button', { name: /Postpone/ }).first().tap(); // prettier-ignore
	const card = page.getByRole('group', { name: 'Postpone' });
	await expect(card).toBeVisible();
	return { dlg, card };
}

test('#680 X closes the whole item sheet in one tap', async () => {
	const { dlg } = await itemSheet();
	await dlg.locator('button.x').tap();
	await expect(dlg).toHaveCount(0);
	await expect(page).toHaveURL(/\/today$/);
});

test('#680 the scrim closes the whole item sheet in one tap', async () => {
	const { dlg } = await itemSheet();
	await page.touchscreen.tap(20, 8);
	await expect(dlg).toHaveCount(0);
	await expect(page).toHaveURL(/\/today$/);
});

test('#680 one Back still closes one layer', async () => {
	const { dlg, card } = await itemSheet();
	await page.goBack();
	await expect(card).toHaveCount(0);
	await expect(dlg).toBeVisible();
	await page.goBack();
	await expect(dlg).toHaveCount(0);
});

test('#746 a sheet opened from a sheet still publishes its height', async () => {
	const id = (await api('POST', '/api/pages', { parentId: null, title: uniq('D42 callout') })).page.id;
	const rev = (await api('GET', `/api/pages/${id}`)).page.revision;
	const doc = { type: 'doc', content: [{ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'callout text' }] }] }] }; // prettier-ignore
	await api('PATCH', `/api/pages/${id}`, { doc, revision: rev });
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
	await page.getByText('callout text').tap();
	await page.getByRole('button', { name: 'Block actions' }).tap();
	await page.getByRole('button', { name: /^Colour/ }).tap();
	await expect(page.locator('.panel')).toHaveCount(1);
	await page.waitForTimeout(400);
	const h = await page.evaluate(() => ({
		set: document.documentElement.hasAttribute('data-sheet'),
		h: document.documentElement.style.getPropertyValue('--sheet-h'),
	}));
	expect(h.set).toBe(true);
	expect(h.h).toMatch(/px$/);
	await page.goBack();
	await expect(page.locator('.panel')).toHaveCount(0);
	expect(await page.evaluate(() => [document.documentElement.hasAttribute('data-sheet'), document.body.style.overflow])).toEqual([false, '']); // prettier-ignore
});

async function addPageTab() {
	await page.goto('/today');
	await page.waitForLoadState('networkidle');
	await page.locator('.mbar .add').tap();
	const add = sheet('Add');
	await add.getByRole('tab', { name: 'Page' }).tap();
	return add;
}

test('#770 Add › Blank page opens the new page', async () => {
	const add = await addPageTab();
	await add.getByRole('button', { name: 'Blank page' }).tap();
	await expect(page).toHaveURL(/\/pages\/[^/]+$/);
	await expect(add).toHaveCount(0);
});

test('#770 Add › template opens the new page', async () => {
	const title = uniq('D42 tpl');
	const id = (await api('POST', '/api/pages', { parentId: null, title })).page.id;
	await api('POST', `/api/pages/${id}/template`, { on: true });
	const add = await addPageTab();
	await add.getByRole('button', { name: new RegExp(title) }).tap();
	await expect(page).toHaveURL(/\/pages\/[^/]+$/);
	await expect(add).toHaveCount(0);
});

test('#791 import under another page opens that page', async () => {
	const from = (await api('POST', '/api/pages', { parentId: null, title: uniq('D42 from') })).page.id;
	const under = (await api('POST', '/api/pages', { parentId: null, title: uniq('D42 under') })).page.id;
	await page.goto(`/pages/${from}`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Page menu' }).tap();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).tap();
	const dlg = sheet('Import Markdown');
	await dlg.getByRole('textbox', { name: 'Markdown text' }).fill('root body\n\n# child\nbody\n');
	await dlg.getByRole('button', { name: 'Preview pasted text' }).tap();
	await dlg.getByRole('combobox').selectOption(under);
	await dlg.getByRole('button', { name: 'Import 2 pages' }).tap();
	await expect(page).toHaveURL(new RegExp(`/pages/${under}$`));
});

listCaretTests(() => page);

test('#668 Done on the Share dialog of a note returns to the note menu button', async () => {
	await k.checklist(page, ['one']);
	const more = k.editor(page).getByRole('button', { name: 'Note menu' });
	await more.tap();
	await page.getByRole('button', { name: 'Share…' }).tap();
	const dlg = page.getByRole('dialog', { name: /^Share / });
	await expect(dlg).toBeVisible();
	await dlg.getByRole('button', { name: 'Done' }).tap();
	await expect(dlg).toHaveCount(0);
	await page.waitForTimeout(300);
	await expect(more).toBeFocused();
});
