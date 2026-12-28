// Dialogs, sheets and menus behave the same: focus, one stack, menus, where a layer goes next (desktop).
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { listCaretTests } from '../dialogs-42-shared';
import * as k from '../keep-editor-helpers';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
let page: Page;
let browserRef: Browser;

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
		for (const pw of [PW, 'reset pass phrase 1']) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

test.beforeAll(async ({ browser }) => {
	browserRef = browser;
	page = await browser.newPage();
	await signIn(page);
});
test.afterAll(() => page.close());
test.beforeEach(async () => {
	await page.setViewportSize({ width: 1440, height: 900 });
});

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
async function newPage(title = uniq('D42 page')) {
	const id = (await api('POST', '/api/pages', { parentId: null, title })).page.id as string;
	return { id, title };
}
/** what has focus, and whether it is inside the given layer */
const focusIn = (layer: Locator) => layer.evaluate((d) => d.contains(document.activeElement));
const expectFocusIn = (layer: Locator) => expect.poll(() => focusIn(layer)).toBe(true);
const active = () =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement;
		return `${a.tagName} ${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 40)}`;
	});

async function notes() {
	for (let i = 0; i < 3; i++) await api('POST', '/api/keep/notes', { title: uniq('D42 note'), body: 'x' });
	await page.goto('/notes');
	await page.waitForLoadState('networkidle');
}

