// Blind tests for card 18 (callout, toggle, table of contents) on desktop, from its Done-when lines only:
// C1 (insert via /, rounded 10 px, 3 px tone bar, tone fill, emoji top-left, paragraphs + lists), C2 (four
// tones in both themes from the token pairs, THEME.md), C3 (tone select saves + reloads, four values), C4
// (emoji picker stores the emoji and it reloads), C5 (toggle closed by default, chevron, 24 px body indent,
// empty placeholder), C6 (open state saved in the node attrs), C7 (Enter toggles without splitting, chevron
// is a real button with aria-expanded + name), C8 (TOC title, H1–H3 indent, empty line, live updates,
// click scrolls), C9 (three slash entries with their hints, filter/arrows/Enter/Esc), C12 (all three in one
// page survive save + reload with tone, emoji and open intact), C14 (Ctrl+Z is the editor's own undo and
// writes no journal row), C15 (empty + failed-save states, view-only renders all three read-only).
// No builder test was opened.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind18 ';
const LIGHT = '\u{1F4A1}'; // 💡
const FIRE = '\u{1F525}'; // 🔥
const TONES = {
	grey: { light: ['#f3f2fa', '#6b6b8f'], dark: ['#201f48', '#8e8bb5'] },
	blue: { light: ['#e3ecf7', '#2f5e8e'], dark: ['#16304a', '#8db4da'] },
	yellow: { light: ['#faedb8', '#8a6d00'], dark: ['#3a3416', '#f3d053'] },
	red: { light: ['#fbe3e1', '#a83a35'], dark: ['#4a1f1d', '#f2a19c'] },
} as const;

let page: Page;
let browser: Browser;
let partner: Page;
let partnerUser = '';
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
		for (const pw of [PW, RESET_PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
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

interface DTO {
	id: string;
	title: string;
	revision: number;
	access: string;
	doc: { type: 'doc'; content: NodeJson[] };
}
interface NodeJson {
	type: string;
	attrs?: Record<string, unknown>;
	content?: NodeJson[];
	text?: string;
}
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const docOf = (...content: unknown[]) => ({ type: 'doc', content });
const calloutNode = (tone: string, emoji: string, ...content: unknown[]) => ({
	type: 'callout',
	attrs: { emoji, tone },
	content,
});
const headingNode = (level: number, text: string) => ({
	type: 'heading',
	attrs: { level },
	content: [{ type: 'text', text }],
});

async function makePage(title: string, content?: unknown[]): Promise<DTO> {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: DTO }).page;
	made.push(created.id);
	if (content) {
		const saved = await api(page, 'PATCH', `/api/pages/${created.id}`, {
			revision: 1,
			doc: docOf(...content),
		});
		expect(saved.status, JSON.stringify(saved.json)).toBe(200);
	}
	return created;
}
async function getPage(p: Page, id: string): Promise<DTO> {
	const r = await api(p, 'GET', `/api/pages/${id}`);
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return (r.json as { page: DTO }).page;
}
/** the last doc the server holds (autosave is 600 ms; poll until it matches) */
async function docWhere(id: string, ok: (d: NodeJson[]) => boolean): Promise<NodeJson[]> {
	let content: NodeJson[] = [];
	await expect
		.poll(
			async () => {
				content = (await getPage(page, id)).doc.content;
				return ok(content);
			},
			{ message: 'the page save never reached the server' },
		)
		.toBe(true);
	return content;
}
/** one autosave PATCH for this page finishes with 200 */
async function waitSaved(id: string) {
	await docWhere(id, () => true);
}

const editor = () => page.getByLabel('Page content');
const saveState = () => page.locator('.pagev .state');

/** type a slash query into the focused block (a "/" starts the menu only at a line start or after a space) */
async function slash(query: string, arrows = 0) {
	await page.keyboard.press('Home');
	await page.keyboard.type('/' + query, { delay: 40 });
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	for (let i = 0; i < arrows; i++) await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
}

/** a repo file as text, whether the runner's cwd is app/ or the repo root */
function repoText(rel: string): string {
	const file = [join(process.cwd(), rel), join(process.cwd(), '..', rel)].find((f) => existsSync(f));
	expect(file, rel).toBeTruthy();
	return readFileSync(file!, 'utf8');
}

