// Card 29 (D-V4-45, DESIGN §2.8, board M-P6) on phone: long press selects a block (haptic, no gutter handle,
// no drag), taps add or remove, the bottom bar has Delete · Duplicate · Done at 48 dp, Back clears first.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, longPress, noDesktopHints, signIn } from './helpers';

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
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
async function mkPage(title: string, content: unknown[]) {
	const id = await page.evaluate(
		async ([t, doc]) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ parentId: null, title: t }),
			});
			const { page: pg } = (await r.json()) as { page: { id: string } };
			await fetch(`/api/pages/${pg.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: 1, doc }),
			});
			return pg.id;
		},
		[title, { type: 'doc', content }] as const,
	);
	await page.goto(`/pages/${id}`);
	return id;
}
const blocks = () => page.locator('.pm > *');
const texts = () => blocks().evaluateAll((ns) => ns.map((n) => (n.textContent ?? '').trim()));
const bar = () => page.locator('.bhbar');

test('C9 long press selects a block, taps add/remove, the bar is 48 dp, and Delete removes the selection', async () => {
	await mkPage(`Phone handles ${stamp()}`, [p('Alpha'), p('Beta'), p('Gamma')]);
	await expect(blocks()).toHaveCount(3);
	// no desktop gutter handle and no drag on phone
	await expect(page.locator('.gutter, .bh, [draggable="true"]')).toHaveCount(0);

	await longPress(page, blocks().first());
	await expect(bar()).toBeVisible();
	await expect(page.locator('.bhsel')).toHaveCount(1);
	await expect(bar()).toContainText('1 block');

	// tap adds, tap again removes
	await blocks().nth(2).tap();
	await expect(page.locator('.bhsel')).toHaveCount(2);
	await expect(bar()).toContainText('2 blocks');
	await blocks().nth(2).tap();
	await expect(page.locator('.bhsel')).toHaveCount(1);
	await blocks().nth(1).tap();
	await expect(page.locator('.bhsel')).toHaveCount(2);

	// 48 dp rows, no desktop wording, and Done clears without touching the text
	await expectTargets48(page);
	await noDesktopHints(page);
	await bar().getByRole('button', { name: 'Done' }).tap();
	await expect(bar()).toHaveCount(0);
	expect(await texts()).toEqual(['Alpha', 'Beta', 'Gamma']);

	// long press again and Delete; the editor keeps the rest
	await longPress(page, blocks().first());
	await blocks().nth(1).tap();
	await bar().getByRole('button', { name: 'Delete' }).tap();
	await expect.poll(texts).toEqual(['Gamma']);
	await expect(bar()).toHaveCount(0);
});

test('C9 Back clears the selection before it leaves the page', async () => {
	const id = await mkPage(`Phone handles back ${stamp()}`, [p('Alpha'), p('Beta')]);
	await longPress(page, blocks().first());
	await expect(bar()).toBeVisible();
	await page.goBack();
	await expect(bar()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
	expect(await texts()).toEqual(['Alpha', 'Beta']);

	// Duplicate acts on the selected blocks and leaves them in place
	await longPress(page, blocks().first());
	await bar().getByRole('button', { name: 'Duplicate' }).tap();
	await expect.poll(texts).toEqual(['Alpha', 'Alpha', 'Beta']);
	await expect(bar()).toHaveCount(0);
});
