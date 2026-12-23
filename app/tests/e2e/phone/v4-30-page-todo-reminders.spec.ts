// Card 30 (D-V4-46, DESIGN §2.9, board M-P7) on phone: the block action sheet carries Remind me…, the
// picker is the shared BottomSheet at 48 dp, Back closes it first, and the 🔔 chip is a 48 dp tap target.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
async function mkPage(title: string) {
	const id = await page.evaluate(async (t) => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ parentId: null, title: t }),
		});
		const { page: pg } = (await r.json()) as { page: { id: string } };
		await fetch(`/api/pages/${pg.id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: 1,
				doc: {
					type: 'doc',
					content: [
						{
							type: 'taskList',
							attrs: { id: 'list0001' },
							content: [
								{
									type: 'taskItem',
									attrs: { id: 'todo0001', checked: false },
									content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Buy milk' }] }],
								},
							],
						},
					],
				},
			}),
		});
		return pg.id;
	}, title);
	await page.goto(`/pages/${id}`);
	return id;
}

test('C10 Remind me… sits in the block action sheet, the picker is the shared sheet at 48 dp, and Back closes it first', async () => {
	const id = await mkPage(`Phone todo ${stamp()}`);
	const todo = page.locator('.pm li p', { hasText: 'Buy milk' });
	await expect(todo).toBeVisible();

	// the toolbar docks while typing; the block action surface holds the row
	await todo.tap();
	const tools = page.getByRole('toolbar', { name: 'Formatting and block tools' });
	await expect(tools).toBeVisible();
	await tools.getByRole('button', { name: 'Block actions' }).tap();
	const block = page.getByRole('dialog', { name: 'Actions for Block' });
	await expect(block).toBeVisible();
	const row = block.getByRole('button', { name: 'Remind me…' });
	await expect(row).toBeVisible();
	await expectTargets48(page);
	await row.tap();

	const sheet = page.getByRole('dialog', { name: 'Reminders' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByLabel('When')).toHaveCount(0); // exact-time only
	await expectTargets48(page);
	await sheet.getByLabel('Exact reminder time').fill('2031-03-05T09:00');
	await sheet.getByRole('button', { name: 'Add at time' }).tap();
	await expect(sheet.locator('.row').filter({ hasText: '5 Mar' }).first()).toBeVisible();

	// Back closes the reminder sheet before the page
	await page.waitForTimeout(200);
	await page.goBack();
	await expect(sheet).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// the chip paints from the page load and is a 48 dp target; tapping it opens the same picker
	const chip = page.locator('.todo-chip');
	await expect(chip).toHaveText('🔔 Wed 09:00');
	const box = (await chip.boundingBox())!;
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(48);
	await expectTargets48(page);
	await chip.tap();
	await expect(page.getByRole('dialog', { name: 'Reminders' })).toBeVisible();
	await expectTargets48(page);
	await noDesktopHints(page);
	await page.goBack();
	await expect(page.getByRole('dialog', { name: 'Reminders' })).toHaveCount(0);
});

test('C9/C10 two reminders on one to-do are listed, and removing one leaves the other', async () => {
	const id = await mkPage(`Phone todo two ${stamp()}`);
	await todoTap();
	const src = `${id}:todo0001`;
	const added = await page.evaluate(async (sourceId) => {
		const add = (at: string) =>
			fetch('/api/reminders', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ source: 'page_todo', sourceId, at }),
			});
		const a = (await (await add('2031-03-05T01:00:00Z')).json()) as { reminder: { id: string } };
		const b = (await (await add('2031-03-06T01:00:00Z')).json()) as { reminder: { id: string } };
		return [a.reminder.id, b.reminder.id];
	}, src);
	await page.reload();
	await expect(page.locator('.todo-chip')).toHaveText('🔔 Wed 09:00');
	await page.locator('.todo-chip').tap();
	const sheet = page.getByRole('dialog', { name: 'Reminders' });
	await expect(sheet).toBeVisible();
	await expect(sheet.locator('.row').filter({ hasText: /[56] Mar/ })).toHaveCount(2);
	await sheet
		.getByRole('button', { name: /Remove reminder/ })
		.first()
		.tap();
	await expect(sheet.locator('.row').filter({ hasText: /[56] Mar/ })).toHaveCount(1);
	const left = await page.evaluate(async (sourceId) => {
		const r = await fetch(`/api/reminders?source=page_todo&id=${sourceId}`);
		return ((await r.json()) as { reminders: { id: string }[] }).reminders.map((x) => x.id);
	}, src);
	expect(added.filter((x) => left.includes(x))).toHaveLength(1);
});

async function todoTap() {
	const todo = page.locator('.pm li p', { hasText: 'Buy milk' });
	await expect(todo).toBeVisible();
	await todo.tap();
	await expect(page.getByRole('toolbar', { name: 'Formatting and block tools' })).toBeVisible();
}