function hexToRgb(hex: string): string {
	const h = hex.replace('#', '');
	const n = Number.parseInt(h, 16);
	return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
const styleOf = (locator: Locator) =>
	locator.evaluate((n) => {
		const s = getComputedStyle(n);
		return {
			bg: s.backgroundColor,
			bar: s.borderLeftColor,
			barWidth: s.borderLeftWidth,
			radius: s.borderTopLeftRadius,
			paddingTop: s.paddingTop,
		};
	});
/** the account's stored theme is what hydration applies: set it, reload, then read tokens/colours */
async function forceTheme(theme: 'light' | 'dark') {
	const r = await api(page, 'PATCH', '/api/me/prefs', { themeMode: theme });
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	await page.reload();
	await expect(editor()).toBeVisible();
	await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** click on the first characters of a block, not the empty space to the right of its text */
async function clickText(locator: Locator) {
	const box = await locator.boundingBox();
	expect(box).not.toBeNull();
	await page.mouse.click(box!.x + 8, box!.y + box!.height / 2);
	// ProseMirror syncs a DOM selection on selectionchange; typing before it lands keeps the doc-start
	// selection (a NodeSelection on a first atom) and would replace it
	await page.waitForTimeout(150);
}

/** card 29: the callout tone now lives in the block's ⋮⋮ menu, not the desk toolbar select */
async function pickTone(name: string) {
	const callout = page.locator('.pm > .callout').first();
	await callout.hover();
	const i = await callout.evaluate((n) => Array.from(n.parentElement!.children).indexOf(n));
	await page.locator(`.gutter .bh[data-i="${i}"]`).click();
	await page.getByRole('menu', { name: 'Block actions' }).getByRole('menuitem', { name: 'Colour' }).click();
	await page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem', { name, exact: true }).click();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser: b }) => {
	browser = b;
	page = await (await b.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
	if (partner) await partner.context().close();
});

test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: /callout inserts a Yellow 💡 callout — 10 px rounded, 3 px tone bar, tone fill, emoji top-left, holding paragraphs and lists', async () => {
	const p = await makePage(PREFIX + 'C1');
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();
	await forceTheme('light');

	await editor().click();
	await slash('callout');
	const callout = page.locator('.callout');
	await expect(callout).toHaveCount(1);
	await expect(callout).toHaveAttribute('data-tone', 'yellow');

	// the box: rounded 10 px, a 3 px left bar in the tone ink, the tone background
	const st = await styleOf(callout);
	expect(st.radius).toBe('10px');
	expect(st.barWidth).toBe('3px');
	expect(st.bg).toBe(hexToRgb('#faedb8'));
	expect(st.bar).toBe(hexToRgb('#8a6d00'));

	// the default emoji, at the top-left of the box, above the content
	const emoji = callout.locator('button.cal-emoji');
	await expect(emoji).toBeVisible();
	await expect(emoji).toHaveText(LIGHT);
	const [box, emojiBox, firstPara] = await Promise.all([
		callout.boundingBox(),
		emoji.boundingBox(),
		callout.locator('.cal-c > p').first().boundingBox(),
	]);
	expect(box && emojiBox && firstPara).toBeTruthy();
	expect(emojiBox!.x - box!.x).toBeLessThan(16);
	expect(emojiBox!.y).toBeLessThan(firstPara!.y);

	// holds paragraphs and lists
	await callout.locator('.cal-c > p').click();
	await page.keyboard.type('Callout paragraph', { delay: 20 });
	await page.keyboard.press('Enter');
	await page.keyboard.type('- list item in callout', { delay: 40 });
	await expect(callout.locator('ul > li')).toHaveText('list item in callout');
	await expect(callout).toContainText('Callout paragraph');
	const content = await docWhere(p.id, (d) => d.some((n) => n.type === 'callout'));
	const co = content.find((n) => n.type === 'callout')!;
	expect(co.attrs).toMatchObject({ emoji: LIGHT, tone: 'yellow' });
	expect(co.content!.map((n) => n.type)).toEqual(['paragraph', 'bulletList']);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: Grey/Blue/Yellow/Red render the DESIGN light/dark pairs from new token pairs, and THEME.md lists them', async () => {
	const themes = ['light', 'dark'] as const;
	const p = await makePage(
		PREFIX + 'C2',
		Object.keys(TONES).map((tone) => calloutNode(tone, LIGHT, para(tone))),
	);
	await page.goto(`/pages/${p.id}`);
	const callouts = page.locator('.callout');
	await expect(callouts).toHaveCount(4);
	await expect(editor()).toBeVisible();

	for (const theme of themes) {
		await forceTheme(theme);
		const tokens = await page.evaluate(() => {
			const cs = getComputedStyle(document.documentElement);
			return Object.fromEntries(
				['grey', 'blue', 'yellow', 'red'].map((t) => [
					t,
					[cs.getPropertyValue(`--callout-${t}-bg`).trim(), cs.getPropertyValue(`--callout-${t}-bar`).trim()],
				]),
			) as Record<string, [string, string]>;
		});
		let i = 0;
		for (const [tone, pair] of Object.entries(TONES)) {
			const expected = pair[theme];
			// the token pair exists for this theme with the DESIGN hex values
			expect(tokens[tone]!.map((v) => v.toLowerCase())).toEqual([...expected]);
			const st = await styleOf(callouts.nth(i));
			const c = callouts.nth(i);
			await expect(c).toHaveAttribute('data-tone', tone);
			expect(st.bg, `${theme} ${tone} bg`).toBe(hexToRgb(expected[0]!));
			expect(st.bar, `${theme} ${tone} bar`).toBe(hexToRgb(expected[1]!));
			i++;
		}
	}
	await forceTheme('light');

	// the token table in docs/THEME.md carries the same pairs
	const md = repoText('docs/THEME.md').toLowerCase();
	for (const [tone, pair] of Object.entries(TONES)) {
		expect(md, tone).toContain(`--callout-${tone}-bg`);
		expect(md, tone).toContain(pair.light[0]!);
		expect(md, tone).toContain(pair.light[1]!);
		expect(md, tone).toContain(pair.dark[0]!);
		expect(md, tone).toContain(pair.dark[1]!);
	}

	// no colour is hard-coded outside the pairs: app.css defines each pair once in :root and once in
	// :root[data-theme='dark'], the callout CSS uses those tokens, and the node view names no colour
	const css = repoText('app/src/app.css');
	const darkAt = css.indexOf(":root[data-theme='dark']");
	expect(darkAt).toBeGreaterThan(0);
	const scopes = { light: css.slice(0, darkAt), dark: css.slice(darkAt) } as const;
	for (const [tone, pair] of Object.entries(TONES)) {
		for (const kind of ['bg', 'bar'] as const) {
			const name = `--callout-${tone}-${kind}`;
			for (const theme of themes) {
				const want = pair[theme][kind === 'bg' ? 0 : 1];
				const decls = [...scopes[theme].matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g'))].map((m) =>
					m[1]!.trim().toLowerCase(),
				);
				expect(decls, `${name} ${theme}`).toEqual([want]);
			}
		}
	}
	const editorSrc = repoText('app/src/lib/editor/PageEditor.svelte');
	const calloutRules = [...editorSrc.matchAll(/\.doc :global\(\.callout[^{]*\{[^}]*\}/g)].map((m) => m[0]);
	expect(calloutRules.length).toBeGreaterThanOrEqual(5); // the box, its four tones and the emoji chrome
	for (const rule of calloutRules) expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
	for (const tone of Object.keys(TONES)) {
		const rule = calloutRules.find((r) => r.includes(`.callout[data-tone='${tone}']`));
		expect(rule, tone).toBeTruthy();
		expect(rule).toContain(`--cal-bg: var(--callout-${tone}-bg)`);
		expect(rule).toContain(`--cal-bar: var(--callout-${tone}-bar)`);
	}
	// the callout node view and the tone values it writes are colour-free too
	expect(repoText('app/src/lib/editor/extensions.svelte.ts')).not.toMatch(
		/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i,
	);
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: the callout block menu offers exactly the four tones, saves, and the tone survives reload', async () => {
	const p = await makePage(PREFIX + 'C3');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('callout');
	await page.locator('.callout .cal-c > p').click();

	await page.locator('.pm > .callout').hover();
	const i = await page
		.locator('.pm > .callout')
		.evaluate((n) => Array.from(n.parentElement!.children).indexOf(n));
	const handle = page.locator(`.gutter .bh[data-i="${i}"]`);
	await expect(handle).toBeVisible();
	await handle.click();
	const menu = page.getByRole('menu', { name: 'Block actions' });
	await menu.getByRole('menuitem', { name: 'Colour' }).click();
	const tones = page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem');
	await expect(tones).toHaveCount(4);
	expect(await tones.allInnerTexts()).toEqual(['Grey', 'Blue', 'Yellow', 'Red']);

	for (const name of ['Grey', 'Blue', 'Yellow', 'Red'] as const) {
		if (name !== 'Grey') {
			await handle.click();
			await menu.getByRole('menuitem', { name: 'Colour' }).click();
		}
		await page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem', { name, exact: true }).click();
		await expect(page.locator('.callout')).toHaveAttribute('data-tone', name.toLowerCase());
	}
	await pickTone('Blue');
	const content = await docWhere(p.id, (d) => d.find((n) => n.type === 'callout')?.attrs?.tone === 'blue');
	expect(content.find((n) => n.type === 'callout')!.attrs).toMatchObject({
		emoji: LIGHT,
		tone: 'blue',
	});

	await page.reload();
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'blue');
	// only the four documented values are written
	const tone = (await getPage(page, p.id)).doc.content.find((n) => n.type === 'callout')!.attrs!.tone;
	expect(['grey', 'blue', 'yellow', 'red']).toContain(tone);
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: the callout emoji opens the icon picker; the picked emoji is stored in the attrs and survives reload', async () => {
	const p = await makePage(PREFIX + 'C4');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('callout');
	await page.locator('.callout button.cal-emoji').click();

	const picker = page.getByRole('dialog', { name: 'Icon' });
	await expect(picker).toBeVisible();
	await expect(picker.locator('.cell')).toHaveCount(40);
	await picker.locator('.cell', { hasText: FIRE }).click();
	await expect(picker).toHaveCount(0);
	await expect(page.locator('.callout button.cal-emoji')).toHaveText(FIRE);

	await docWhere(p.id, (d) => d.find((n) => n.type === 'callout')?.attrs?.emoji === FIRE);
	await page.reload();
	await expect(page.locator('.callout button.cal-emoji')).toHaveText(FIRE);
	const emoji = (await getPage(page, p.id)).doc.content.find((n) => n.type === 'callout')!.attrs!.emoji;
	expect(emoji).toBe(FIRE);
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: /toggle inserts a closed summary + body with a 24 px chevron, a 24 px indented body and the empty-body line', async () => {
	const p = await makePage(PREFIX + 'C5');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('toggle');

	const tog = page.locator('.tog');
	await expect(tog).toHaveCount(1);
	await expect(tog).toHaveAttribute('data-open', 'false'); // starts closed
	const chev = tog.locator('.tog-chev');
	await expect(chev).toBeVisible();
	await expect(chev).toHaveText('\u25B8'); // ▸
	const box = await chev.boundingBox();
	expect(Math.round(box!.width)).toBe(24);
	expect(Math.round(box!.height)).toBe(24);

	// summary line first, body second; the closed body is not shown
	const parts = tog.locator('.tog-c > *');
	await expect(parts).toHaveCount(2);
	await expect(parts.first()).toHaveJSProperty('tagName', 'P');
	expect(await parts.nth(1).evaluate((n) => getComputedStyle(n).display)).toBe('none');
	// body indented 24 px
	expect(await parts.nth(1).evaluate((n) => getComputedStyle(n).marginLeft)).toBe('24px');

	// the chevron opens it and the empty body says what to do
	await chev.click();
	await expect(tog).toHaveAttribute('data-open', 'true');
	expect(await parts.nth(1).evaluate((n) => getComputedStyle(n).display)).not.toBe('none');
	await expect(tog.locator('.tog-empty')).toHaveText('Empty toggle. Type or drop blocks inside.');
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: the toggle open state is saved in the node attrs, so a reload restores exactly the saved state', async () => {
	const p = await makePage(PREFIX + 'C6');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('toggle');
	await page.locator('.tog .tog-c > p').first().click();
	await page.keyboard.type('Saved summary', { delay: 20 });
	// open through the chevron (the body is hidden while closed)
	await page.locator('.tog-chev').click();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await page.locator('.tog .tog-c > p').nth(1).click();
	await page.keyboard.type('Saved body', { delay: 20 });
	await docWhere(p.id, (d) => d.find((n) => n.type === 'toggle')?.attrs?.open === true);

	await page.reload();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.tog')).toContainText('Saved body');
	await expect(page.locator('.tog-chev')).toHaveAttribute('aria-expanded', 'true');

	// close it, save, reload: closed stays closed
	await page.locator('.tog-chev').click();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'false');
	await docWhere(p.id, (d) => d.find((n) => n.type === 'toggle')?.attrs?.open === false);
	await page.reload();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'false');
	await expect(page.locator('.tog-chev')).toHaveAttribute('aria-expanded', 'false');
	expect(
		await page
			.locator('.tog .tog-c > p')
			.nth(1)
			.evaluate((n) => getComputedStyle(n).display),
	).toBe('none');
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: Enter on the summary toggles instead of splitting; the chevron is a button with aria-expanded and a name', async () => {
	const p = await makePage(PREFIX + 'C7');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('toggle');
	const tog = page.locator('.tog');
	const summary = tog.locator('.tog-c > p').first();
	await summary.click();
	await page.keyboard.type('Keyboard summary', { delay: 20 });

	// a real button, named by its summary
	const chev = tog.locator('.tog-chev');
	expect(await chev.evaluate((n) => n.tagName)).toBe('BUTTON');
	await expect(chev).toHaveAttribute('aria-expanded', 'false');
	await expect(chev).toHaveAttribute('aria-label', 'Expand Keyboard summary');

	// Enter opens it and the summary line stays one line (two paragraphs in the toggle, not three)
	await summary.click();
	await expect(editor()).toBeFocused(); // keys land on the body until PM has the caret
	await page.keyboard.press('End');
	// the caret must stay in the summary paragraph: ArrowRight at the end of the text walked it into
	// the body, and Enter then split the body instead of toggling the summary
	await expect
		.poll(() =>
			page.evaluate(() => {
				const s = document.querySelector('.tog-c > p');
				const a = getSelection()?.anchorNode;
				return !!s && !!a && s.contains(a);
			}),
		)
		.toBe(true);
	await page.keyboard.press('Enter');
	await expect(tog).toHaveAttribute('data-open', 'true');
	await expect(tog.locator('.tog-c > p')).toHaveCount(2);
	await expect(summary).toHaveText('Keyboard summary');
	await expect(chev).toHaveAttribute('aria-label', 'Collapse Keyboard summary');
	await expect(chev).toHaveText('\u25BE'); // ▾

	// Enter again closes it, still without splitting
	await summary.click();
	await expect(editor()).toBeFocused();
	await page.keyboard.press('End');
	await expect
		.poll(() =>
			page.evaluate(() => {
				const s = document.querySelector('.tog-c > p');
				const a = getSelection()?.anchorNode;
				return !!s && !!a && s.contains(a);
			}),
		)
		.toBe(true);
	await page.keyboard.press('Enter');
	await expect(tog).toHaveAttribute('data-open', 'false');
	await expect(tog.locator('.tog-c > p')).toHaveCount(2);
	await expect(chev).toHaveAttribute('aria-label', 'Expand Keyboard summary');

	// and the doc holds the boolean state, not a split summary
	const content = await docWhere(p.id, (d) => d.find((n) => n.type === 'toggle')?.attrs?.open === false);
	const t = content.find((n) => n.type === 'toggle')!;
	expect(t.attrs!.open).toBe(false);
	expect(t.content!.map((n) => n.type)).toEqual(['paragraph', 'paragraph']);
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: /toc lists H1–H3 at 0/16/32 px on --ground under "On this page", updates live, and a row scrolls its heading in', async () => {
	const p = await makePage(PREFIX + 'C8', [
		{ type: 'toc' },
		headingNode(1, 'Alpha'),
		para('between'),
		headingNode(2, 'Beta'),
		para('after beta'),
		headingNode(3, 'Gamma'),
		{ type: 'paragraph' },
	]);
	await page.goto(`/pages/${p.id}`);
	await forceTheme('light');
	const toc = page.locator('.toc');
	await expect(toc.locator('.toc-title')).toHaveText('On this page');
	await expect(toc).toHaveCSS('background-color', hexToRgb('#f3f2fa')); // --ground, light

	// H1 / H2 / H3 indented 0 / 16 / 32
	const rows = toc.locator('.toc-row');
	await expect(rows).toHaveCount(3);
	expect(await rows.evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.level))).toEqual([
		'1',
		'2',
		'3',
	]);
	expect(await rows.evaluateAll((ns) => ns.map((n) => getComputedStyle(n).paddingLeft))).toEqual([
		'0px',
		'16px',
		'32px',
	]);
	expect(await rows.allInnerTexts()).toEqual(['Alpha', 'Beta', 'Gamma']);

	// live as headings are typed
	const h2 = page.locator('.doc .pm h2');
	await clickText(h2);
	await page.keyboard.press('End');
	await page.keyboard.type(' live', { delay: 25 });
	await expect(rows.nth(1)).toHaveText('Beta live');

	// live as a paragraph is turned into a heading
	const tail = page.locator('.doc .pm > p').last();
	await clickText(tail);
	await page.keyboard.press('Home');
	await page.keyboard.type('# Converted', { delay: 40 });
	await expect(page.locator('.doc .pm h1', { hasText: 'Converted' })).toHaveCount(1);
	await expect(rows).toHaveCount(4);
	await expect(rows.nth(3)).toHaveText('Converted');

	// live as headings are reordered (Alt+ArrowUp moves the current block)
	await clickText(page.locator('.doc .pm h1', { hasText: 'Converted' }));
	await page.keyboard.press('Alt+ArrowUp');
	await expect(rows.nth(2)).toHaveText('Converted');
	expect(await page.locator('.doc .pm h1').allInnerTexts()).toEqual(['Alpha', 'Converted']);

	// empty: a TOC with no headings says so
	const empty = await makePage(PREFIX + 'C8 empty');
	await page.goto(`/pages/${empty.id}`);
	await editor().click();
	await slash('toc');
	await expect(page.locator('.toc-empty')).toHaveText('Add headings to fill this');
	await expect(page.locator('.toc-row')).toHaveCount(0);

	// clicking a row scrolls that heading into view
	const deep = [{ type: 'toc' } as unknown];
	for (let i = 0; i < 60; i++) deep.push(para('filler ' + i));
	deep.push(headingNode(2, 'Deep heading'));
	const scroller = await makePage(PREFIX + 'C8 scroll', deep);
	await page.goto(`/pages/${scroller.id}`);
	const heading = page.getByRole('heading', { name: 'Deep heading' });
	await expect(page.locator('.toc-row')).toHaveText('Deep heading');
	const before = await heading.boundingBox();
	expect(before!.y).toBeGreaterThan(page.viewportSize()!.height);
	await page.locator('.toc-row').click();
	await expect
		.poll(async () => {
			const b = await heading.boundingBox();
			return b!.y >= 0 && b!.y < page.viewportSize()!.height - 40;
		})
		.toBe(true);
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: the slash menu has exactly Callout/Toggle/Table of contents with their hint lines; filter, arrows, Enter and Esc work', async () => {
	const p = await makePage(PREFIX + 'C9');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await page.keyboard.type('/');
	const list = page.getByRole('listbox', { name: 'Insert block' });
	await expect(list).toBeVisible();

	const texts = await list.getByRole('option').allInnerTexts();
	const three = texts.filter((t) => /^(Callout|Toggle|Table of contents)\b/.test(t));
	expect(three, texts.join(' | ')).toHaveLength(3);
	expect(three).toContain(`Callout\nHighlight a note`);
	expect(three).toContain('Toggle\nHide details under a line');
	expect(three).toContain("Table of contents\nList this page's headings");

	// filtering: "cal" leaves only Callout
	await page.keyboard.type('cal', { delay: 30 });
	await expect(list.getByRole('option')).toHaveCount(1);
	await expect(list.getByRole('option').first()).toContainText('Callout');
	// Esc closes the menu and leaves typed text alone
	await page.keyboard.press('Escape');
	await expect(list).toHaveCount(0);
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');

	// arrows move the selection and Enter inserts the selected entry (Heading 2)
	await page.keyboard.type('/heading', { delay: 30 });
	await expect(list.getByRole('option')).toHaveCount(3);
	await expect(list.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('ArrowDown');
	await expect(list.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('Enter');
	await expect(list).toHaveCount(0);
	await expect(page.locator('.doc .pm h2')).toHaveCount(1);

	// one of the three, picked by its query word: /toc inserts the table of contents
	await page.locator('.doc .pm h2').click();
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await slash('toc');
	await expect(page.locator('.toc')).toHaveCount(1);
});

