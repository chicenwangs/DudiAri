// Blind tests for card 21 (2-hop local graph) on desktop, from its Done-when lines only:
// C1 (Local graph in the second ⋯ menu group; offered on an archived page and on a page shared with
// me; an unseen id stays 404), C2 (900 x 640 dialog, title, Nearby | Two steps out, Open full graph, close; Back
// closes it before the page and focus returns to ⋯), C5 (labels = icon + title, a node tap opens its
// page and closes the dialog), C6 (tokens, both themes), C7 (no sigma "no width" console error),
// C8 (loading, empty, error + Retry, offline), C9 (Open full graph + the full graph's Around scope),
// C11 (read-only: no journal, no toast). No builder test was opened.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind21 ';
const BOOKS = '\u{1F4DA}'; // books emoji

let page: Page;
let partner: Page | undefined;
let partnerUser = '';
const made: string[] = [];
const partnerMade: string[] = [];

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
}
interface GraphDTO {
	nodes: { id: string; title: string; icon: string | null; kind: string; archived: boolean }[];
	edges: { source: string; target: string; relation: string }[];
	truncated: boolean;
}
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const link = (pageId: string) => ({ type: 'pageLink', attrs: { pageId } });
const docOf = (...content: unknown[]) => ({ type: 'doc', content });

async function makePage(
	title: string,
	opts: { p?: Page; keep?: string[]; parentId?: string; icon?: string } = {},
): Promise<DTO> {
	const p = opts.p ?? page;
	const keep = opts.keep ?? made;
	const r = await api(p, 'POST', '/api/pages', { parentId: opts.parentId ?? null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: DTO }).page;
	keep.push(created.id);
	if (opts.icon) {
		const icon = await api(p, 'PATCH', `/api/pages/${created.id}`, { revision: 1, icon: opts.icon });
		expect(icon.status, JSON.stringify(icon.json)).toBe(200);
	}
	return created;
}
/** a page whose first block links `to` (one link edge) */
async function linkPage(from: string, to: string, p: Page = page) {
	const r = await api(p, 'PATCH', `/api/pages/${from}`, {
		revision: ((await api(p, 'GET', `/api/pages/${from}`)).json as { page: DTO & { revision: number } }).page
			.revision,
		doc: docOf(para(link(to))),
	});
	expect(r.status, JSON.stringify(r.json)).toBe(200);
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
	expect((await api(p, 'PATCH', '/api/me/prefs', { features: { graph: true } })).status).toBe(200);
}

function dbRows<T>(sql: string): T[] {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return db.prepare(sql).all() as T[];
	} finally {
		db.close();
	}
}
const journalCount = (): number => dbRows<{ n: number }>('SELECT count(*) AS n FROM undo_actions')[0]!.n;
const tableCount = (t: string): number => dbRows<{ n: number }>(`SELECT count(*) AS n FROM ${t}`)[0]!.n;

const pageMenu = (p: Page = page) => p.locator('.menu[role=menu]');
const localDialog = (p: Page = page) => p.getByRole('dialog', { name: /Links around/ });
const twinList = (p: Page = page) => localDialog(p).locator('ul.lg-nodes');
const toast = (p: Page = page) => p.locator('.toast');
const canvasBox = async (p: Page = page) => {
	const b = await localDialog(p).locator('.graph .canvas').boundingBox();
	if (!b) throw new Error('local graph canvas missing');
	return b;
};

