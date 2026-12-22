// Blind tests for card 30 C10 (phone), from its Done-when line only: the Remind me row is >= 48 dp in the
// block action surface, the picker is the shared BottomSheet with 48 dp rows, Back closes the sheet before
// the page, and no Ctrl/Click/Esc wording is shown or read out. Runs in both phone projects.
// No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let id = '';
const title = `Blind30 phone ${Date.now().toString(36)}`;
/** 8 lowercase base36 chars, the server's to-do node id shape */
const node = `n${Date.now().toString(36).slice(-7)}`;
const at = new Date(Date.now() + 24 * 3_600_000).toISOString().slice(0, 19) + 'Z';

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	id = await page.evaluate(
		async ([t, n, due]) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: t }),
			});
			const created = ((await r.json()) as { page: { id: string } }).page;
			await fetch(`/api/pages/${created.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 1,
					doc: {
						type: 'doc',
						content: [
							{
								type: 'taskList',
								content: [
									{
										type: 'taskItem',
										attrs: { id: n, checked: false },
										content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Phone to-do' }] }],
									},
								],
							},
							{ type: 'paragraph', content: [{ type: 'text', text: 'Phone end' }] },
						],
					},
				}),
			});
			await fetch('/api/reminders', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ source: 'page_todo', sourceId: `${created.id}:${n}`, at: due }),
			});
			return created.id;
		},
		[title, node, at] as const,
	);
});

test.afterAll(async () => {
	await page.evaluate((pid) => fetch(`/api/pages/${pid}`, { method: 'DELETE' }), id).catch(() => {});
	await page.context().close();
});

test('C10 phone: the Remind me row is >= 48 dp, the picker is the shared BottomSheet with 48 dp rows, Back closes the sheet before the page, and no desktop hints are shown or read out', async () => {
	await page.goto(`/pages/${id}`);
	const todo = page.locator('.pm ul[data-type="taskList"] li');
	await expect(todo).toHaveCount(1);
	await expect(page.locator('.todo-chip')).toHaveCount(1);

	// the phone block path: tap the to-do text (left side: the chip sits after it and opens the picker),
	// open Block actions, the reminder row is there at >= 48 dp
	await page
		.locator('.pm li p')
		.first()
		.tap({ position: { x: 10, y: 8 } });
	const actions = page.getByRole('button', { name: 'Block actions' });
	await expect(actions).toBeVisible();
	await actions.tap();
	const sheet = page.getByRole('dialog', { name: 'Actions for Block' });
	await expect(sheet).toBeVisible();
	const row = sheet.getByRole('button', { name: /Remind me/ });
	await expect(row).toBeVisible();
	const rb = await row.boundingBox();
	expect(rb).not.toBeNull();
	expect(Math.round(rb!.height), 'Remind me row height').toBeGreaterThanOrEqual(48);
	expect(Math.round(rb!.width), 'Remind me row width').toBeGreaterThanOrEqual(48);
	await row.tap();

	// the existing Reminders picker, inside the one shared BottomSheet
	const picker = page.getByRole('dialog', { name: 'Reminders' });
	await expect(picker).toBeVisible();
	await expect(picker).toHaveAttribute('aria-modal', 'true');
	await expect(picker.getByRole('button', { name: /Expand sheet|Collapse sheet/ })).toBeVisible();
	for (const el of [
		picker.getByRole('button', { name: /^Remove reminder/ }),
		picker.getByRole('button', { name: 'Add at time' }),
		picker.getByLabel('Exact reminder time'),
	]) {
		const b = await el.boundingBox();
		expect(b).not.toBeNull();
		expect(Math.round(b!.height), 'picker row height').toBeGreaterThanOrEqual(48);
	}
	await expectTargets48(page);
	await noDesktopHints(page);

	// Back closes the sheet first: the page is still open behind it
	const url = page.url();
	await page.waitForTimeout(200); // the sheet registered its history entry after mount
	await page.goBack();
	await expect(picker).toHaveCount(0);
	expect(page.url()).toBe(url);
	await expect(page.getByLabel('Page title')).toBeVisible();
	await expect(page.locator('.pm')).toContainText('Phone to-do');

	// the chip is the other phone path into the same sheet
	await page.locator('.todo-chip').tap();
	await expect(page.getByRole('dialog', { name: 'Reminders' })).toBeVisible();
	await expectTargets48(page);
	await noDesktopHints(page);
	await page.goBack();
	await expect(page.getByRole('dialog', { name: 'Reminders' })).toHaveCount(0);
	expect(page.url()).toBe(url);
	await expect(page.getByLabel('Page title')).toBeVisible();
});