// ---- C12 ---------------------------------------------------------------------------------------------------
test('C12 desktop: callout + list, toggle with a body and TOC all survive save → reload with tone, emoji and open intact, none dropped', async () => {
	const p = await makePage(PREFIX + 'C12', [para('para A'), para('para B'), para('para C')]);
	await page.goto(`/pages/${p.id}`);
	await expect(editor()).toBeVisible();

	// callout with text + a list
	await page.locator('.doc .pm > p', { hasText: 'para A' }).click();
	await slash('callout');
	await page.locator('.callout .cal-c > p').click();
	await page.keyboard.type('Callout text', { delay: 20 });
	await page.keyboard.press('Enter');
	await page.keyboard.type('- callout list item', { delay: 40 });
	// a picked emoji and a non-default tone
	await page.locator('.callout button.cal-emoji').click();
	await page.getByRole('dialog', { name: 'Icon' }).locator('.cell', { hasText: FIRE }).click();
	await page.locator('.callout .cal-c > p').first().click();
	await pickTone('Red');

	// toggle with a summary and a body, opened
	await page.locator('.doc .pm > p', { hasText: 'para B' }).click();
	await slash('toggle');
	await page.locator('.tog .tog-c > p').first().click();
	await page.keyboard.type('Toggle summary', { delay: 20 });
	await page.locator('.tog-chev').click();
	await page.locator('.tog .tog-c > p').nth(1).click();
	await page.keyboard.type('Hidden body', { delay: 20 });

	// TOC
	await page.locator('.doc .pm > p', { hasText: 'para C' }).click();
	await slash('toc');
	await expect(page.locator('.toc')).toHaveCount(1);

	// save, reload, everything is still there
	const saved = await docWhere(
		p.id,
		(d) =>
			d.some((n) => n.type === 'callout' && n.attrs?.tone === 'red' && n.attrs?.emoji === FIRE) &&
			d.some((n) => n.type === 'toggle' && n.attrs?.open === true) &&
			d.some((n) => n.type === 'toc'),
	);
	expect(saved.filter((n) => ['callout', 'toggle', 'toc'].includes(n.type)).map((n) => n.type)).toEqual([
		'callout',
		'toggle',
		'toc',
	]);

	await page.reload();
	await expect(page.locator('.callout')).toHaveCount(1);
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'red');
	await expect(page.locator('.callout button.cal-emoji')).toHaveText(FIRE);
	await expect(page.locator('.callout')).toContainText('Callout text');
	await expect(page.locator('.callout ul > li')).toHaveText('callout list item');
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.tog')).toContainText('Toggle summary');
	await expect(page.locator('.tog')).toContainText('Hidden body');
	await expect(page.locator('.toc .toc-title')).toHaveText('On this page');

	// no dropped block and no "unknown block" error
	expect(
		await page
			.locator('.doc .pm > *')
			.evaluateAll((ns) => ns.map((n) => n.getAttribute('data-tone') !== null || n.className)),
	).toHaveLength(saved.length);
	await expect(page.locator('.toast.error')).toHaveCount(0);
	await expect(page.locator('.pagev')).not.toContainText('unknown');
});