test('#668 deleting a note by keyboard keeps focus on the note list', async () => {
	await notes();
	const cards = page.locator('article.note');
	const before = await cards.count();
	await cards.first().getByRole('button', { name: 'Delete', exact: true }).focus();
	await page.keyboard.press('Enter');
	await expect(cards).toHaveCount(before - 1);
	await expect(cards.first().getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
});

test('#668 pinning a note by keyboard keeps focus on the note list', async () => {
	await notes();
	const pin = page.locator('article.note').nth(1).getByRole('button', { name: 'Pin', exact: true });
	await pin.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();
	await expect.poll(active).toMatch(/^BUTTON (Pin|Unpin)$/);
});

test('#825 Shown / Hidden keeps focus', async () => {
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="0"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const invite = (await page.locator('[role="status"] code').first().innerText()).trim();
	const ctx = await browserRef.newContext();
	const other = await ctx.newPage();
	await other.goto('/signup');
	await other.fill('#code', invite);
	await other.fill('#nu', 'd42mate');
	await other.fill('#dn', 'D42 Mate');
	await other.fill('#np', 'partner d42 phrase');
	await other.fill('#cp', 'partner d42 phrase');
	await other.getByRole('button', { name: 'Create account' }).click();
	await other.waitForURL((u) => u.pathname === '/');
	const skip = other.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await other.goto('/settings/sharing');
	await other.getByRole('button', { name: 'Make a code' }).click();
	const code = (await other.locator('.code code').innerText()).trim();
	await ctx.close();
	await page.goto('/settings/sharing');
	await page.getByLabel('Code from the other person').fill(code);
	await page.getByRole('button', { name: 'Add calendar' }).click();
	await expect(page.getByText(/You can now see/)).toBeVisible();
	await page.reload();
	await page.waitForLoadState('networkidle');
	const toggle = page.locator('.person form[action="?/overlap"] button').first();
	const was = (await toggle.getAttribute('aria-pressed'))!;
	await toggle.focus();
	await page.keyboard.press('Enter');
	await expect(toggle).not.toHaveAttribute('aria-pressed', was);
	await page.waitForTimeout(300);
	await expect(toggle).toBeFocused();
});

test('#830 Remove in the share dialog keeps focus inside', async () => {
	const pg = await newPage();
	await page.goto(`/pages/${pg.id}`);
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	const dlg = page.getByRole('dialog', { name: `Share ${pg.title}` });
	await dlg.getByLabel('Username').fill('d42mate'); // made by #825
	await page.keyboard.press('Enter');
	const remove = dlg.getByRole('button', { name: 'Remove' });
	await remove.focus();
	await page.keyboard.press('Enter');
	await expect(remove).toHaveCount(0);
	await expectFocusIn(dlg);
});

test('#715 closing the peek puts focus back on the month chip', async () => {
	const title = uniq('D42 chip');
	await api('POST', '/api/items', { title, date: '2027-01-15', time: '09:00' });
	await page.goto('/?m=2027-01&d=2027-01-15');
	const chip = page.locator('.fc .fc-event a.lt-title').filter({ hasText: title });
	await chip.focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog', { name: 'Item' });
	await expectFocusIn(dlg);
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await page.waitForTimeout(1200); // the close refreshes the calendar, which redraws the chips
	await expect(chip).toBeFocused();
});

test('#625 a link inside the item peek closes the sheet, then opens the page', async () => {
	const pg = await newPage();
	const title = uniq('D42 link');
	await api('POST', '/api/items', { title, date: '2027-01-16', time: '09:00', notes: `[go there](/pages/${pg.id})` }); // prettier-ignore
	await page.goto('/?m=2027-01&d=2027-01-16');
	await page.locator('.fc .fc-event a.lt-title').filter({ hasText: title }).click();
	const dlg = page.getByRole('dialog', { name: 'Item' });
	await dlg.getByRole('link', { name: 'go there' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${pg.id}$`));
	await expect(dlg).toHaveCount(0);
	await page.goBack();
	await expect(page).toHaveURL(/\?m=2027-01&d=2027-01-16$/);
});

const newPageButton = () => page.getByRole('button', { name: 'New page ▾' });

test('#826 Escape on the New page menu returns focus to its button', async () => {
	await page.goto('/pages');
	await page.waitForLoadState('networkidle');
	await newPageButton().focus();
	await page.keyboard.press('Enter');
	await expectFocusIn(page.getByRole('menu', { name: 'New page' }));
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu', { name: 'New page' })).toHaveCount(0);
	await expect(newPageButton()).toBeFocused();
});

test('#826 Escape on the Import dialog from the New page menu returns focus to its button', async () => {
	await page.goto('/pages');
	await page.waitForLoadState('networkidle');
	await newPageButton().focus();
	await page.keyboard.press('Enter');
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog', { name: 'Import Markdown' });
	await expectFocusIn(dlg);
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await expect(newPageButton()).toBeFocused();
});

async function sidebarImport() {
	await newPageButton().click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dlg = page.getByRole('dialog', { name: 'Import Markdown' });
	await dlg.getByRole('textbox', { name: 'Markdown text' }).fill('root body\n\n# child\nbody\n');
	await dlg.getByRole('button', { name: 'Preview pasted text' }).click();
	await expect(dlg.getByText('Will create 2 pages')).toBeVisible();
	return dlg;
}

test('#819 the Import dialog opened from the sidebar on an open page can be clicked', async () => {
	const pg = await newPage();
	await page.goto(`/pages/${pg.id}`);
	await page.waitForLoadState('networkidle');
	page.setDefaultTimeout(5000); // covered buttons would otherwise wait out the whole test
	try {
		const dlg = await sidebarImport();
		await dlg.getByRole('button', { name: 'Import 2 pages' }).click();
	} finally {
		page.setDefaultTimeout(0);
	}
	await expect(page.getByText('Imported 2 pages')).toBeVisible();
});

test('#791 import under another page opens that page', async () => {
	const from = await newPage();
	const under = await newPage();
	await page.goto(`/pages/${from.id}`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dlg = page.getByRole('dialog', { name: 'Import Markdown' });
	await dlg.getByRole('textbox', { name: 'Markdown text' }).fill('root body\n\n# child\nbody\n');
	await dlg.getByRole('button', { name: 'Preview pasted text' }).click();
	await dlg.getByRole('combobox').selectOption(under.id);
	await dlg.getByRole('button', { name: 'Import 2 pages' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${under.id}$`));
});

test('#822 Tab never leaves the Import dialog', async () => {
	const pg = await newPage();
	await page.goto(`/pages/${pg.id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dlg = page.getByRole('dialog', { name: 'Import Markdown' });
	await expectFocusIn(dlg);
	for (const key of ['Tab', 'Shift+Tab']) {
		for (let i = 0; i < 10; i++) {
			await page.keyboard.press(key);
			expect(await focusIn(dlg), `${key} ${i + 1}: ${await active()}`).toBe(true);
		}
	}
});

test('#827 Share opened while the page menu is open takes the focus', async () => {
	const pg = await newPage();
	await page.goto(`/pages/${pg.id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await expect(page.getByRole('menu')).toBeVisible();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	const dlg = page.getByRole('dialog', { name: `Share ${pg.title}` });
	await expect(page.getByRole('menu')).toHaveCount(0);
	await page.waitForTimeout(300);
	await expectFocusIn(dlg);
});

test('#829 Share opened by keyboard at 320 px takes the focus and gives it back', async () => {
	const pg = await newPage();
	await page.setViewportSize({ width: 320, height: 900 });
	await page.goto(`/pages/${pg.id}`);
	await page.waitForLoadState('networkidle');
	const more = page.getByRole('button', { name: 'Page menu' });
	await more.focus();
	await page.keyboard.press('Enter');
	await page.getByRole('menuitem', { name: /^Share/ }).focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog', { name: `Share ${pg.title}` });
	await expect(page.getByRole('dialog', { name: 'Page actions' })).toHaveCount(0);
	await page.waitForTimeout(300);
	await expectFocusIn(dlg);
	await page.keyboard.press('Escape');
	await expect(more).toBeFocused();
});

test('#582 Escape on the page menu returns focus to the menu button', async () => {
	const pg = await newPage();
	await page.goto(`/pages/${pg.id}`);
	await page.waitForLoadState('networkidle');
	const more = page.getByRole('button', { name: 'Page menu' });
	await more.focus();
	await page.keyboard.press('Enter');
	await expectFocusIn(page.getByRole('menu'));
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toHaveCount(0);
	await expect(more).toBeFocused();
});

async function board() {
	const id = (await api('POST', '/api/pages/starter', { kind: 'board' })).page.id as string;
	await page.goto(`/pages/${id}`);
	await page.locator('button.new').first().click();
	const more = page.locator('article.card button.more').first();
	await more.click();
	const menu = page.locator('.cmenu');
	await expect(menu).toBeVisible();
	return { id, menu, more };
}

test('#768 the board card menu closes on an outside click', async () => {
	const { menu } = await board();
	await page.locator('.cols').click({ position: { x: 3, y: 3 } });
	await expect(menu).toHaveCount(0);
});

test('#768 Back closes the board card menu and stays on the page', async () => {
	const { id, menu, more } = await board();
	await page.goBack();
	await expect(menu).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/pages/${id}$`));
	await expect(more).toBeFocused();
});

test('#279 the delete-type dialog takes the focus and keeps it', async () => {
	await page.goto('/settings/types');
	await page.waitForLoadState('networkidle');
	const del = page.getByRole('button', { name: 'Delete', exact: true }).first();
	await del.focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog');
	await expectFocusIn(dlg);
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('Tab');
		expect(await focusIn(dlg), await active()).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await expect(del).toBeFocused();
});

async function tour() {
	await api('PATCH', '/api/me/prefs', { tourState: 'new' });
	await page.goto('/');
	const card = page.getByRole('dialog', { name: 'Welcome to DudiAri' });
	await expect(card).toBeVisible();
	await page.waitForTimeout(300);
	return card;
}

test('#696 ? does nothing while the tour runs; Escape ends the tour', async () => {
	const card = await tour();
	await page.keyboard.press('?');
	await page.waitForTimeout(300);
	await expect(page.getByRole('dialog')).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(card).toHaveCount(0);
});

test('#721 Ctrl+K and N do nothing while the tour runs', async () => {
	const card = await tour();
	await page.keyboard.press('Control+k');
	await page.keyboard.press('n');
	await page.waitForTimeout(300);
	await expect(page.getByRole('dialog')).toHaveCount(1);
	for (let i = 0; i < 4; i++) {
		await page.keyboard.press('Tab');
		expect(await focusIn(card), await active()).toBe(true);
	}
	await card.getByRole('button', { name: 'Skip tour' }).click();
});

listCaretTests(() => page);

test('#668 Escape on the Share dialog of a note returns to its button', async () => {
	await k.checklist(page, ['one']);
	const share = k.editor(page).getByRole('button', { name: 'Share…' });
	await share.focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog', { name: /^Share / });
	await expectFocusIn(dlg);
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await page.waitForTimeout(300);
	await expect(share).toBeFocused();
});

async function monthSheet(date: string) {
	const title = uniq('D42 date');
	await api('POST', '/api/items', { title, date, time: '09:00' });
	await page.goto(`/?m=${date.slice(0, 7)}&d=${date}`);
	const chip = page.locator('.fc .fc-event a.lt-title').filter({ hasText: title });
	await chip.focus();
	await page.keyboard.press('Enter');
	const dlg = page.getByRole('dialog', { name: 'Item' });
	await expectFocusIn(dlg);
	await dlg.getByRole('button', { name: /^Postpone/ }).focus();
	await page.keyboard.press('Enter');
	return { chip, dlg };
}

test('#715 Escape on Pick date stays inside the item sheet', async () => {
	const { chip, dlg } = await monthSheet('2027-02-15');
	await dlg.getByRole('button', { name: /^Pick date/ }).focus();
	await page.keyboard.press('Enter');
	const ask = page.getByRole('alertdialog', { name: /^Postpone "/ });
	await expectFocusIn(ask);
	await page.keyboard.press('Escape');
	await expect(ask).toHaveCount(0);
	await page.waitForTimeout(300);
	await expectFocusIn(dlg);
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);
	await page.waitForTimeout(1200);
	await expect(chip).toBeFocused();
});

test('#680 the item sheet X closes everything inside at once', async () => {
	const { dlg } = await monthSheet('2027-03-15');
	await expect(page.getByRole('group', { name: 'Postpone' })).toBeVisible();
	await dlg.locator('button.close').click(); // the X; the foot of the sheet has a "Close" too
	await expect(dlg).toHaveCount(0);
	await expect(page).toHaveURL(/\?m=2027-03&d=2027-03-15$/);
});
