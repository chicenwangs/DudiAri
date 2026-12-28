// PR 870 on phone: typing in a Keep note is never interrupted or lost (#740 #729 #681 #760).
import { expect, test, type Page } from '@playwright/test';
import * as k from '../keep-editor-helpers';

let noErrors: () => void;
test.beforeEach(async ({ page }) => {
	noErrors = await k.start(page);
});
test.afterAll(async ({ browser }, info) => k.cleanup(browser, info));

/** pick from the open sheet, and wait until it has gone (it hands the focus back as it closes) */
async function sheet(page: Page, name: string) {
	const action = page.getByRole('button', { name, exact: true });
	await action.click();
	await expect(action).toBeHidden();
	await expect.poll(() => page.evaluate(() => !history.state?.['sveltekit:states']?.layer)).toBe(true);
}
async function toggle(page: Page, name: 'Checklist' | 'Plain text') {
	await k.editor(page).getByRole('button', { name: 'Add to note' }).click();
	await sheet(page, name);
}
const add = (page: Page) => k.editor(page).getByRole('button', { name: '+ List item' }).click();
const del = (page: Page, text: string) =>
	k
		.editor(page)
		.getByRole('button', { name: `Delete ${text}`, exact: true })
		.click();
const grip = (page: Page, text: string) =>
	k
		.editor(page)
		.getByRole('button', { name: `Move or indent ${text}`, exact: true })
		.click();

test('#740: a new row keeps focus and every letter across the save', async ({ page }) => {
	const t = k.title('740');
	await page.goto('/notes?new');
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
	await page.keyboard.type('alpha ');
	await k.saved(page);
	await page.keyboard.type('bravo');
	await expect(k.rows(page).first()).toBeFocused();
	await k.both(page, await k.findId(page, t), ['alpha bravo']);
	noErrors();
});

test('#729: insert, Move sheet, indent, tick, delete while a save is held', async ({ page }) => {
	const id = await k.checklist(page, ['one', 'two']);
	const h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(1).press('Enter');
	await page.keyboard.type('three');
	await h.held;
	await k.rows(page).nth(0).press('Enter');
	await page.keyboard.type('new');
	await grip(page, 'two');
	await sheet(page, 'Move up'); // one two new three
	await grip(page, 'new');
	await sheet(page, 'Indent');
	await k.editor(page).locator('.items li').nth(3).getByRole('checkbox').check();
	await k.rows(page).nth(0).focus();
	await del(page, 'one');
	await k.rows(page).nth(1).press('End'); // still typing in 'new' when the reply lands
	h.release();
	await k.saved(page);
	await page.keyboard.type('!');
	await k.both(page, id, ['two', '> new!', '[x] three']);
	noErrors();
});

test('#729: the Move sheet still works when a save lands while it is open', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo']);
	const h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(1).press('Enter');
	await page.keyboard.type('new');
	await h.held;
	await grip(page, 'new');
	h.release();
	await k.saved(page);
	await sheet(page, 'Move up');
	await k.both(page, id, ['alpha', 'new', 'bravo']);
	noErrors();
});

test('#681: long line is split, 501 lines are refused', async ({ page }) => {
	const body = 'abcdefghij'.repeat(150);
	let id = await k.makeNote(page, { type: 'text', title: k.title('long'), body });
	await k.openNote(page, id);
	await toggle(page, 'Checklist');
	await k.both(page, id, [body.slice(0, 1000), body.slice(1000)]);

	const many = Array.from({ length: 501 }, (_, i) => `line ${i}`).join('\n');
	id = await k.makeNote(page, { type: 'text', title: k.title('501'), body: many });
	await k.openNote(page, id);
	await toggle(page, 'Checklist');
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.editor(page).locator('textarea.body')).toHaveValue(many);
	noErrors();
});

test('#760: Undo that would pass 500 rows is refused, with a message', async ({ page }) => {
	await k.checklist(
		page,
		Array.from({ length: 500 }, (_, i) => `r${i}`),
	);
	await k.rows(page).nth(1).focus();
	await del(page, 'r1');
	await add(page);
	await k.undo(page);
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.rows(page)).toHaveCount(500);
	await k.saved(page);
	noErrors();
});

test('#760: Undo after switching to plain text, and after switching back', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo', 'charlie']);
	await k.rows(page).nth(1).focus();
	await del(page, 'bravo');
	await toggle(page, 'Plain text');
	await k.undo(page);
	await expect(k.editor(page).locator('textarea.body')).toHaveValue('alpha\nbravo\ncharlie');
	await toggle(page, 'Checklist');
	await k.rows(page).nth(1).focus();
	await del(page, 'bravo');
	await toggle(page, 'Plain text');
	await toggle(page, 'Checklist');
	await k.undo(page);
	await k.both(page, id, ['alpha', 'bravo', 'charlie']);
	noErrors();
});

test('a checklist written offline, closed, opened again takes a new row and syncs', async ({ page }) => {
	const t = k.title('offline');
	await page.goto('/notes?new');
	await expect(k.editor(page)).toBeVisible();
	// let the page finish loading first: a chunk or the app shell still on its way would fail offline
	await page.evaluate(() => navigator.serviceWorker?.ready.then(() => null));
	await page.waitForLoadState('networkidle');
	await page.context().setOffline(true);
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
	await page.keyboard.type('one');
	await expect(k.state(page)).toContainText('Offline');
	await k.editor(page).getByRole('button', { name: 'Back', exact: true }).click();
	await page.locator('article.note', { hasText: t }).locator('button.open').click();
	await add(page);
	await page.keyboard.type('two');
	await expect.poll(() => k.onScreen(page)).toEqual(['one', 'two']);
	await expect(k.state(page)).toContainText('Offline');
	await page.context().setOffline(false);
	await k.saved(page);
	await expect.poll(async () => k.stored(page, await k.findId(page, t))).toEqual(['one', 'two']);
	noErrors();
});

test('a shared note with edit rights: typing goes on across the save', async ({ page, browser }, info) => {
	const other = await k.partner(page, browser, info);
	const errors: string[] = [];
	other.page.on('pageerror', (e) => errors.push(e.message));
	const id = await k.makeNote(page, {
		type: 'checklist',
		title: k.title('shared'),
		items: [{ text: 'milk', checked: false, parentId: null }],
	});
	await k.api(page, 'POST', `/api/shares/note/${id}`, { username: other.user, permission: 'edit' });
	await other.page.goto('/notes?scope=shared');
	await other.page.locator('article.note button.open').click();
	await k.rows(other.page).first().press('Enter');
	await other.page.keyboard.type('egg');
	await k.saved(other.page);
	await other.page.keyboard.type('s');
	await expect(k.rows(other.page).nth(1)).toBeFocused();
	await k.both(other.page, id, ['milk', 'eggs']);
	expect(errors).toEqual([]);
	await other.page.context().close();
});
