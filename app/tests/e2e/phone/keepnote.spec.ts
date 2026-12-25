// Keep note editor on phone (#107): top bar Back · Pin · bell · ⋮, bottom + · colour; ≤ 5 visible tools;
// every old action still reachable from a sheet; reminder quick picks.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, expectTappable, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let P = '';
let T = '';
const note = () => page.getByRole('dialog', { name: T, exact: true });
const visibleButtons = () =>
	note().evaluate((d) => [...d.querySelectorAll('button, input[type=file], label.file')].filter((b) => (b as HTMLElement).checkVisibility() && b.getBoundingClientRect().width > 1).length); // prettier-ignore

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	P = `${info.project.name} ${Date.now().toString(36)}`; // a retry/repeat must not meet earlier rows
	T = `Editor ${P}`;
	await page.evaluate(async (title) => {
		await fetch('/api/keep/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, body: 'hello' }) }); // prettier-ignore
	}, T);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: T }).getByText(T).click();
	await expect(note()).toBeVisible();
});
test.afterAll(() => page.context().close());

test('bars: Back, Pin, Reminders, Note menu, Add, Colour; nothing else; 48 dp', async () => {
	for (const n of ['Back', 'Pin', 'Reminders', 'Note menu', 'Add to note', 'Colour'])
		await expectTappable(note().getByRole('button', { name: n, exact: true }));
	expect(await visibleButtons()).toBe(6);
	await note().getByRole('textbox').nth(1).focus(); // typing: tools stay the same few
	await expectTargets48(page);
});

test('colour sheet sets the colour; pin toggles', async () => {
	await note().getByRole('button', { name: 'Colour', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Colour' });
	await sheet.getByRole('radio').nth(2).click();
	await expect(sheet).toBeHidden();
	await expect(note()).toHaveClass(/tinted/);
	const pin = note().getByRole('button', { name: 'Pin', exact: true });
	await pin.click();
	await expect(pin).toHaveAttribute('aria-pressed', 'true');
});

test('+ turns it into a checklist; ⋮ has every old action', async () => {
	await note().getByRole('button', { name: 'Add to note' }).click();
	await page
		.getByRole('dialog', { name: 'Actions for Add' })
		.getByRole('button', { name: 'Checklist' })
		.click();
	await expect(note().getByRole('list', { name: 'Checklist' })).toBeVisible();
	await note().getByRole('button', { name: 'Note menu' }).click();
	const menu = page.getByRole('dialog', { name: `Actions for ${T}` });
	for (const a of ['Labels and binders', 'Share…', 'Duplicate', 'Archive', 'Delete'])
		await expect(menu.getByRole('button', { name: a, exact: true })).toBeVisible();
	await menu.getByRole('button', { name: 'Labels and binders' }).click();
	await expect(
		page.getByRole('dialog', { name: 'Labels and binders' }).getByLabel('New label'),
	).toBeVisible();
	await page.goBack();
	await expect(page.getByRole('dialog', { name: 'Labels and binders' })).toBeHidden();
	await expect(note()).toBeVisible();
});

test('reminder quick pick: Tomorrow morning adds one at 09:00', async () => {
	await note().getByRole('button', { name: 'Reminders' }).click();
	const sheet = page.getByRole('dialog', { name: 'Reminders' });
	await expect(sheet.getByLabel('Exact reminder time')).toHaveCount(0);
	await sheet.getByRole('button', { name: 'Tomorrow morning' }).click();
	await expect(sheet.getByText(/9:00/)).toBeVisible();
	await sheet.getByRole('button', { name: 'Pick date & time' }).click();
	await expect(sheet.getByLabel('Exact reminder time')).toBeVisible();
});

test('Back button closes the note', async () => {
	await page.goBack();
	await note().getByRole('button', { name: 'Back', exact: true }).click();
	await expect(note()).toBeHidden();
	// the closed note still steps back in history: a page.goto before that is aborted
	await expect.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.keepNote)).toBeUndefined();
});