/** decode a Chromium screenshot PNG (8-bit, colour type 2 or 6, no interlace) to one buffer of rows */
function decodePng(png: Buffer): { w: number; h: number; bpp: number; data: Buffer } {
	let p = 8;
	let w = 0;
	let h = 0;
	let colorType = 0;
	const idat: Buffer[] = [];
	while (p < png.length) {
		const len = png.readUInt32BE(p);
		const type = png.toString('ascii', p + 4, p + 8);
		const data = png.subarray(p + 8, p + 8 + len);
		if (type === 'IHDR') {
			w = data.readUInt32BE(0);
			h = data.readUInt32BE(4);
			colorType = data[9] as number;
		} else if (type === 'IDAT') idat.push(data);
		p += 12 + len;
	}
	const bpp = colorType === 6 ? 4 : 3;
	const raw = inflateSync(Buffer.concat(idat));
	const stride = w * bpp;
	const out = Buffer.alloc(h * stride);
	for (let y = 0; y < h; y++) {
		const f = raw[y * (stride + 1)] as number;
		const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
		const dst = out.subarray(y * stride, (y + 1) * stride);
		for (let i = 0; i < stride; i++) {
			const a = i >= bpp ? (dst[i - bpp] as number) : 0;
			const b = y > 0 ? (out[(y - 1) * stride + i] as number) : 0;
			const c = i >= bpp && y > 0 ? (out[(y - 1) * stride + i - bpp] as number) : 0;
			let v = src[i] as number;
			if (f === 1) v += a;
			else if (f === 2) v += b;
			else if (f === 3) v += (a + b) >> 1;
			else if (f === 4) {
				const pp = a + b - c;
				const pa = Math.abs(pp - a);
				const pb = Math.abs(pp - b);
				const pc = Math.abs(pp - c);
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			dst[i] = v & 255;
		}
	}
	return { w, h, bpp, data: out };
}

/** the round node dots sigma draws, matched against the active --ink / --quiet fills (labels included, edges not) */
function nodeDots(
	png: Buffer,
	palette: [number, number, number][],
): { x: number; y: number; area: number; color: string }[] {
	const { w, h, bpp, data } = decodePng(png);
	const hit = (i: number) => {
		const at = i * bpp;
		return palette.some(
			([r, g, b]) =>
				Math.abs((data[at] as number) - r) <= 4 &&
				Math.abs((data[at + 1] as number) - g) <= 4 &&
				Math.abs((data[at + 2] as number) - b) <= 4,
		);
	};
	const seen = new Uint8Array(w * h);
	const comps: { x: number; y: number; area: number; color: string }[] = [];
	for (let i = 0; i < w * h; i++) {
		if (!hit(i) || seen[i]) continue;
		const stack = [i];
		seen[i] = 1;
		let area = 0;
		let sx = 0;
		let sy = 0;
		let minX = w;
		let maxX = 0;
		let minY = h;
		let maxY = 0;
		const colors = new Map<string, number>();
		while (stack.length) {
			const j = stack.pop() as number;
			const x = j % w;
			const y = (j - x) / w;
			area++;
			sx += x;
			sy += y;
			minX = Math.min(minX, x);
			maxX = Math.max(maxX, x);
			minY = Math.min(minY, y);
			maxY = Math.max(maxY, y);
			const at = j * bpp;
			const c = `rgb(${data[at]}, ${data[at + 1]}, ${data[at + 2]})`;
			colors.set(c, (colors.get(c) ?? 0) + 1);
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
					const k = ny * w + nx;
					if (hit(k) && !seen[k]) {
						seen[k] = 1;
						stack.push(k);
					}
				}
		}
		const bw = maxX - minX + 1;
		const bh = maxY - minY + 1;
		// a node dot is round and filled; glyphs are thin and words are long
		if (area >= 40 && bw >= 7 && bh >= 7 && bw / bh > 0.6 && bw / bh < 1.6) {
			// the fill is the most common colour of the dot; anti-aliased edges are a minority
			const color = [...colors.entries()].sort((a, b) => b[1] - a[1])[0]![0];
			comps.push({ x: sx / area, y: sy / area, area, color });
		}
	}
	// biggest first: this page (16 px), then the 1-hop ring (9 px), then the 2-hop one (5 px)
	return comps.sort((a, b) => b.area - a.area);
}
/** the rgb a CSS token resolves to in the current theme */
const tokenRgb = (p: Page, name: string) =>
	p.evaluate((v) => {
		const probe = document.createElement('span');
		probe.style.color = `var(${v})`;
		document.body.append(probe);
		const c = getComputedStyle(probe).color;
		probe.remove();
		return c;
	}, name);
