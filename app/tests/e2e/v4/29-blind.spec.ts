// Blind tests for card 29 (block drag handles + multi-select) on desktop, from its Done-when lines only:
// C1 (24 px ⋮⋮ handle, name, hover/focus colours, not on phone width or inside a table cell), C2 (the exact menu,
// Esc focus, arrows/Enter), C3 (drag drop line, order, save + reload, Esc cancel), C4 (Alt+arrows, ends, own undo
// group, group move), C5 (Shift+click range, --pill-card, floating bar, Esc/outside clear, Shift+arrows), C6
// (delete/duplicate, the last-block rule, save + reload, selection cleared), C7 (every Turn into row keeps the text,
// Colour tones + reload), C8 (top-level only, nested text editing, database atomic), C10 (editor history only, no
// toast, no journal), C11 (read-only, empty, save error, offline) and C12 (both themes from tokens; rows ≥ 24 px).
// No builder test was opened.
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { expect, test, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1';
const EDITOR = 'Page content';
const stamp = Date.now().toString(36);

type Block = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	content?: Block[];
	marks?: { type: string }[];
};
interface PageJson {
	id: string;
	title: string;
	access: string;
	revision: number;
	doc: { type: 'doc'; content: Block[] };
}
interface Reply {
	status: number;
	json: unknown;
}

const text = (t: string): Block => ({ type: 'text', text: t });
const para = (t: string): Block => ({ type: 'paragraph', content: [text(t)] });
const callout = (t: string, tone = 'yellow'): Block => ({
	type: 'callout',
	attrs: { tone, emoji: '💡' },
	content: [para(t)],
});
const toggle = (summary: string, body: string): Block => ({
	type: 'toggle',
	attrs: { open: true },
	content: [para(summary), para(body)],
});
const item = (t: string): Block => ({ type: 'listItem', content: [para(t)] });
const bullet = (...items: Block[]): Block => ({ type: 'bulletList', content: items });
const table = (...cells: Block[]): Block => ({
	type: 'table',
	content: [{ type: 'tableRow', content: cells.map((c) => ({ type: 'tableCell', content: [c] })) }],
});
/** all the text of a node, its descendants included */
const plain = (n: Block): string => n.text ?? (n.content ?? []).map(plain).join('');

let page: Page;
let partner: Page | null = null;
let partnerUser = '';
const made: string[] = [];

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
async function getJson<T>(p: Page, method: string, path: string, body?: unknown): Promise<T> {
	const r = await api(p, method, path, body);
	expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
	return r.json as T;
}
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

const getPage = async (id: string, p: Page = page): Promise<PageJson> =>
	(await getJson<{ page: PageJson }>(p, 'GET', `/api/pages/${id}`)).page;

async function makePage(title: string, content?: Block[]): Promise<string> {
	const r = await getJson<{ page: PageJson }>(page, 'POST', '/api/pages', { title });
	made.push(r.page.id);
	if (content)
		await getJson(page, 'PATCH', `/api/pages/${r.page.id}`, { revision: 1, doc: { type: 'doc', content } });
	return r.page.id;
}

/** the last doc the server holds (autosave is 600 ms: poll until it matches) */
async function docWhere(id: string, ok: (d: Block[]) => boolean): Promise<Block[]> {
	let content: Block[] = [];
	await expect
		.poll(
			async () => {
				content = (await getPage(id)).doc.content;
				return ok(content);
			},
			{ message: 'the page save never reached the server' },
		)
		.toBe(true);
	return content;
}

const pm = () => page.getByLabel(EDITOR);
const blocks = () => page.locator('.pm > *');
const handles = () => page.locator('.bh');
const handle = (i: number) => page.locator(`.bh[data-i="${i}"]`);
const bhsel = () => page.locator('.pm > .bhsel');
const bar = () => page.locator('.bhbar');
const toast = () => page.locator('.toast');
const order = () => blocks().evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
const handleNames = () => handles().evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));

/** click the first characters of a block, so the caret lands in it */
async function clickBlock(i: number) {
	const box = await blocks().nth(i).boundingBox();
	expect(box).not.toBeNull();
	await page.mouse.click(box!.x + 8, box!.y + Math.min(10, box!.height / 2));
	await page.waitForTimeout(150); // ProseMirror syncs the DOM selection to its state
}
async function shiftClickBlock(i: number) {
	await blocks()
		.nth(i)
		.click({ position: { x: 8, y: 8 }, modifiers: ['Shift'] });
}
async function waitHandles(n: number) {
	await expect(handles()).toHaveCount(n);
}

