// Blind tests for card 18 (callout, toggle, TOC) on the phone projects, from C13 only: the chevron, the
// callout emoji, the tone action and every TOC row are >= 48 dp; the picker/action surfaces are the shared
// BottomSheet with Back closing the sheet before the page; no desktop hint is shown or read out; the three
// slash rows are 48 dp too. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { HINTS, expectTappable, expectTargets48, noDesktopHints, setHints } from './helpers';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // a desktop reset in the same run must not block this file
const PREFIX = 'Blind18 phone ';
const LIGHT = '\u{1F4A1}';

let page: Page;
const made: string[] = [];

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
		for (const pw of [RESET_PW, PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await setHints(p, HINTS);
}

interface Reply {
	status: number;
	json: unknown;
}
async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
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
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
async function makePage(title: string, content: unknown[]): Promise<string> {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const id = (r.json as { page: { id: string } }).page.id;
	made.push(id);
	const saved = await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content } });
	expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	return id;
}

const toolbar = () => page.getByRole('toolbar', { name: 'Formatting and block tools' });
const sheet = (name: string | RegExp) => page.getByRole('dialog', { name });
const size48 = async (locator: ReturnType<Page['locator']>, label: string) => {
	await expect(locator.first()).toBeVisible();
	for (const one of await locator.all()) {
		const b = await one.boundingBox();
		expect(b, label).not.toBeNull();
		expect(Math.round(b!.width), label).toBeGreaterThanOrEqual(48);
		expect(Math.round(b!.height), label).toBeGreaterThanOrEqual(48);
	}
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
});

test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
});

// ---- C13 ---------------------------------------------------------------------------------------------------
test('C13 phone: chevron, callout emoji, tone action and TOC rows are 48 dp; the sheets close with Back first; no desktop hints', async () => {
	const id = await makePage(PREFIX + 'C13', [
		{
			type: 'callout',
			attrs: { emoji: LIGHT, tone: 'yellow' },
			content: [para('Callout body')],
		},
		{
			type: 'toggle',
			attrs: { open: false },
			content: [para('Toggle summary'), para('Toggle body')],
		},
		{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Phone heading' }] },
		{ type: 'toc' },
		para('anchor'),
	]);
	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C13');
	await expect(page.locator('.callout')).toHaveCount(1);

	// the three block controls are 48 dp on the phone
	await size48(page.locator('.callout button.cal-emoji'), 'callout emoji');
	await size48(page.locator('.tog-chev'), 'toggle chevron');
	await expect(page.locator('.toc-row')).toHaveCount(1);
	await size48(page.locator('.toc-row'), 'toc row');
	// the desktop-only tone select is not offered on the phone
	await expect(page.getByLabel('Colour')).toHaveCount(0);

	// the whole page passes the phone hit-area and wording rules
	await noDesktopHints(page);
	await expectTargets48(page);

	// the tone action: Block sheet → Colour sheet, both the shared BottomSheet
	await page.locator('.callout .cal-c > p').click();
	await expect(toolbar()).toBeVisible();
	await toolbar().getByRole('button', { name: 'Block actions' }).click();
	const block = sheet('Actions for Block');
	await expect(block).toBeVisible();
	await expect(block.getByRole('button', { name: /Expand sheet|Collapse sheet/ })).toBeVisible();
	await expect(block.getByRole('button', { name: 'Close' })).toBeVisible();
	await expectTappable(block.getByRole('button', { name: 'Colour' }));
	await expectTargets48(page);
	await noDesktopHints(page);

	await block.getByRole('button', { name: 'Colour' }).click();
	const colour = sheet('Actions for Colour');
	await expect(colour).toBeVisible();
	await expect(colour.getByRole('button', { name: /Expand sheet|Collapse sheet/ })).toBeVisible();
	await expect(colour.getByRole('button', { name: 'Close' })).toBeVisible();
	const tones = colour.getByRole('button', { name: /^(Grey|Blue|Yellow|Red)$/ });
	await expect(tones).toHaveCount(4);
	await size48(tones, 'tone row');
	await expectTargets48(page);

	// Back closes the open sheet before the page
	await page.goBack();
	await expect(colour).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toBeVisible();

	// the block sheet is one layer too
	await toolbar().getByRole('button', { name: 'Block actions' }).click();
	await expect(block).toBeVisible();
	await page.goBack();
	await expect(block).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// the tone was really applied through the sheet
	await toolbar().getByRole('button', { name: 'Block actions' }).click();
	await block.getByRole('button', { name: 'Colour' }).click();
	await expect(colour).toBeVisible();
	await colour.getByRole('button', { name: 'Blue', exact: true }).click();
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'blue');

	// the emoji picker: the shared sheet with 48 dp cells, Back closes it first
	await page.locator('.callout button.cal-emoji').click();
	const icon = sheet('Icon');
	await expect(icon).toBeVisible();
	await expect(icon.getByRole('button', { name: /Expand sheet|Collapse sheet/ })).toBeVisible();
	await expect(icon.locator('.cell')).toHaveCount(40);
	await size48(icon.locator('.cell'), 'emoji cell');
	await expectTargets48(page);
	await noDesktopHints(page);
	await page.goBack();
	await expect(icon).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// a TOC row scrolls its heading into view without leaving the page
	const heading = page.getByRole('heading', { name: 'Phone heading' });
	await page.locator('.toc-row').click();
	await expect
		.poll(async () => {
			const b = await heading.boundingBox();
			return !!b && b.y >= 0 && b.y < (page.viewportSize()?.height ?? 0);
		})
		.toBe(true);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);

	// the three slash rows are 48 dp and carry their hint lines; no key hint is shown or read out
	await page.locator('.doc .pm > p', { hasText: 'anchor' }).click();
	await page.keyboard.press('Home');
	await page.keyboard.type('/');
	const list = page.getByRole('listbox', { name: 'Insert block' });
	await expect(list).toBeVisible();
	const named = list.getByRole('option').filter({ hasText: /^(Callout|Toggle|Table of contents)/ });
	await expect(named).toHaveCount(3);
	await size48(named, 'slash row');
	expect((await named.allInnerTexts()).join(' ')).not.toMatch(/Ctrl|Esc|Click/);
	await noDesktopHints(page);
	await page.keyboard.press('Escape');
	await expect(list).toHaveCount(0);
	await page.keyboard.press('Backspace');

	// and the page still passes both phone rules with everything on it
	await noDesktopHints(page);
	await expectTargets48(page);
});