const rgbNum = (c: string) => (c.match(/\d+/g) ?? []).map(Number) as [number, number, number];
/** the account's stored theme is what hydration applies: set it before the load, never by DOM first */
async function setThemePref(p: Page, mode: 'light' | 'dark') {
	const r = await api(p, 'PATCH', '/api/me/prefs', { themeMode: mode });
	expect(r.status, JSON.stringify(r.json)).toBe(200);
}
/** light for the colour reads: pref -> load -> assert, so a stored dark theme cannot race the pin */
const pinLight = async (p: Page = page) => {
	await setThemePref(p, 'light');
	await p.reload();
	await expect(p.locator('html')).toHaveAttribute('data-theme', 'light');
};
/** node positions in page pixels: the screenshot of the canvas is decoded and matched back */
async function nodePoints(p: Page = page, palette: [number, number, number][] = []) {
	const b = await canvasBox(p);
	await p.waitForTimeout(2000); // the layout worker stops after ~1.5 s; positions settle
	const shot = await p.screenshot({ clip: b, scale: 'css' });
	return nodeDots(shot, palette).map((d) => ({ ...d, x: b.x + d.x, y: b.y + d.y }));
}

async function openPageMenu(p: Page = page) {
	await p.getByRole('button', { name: 'Page menu' }).click();
	await expect(pageMenu(p)).toBeVisible();
	return pageMenu(p);
}
async function openLocalGraph(p: Page = page) {
	const menu = await openPageMenu(p);
	await menu.getByRole('menuitem', { name: 'Show links around this page' }).click();
	await expect(localDialog(p)).toBeVisible();
	return localDialog(p);
}
/** wait until the graph answered and sigma has a canvas */
async function graphReady(p: Page = page) {
	await expect(localDialog(p).locator('.graph .canvas')).toBeVisible();
}
async function closeLocal(p: Page = page) {
	const dlg = localDialog(p);
	if (await dlg.count()) {
		await dlg.getByRole('button', { name: 'Close' }).click();
		await expect(dlg).toHaveCount(0);
	}
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	// service workers off: a route must hold the graph answer for the loading state
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});

test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	if (partner)
		for (const id of partnerMade.splice(0)) await api(partner, 'DELETE', `/api/pages/${id}`).catch(() => {});
});

test.afterAll(async () => {
	await api(page, 'PATCH', '/api/me/prefs', { features: { graph: false } }).catch(() => {});
	if (partner) await partner.context().close();
	await page.context().close();
});