// #285: reorder / indent a checklist row by tap, not only by dragging the grip
test('checklist row: grip is a named button; tap → Move down / Indent; Back closes the sheet', async () => {
	const title = `Grip ${P}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: t, type: 'checklist', items: ['milk', 'eggs', 'tea'].map((text) => ({ text, checked: false, parentId: null })) }) }); // prettier-ignore
	}, title);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	const texts = () =>
		dlg.getByPlaceholder('List item').evaluateAll((l) => l.map((i) => (i as HTMLInputElement).value));
	const grip = dlg.getByRole('button', { name: 'Move or indent milk' });
	await expectTappable(grip);
	const b = (await grip.boundingBox())!;
	expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(48);
	await grip.click();
	const sheet = page.getByRole('dialog', { name: 'Actions for milk' });
	await expect(sheet.getByRole('button', { name: 'Move down' })).toBeVisible();
	await page.goBack();
	await expect(sheet).toBeHidden();
	await expect(dlg).toBeVisible(); // Back closed only the sheet
	await grip.click();
	await sheet.getByRole('button', { name: 'Move down' }).click();
	await expect.poll(texts).toEqual(['eggs', 'milk', 'tea']);
	await dlg.getByRole('button', { name: 'Move or indent milk' }).click();
	await sheet.getByRole('button', { name: 'Indent' }).click();
	await expect(dlg.locator('li').nth(1)).toHaveCSS('padding-left', '22px');
	// the closed sheet still steps back in history: a page.goto before that is aborted
	await expect.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.layer)).toBeUndefined();
});

// #616 #617: unfocused checklist row has no hit-testable x, item text has full width, and deleting offers Undo
test('checklist row: unfocused right side does not delete, input has room, delete offers Undo (#616 #617)', async () => {
	const title = `Chk ${P}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				title: t,
				type: 'checklist',
				items: ['Milk', 'Bread'].map((text) => ({ text, checked: false, parentId: null })),
			}),
		});
	}, title);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	const firstInput = dlg.getByPlaceholder('List item').first();
	const box = (await firstInput.boundingBox())!;
	expect(box.width).toBeGreaterThan(150);
	// blur everything and tap the right edge of the first row: must not delete
	await dlg.getByRole('button', { name: 'Pin' }).focus();
	await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
	await expect(dlg.getByPlaceholder('List item')).toHaveCount(2);
	// focus row -> x appears -> delete -> Undo restores it
	await firstInput.focus();
	await dlg.getByRole('button', { name: 'Delete Milk' }).click();
	await expect(dlg.getByPlaceholder('List item')).toHaveCount(1);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(dlg.getByPlaceholder('List item')).toHaveCount(2);
});

// #618: an open note menu sheet must never be covered by an active Keep toast (portrait + landscape)
test('note menu buttons are never covered by an active toast (#618)', async () => {
	const title = `MenuToast ${P}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				title: t,
				type: 'checklist',
				items: ['Alpha', 'Beta'].map((text) => ({ text, checked: false, parentId: null })),
			}),
		});
	}, title);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	await dlg.getByPlaceholder('List item').first().focus();
	await dlg.getByRole('button', { name: 'Delete Alpha' }).click();
	const toast = page.locator('.toast');
	await expect(toast).toBeVisible();
	await dlg.getByRole('button', { name: 'Note menu' }).click();
	const menu = page.getByRole('dialog', { name: `Actions for ${title}` });
	await expect(menu).toBeVisible();
	const archive = menu.getByRole('button', { name: 'Archive', exact: true });
	await expect(archive).toBeVisible();
	const tb = (await toast.boundingBox())!;
	const ab = (await archive.boundingBox())!;
	const overlaps =
		tb.x < ab.x + ab.width && tb.x + tb.width > ab.x && tb.y < ab.y + ab.height && tb.y + tb.height > ab.y;
	expect(overlaps).toBe(false);
	await page.goBack();
	await page.goBack();
});
