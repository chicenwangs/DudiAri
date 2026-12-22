// Card 20 C8 (DESIGN §2.5, §0 lines 11/15, board M-P1): the inline "Linked from (n)" panel on phone —
// 48 dp rows and chevron, one-line snippet with an ellipsis, no sheet and no history entry, Back still leaves
// the page, no desktop hints. A 300-character source title must clip inside its row, never widen the page.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let target = '';
let longId = '';
let longTitle = '';

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
async function mkPage(title: string): Promise<string> {
	return page.evaluate(async (t) => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	}, title);
}
async function linkPage(from: string, to: string, text: string) {
	const status = await page.evaluate(
		async ([from, to, text]) => {
			const r = await fetch(`/api/pages/${from}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 1,
					doc: {
						type: 'doc',
						content: [
							{
								type: 'paragraph',
								content: [
									{ type: 'text', text },
									{ type: 'pageLink', attrs: { pageId: to } },
								],
							},
						],
					},
				}),
			});
			return r.status;
		},
		[from, to, text] as const,
	);
	expect(status).toBe(200);
}
const rowOf = (id: string) =>
	page.locator('.backl li').filter({ has: page.locator(`a[href="/pages/${id}"]`) });
/** a laid-out box in whole px: rounded like expectTargets48, so sub-pixel layout (47.99) still counts as 48 dp */
const box = async (el: Locator) => {
	await expect(el).toBeVisible();
	const b = (await el.boundingBox())!;
	return { w: Math.round(b.width), h: Math.round(b.height) };
};

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	const name = info.project.name;
	target = await mkPage(`Backlinks phone ${name} ${stamp()}`);
	// four sources; a snippet far wider than the screen makes the one-line ellipsis real
	const long = `a long linking line that keeps going ${'until it cannot fit '.repeat(6)}`;
	for (let i = 1; i <= 4; i++) {
		await linkPage(await mkPage(`Backlinks phone source ${i} ${name} ${stamp()}`), target, `${long}${i}`);
	}
	// MUST 2: a 300-character source title stays inside its row
	longTitle = `Backlinks phone long title ${name} ${'lorem ipsum dolor sit amet '.repeat(12)}`.slice(0, 300);
	longId = await mkPage(longTitle);
	await linkPage(longId, target, 'long title source ');
});

test.afterAll(() => page.context().close());

test('C2 C8 phone: rows and the chevron are 48 dp, the panel is inline with a one-line snippet, no desktop hints', async () => {
	await page.goto('/pages');
	await page.goto(`/pages/${target}`);
	const panel = page.locator('.backl');
	await expect(panel).toBeVisible();
	const head = panel.getByRole('button', { name: 'Linked from (5)' });
	await expect(head).toHaveAttribute('aria-expanded', 'true');
	const hb = await box(head);
	expect(hb.h).toBeGreaterThanOrEqual(48);
	expect(hb.w).toBeGreaterThanOrEqual(48);
	const rows = panel.locator('li');
	await expect(rows).toHaveCount(5);
	for (let i = 0; i < 5; i++) {
		expect((await box(rows.nth(i))).h, `row ${i}`).toBeGreaterThanOrEqual(48);
		expect((await box(rows.nth(i).locator('a'))).h, `link ${i}`).toBeGreaterThanOrEqual(48);
	}
	// one line of the linking block: an ellipsis when it overflows
	const snip = panel.locator('.bl-s', { hasText: 'keeps going' }).first();
	const css = await snip.evaluate((n) => {
		const s = getComputedStyle(n);
		return { ellipsis: s.textOverflow, nowrap: s.whiteSpace, over: n.scrollWidth > n.clientWidth };
	});
	expect(css).toEqual({ ellipsis: 'ellipsis', nowrap: 'nowrap', over: true });
	// MUST 2: the 300-character title clips; the page never scrolls sideways
	const longLink = rowOf(longId).locator('a.bl-a');
	await expect(longLink.locator('b')).toHaveText(longTitle);
	const clip = await longLink.locator('b').evaluate((n) => ({
		ellipsis: getComputedStyle(n).textOverflow,
		over: n.scrollWidth > n.clientWidth,
	}));
	expect(clip).toEqual({ ellipsis: 'ellipsis', over: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await expectTargets48(page);
	await noDesktopHints(page);
	// inline: no sheet, and the first Back leaves the page (no layer, no history entry)
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.goBack();
	await expect.poll(() => new URL(page.url()).pathname).toBe('/pages');
});

test('C2 phone: more than five links start closed; the header opens them; a 1-character title is still 48 dp wide', async () => {
	const oneChar = await mkPage('Q');
	await linkPage(oneChar, target, 'q ');
	for (let i = 5; i <= 6; i++) {
		await linkPage(await mkPage(`Backlinks phone source ${i} ${stamp()}`), target, `mention ${i}`);
	}
	await page.goto(`/pages/${target}`);
	const panel = page.locator('.backl');
	const head = panel.getByRole('button', { name: 'Linked from (8)' });
	await expect(head).toHaveAttribute('aria-expanded', 'false');
	await expect(panel.locator('li')).toHaveCount(0);
	await head.click();
	await expect(head).toHaveAttribute('aria-expanded', 'true');
	await expect(panel.locator('li')).toHaveCount(8);
	// SHOULD 3: a 1-character title still gives a 48x48 target
	const one = await box(rowOf(oneChar).locator('a.bl-a'));
	expect(one.w).toBeGreaterThanOrEqual(48);
	expect(one.h).toBeGreaterThanOrEqual(48);
	await head.click();
	await expect(panel.locator('li')).toHaveCount(0);
});