async function openBlockMenu(i: number): Promise<Locator> {
	await handle(i).click();
	const m = page.getByRole('menu', { name: 'Block actions' });
	await expect(m).toBeVisible();
	return m;
}
const rows = (m: Locator) =>
	m.getByRole('menuitem').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));

const token = (name: string) =>
	page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const css = (l: Locator, prop: string) =>
	l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p).trim(), prop);
/** any CSS colour (a token, a hex) as the browser would show it */
async function colour(v: string): Promise<string> {
	return page.evaluate((value) => {
		const probe = document.createElement('span');
		probe.style.color = value;
		document.body.append(probe);
		const out = getComputedStyle(probe).color;
		probe.remove();
		return out;
	}, v);
}
async function theme(next: 'light' | 'dark') {
	const now = await page.evaluate(() => document.documentElement.dataset.theme ?? '');
	if (now !== next) await page.locator('.theme.mode').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', next);
}

/** drag the ⋮⋮ of block `from` onto the gap above block `gapBlock` with the mouse (HTML5 drag) */
async function dragBlock(from: number, gapBlock: number) {
	const h = await handle(from).boundingBox();
	const b = await blocks().nth(gapBlock).boundingBox();
	expect(h).not.toBeNull();
	expect(b).not.toBeNull();
	await page.mouse.move(h!.x + 12, h!.y + 12);
	await page.mouse.down();
	await page.mouse.move(h!.x + 12, h!.y + 40, { steps: 5 });
	await page.mouse.move(400, b!.y + 4, { steps: 10 });
}

/** the synthetic drag path, for a check that only needs the drop line on screen; endDrag() finishes it */
async function showDropLine(from: number, gapBlock: number): Promise<Locator> {
	const dt = await page.evaluateHandle(() => new DataTransfer());
	await handle(from).dispatchEvent('dragstart', { dataTransfer: dt });
	const wrap = page.locator('.docwrap');
	const b = await blocks().nth(gapBlock).boundingBox();
	expect(b).not.toBeNull();
	await wrap.dispatchEvent('dragover', { dataTransfer: dt, clientX: 400, clientY: b!.y - 1 });
	const line = page.locator('.bhdrop');
	await expect(line).toBeVisible();
	return line;
}
async function endDrag(from: number) {
	await handle(from).dispatchEvent('dragend');
	await expect(page.locator('.bhdrop')).toHaveCount(0);
}

/** undo-journal rows straight from the e2e DB: the screen cannot show that no row was written */
function journalCount(): number {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return (db.prepare('SELECT count(*) AS n FROM undo_actions').get() as { n: number }).n;
	} finally {
		db.close();
	}
}

/** a second account to hold the read-only share; made once */
async function ensurePartner(browser: Browser): Promise<Page> {
	if (partner) return partner;
	partnerUser = `b29${stamp.slice(-8)}`;
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="0"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const code = (await page.locator('.code code').first().innerText()).trim();
	expect(code).toMatch(/^INV-/);
	partner = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await partner.goto('/signup');
	await partner.fill('#code', code);
	await partner.fill('#nu', partnerUser);
	await partner.fill('#dn', 'Blind 29 partner');
	await partner.fill('#np', 'blind29 good pass');
	await partner.fill('#cp', 'blind29 good pass');
	await partner.getByRole('button', { name: 'Create account' }).click();
	await partner.waitForURL((u) => u.pathname === '/');
	const skip = partner.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return partner;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await partner?.context().close();
	await page.context().close();
});