// ---- C14 ---------------------------------------------------------------------------------------------------
test('C14 desktop: Ctrl+Z on the page is the editor undo (the callout goes), writes no journal row and shows no toast', async () => {
	const p = await makePage(PREFIX + 'C14');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('callout');
	await expect(page.locator('.callout')).toHaveCount(1);
	await waitSaved(p.id);

	const dir = process.env.E2E_DIR;
	expect(dir, 'E2E_DIR').toBeTruthy();
	const journal = () => {
		const db = new Database(join(dir!, 'app.db'), { readonly: true });
		try {
			return (db.prepare('SELECT count(*) AS n FROM undo_actions').get() as { n: number }).n;
		} finally {
			db.close();
		}
	};
	const before = journal();
	await editor().click();
	await page.keyboard.press('Control+z');
	await expect(page.locator('.callout')).toHaveCount(0);
	await expect(page.locator('.toast')).toHaveCount(0);
	await page.waitForTimeout(900); // a queued autosave, if any, would land here
	expect(journal()).toBe(before);
	await page.reload();
	await expect(page.locator('.callout')).toHaveCount(0);
});

// ---- C15 ---------------------------------------------------------------------------------------------------
test('C15 desktop: empty states, "Save failed · Retry" keeps the text, and a view-only share renders all three read-only', async () => {
	// empty: the TOC line and the open empty toggle placeholder
	const p = await makePage(PREFIX + 'C15');
	await page.goto(`/pages/${p.id}`);
	await editor().click();
	await slash('toc');
	await expect(page.locator('.toc-empty')).toHaveText('Add headings to fill this');
	await page.locator('.doc .pm > p').last().click();
	await slash('callout');
	await expect(page.locator('.callout')).toHaveCount(1);
	await page.locator('.doc .pm > p').last().click();
	await slash('toggle');
	await page.locator('.tog-chev').click();
	await expect(page.locator('.tog-empty')).toHaveText('Empty toggle. Type or drop blocks inside.');

	// error: a rejected save keeps the text and offers Retry; Retry saves it
	await page.locator('.tog .tog-c > p').first().click();
	await page.keyboard.type('Survives failure', { delay: 20 });
	await expect(page.locator('.tog')).toContainText('Survives failure');
	const blocksBefore = (await getPage(page, p.id)).doc.content;
	const fail = (url: URL) => url.pathname === `/api/pages/${p.id}`;
	await page.route(fail, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'boom', message: 'Blind18 save failed.' } }),
				})
			: route.continue(),
	);
	try {
		await page.keyboard.type(' now', { delay: 20 });
		await expect(page.getByRole('button', { name: 'Save failed \u00b7 Retry' })).toBeVisible();
		await expect(page.locator('.tog')).toContainText('Survives failure now'); // the text is still here
		// the server still holds the last good save: the two blocks, without the failed words
		const stored = (await getPage(page, p.id)).doc.content;
		expect(stored).toEqual(blocksBefore);
		expect(JSON.stringify(stored)).not.toContain('Survives failure now');
	} finally {
		await page.unroute(fail);
	}
	await page.getByRole('button', { name: 'Save failed \u00b7 Retry' }).click();
	await expect(saveState()).toContainText('Saved');
	await docWhere(p.id, (d) => JSON.stringify(d).includes('Survives failure now'));
	// the saved toggle is still open (the state is part of the doc, not a view toggle)
	const savedToggle = (await getPage(page, p.id)).doc.content.find((n) => n.type === 'toggle')!;
	expect(savedToggle.attrs!.open).toBe(true);

	// offline: the existing page save state (offline badge + "Save failed · Retry") keeps the text, and the
	// retry after going back online saves it
	await clickText(page.locator('.callout .cal-c > p'));
	await page.keyboard.press('End');
	await page.context().setOffline(true);
	await expect(page.locator('.offline')).toBeVisible();
	await expect(page.locator('.offline')).toContainText("changes aren't saved");
	await page.keyboard.type(' offline', { delay: 20 });
	await expect(page.getByRole('button', { name: 'Save failed \u00b7 Retry' })).toBeVisible();
	await expect(page.locator('.callout')).toContainText(' offline'); // still in the editor
	await page.context().setOffline(false);
	await expect(page.locator('.offline')).toHaveCount(0);
	// nothing reached the server while offline
	expect(JSON.stringify((await getPage(page, p.id)).doc.content)).not.toContain(' offline');
	await page.getByRole('button', { name: 'Save failed \u00b7 Retry' }).click();
	await expect(saveState()).toContainText('Saved');
	await docWhere(p.id, (d) => JSON.stringify(d).includes(' offline'));

	// close it before sharing, so the shared page proves the viewer can expand it
	await page.locator('.tog-chev').click();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'false');
	await docWhere(p.id, (d) => d.find((n) => n.type === 'toggle')?.attrs?.open === false);

	// loading: the page shell is server-rendered with no skeleton; the three blocks mount on the client
	const noJs = await browser.newContext({
		javaScriptEnabled: false,
		storageState: await page.context().storageState(),
		viewport: { width: 1440, height: 900 },
	});
	try {
		const shell = await noJs.newPage();
		await shell.goto(`/pages/${p.id}`);
		// the authenticated page shell comes from the server (no JS needed): breadcrumbs, title field, menu
		await expect(shell.locator('.pagev .bar')).toBeVisible();
		await expect(shell.locator('.pagev .crumbs')).toContainText('Pages');
		await expect(shell.locator('.pagev .bar').getByRole('button', { name: 'Page menu' })).toBeVisible();
		await expect(shell.getByLabel('Page title')).toBeAttached();
		await expect(shell.locator('.pagev .state')).toHaveText(''); // no save state before the editor mounts
		const body = shell.locator('.doc');
		await expect(body).toBeAttached();
		expect(await body.evaluate((n) => n.childElementCount)).toBe(0); // empty until the client mounts
		expect((await body.innerText()).trim()).toBe('');
		await expect(shell.locator('.callout, .tog, .toc')).toHaveCount(0);
		await expect(shell.locator('[class*="skeleton"], [aria-busy="true"]')).toHaveCount(0);
	} finally {
		await noJs.close();
	}

	// view-only: a partner sees all three, the toggle still expands, but no emoji picker and no tone action
	partnerUser = `b18${Date.now().toString(36).slice(-8)}`;
	partner = await (
		await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
	).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		await expect(page.locator('[role="status"] code').first()).toBeVisible();
		const code = (await page.locator('[role="status"] code').first().innerText()).trim();
		expect(code).toMatch(/^INV-/);
		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind18 partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		// the welcome tour covers the page for a new account; skip it server-side so it cannot intercept taps
		await partner.evaluate(async () => {
			await fetch('/api/me/prefs', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ tourState: 'skipped' }),
			});
		});
	} finally {
		await inviteOnly(); // leave the shared e2e DB invite-only
	}
	expect(
		(await api(page, 'POST', `/api/shares/page/${p.id}`, { username: partnerUser, permission: 'view' }))
			.status,
	).toBe(200);
	await partner.goto(`/pages/${p.id}`);
	await expect(partner.getByText('Shared with you \u00b7 view only')).toBeVisible();
	await expect(partner.locator('.callout')).toHaveCount(1);
	// the emoji shows, but there is no picker entry and no tone action
	await expect(partner.locator('.callout button.cal-emoji')).toBeHidden();
	await expect(partner.locator('.callout [role="img"].cal-emoji')).toBeVisible();
	await partner.locator('.callout [role="img"].cal-emoji').click();
	await expect(partner.getByRole('dialog', { name: 'Icon' })).toHaveCount(0);
	await expect(partner.locator('.tog')).toHaveCount(1);
	await expect(partner.locator('.toc')).toHaveCount(1);
	// D-V4-24 moved the tone control into the ⋮⋮ menu: a view-only page has no handle/menu, so no tone row
	await expect(partner.locator('.gutter .bh, .bhmenu')).toHaveCount(0);
	await expect(partner.getByRole('menuitem', { name: 'Colour' })).toHaveCount(0);
	await expect(partner.locator('.tog')).toHaveAttribute('data-open', 'false');
	await partner.locator('.tog-chev').click();
	await expect(partner.locator('.tog')).toHaveAttribute('data-open', 'true'); // expands for the viewer
});