/** a second account for the shared-page checks. Invite only: the open-sign-up route is capped per IP. */
async function ensurePartner() {
	if (partner) return partner;
	partnerUser = `b21${Date.now().toString(36).slice(-8)}`;
	partner = await (await page.context().browser()!.newContext()).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	await inviteOnly();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	await expect(page.locator('[role="status"] code').first()).toBeVisible();
	const code = (await page.locator('[role="status"] code').first().innerText()).trim();
	expect(code).toMatch(/^INV-/);
	await partner.goto('/signup');
	await partner.fill('#code', code);
	await partner.fill('#nu', partnerUser);
	await partner.fill('#dn', 'Blind partner');
	await partner.fill('#np', PW);
	await partner.fill('#cp', PW);
	await partner.getByRole('button', { name: 'Create account' }).click();
	await partner.waitForURL((u) => u.pathname === '/');
	const skip = partner.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await inviteOnly(); // leave the shared e2e DB invite-only
	return partner;
}

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: Local graph sits in the second menu group, is offered archived and shared, and an unseen id is a 404', async () => {
	const mine = await makePage(PREFIX + 'C1 my page');
	await page.goto(`/pages/${mine.id}`);
	await openPageMenu();
	const menu = pageMenu();
	await expect(menu.getByRole('menuitem', { name: 'Show links around this page' })).toBeVisible();
	// group order (DESIGN line 99): the first rule, then Duplicate, then Local graph, then Copy link
	const order = await menu.evaluate((m) =>
		Array.from(m.children).map((el) => (el.classList.contains('rule') ? '|' : (el.textContent ?? '').trim())),
	);
	const rule = order.indexOf('|');
	const duplicate = order.indexOf('Duplicate');
	const local = order.indexOf('Show links around this page');
	const copy = order.indexOf('Copy link');
	expect(rule, JSON.stringify(order)).toBeGreaterThanOrEqual(0);
	expect(duplicate, JSON.stringify(order)).toBeGreaterThan(rule);
	expect(local, JSON.stringify(order)).toBeGreaterThan(duplicate);
	expect(copy, JSON.stringify(order)).toBeGreaterThan(local);

	// it opens the dialog (read-only) and closes again
	await menu.getByRole('menuitem', { name: 'Show links around this page' }).click();
	await expect(localDialog()).toBeVisible();
	await closeLocal();

	// my archived page: offered, and the dialog works
	const archived = await makePage(PREFIX + 'C1 archived page');
	expect((await api(page, 'POST', `/api/pages/${archived.id}/archive`)).status).toBeLessThan(400);
	await page.goto(`/pages/${archived.id}`);
	await expect(page.getByText(/Archived. Hidden from the page list/)).toBeVisible();
	await openPageMenu();
	await expect(pageMenu().getByRole('menuitem', { name: 'Show links around this page' })).toBeVisible();
	await pageMenu().getByRole('menuitem', { name: 'Show links around this page' }).click();
	await expect(localDialog()).toBeVisible();
	await closeLocal();

	// a page shared with me: offered too
	const partnerPage = await ensurePartner();
	const shared = await makePage(PREFIX + 'C1 shared page', { p: partnerPage, keep: partnerMade });
	const privatePage = await makePage(PREFIX + 'C1 private page', { p: partnerPage, keep: partnerMade });
	const s = await api(partnerPage, 'POST', `/api/shares/page/${shared.id}`, {
		username: 'jeremy',
		permission: 'view',
	});
	expect(s.status, JSON.stringify(s.json)).toBe(200);
	await page.goto(`/pages/${shared.id}`);
	await expect(page.getByText('Shared with you · view only')).toBeVisible();
	await openPageMenu();
	await expect(pageMenu().getByRole('menuitem', { name: 'Show links around this page' })).toBeVisible();

	// a page id I cannot see stays a 404 for the page and for the endpoint
	const res = await page.goto(`/pages/${privatePage.id}`);
	expect(res?.status()).toBe(404);
	const g = await api(page, 'GET', `/api/graph?around=${privatePage.id}&depth=1`);
	expect(g.status, JSON.stringify(g.json)).toBe(404);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: a 900 x 640 dialog with title, Nearby | Two steps out, Open full graph and close; Back closes it before the page and focus returns to the menu button', async () => {
	const centre = await makePage(PREFIX + 'C2 page', { icon: BOOKS });
	const one = await makePage(PREFIX + 'C2 one hop');
	await linkPage(centre.id, one.id);

	await page.goto(`/pages/${centre.id}`);
	await openLocalGraph();
	await graphReady();

	const box = await localDialog().boundingBox();
	expect(box, 'dialog box').not.toBeNull();
	expect(Math.round(box!.width)).toBe(900);
	expect(Math.round(box!.height)).toBe(640);

	// top bar: "Links around <icon><title>", a Nearby | Two steps out segmented control, Open full graph, close
	const head = localDialog().getByRole('heading');
	await expect(head).toContainText('Links around');
	await expect(head).toContainText(centre.title);
	await expect(head).toContainText(BOOKS);
	const d1 = localDialog().getByRole('button', { name: 'Nearby' });
	const d2 = localDialog().getByRole('button', { name: 'Two steps out' });
	await expect(d1).toBeVisible();
	await expect(d2).toBeVisible();
	await expect(d2).toHaveAttribute('aria-pressed', 'true'); // D-V4-33: default 2
	await expect(d1).toHaveAttribute('aria-pressed', 'false');
	await expect(d1).toBeInViewport();
	await expect(d2).toBeInViewport();
	const seg = localDialog().getByRole('group', { name: 'Depth' });
	await expect(seg).toBeVisible();
	await expect(localDialog().getByRole('link', { name: 'Open full graph' })).toHaveAttribute(
		'href',
		'/pages/graph',
	);
	await expect(localDialog().getByRole('button', { name: 'Close' })).toBeVisible();

	// the depth control changes the segmented state (and re-reads the graph)
	await d1.click();
	await expect(d1).toHaveAttribute('aria-pressed', 'true');
	await expect(d2).toHaveAttribute('aria-pressed', 'false');
	await graphReady();

	// one history entry for the layer, so Back closes it before the page
	await expect
		.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.layer))
		.not.toBeUndefined();
	await page.goBack();
	await expect(localDialog()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${centre.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(centre.title);
	await expect
		.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
		.toBe('Page menu');
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: a node label is icon + title, depth 2 adds the second hop and never the third, and tapping a node opens its page and closes the dialog', async () => {
	const centre = await makePage(PREFIX + 'C5 centre', { icon: BOOKS });
	const one = await makePage(PREFIX + 'C5 one hop');
	const two = await makePage(PREFIX + 'C5 two hops');
	const three = await makePage(PREFIX + 'C5 three hops');
	await linkPage(centre.id, one.id);
	await linkPage(one.id, two.id);
	await linkPage(two.id, three.id);

	// the node data the canvas labels draw
	const g = (await api(page, 'GET', `/api/graph?around=${centre.id}&depth=2`)).json as GraphDTO;
	expect(g.nodes.map((n) => n.id).sort()).toEqual([centre.id, one.id, two.id].sort());
	expect(g.nodes.find((n) => n.id === centre.id)).toMatchObject({
		title: centre.title,
		icon: BOOKS,
		kind: 'page',
	});
	expect(g.nodes.find((n) => n.id === one.id)).toMatchObject({ title: one.title, icon: null });
	expect(g.nodes.some((n) => n.id === three.id)).toBe(false);

	// depth is part of the dialog: Depth 1 gives 2 nodes, Depth 2 gives 3
	await page.goto(`/pages/${centre.id}`);
	await pinLight();
	await openLocalGraph();
	await graphReady();
	await expect(twinList().locator('li')).toHaveCount(3);
	await expect(twinList().locator('a')).toHaveCount(0); // plain text inside the modal, no focus-trap links
	await expect(twinList().locator('li').filter({ hasText: centre.title })).toContainText(BOOKS);
	await expect(twinList().locator('li').filter({ hasText: one.title })).not.toContainText(BOOKS);
	await expect(twinList()).toContainText(two.title);
	await expect(twinList()).not.toContainText(three.title);
	await localDialog().getByRole('button', { name: 'Nearby' }).click();
	await expect(twinList().locator('li')).toHaveCount(2);
	await expect(twinList()).not.toContainText(two.title);
	await localDialog().getByRole('button', { name: 'Two steps out' }).click();
	await expect(twinList().locator('li')).toHaveCount(3);

	// tapping a node: decode a screenshot of the canvas, find the round ink dots, click them.
	// Sizes: this page big, 1-hop medium, 2-hop small and in --quiet (faded label too).
	const ink = await tokenRgb(page, '--ink');
	const quiet = await tokenRgb(page, '--quiet');
	expect(ink).not.toBe(quiet);
	const palette: [number, number, number][] = [rgbNum(ink), rgbNum(quiet)];
	// sigma blends a shade either way: compare with a small channel tolerance
	const near = (a: string, b: string) => {
		const [x, y] = [rgbNum(a), rgbNum(b)];
		return x.length === 3 && y.length === 3 && x.every((v, i) => Math.abs(v - y[i]!) <= 2);
	};
	const dots = await nodePoints(page, palette);
	expect(dots.length, 'three node dots drawn').toBeGreaterThanOrEqual(3);
	const inked = dots.filter((d) => near(d.color, ink));
	const faded = dots.filter((d) => near(d.color, quiet));
	expect(inked.length, 'this page + the 1-hop node in --ink').toBeGreaterThanOrEqual(2);
	expect(faded.length, 'the 2-hop node in --quiet').toBeGreaterThanOrEqual(1);
	expect(inked[0]!.area, 'this page is the biggest node').toBeGreaterThan(inked[1]!.area);
	expect(inked[1]!.area, 'the 1-hop node is bigger than the faded 2-hop one').toBeGreaterThan(faded[0]!.area);

	// the biggest dot is this page (only closes); the second ink dot opens its page
	await page.mouse.click(inked[0]!.x, inked[0]!.y);
	await expect(localDialog()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${centre.id}`);

	await openLocalGraph();
	await graphReady();
	const dots2 = await nodePoints(page, palette);
	const inked2 = dots2.filter((d) => near(d.color, ink));
	await page.mouse.click(inked2[1]!.x, inked2[1]!.y);
	await expect(page).toHaveURL(new RegExp(`/pages/${one.id}$`));
	await expect(localDialog()).toHaveCount(0);
	await expect(page.getByLabel('Page title')).toHaveValue(one.title);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: the dialog colours come from tokens and it renders in both themes', async () => {
	const centre = await makePage(PREFIX + 'C6 page');
	const one = await makePage(PREFIX + 'C6 one hop');
	await linkPage(centre.id, one.id);

	const token = (name: string) =>
		page.evaluate((v) => {
			const probe = document.createElement('span');
			probe.style.color = `var(${v})`;
			document.body.append(probe);
			const c = getComputedStyle(probe).color;
			probe.remove();
			return c;
		}, name);
	const css = (selector: string, prop: string) =>
		(selector === ':root' ? localDialog() : localDialog().locator(selector).first()).evaluate((n, p) => {
			const cs = getComputedStyle(n);
			return (cs as unknown as Record<string, string>)[p];
		}, prop);

	const check = async () => {
		expect(await css(':root', 'backgroundColor')).toBe(await token('--card'));
		expect(await css('h2', 'color')).toBe(await token('--ink'));
		expect(await css('.depth-row .lb', 'color')).toBe(await token('--quiet'));
		expect(await css('.x', 'color')).toBe(await token('--ink'));
		expect(await css('.canvas', 'borderTopColor')).toBe(await token('--rule'));
		expect(await css('.canvas', 'backgroundColor')).toBe(await token('--card'));
		expect(await css('.seg button[aria-pressed="true"]', 'backgroundColor')).toBe(await token('--pill-card'));
		expect(await css('.seg button[aria-pressed="true"]', 'color')).toBe(await token('--pill-ink'));
	};

	await setThemePref(page, 'light');
	await page.goto(`/pages/${centre.id}`);
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await openLocalGraph();
	await graphReady();
	await check();
	const lightCard = await token('--card');
	const lightInk = await token('--ink');

	// hydration is done and the stored mode is a fixed light: a DOM flip to dark cannot be overwritten
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	await page.waitForTimeout(600); // tokens cross-fade (--t) into the dark card
	await expect(localDialog()).toBeVisible();
	await graphReady();
	await check();
	const darkCard = await token('--card');
	const darkInk = await token('--ink');
	expect(darkCard).not.toBe(lightCard); // the tokens really flipped
	expect(darkInk).not.toBe(lightInk);

	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: the dialog and /pages/graph create sigma without the "Container has no width" console error', async () => {
	const centre = await makePage(PREFIX + 'C7 page');
	const one = await makePage(PREFIX + 'C7 one hop');
	await linkPage(centre.id, one.id);
	const errs: string[] = [];
	const onConsole = (m: { type: () => string; text: () => string }) => {
		if (m.type() === 'error') errs.push(m.text());
	};
	const onError = (e: Error) => errs.push(e.message);
	page.on('console', onConsole);
	page.on('pageerror', onError);

	await page.goto('/pages/graph');
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	await expect(page.locator('.stage .canvas canvas').first()).toBeVisible(); // sigma mounted (WebGL)
	const graphCanvas = await page.locator('.stage .canvas').first().boundingBox();
	expect(graphCanvas!.width).toBeGreaterThan(0);
	expect(graphCanvas!.height).toBeGreaterThan(0);

	await page.goto(`/pages/${centre.id}`);
	await openLocalGraph();
	await graphReady();
	const dlgCanvas = await canvasBox();
	expect(dlgCanvas.width).toBeGreaterThan(0);
	expect(dlgCanvas.height).toBeGreaterThan(0);
	await page.waitForTimeout(600); // a late sigma resize error would land here
	page.off('console', onConsole);
	page.off('pageerror', onError);
	expect(errs.filter((e) => /sigma|container has no width/i.test(e))).toEqual([]);
});

// ---- C8 ----------------------------------------------------------------------------------------------------
test('C8 desktop: loading is a right-sized placeholder with no spinner, empty shows the [[]] hint, error is an inline alert with Retry, offline says so', async () => {
	const centre = await makePage(PREFIX + 'C8 page');
	const one = await makePage(PREFIX + 'C8 one hop');
	await linkPage(centre.id, one.id);

	// loading: hold the answer, the placeholder is shown without a spinner
	const loadingRoute = async (route: { continue: () => Promise<void> }) => {
		await new Promise((r) => setTimeout(r, 2500));
		await route.continue();
	};
	await page.route(/\/api\/graph\?around=/, loadingRoute);
	await page.goto(`/pages/${centre.id}`);
	await openLocalGraph();
	const ph = localDialog().locator('.ph[aria-busy="true"]');
	await expect(ph).toBeVisible();
	const phBox = await ph.boundingBox();
	expect(phBox!.width).toBeGreaterThan(300); // the placeholder fills the stage, not a spinner line
	expect(phBox!.height).toBeGreaterThan(250);
	await expect(localDialog().locator('.spinner, [role="progressbar"]')).toHaveCount(0);
	await graphReady();
	await page.unroute(/\/api\/graph\?around=/, loadingRoute);
	await closeLocal();

	// empty: a page with no edges says how to make one, and draws no canvas
	const empty = await makePage(PREFIX + 'C8 no links');
	await page.goto(`/pages/${empty.id}`);
	await openLocalGraph();
	await expect(localDialog()).toContainText(
		'No links yet. In another page, type [[ and pick this page to link it here.',
	);
	await expect(localDialog().locator('.canvas')).toHaveCount(0);
	await closeLocal();

	// error: the server message in an inline .alert, Retry inside the dialog, retry succeeds
	let failOnce = true;
	const failRoute = async (route: {
		fulfill: (r: { status: number; contentType: string; body: string }) => Promise<void>;
		continue: () => Promise<void>;
	}) => {
		if (!failOnce) return route.continue();
		failOnce = false;
		await route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Graph is down' } }),
		});
	};
	await page.route(/\/api\/graph\?around=/, failRoute);
	await page.goto(`/pages/${centre.id}`);
	await openLocalGraph();
	const alert = localDialog().locator('.alert');
	await expect(alert).toHaveText('Graph is down');
	const retry = localDialog().getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	await retry.click();
	await graphReady();
	await expect(localDialog().locator('.alert')).toHaveCount(0);
	await page.unroute(/\/api\/graph\?around=/, failRoute);
	await closeLocal();

	// offline: "You're offline", no graph, no Retry
	await page.goto(`/pages/${centre.id}`);
	await page.context().setOffline(true);
	try {
		await openLocalGraph();
		await expect(localDialog()).toContainText("You're offline");
		await expect(localDialog().locator('.canvas')).toHaveCount(0);
		await expect(localDialog().getByRole('button', { name: 'Retry' })).toHaveCount(0);
	} finally {
		await page.context().setOffline(false);
	}
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: Open full graph goes to /pages/graph and closes the dialog; the full graph Around a page scope still works', async () => {
	const centre = await makePage(PREFIX + 'C9 page');
	const one = await makePage(PREFIX + 'C9 one hop');
	await linkPage(centre.id, one.id);

	await page.goto(`/pages/${centre.id}`);
	await openLocalGraph();
	await graphReady();
	await localDialog().getByRole('link', { name: 'Open full graph' }).click();
	await expect(page).toHaveURL(/\/pages\/graph$/);
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	await expect(localDialog()).toHaveCount(0);

	// the full graph's own "Around a page" scope: chain x-y-z, z opened last so the first arrow
	// selects it, then the scope keeps z and its neighbour only
	const x = await makePage(PREFIX + 'C9 x');
	const y = await makePage(PREFIX + 'C9 y');
	const z = await makePage(PREFIX + 'C9 z');
	await linkPage(x.id, y.id);
	await linkPage(y.id, z.id);
	await page.goto(`/pages/${z.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(z.title);
	await page.goto('/pages/graph');
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	await page.getByRole('application').focus();
	await page.keyboard.press('ArrowRight');
	const selected = page.getByRole('complementary', { name: 'Selected page' });
	await expect(selected).toBeVisible();
	await expect(selected.locator('b')).toHaveText(z.title);
	await expect(page.getByRole('combobox', { name: 'Pages', exact: true })).toBeEnabled();
	await page
		.getByRole('combobox', { name: 'Pages', exact: true })
		.selectOption({ label: `Only near ${z.title}` });
	await page.getByRole('button', { name: 'Show as list instead' }).click();
	const list = page.getByRole('list', { name: 'Pages and their links' });
	await expect(list.locator('li')).toHaveCount(2);
	await expect(list.getByRole('link', { name: z.title })).toBeVisible();
	await expect(list.getByRole('link', { name: y.title })).toBeVisible();
	await expect(list.getByRole('link', { name: x.title })).toHaveCount(0);
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 desktop: opening the dialog, changing depth, panning and tapping a node write no journal entry and show no toast', async () => {
	const centre = await makePage(PREFIX + 'C11 page');
	const one = await makePage(PREFIX + 'C11 one hop');
	await linkPage(centre.id, one.id);

	const journal = journalCount();
	const blocks = tableCount('page_blocks');
	const links = tableCount('page_links');
	await page.goto(`/pages/${centre.id}`);
	await pinLight();
	await openLocalGraph();
	await graphReady();

	await localDialog().getByRole('button', { name: 'Nearby' }).click();
	await expect(localDialog().getByRole('button', { name: 'Nearby' })).toHaveAttribute('aria-pressed', 'true');
	await localDialog().getByRole('button', { name: 'Two steps out' }).click();
	await expect(localDialog().getByRole('button', { name: 'Two steps out' })).toHaveAttribute(
		'aria-pressed',
		'true',
	);
	// pan: drag an empty bit of the canvas
	const cb = await canvasBox();
	await page.mouse.move(cb.x + 12, cb.y + 12);
	await page.mouse.down();
	await page.mouse.move(cb.x + 90, cb.y + 70, { steps: 6 });
	await page.mouse.up();
	await expect(toast()).toHaveCount(0);
	// reopen: resets the camera (the pan can push the centre dot to an edge where the 1-hop dot is the
	// biggest visible one) and still proves the tap below journals nothing
	await closeLocal();
	await openLocalGraph();
	await graphReady();

	// tapping this page's node only closes the dialog; nothing was journaled
	const palette = [rgbNum(await tokenRgb(page, '--ink')), rgbNum(await tokenRgb(page, '--quiet'))];
	const dots = await nodePoints(page, palette);
	await page.mouse.click(dots[0]!.x, dots[0]!.y);
	await expect(localDialog()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${centre.id}`);
	await page.waitForTimeout(300);
	expect(journalCount()).toBe(journal);
	expect(tableCount('page_blocks')).toBe(blocks);
	expect(tableCount('page_links')).toBe(links);
	await expect(toast()).toHaveCount(0);
});