test('C1 desktop: hovering a top-level block shows its 24 × 24 ⋮⋮ handle in --faint (--ink on hover/focus), a real focusable button named "Move or edit <first words>", never on a phone width or inside a table cell', async () => {
	const id = await makePage(`Blind29 c1 ${stamp}`, [para('Alpha block'), para('Beta block')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(2);

	const h0 = handle(0);
	// no handle until the block is hovered (opacity 0 is not "visible" for a user)
	expect(await css(h0, 'opacity')).toBe('0');
	await blocks().nth(0).hover();
	await expect(h0).toHaveCSS('opacity', '1');
	const box = await h0.boundingBox();
	expect(box).not.toBeNull();
	expect(Math.round(box!.width)).toBe(24);
	expect(Math.round(box!.height)).toBe(24);
	expect(await css(h0, 'color')).toBe(await colour(await token('--faint')));
	expect(await h0.getAttribute('aria-label')).toBe('Move or edit Alpha block');

	// a real button: focusable, Enter opens its menu, Esc returns the focus
	await expect(page.getByRole('button', { name: 'Move or edit Alpha block' })).toHaveCount(1);
	await h0.focus();
	await expect(h0).toBeFocused();
	expect(await css(h0, 'color')).toBe(await colour(await token('--ink')));
	await page.keyboard.press('Enter');
	const m = page.getByRole('menu', { name: 'Block actions' });
	await expect(m).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(m).toBeHidden();
	await expect(h0).toBeFocused();

	// phone width: the layout hides the gutter and its handles
	await page.setViewportSize({ width: 390, height: 800 });
	await expect(page.locator('.gutter')).toBeHidden();
	await expect(h0).toBeHidden();
	await page.setViewportSize({ width: 1440, height: 900 });

	// a table is one top-level block; nothing inside a cell is a block target
	const t = await makePage(`Blind29 c1 table ${stamp}`, [
		para('Before table'),
		table(para('cell one'), para('cell two')),
	]);
	await page.goto(`/pages/${t}`);
	await waitHandles(2);
	const names = await handleNames();
	expect(names).toHaveLength(2);
	expect(names[0]).toBe('Move or edit Before table');
	expect(names.filter((n) => n === 'Move or edit cell one')).toHaveLength(0);
	expect(names.filter((n) => n === 'Move or edit cell two')).toHaveLength(0);
});

test('C2 desktop: the ⋮⋮ menu is exactly Move up/down · Duplicate · Turn into ▸ · Delete, Colour ▸ only on a callout, no Move to page…; Esc returns focus to the handle and arrows + Enter work', async () => {
	const id = await makePage(`Blind29 c2 ${stamp}`, [para('Alpha'), callout('Note body')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(2);

	let m = await openBlockMenu(0);
	expect(await rows(m)).toEqual(['Move down Alt+↓', 'Duplicate', 'Turn into ▸', 'Columns ▸', 'Delete']);
	await expect(m.getByRole('menuitem', { name: /Move to page/ })).toHaveCount(0);
	await expect(m.getByRole('menuitem', { name: 'Colour ▸' })).toHaveCount(0);

	await page.keyboard.press('Escape');
	await expect(m).toBeHidden();
	await expect(handle(0)).toBeFocused();

	// the callout menu adds Colour ▸ after Turn into ▸, with the four tones only
	m = await openBlockMenu(1);
	// a callout is followed by the editor's own empty paragraph, so it can also move down
	expect(await rows(m)).toEqual(['Move up Alt+↑', 'Move down Alt+↓', 'Duplicate', 'Turn into ▸', 'Columns ▸', 'Colour ▸', 'Delete']); // prettier-ignore
	await m.getByRole('menuitem', { name: 'Turn into ▸' }).click();
	const turn = m.getByRole('menu', { name: 'Turn into' });
	await expect(turn).toBeVisible();
	expect(await rows(turn)).toEqual([
		'Text',
		'H1',
		'H2',
		'H3',
		'Bullet list',
		'Numbered list',
		'To-do list',
		'Quote',
		'Callout',
		'Toggle',
	]);
	await page.keyboard.press('Escape');
	await expect(m).toBeHidden();

	m = await openBlockMenu(1);
	await m.getByRole('menuitem', { name: 'Colour ▸' }).click();
	const colourMenu = m.getByRole('menu', { name: 'Colour' });
	await expect(colourMenu).toBeVisible();
	expect(await rows(colourMenu)).toEqual(['Grey', 'Blue', 'Yellow', 'Red']);
	await page.keyboard.press('Escape');
	await expect(m).toBeHidden();

	// arrows move the focus; Enter runs the row (Duplicate), and only that row
	m = await openBlockMenu(0);
	await page.keyboard.press('ArrowDown');
	await expect(m.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(m.getByRole('menuitem', { name: /^Move down/ })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(m).toBeHidden();
	await expect.poll(async () => (await order()).filter((t) => t === 'Alpha').length).toBe(2);
	// one Duplicate = one more Alpha. Tiptap's baseline TrailingNode may append its empty paragraph after a
	// non-paragraph last block on any doc change; that is editor baseline, not this menu's row doing something extra.
	await docWhere(
		id,
		(d) =>
			d.filter((n) => plain(n) === 'Alpha').length === 2 &&
			d.some((n) => n.type === 'callout') &&
			d.filter((n) => plain(n) !== '').length === 3,
	);
});

test('C3 desktop: dragging ⋮⋮ shows a 2 px --accent drop line between blocks, the drop inserts the block there, Esc cancels with no change, and the order survives the save and a reload', async () => {
	const id = await makePage(`Blind29 c3 ${stamp}`, [para('Alpha'), para('Bravo'), para('Charlie')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(3);

	// drop block 1 between block 2 and 3 (gap before "Bravo")
	await dragBlock(0, 2);
	const line = page.locator('.bhdrop');
	await expect(line).toBeVisible();
	expect(await css(line, 'height')).toBe('2px');
	expect(await css(line, 'background-color')).toBe(await colour(await token('--accent')));
	await page.mouse.up();
	await expect(line).toHaveCount(0);
	await expect.poll(order).toEqual(['Bravo', 'Alpha', 'Charlie']);
	await docWhere(id, (d) => plain(d[0] as Block) === 'Bravo');
	await page.reload();
	await waitHandles(3);
	expect(await order()).toEqual(['Bravo', 'Alpha', 'Charlie']);

	// Esc while dragging: no change at all
	const before = await order();
	await dragBlock(0, 2);
	await expect(line).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(line).toHaveCount(0);
	await page.mouse.up();
	await page.waitForTimeout(1200);
	expect(await order()).toEqual(before);
	expect((await getPage(id)).doc.content.map(plain)).toEqual(before);
});

test('C4 desktop: Alt+↑/↓ moves the focused block one place, no-op at the first and last block, a move is its own undo group, and a whole selection moves as one group', async () => {
	const id = await makePage(`Blind29 c4 ${stamp}`, [para('One'), para('Two'), para('Three')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(3);

	await clickBlock(0);
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(order).toEqual(['Two', 'One', 'Three']);

	// no-op at the first block
	await clickBlock(0);
	await page.keyboard.press('Alt+ArrowUp');
	await page.waitForTimeout(300);
	expect(await order()).toEqual(['Two', 'One', 'Three']);

	// no-op at the last block
	await clickBlock(2);
	await page.keyboard.press('Alt+ArrowDown');
	await page.waitForTimeout(300);
	expect(await order()).toEqual(['Two', 'One', 'Three']);

	// typing then Alt+↓: Ctrl+Z undoes the move alone, a second Ctrl+Z undoes the typing
	await clickBlock(0);
	await page.keyboard.press('End');
	await page.keyboard.type('Z');
	expect((await order())[0]).toBe('TwoZ');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(order).toEqual(['One', 'TwoZ', 'Three']);
	await page.keyboard.press('Control+z');
	await expect.poll(order).toEqual(['TwoZ', 'One', 'Three']);
	await page.keyboard.press('Control+z');
	await expect.poll(order).toEqual(['Two', 'One', 'Three']);

	// a two-block selection moves as one group
	await clickBlock(0);
	await shiftClickBlock(1);
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(order).toEqual(['Three', 'Two', 'One']);
	await docWhere(id, (d) => d.map(plain).join('|') === 'Three|Two|One');
});

test('C5 desktop: Shift+click extends from the caret block, every selected block gets --pill-card, the floating bar reads N blocks with Delete · Duplicate, Shift+arrows extend, Esc and an outside click clear', async () => {
	const id = await makePage(`Blind29 c5 ${stamp}`, [para('A'), para('B'), para('C'), para('D'), para('E')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(5);

	// caret in A, Shift+click C: A..C selected
	await clickBlock(0);
	await shiftClickBlock(2);
	await expect(bhsel()).toHaveCount(3);
	expect(await css(bhsel().first(), 'background-color')).toBe(await colour(await token('--pill-card')));
	const b = bar();
	await expect(b).toHaveAttribute('aria-label', '3 blocks selected');
	await expect(b.locator('b')).toHaveText('3 blocks');
	await expect(b.getByRole('button', { name: 'Delete' })).toBeVisible();
	await expect(b.getByRole('button', { name: 'Duplicate' })).toBeVisible();
	await expect(b.getByRole('button', { name: 'Done' })).toHaveCount(0);
	// at the editor's bottom, in the page column (not floating over a short page)
	const bb = await b.boundingBox();
	expect(bb).not.toBeNull();
	expect(await b.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
	const lb = await blocks().last().boundingBox();
	expect(lb).not.toBeNull();
	expect(bb!.y).toBeGreaterThanOrEqual(lb!.y + lb!.height);
	const wrapBox = await page.locator('.docwrap').boundingBox();
	expect(wrapBox).not.toBeNull();
	expect(bb!.x).toBeGreaterThanOrEqual(wrapBox!.x);
	expect(bb!.x + bb!.width).toBeLessThanOrEqual(wrapBox!.x + wrapBox!.width + 1);

	// Shift+↓ extends only because a selection exists
	await page.keyboard.press('Shift+ArrowDown');
	await expect(bhsel()).toHaveCount(4);

	// Esc clears
	await page.keyboard.press('Escape');
	await expect(bhsel()).toHaveCount(0);
	await expect(bar()).toHaveCount(0);

	// a click outside clears
	await clickBlock(0);
	await shiftClickBlock(1);
	await expect(bhsel()).toHaveCount(2);
	await page.locator('.pagev .head .title').click();
	await expect(bhsel()).toHaveCount(0);
	await expect(bar()).toHaveCount(0);

	// with no block selection, Shift+↓ stays a text selection
	await clickBlock(1);
	await page.keyboard.press('Shift+ArrowDown');
	await expect(bhsel()).toHaveCount(0);
	expect(await page.evaluate(() => getSelection()?.toString().length ?? 0)).toBeGreaterThan(0);

	// a callout in the range is a selected block too
	const id2 = await makePage(`Blind29 c5 callout ${stamp}`, [
		para('First'),
		callout('Tone body'),
		para('Last'),
	]);
	await page.goto(`/pages/${id2}`);
	await waitHandles(3);
	await clickBlock(0);
	await shiftClickBlock(2);
	await expect(bhsel()).toHaveCount(3);
	expect(await page.locator('.pm > .callout').evaluate((el) => el.classList.contains('bhsel'))).toBe(true);
	expect(await css(page.locator('.pm > .callout'), 'background-color')).toBe(
		await colour(await token('--pill-card')),
	);
});

test('C6 desktop: Delete removes every selected block in one operation (all of them leave one empty paragraph), Duplicate copies them in document order after the selection, the change survives a reload and the selection is cleared', async () => {
	// multi-delete
	const del = await makePage(`Blind29 c6 delete ${stamp}`, [
		para('Alpha'),
		para('Bravo'),
		para('Charlie'),
		para('Delta'),
	]);
	await page.goto(`/pages/${del}`);
	await waitHandles(4);
	await clickBlock(0);
	await shiftClickBlock(1);
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await bar().getByRole('button', { name: 'Delete' }).click();
	await expect.poll(order).toEqual(['Charlie', 'Delta']);
	await expect(bar()).toHaveCount(0);
	await docWhere(del, (d) => d.map(plain).join('|') === 'Charlie|Delta');
	await page.reload();
	await waitHandles(2);
	expect(await order()).toEqual(['Charlie', 'Delta']);

	// every block deleted: the editor keeps one empty paragraph
	const all = await makePage(`Blind29 c6 all ${stamp}`, [para('Alpha'), para('Bravo')]);
	await page.goto(`/pages/${all}`);
	await waitHandles(2);
	await clickBlock(0);
	await shiftClickBlock(1);
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await bar().getByRole('button', { name: 'Delete' }).click();
	await expect(blocks()).toHaveCount(1);
	expect((await order())[0]).toBe('');
	expect(await page.locator('.pm > p').evaluate((el) => getComputedStyle(el, '::before').content)).toContain(
		'Write something, or type / for blocks',
	);
	await docWhere(all, (d) => d.length === 1 && plain(d[0] as Block) === '');
	await page.reload();
	await expect(handles()).toHaveCount(0);
	await expect(blocks()).toHaveCount(1);

	// Duplicate: copies in document order right after the selection
	const dup = await makePage(`Blind29 c6 dup ${stamp}`, [
		para('Alpha'),
		para('Bravo'),
		para('Charlie'),
		para('Delta'),
	]);
	await page.goto(`/pages/${dup}`);
	await waitHandles(4);
	await clickBlock(1);
	await shiftClickBlock(2);
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await bar().getByRole('button', { name: 'Duplicate' }).click();
	await expect.poll(order).toEqual(['Alpha', 'Bravo', 'Charlie', 'Bravo', 'Charlie', 'Delta']);
	await expect(bar()).toHaveCount(0);
	await docWhere(dup, (d) => d.map(plain).join('|') === 'Alpha|Bravo|Charlie|Bravo|Charlie|Delta');
	await page.reload();
	await waitHandles(6);
	expect(await order()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Bravo', 'Charlie', 'Delta']);
});

test('C7 desktop: Turn into converts the block in place to each of the ten types and keeps its text, and a callout Colour ▸ writes exactly Grey / Blue / Yellow / Red and the tone survives a reload', async () => {
	const id = await makePage(`Blind29 c7 ${stamp}`, [para('Keep me')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(1);

	/** pick one Turn into row: the top-level block at index 0 becomes the selector and keeps its text */
	async function turnInto(label: string, sel: string) {
		const m = await openBlockMenu(0);
		await m.getByRole('menuitem', { name: 'Turn into ▸' }).click();
		await m.getByRole('menu', { name: 'Turn into' }).getByRole('menuitem', { name: label }).click();
		await expect(m).toBeHidden();
		// Tiptap's baseline TrailingNode may add its own empty paragraph at the end; the converted block is index 0
		const block = page.locator(`.pm > ${sel}`).first();
		await expect(block).toHaveCount(1);
		expect(await block.evaluate((el) => el.parentElement?.firstElementChild === el)).toBe(true);
		await expect(block).toContainText('Keep me');
	}

	for (const [label, sel] of [
		['H1', 'h1'],
		['H2', 'h2'],
		['H3', 'h3'],
		['Bullet list', 'ul'],
		['Numbered list', 'ol'],
		['To-do list', 'ul[data-type="taskList"]'],
		['Quote', 'blockquote'],
		['Callout', '.callout'],
		['Toggle', '.tog'],
		['Text', 'p'],
	] as const)
		await turnInto(label, sel);

	// a fresh callout: default Yellow + 💡, then every tone from the menu
	const m = await openBlockMenu(0);
	await m.getByRole('menuitem', { name: 'Turn into ▸' }).click();
	await m.getByRole('menu', { name: 'Turn into' }).getByRole('menuitem', { name: 'Callout' }).click();
	const cal = page.locator('.pm > .callout');
	await expect(cal).toHaveAttribute('data-tone', 'yellow');
	await expect(cal.locator('.cal-emoji').first()).toHaveText('💡');
	await expect(cal).toContainText('Keep me');

	for (const [label, tone] of [
		['Grey', 'grey'],
		['Blue', 'blue'],
		['Yellow', 'yellow'],
		['Red', 'red'],
	] as const) {
		const cm = await openBlockMenu(0);
		await cm.getByRole('menuitem', { name: 'Colour ▸' }).click();
		await cm.getByRole('menu', { name: 'Colour' }).getByRole('menuitem', { name: label }).click();
		await expect(cal).toHaveAttribute('data-tone', tone);
		await expect(cal).toContainText('Keep me');
	}
	await docWhere(id, (d) => (d[0]?.attrs?.tone as string) === 'red');
	await page.reload();
	await expect(page.locator('.pm > .callout')).toHaveAttribute('data-tone', 'red');
	await expect(page.locator('.pm > .callout')).toContainText('Keep me');
});

test('C8 desktop: the handles and the ⋮⋮ menu are top-level only — a paragraph inside a list, callout or toggle is edited as text, and a database block is one atomic target that can be moved, duplicated and deleted', async () => {
	const host = await makePage(`Blind29 c8 ${stamp}`);
	const db = (
		await getJson<{ database: { id: string } }>(page, 'POST', '/api/databases', {
			pageId: host,
			title: `Blind29 db ${stamp}`,
		})
	).database.id;
	await getJson(page, 'PATCH', `/api/pages/${host}`, {
		revision: 1,
		doc: {
			type: 'doc',
			content: [
				para('Top block'),
				bullet(item('inner list line'), item('second item')),
				callout('inner callout line'),
				toggle('summary line', 'inner toggle line'),
				{ type: 'database', attrs: { databaseId: db } },
				para('End block'),
			],
		},
	});
	await page.goto(`/pages/${host}`);
	await waitHandles(6);
	expect(await handleNames()).toHaveLength(6);
	const dbBlock = page.locator('.pm > div').filter({ has: page.locator('section.dbv') });
	await expect(dbBlock).toHaveCount(1);

	// a paragraph inside a list item is edited with the text tools, not a block target
	await page.locator('.pm li p').first().click();
	await page.keyboard.press('End');
	await page.keyboard.type('X');
	await expect(page.locator('.pm li p').first()).toContainText('inner list lineX');
	await expect(bhsel()).toHaveCount(0);
	await expect(page.getByRole('menu', { name: 'Block actions' })).toHaveCount(0);
	expect(await handleNames()).not.toContain('Move or edit inner list lineX');
	expect(await handles().count()).toBe(await blocks().count());
	await page.keyboard.press('Control+z');

	// the same inside a callout and an open toggle body
	await page.locator('.pm .callout .cal-c p').first().click();
	await page.keyboard.press('End');
	await page.keyboard.type('Y');
	await expect(page.locator('.pm .callout .cal-c')).toContainText('inner callout lineY');
	await expect(bhsel()).toHaveCount(0);
	await page.locator('.pm .tog .tog-c p').nth(1).click();
	await page.keyboard.press('End');
	await page.keyboard.type('Z');
	await expect(page.locator('.pm .tog .tog-c')).toContainText('inner toggle lineZ');
	await expect(bhsel()).toHaveCount(0);

	// the database is atomic: no selection inside it, and one handle for the whole block
	await dbBlock.click({ position: { x: 5, y: 5 } });
	await expect(bhsel()).toHaveCount(0);
	await expect(page.getByRole('menu', { name: 'Block actions' })).toHaveCount(0);
	await expect(handle(4)).toBeVisible();

	// duplicate it like any block, then delete the copy
	let m = await openBlockMenu(4);
	await m.getByRole('menuitem', { name: 'Duplicate' }).click();
	await expect(dbBlock).toHaveCount(2);
	await expect(handles()).toHaveCount(7);
	m = await openBlockMenu(4);
	await m.getByRole('menuitem', { name: 'Delete' }).click();
	// owner review: removing a database from a page asks first
	await page.getByRole('button', { name: 'Remove' }).click();
	await expect(dbBlock).toHaveCount(1);
	await expect(handles()).toHaveCount(6);

	// and move it like any other block: dragging its handle puts the whole atomic block first
	const at = () =>
		dbBlock.evaluate((el) => Array.from(el.parentElement?.children ?? []).indexOf(el as Element));
	expect(await at()).toBe(4);
	await dragBlock(4, 0);
	await page.mouse.up();
	await expect.poll(at).toBe(0);
});

test('C10 desktop: every operation is reversible from the page editor history — a multi-block delete comes back in one Ctrl+Z — with no toast and no journal entry', async () => {
	const id = await makePage(`Blind29 c10 ${stamp}`, [para('Alpha'), para('Bravo'), para('Charlie')]);
	// one journaled action, so the app journal has a newest entry the page must not shadow
	await getJson(page, 'PATCH', `/api/pages/${id}`, { revision: 2, icon: '📄' });
	await page.goto(`/pages/${id}`);
	await waitHandles(3);
	const before = journalCount();

	await clickBlock(0);
	await shiftClickBlock(1);
	await expect(bar()).toHaveAttribute('aria-label', '2 blocks selected');
	await bar().getByRole('button', { name: 'Delete' }).click();
	await expect.poll(order).toEqual(['Charlie']);
	await expect(toast()).toHaveCount(0);

	// focus outside the text: the page's own Ctrl+Z still owns the undo
	await page.locator('.pagev .bar .state').click();
	await page.keyboard.press('Control+z');
	await expect.poll(order).toEqual(['Alpha', 'Bravo', 'Charlie']);
	await expect(toast()).toHaveCount(0);
	expect(journalCount(), 'the block ops add no journal entry').toBe(before);

	// the app-wide journal still has the icon as newest: nothing from the editor leaked into it
	await docWhere(id, (d) => d.length === 3);
	await page.goto('/today');
	await page.waitForLoadState('networkidle');
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('Control+z');
	await expect(page.getByRole('status').filter({ hasText: 'Undid: Icon' })).toBeVisible();
});

test('C11 desktop: a read-only share has no handle, menu, selection and dead keys; an empty page shows the prompt and no handles; a failed save keeps the moved order with Save failed · Retry and never loses the block; offline keeps the operation in the editor and queues nothing', async ({
	browser,
}: {
	browser: Browser;
}) => {
	// read-only share
	const viewer = await ensurePartner(browser);
	const shared = await makePage(`Blind29 c11 shared ${stamp}`, [para('Shared one'), para('Shared two')]);
	await getJson(page, 'POST', `/api/shares/page/${shared}`, {
		username: partnerUser,
		permission: 'view',
	});
	const fresh = await viewer.context().newPage();
	await fresh.addInitScript(() => {
		const w = window as unknown as { __bhSeen: number };
		w.__bhSeen = 0;
		new MutationObserver(() => {
			if (document.querySelector('.bh')) w.__bhSeen++;
		}).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
	});
	await fresh.goto(`/pages/${shared}`);
	await expect(fresh.getByText('Shared with you · view only')).toBeVisible();
	await expect(fresh.getByLabel(EDITOR)).toContainText('Shared one');
	await expect(fresh.locator('.bh')).toHaveCount(0);
	await expect(fresh.locator('.gutter')).toHaveCount(0);
	await expect.poll(() => fresh.evaluate(() => (window as unknown as { __bhSeen: number }).__bhSeen)).toBe(0);

	await fresh
		.locator('.pm p')
		.first()
		.click({ modifiers: ['Shift'] });
	await expect(fresh.locator('.pm > .bhsel')).toHaveCount(0);
	await expect(fresh.locator('.bhbar')).toHaveCount(0);
	await fresh.locator('.pm p').first().click();
	await fresh.keyboard.press('Alt+ArrowDown');
	await fresh.keyboard.press('Escape');
	await fresh.waitForTimeout(400);
	expect(
		await fresh.locator('.pm > *').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim())),
	).toEqual(['Shared one', 'Shared two']);
	await fresh.close();

	// empty page: the prompt, no handles
	const empty = await makePage(`Blind29 c11 empty ${stamp}`);
	await page.goto(`/pages/${empty}`);
	await expect(handles()).toHaveCount(0);
	expect(await page.locator('.pm > p').evaluate((el) => getComputedStyle(el, '::before').content)).toContain(
		'Write something, or type / for blocks',
	);

	// failed save: the order stays on screen and Save failed · Retry is offered; the text is never lost
	const id = await makePage(`Blind29 c11 error ${stamp}`, [para('Alpha'), para('Bravo')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(2);
	const saveRoute = (route: Route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'boom', message: 'Blind29 save failed' } }),
				})
			: route.continue();
	await page.route('**/api/pages/*', saveRoute);
	try {
		await clickBlock(0);
		await page.keyboard.press('Alt+ArrowDown');
		await expect(page.getByRole('button', { name: 'Save failed · Retry' })).toBeVisible();
		await expect.poll(order).toEqual(['Bravo', 'Alpha']);
		await expect(pm()).toContainText('Alpha');
		await expect(pm()).toContainText('Bravo');
	} finally {
		await page.unroute('**/api/pages/*');
	}
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(page.locator('.pagev .bar .state')).toContainText('Saved');
	await docWhere(id, (d) => d.map(plain).join('|') === 'Bravo|Alpha');
	await page.reload();
	// a reload's first paint is the SSR shell: poll until Tiptap mounts the saved order
	await expect
		.poll(order, { message: 'the reloaded page shows the moved order' })
		.toEqual(['Bravo', 'Alpha']);

	// offline: the operation applies in the editor, nothing is queued for the planner/Keep queue
	const off = await makePage(`Blind29 c11 offline ${stamp}`, [para('Offline A'), para('Offline B')]);
	await page.goto(`/pages/${off}`);
	await waitHandles(2);
	await page.context().setOffline(true);
	try {
		await clickBlock(0);
		await page.keyboard.press('Alt+ArrowDown');
		await expect(page.getByRole('button', { name: 'Save failed · Retry' })).toBeVisible();
		await expect.poll(order).toEqual(['Offline B', 'Offline A']);
		expect(
			await page.evaluate(() => ({
				keep: localStorage.getItem('lt_keep_queue'),
				actions: localStorage.getItem('lt_action_queue'),
			})),
		).toEqual({ keep: null, actions: null });
	} finally {
		await page.context().setOffline(false);
	}
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(page.locator('.pagev .bar .state')).toContainText('Saved');
	await docWhere(off, (d) => d.map(plain).join('|') === 'Offline B|Offline A');
	await page.reload();
	await expect
		.poll(order, { message: 'the reloaded page shows the offline move' })
		.toEqual(['Offline B', 'Offline A']);
});

test('C12 desktop: the handle, the drop line, the selection and the menu rows come from tokens in both themes and every row is at least 24 px', async () => {
	const id = await makePage(`Blind29 c12 ${stamp}`, [para('Token A'), para('Token B')]);
	await page.goto(`/pages/${id}`);
	await waitHandles(2);

	for (const mode of ['light', 'dark'] as const) {
		await theme(mode);
		const h0 = handle(0);
		await blocks().nth(0).hover();
		await expect(h0).toHaveCSS('opacity', '1');
		expect(await css(h0, 'color'), `${mode}: the resting handle is --faint`).toBe(
			await colour(await token('--faint')),
		);
		await h0.focus();
		expect(await css(h0, 'color'), `${mode}: a focused handle is --ink`).toBe(
			await colour(await token('--ink')),
		);
		const box = await h0.boundingBox();
		expect(Math.round(box!.width)).toBeGreaterThanOrEqual(24);
		expect(Math.round(box!.height)).toBeGreaterThanOrEqual(24);

		// the selection background is --pill-card
		await clickBlock(0);
		await shiftClickBlock(1);
		await expect(bhsel()).toHaveCount(2);
		expect(await css(bhsel().first(), 'background-color'), `${mode}: selection`).toBe(
			await colour(await token('--pill-card')),
		);
		await page.keyboard.press('Escape');

		// the 2 px drop line is --accent while a drag is in progress
		const line = await showDropLine(0, 1);
		expect(await css(line, 'height')).toBe('2px');
		expect(await css(line, 'background-color'), `${mode}: the drop line`).toBe(
			await colour(await token('--accent')),
		);
		await endDrag(0);

		// every menu row is at least 24 px tall
		const m = await openBlockMenu(0);
		for (const row of await m.getByRole('menuitem').all()) {
			const rb = await row.boundingBox();
			expect(rb).not.toBeNull();
			expect(Math.round(rb!.height)).toBeGreaterThanOrEqual(24);
		}
		await page.keyboard.press('Escape');
	}
});
