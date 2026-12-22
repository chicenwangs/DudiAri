// Blind tests for card 29 C9 (phone), from its Done-when line only: long pressing a block selects it with
// buzz('pickup'), tapping further blocks adds and removes them, the bottom action bar shows Delete · Duplicate ·
// Done at ≥ 48 dp, there is no drag on phone, Back clears the selection before it leaves the page, and no
// "Ctrl"/"Click"/Esc wording is shown or read out. Runs in both phone projects. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, longPress, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let id = '';
const title = `Blind29 phone ${Date.now().toString(36)}`;

const bar = () => page.locator('.bhbar');

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	id = await page.evaluate(async (t) => {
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
						{ type: 'paragraph', content: [{ type: 'text', text: 'Phone one' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: 'Phone two' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: 'Phone three' }] },
					],
				},
			}),
		});
		return created.id;
	}, title);
});

test.afterAll(async () => {
	await page.evaluate((pid) => fetch(`/api/pages/${pid}`, { method: 'DELETE' }), id).catch(() => {});
	await page.context().close();
});

test('C9 phone: long pressing a block selects it with buzz(pickup), tapping further blocks adds and removes them, the bottom bar is Delete · Duplicate · Done at ≥ 48 dp, Back clears the selection before the page, there is no drag and no desktop hints', async () => {
	await page.goto(`/pages/${id}`);
	const p1 = page.locator('.pm p').filter({ hasText: 'Phone one' });
	const p2 = page.locator('.pm p').filter({ hasText: 'Phone two' });
	await expect(p1).toBeVisible();

	// the browser haptic path: buzz('pickup') vibrates 15 ms (no Capacitor plugin in the browser)
	await page.evaluate(() => {
		const w = window as unknown as { __vibes: number[] };
		w.__vibes = [];
		navigator.vibrate = (p: number | Iterable<number>) => {
			w.__vibes.push(...(typeof p === 'number' ? [p] : [...p]));
			return true;
		};
	});

	await longPress(page, p1, 650);
	await expect(bar()).toBeVisible();
	await expect(bar()).toHaveAttribute('aria-label', '1 block selected');
	await expect(page.locator('.pm > .bhsel')).toHaveCount(1);
	expect(await page.evaluate(() => (window as unknown as { __vibes: number[] }).__vibes)).toContain(15);

	// tapping a further block adds it, tapping it again removes it
	await p2.tap();
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await expect(page.locator('.pm > .bhsel')).toHaveCount(2);
	await p2.tap();
	await expect(bar()).toHaveAttribute('aria-label', '1 block selected');
	await expect(page.locator('.pm > .bhsel')).toHaveCount(1);

	// the bar shows Delete · Duplicate · Done, each 48 dp
	await expect(bar().locator('b')).toHaveText('1 block');
	for (const name of ['Delete', 'Duplicate', 'Done']) {
		const btn = bar().getByRole('button', { name });
		await expect(btn).toBeVisible();
		const b = await btn.boundingBox();
		expect(b, name).not.toBeNull();
		expect(Math.round(b!.width), `${name} width`).toBeGreaterThanOrEqual(48);
		expect(Math.round(b!.height), `${name} height`).toBeGreaterThanOrEqual(48);
	}
	await expectTargets48(page);
	await noDesktopHints(page);

	// there is no drag on phone: no gutter, no handle, no drop line
	await expect(page.locator('.bh, .gutter, .bhdrop')).toHaveCount(0);

	// Back clears the selection first: the page is still open behind it
	const url = page.url();
	await page.waitForTimeout(200); // the bar registered its history entry after mount
	await page.goBack();
	await expect(bar()).toHaveCount(0);
	await expect(page.locator('.pm > .bhsel')).toHaveCount(0);
	expect(page.url()).toBe(url);
	await expect(page.getByLabel('Page title')).toBeVisible();

	// the bar acts: Delete removes the selected block (C6 through the phone path)
	await longPress(page, p1, 650);
	await expect(bar()).toHaveAttribute('aria-label', '1 block selected');
	await bar().getByRole('button', { name: 'Delete' }).tap();
	await expect(page.locator('.pm p').filter({ hasText: 'Phone one' })).toHaveCount(0);
	await expect(bar()).toHaveCount(0);
});
