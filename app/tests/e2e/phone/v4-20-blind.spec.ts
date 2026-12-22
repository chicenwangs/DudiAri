// Blind tests for card 20 C8 (backlinks panel on phone), from its Done-when line only: rows and the
// chevron target are >= 48 dp, the panel is inline (no sheet, no history entry), Back still leaves the
// page, no "Ctrl"/"Click" copy, expectTargets48 + noDesktopHints pass, a long snippet stays one line
// with an ellipsis. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

let page: Page;
let project = '';
let targetId = '';

const PREFIX = 'Blind20p ';
const LONG = `${'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor '.repeat(5)}fin`;

const panel = () => page.locator('section.backl');
const toggle = () => page.locator('.bl-toggle');
const chev = () => page.locator('.bl-toggle .chev');
const rows = () => page.locator('.backl li');
const rowFor = (text: string) => page.locator('.backl li').filter({ hasText: text });

interface Reply {
	status: number;
	json: unknown;
}
async function api(method: string, path: string, body?: unknown): Promise<Reply> {
	return page.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}
async function makePage(title: string, linkTo?: string, text?: string): Promise<string> {
	const r = await api('POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const id = (r.json as { page: { id: string } }).page.id;
	if (linkTo) {
		const doc = {
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text }, { type: 'pageLink', attrs: { pageId: linkTo } }] }], // prettier-ignore
		};
		const saved = await api('PATCH', `/api/pages/${id}`, { revision: 1, doc });
		expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	}
	return id;
}

test.beforeAll(async ({ browser }, info) => {
	project = info.project.name;
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	targetId = await makePage(`${PREFIX}${project} target`);
	await makePage(`${PREFIX}${project} a long source title`, targetId, `${LONG} `);
	await makePage(`${PREFIX}${project} short source`, targetId, 'short snippet ');
});

test.afterAll(async () => {
	await page.context().close();
});

test('C8 phone: rows and the chevron toggle are >= 48 dp, a long snippet ellipsizes, 48 dp targets and no desktop hints', async () => {
	await page.goto(`/pages/${targetId}`);
	await expect(panel()).toBeVisible();
	await expect(toggle()).toContainText('Linked from (2)');
	await expect(rows()).toHaveCount(2);

	// every row (its link) is at least 48 dp tall
	for (let i = 0; i < 2; i++) {
		const row = await rows().nth(i).boundingBox();
		expect(row, `row ${i}`).not.toBeNull();
		expect(Math.round(row!.height), `row ${i}`).toBeGreaterThanOrEqual(48);
		const link = await rows().nth(i).locator('a.bl-a').boundingBox();
		expect(link, `link ${i}`).not.toBeNull();
		expect(Math.round(link!.height), `link ${i}`).toBeGreaterThanOrEqual(48);
	}

	// the chevron's target (the toggle) is at least 48 dp, and the glyph sits inside it
	const box = await toggle().boundingBox();
	expect(box).not.toBeNull();
	expect(Math.round(box!.height)).toBeGreaterThanOrEqual(48);
	const glyph = await chev().boundingBox();
	expect(glyph).not.toBeNull();
	expect(glyph!.y).toBeGreaterThanOrEqual(box!.y - 1);
	expect(glyph!.y + glyph!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);

	// the long linking block stays one clipped line with an ellipsis
	const longRow = rowFor(`${PREFIX}${project} a long source title`);
	await expect(longRow).toBeVisible();
	const css = await longRow.locator('.bl-s').evaluate((n) => {
		const cs = getComputedStyle(n);
		return {
			overflow: cs.overflow,
			textOverflow: cs.textOverflow,
			whiteSpace: cs.whiteSpace,
			overflows: n.scrollWidth > n.clientWidth,
		};
	});
	expect(css.overflow).toBe('hidden');
	expect(css.textOverflow).toBe('ellipsis');
	expect(css.whiteSpace).toBe('nowrap');
	expect(css.overflows).toBe(true);

	// every control is 48 dp and no desktop wording shows or is read out
	await expectTargets48(page);
	await noDesktopHints(page);
});

test('C8 phone: the panel is inline (no sheet, no history entry) and Back still leaves the page', async () => {
	await page.goto(`/pages/${targetId}`);
	await expect(panel()).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	const historyBefore = await page.evaluate(() => history.length);

	// open and close: no sheet opens and the browser history does not grow
	await toggle().click();
	await expect(rows()).toHaveCount(0);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await toggle().click();
	await expect(rows()).toHaveCount(2);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	expect(await page.evaluate(() => history.length)).toBe(historyBefore);

	// the panel is not a layer: Back leaves the page itself
	await page.goBack();
	await expect.poll(() => new URL(page.url()).pathname).not.toBe(`/pages/${targetId}`);
});
