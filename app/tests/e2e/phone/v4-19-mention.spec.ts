// Card 19 C10 (D-V4-31, DESIGN §0 lines 11/15, §2.4, board M-P4): the `[[` picker on phone — a fixed
// list above the keyboard (not a BottomSheet), 5 rows × 48 dp, no footer hint, Back closes it before the
// page, and a tap inserts the page-link chip.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

const KB = 520; // 915 px screen minus a ~395 px keyboard
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);
const mkPage = async (page: Page, title: string, icon?: string) => {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	const id = (r.j as { page: { id: string } }).page.id;
	if (icon) await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, icon });
	return id;
};
const mk = async (page: Page) => {
	const tag = stamp();
	for (let i = 0; i < 7; i++) await mkPage(page, `Kb mention ${tag} ${i}`, i === 0 ? '📚' : undefined);
	const id = await mkPage(page, `Kb here ${tag}`);
	await page.goto(`/pages/${id}`);
	return { id, tag };
};
const menu = (page: Page) => page.getByRole('listbox', { name: 'Link to page' });

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C10 the picker sits above the keyboard with 5 rows × 48 dp and no footer hint', async ({ page }) => {
	const { tag } = await mk(page);
	await page.getByLabel('Page content').click();
	await page.setViewportSize({ width: 412, height: KB });
	await page.waitForTimeout(300);
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	// the whole popover is above the keyboard (the viewport shrinks with it), like the "/" menu
	const box = (await menu(page).boundingBox())!;
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.y + box.height).toBeLessThanOrEqual(KB + 1);
	// at most 5 rows are visible: the row area is 5 × 48 and the rest scrolls
	await expect(menu(page).getByRole('option').nth(5)).toBeVisible(); // more than 5 rows are there
	const rows = menu(page).locator('.rows');
	expect((await rows.boundingBox())!.height).toBeLessThanOrEqual(5 * 48 + 1);
	expect(await menu(page).getByRole('option').count()).toBeGreaterThan(5);
	// D-V4-56: the page being edited is never offered, not even in Recent
	await expect(
		menu(page)
			.getByRole('option')
			.filter({ hasText: `Kb here ${tag}` }),
	).toHaveCount(0);
	// every row is 48 dp; no hint row is shown or read out
	await expectTargets48(page);
	await expect(menu(page).locator('.keys')).toBeHidden();
	await noDesktopHints(page);
	// icon + title + the faint parent-free Recent row
	await expect(
		menu(page)
			.getByRole('option')
			.filter({ hasText: `Kb mention ${tag} 0` }),
	).toContainText('📚');
	// a tap inserts and closes
	const pick = menu(page)
		.getByRole('option')
		.filter({ hasText: `Kb mention ${tag} 2` });
	await pick.tap();
	await expect(menu(page)).toBeHidden();
	await expect(page.locator('a.pl')).toContainText(`Kb mention ${tag} 2`);
});

test('C10 Back closes the picker before the page; deleting the brackets closes it too', async ({ page }) => {
	const { id } = await mk(page);
	await page.getByLabel('Page content').click();
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	await page.goBack();
	await expect(menu(page)).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`/pages/${id}$`));
	// a fresh line: deleting back below "[[" closes it without leaving the page
	await page.goto(`/pages/${await mkPage(page, `Kb fresh ${stamp()}`)}`);
	await page.getByLabel('Page content').click();
	await page.keyboard.type('[[');
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await expect(menu(page)).toBeHidden();
});

test('C10 typing filters on phone, the create row is there, and tapping it makes a child page', async ({
	page,
}) => {
	const { id, tag } = await mk(page);
	await page.getByLabel('Page content').click();
	const title = `Kb made ${tag}`;
	await page.keyboard.type(`[[${title}`);
	await expect(menu(page).locator('.h')).toHaveText('Pages');
	await expect(menu(page).getByRole('option')).toHaveCount(1);
	await menu(page).getByRole('option').first().tap();
	await expect(menu(page)).toBeHidden();
	await expect(page.locator('a.pl')).toContainText(title);
	const tree = (await api(page, 'GET', '/api/pages')).j as {
		tree: { id: string; parentId: string | null; title: string }[];
	};
	expect(tree.tree.find((n) => n.title === title)?.parentId).toBe(id);
});

test('C12 a drop after [[ opened shows the offline line on phone and sends nothing', async ({ page }) => {
	await mk(page);
	await page.getByLabel('Page content').click();
	await page.keyboard.type('[[');
	await expect(menu(page).getByRole('option').first()).toBeVisible(); // Recent is loaded
	let fired = 0;
	page.on('request', (r) => /\/api\/pages\/(find|recent)/.test(r.url()) && fired++);
	await page.context().setOffline(true);
	await expect(menu(page)).toContainText("You're offline");
	await expect(menu(page).getByRole('option')).toHaveCount(0);
	await page.keyboard.type('abc');
	await page.waitForTimeout(300);
	expect(fired).toBe(0);
	await page.context().setOffline(false);
});
