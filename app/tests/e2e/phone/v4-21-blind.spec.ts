// Blind tests for card 21 C10 (phone), from its Done-when line only: the sheet is full-screen with
// 48 dp controls (close, Depth 1 / Depth 2, Open full graph), a tapped node opens its page, Back
// closes the sheet before the page, no desktop wording is visible or read out, and sigma logs no
// "no width" error in portrait or landscape. No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

const PREFIX = 'Blind21p ';
const BOOKS = '\u{1F4DA}'; // 📚

let page: Page;
let project = '';
let centreId = '';
let oneId = '';
let twoId = '';
const made: string[] = [];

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
async function makePage(title: string, icon?: string): Promise<string> {
	const r = await api('POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const id = (r.json as { page: { id: string } }).page.id;
	made.push(id);
	if (icon) expect((await api('PATCH', `/api/pages/${id}`, { revision: 1, icon })).status).toBe(200);
	return id;
}
async function linkPage(from: string, to: string) {
	const doc = {
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'pageLink', attrs: { pageId: to } }] }],
	};
	expect(
		(
			await api('PATCH', `/api/pages/${from}`, {
				revision: ((await api('GET', `/api/pages/${from}`)).json as { page: { revision: number } }).page
					.revision,
				doc,
			})
		).status,
	).toBe(200);
}

const localDialog = () => page.getByRole('dialog', { name: /Links around/ });
const twinList = () => localDialog().locator('ul.lg-nodes');
const canvasBox = async () => {
	const b = await localDialog().locator('.graph .canvas').boundingBox();
	if (!b) throw new Error('local graph canvas missing');
	return b;
};
const graphReady = () => expect(localDialog().locator('.graph .canvas')).toBeVisible();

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
function nodeDots(png: Buffer, palette: [number, number, number][]): { x: number; y: number }[] {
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
	const comps: { x: number; y: number; area: number; bw: number; bh: number }[] = [];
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
		if (area >= 40 && bw >= 7 && bh >= 7 && bw / bh > 0.6 && bw / bh < 1.6)
			comps.push({ x: sx / area, y: sy / area, area, bw, bh });
	}
	return comps.sort((a, b) => b.area - a.area).map((c) => ({ x: c.x, y: c.y }));
}
/** node positions in page pixels: screenshot -> decoded dots, polled until the layout settles */
async function nodePoints(palette: [number, number, number][], min = 3) {
	const b = await canvasBox();
	let prev: { x: number; y: number }[] | null = null;
	let stable = 0;
	let settled: { x: number; y: number }[] = [];
	// under parallel CI shards the layout worker can finish earlier or later than a fixed sleep:
	// require `min` dots and two consecutive unchanged readings before tapping
	await expect
		.poll(
			async () => {
				const shot = await page.screenshot({ clip: b, scale: 'css' });
				const cur = nodeDots(shot, palette);
				if (
					cur.length >= min &&
					prev &&
					cur.length === prev.length &&
					cur.every((d, i) => Math.hypot(d.x - prev![i]!.x, d.y - prev![i]!.y) <= 1)
				) {
					stable++;
				} else {
					stable = 0;
				}
				prev = cur;
				settled = cur;
				return stable;
			},
			{ timeout: 15_000, intervals: [350], message: `expected at least ${min} settled canvas dots` },
		)
		.toBeGreaterThanOrEqual(2);
	return settled.map((d) => ({ x: b.x + d.x, y: b.y + d.y }));
}
/** the rgb a CSS token resolves to in the current theme */
const tokenRgb = (name: string) =>
	page.evaluate((v) => {
		const probe = document.createElement('span');
		probe.style.color = `var(${v})`;
		document.body.append(probe);
		const c = getComputedStyle(probe).color;
		probe.remove();
		return c;
	}, name);
const rgbNum = (c: string) => (c.match(/\d+/g) ?? []).map(Number) as [number, number, number];

async function openLocalGraph() {
	const sheet = page.getByRole('dialog', { name: 'Page actions' });
	// a tap before the page is alive does nothing
	await expect(async () => {
		if (!(await sheet.isVisible()))
			await page.getByRole('button', { name: 'Page menu' }).tap({ timeout: 1000 });
		await expect(sheet).toBeVisible({ timeout: 1000 });
	}).toPass();
	await sheet.getByRole('menuitem', { name: 'Show links around this page' }).tap();
	await expect(localDialog()).toBeVisible();
}
/** an evening Auto run starts dark: the canvas dot filter reads the light tokens, so set the account pref,
 *  reload, and only then read colours (a bare DOM pin can race the theme hydration) */
async function pinLight() {
	const r = await api('PATCH', '/api/me/prefs', { themeMode: 'light' });
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
}
test.beforeAll(async ({ browser }, info) => {
	project = info.project.name;
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	centreId = await makePage(`${PREFIX}${project} centre`, BOOKS);
	oneId = await makePage(`${PREFIX}${project} one hop`);
	twoId = await makePage(`${PREFIX}${project} two hops`);
	await linkPage(centreId, oneId);
	await linkPage(oneId, twoId);
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api('DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
});

test('C10 phone: a full-screen sheet with 48 dp close, Depth 1 / Depth 2 and Open full graph, no desktop wording and no sigma error', async () => {
	const errs: string[] = [];
	const onConsole = (m: { type: () => string; text: () => string }) => {
		if (m.type() === 'error') errs.push(m.text());
	};
	const onError = (e: Error) => errs.push(e.message);
	page.on('console', onConsole);
	page.on('pageerror', onError);

	await page.goto(`/pages/${centreId}`);
	await openLocalGraph();
	await graphReady();
	await expect(twinList().locator('li')).toHaveCount(3);

	// full-screen sheet over the page
	const vp = page.viewportSize()!;
	const box = await localDialog().boundingBox();
	expect(box, 'dialog box').not.toBeNull();
	expect(Math.round(box!.x)).toBe(0);
	expect(Math.round(box!.y)).toBe(0);
	expect(Math.round(box!.width)).toBe(vp.width);
	expect(Math.round(box!.height)).toBe(vp.height);

	// the four named controls are 48 dp
	const close = await localDialog().getByRole('button', { name: 'Close' }).boundingBox();
	const d1 = await localDialog().getByRole('button', { name: 'Depth 1' }).boundingBox();
	const d2 = await localDialog().getByRole('button', { name: 'Depth 2' }).boundingBox();
	const open = await localDialog().getByRole('link', { name: 'Open full graph' }).boundingBox();
	for (const [name, b] of Object.entries({ close, 'Depth 1': d1, 'Depth 2': d2, open })) {
		expect(b, name).not.toBeNull();
		expect(Math.round(b!.width), `${name} width`).toBeGreaterThanOrEqual(48);
		expect(Math.round(b!.height), `${name} height`).toBeGreaterThanOrEqual(48);
	}
	await expect(localDialog().getByRole('button', { name: 'Depth 2' })).toHaveAttribute(
		'aria-pressed',
		'true',
	);

	// every control on the screen is 48 dp and no Ctrl/Click/Esc wording shows or is read out
	await expectTargets48(page);
	await noDesktopHints(page);

	// no sigma "Container has no width" error, in the dialog and on /pages/graph (list then graph)
	await page.waitForTimeout(500);
	await page.goto('/pages/graph');
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	// portrait opens the list (phone fallback); landscape already draws the graph
	const showGraph = page.getByRole('button', { name: 'Show graph' });
	if (await showGraph.count()) await showGraph.tap();
	await expect(page.locator('.stage .canvas canvas').first()).toBeVisible();
	const gc = await page.locator('.stage .canvas').first().boundingBox();
	expect(gc!.width).toBeGreaterThan(0);
	expect(gc!.height).toBeGreaterThan(0);
	await page.waitForTimeout(600);
	page.off('console', onConsole);
	page.off('pageerror', onError);
	expect(errs.filter((e) => /sigma|container has no width/i.test(e))).toEqual([]);
});

test('C10 phone: tapping a node opens its page, and Back closes the sheet before the page', async () => {
	await page.goto(`/pages/${centreId}`);
	await pinLight();
	await openLocalGraph();
	await graphReady();

	// tap what is drawn: the biggest dot is this page (only closes the sheet), a neighbour dot
	// opens its page. Decode a canvas screenshot to find the dots sigma rendered.
	const palette = [rgbNum(await tokenRgb('--ink')), rgbNum(await tokenRgb('--quiet'))];
	const dots = await nodePoints(palette);
	expect(dots.length, 'three node dots drawn').toBeGreaterThanOrEqual(3);
	await page.touchscreen.tap(dots[0]!.x, dots[0]!.y);
	await expect(localDialog()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${centreId}`);
	// the centre tap closes the sheet without leave(): let its history.back() finish before opening the next sheet
	await expect.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.layer)).toBeUndefined();

	await openLocalGraph();
	await graphReady();
	const dots2 = await nodePoints(palette);
	await page.touchscreen.tap(dots2[1]!.x, dots2[1]!.y);
	await expect(page).toHaveURL(new RegExp(`/pages/${oneId}$`));
	await expect(localDialog()).toHaveCount(0);
	await expect(page.getByLabel('Page title')).toHaveValue(`${PREFIX}${project} one hop`);

	// Back closes the sheet before the page
	await page.goto(`/pages/${centreId}`);
	await openLocalGraph();
	await graphReady();
	await expect
		.poll(() => page.evaluate(() => history.state?.['sveltekit:states']?.layer))
		.not.toBeUndefined();
	await page.goBack();
	await expect(localDialog()).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${centreId}`);
	await expect(page.getByLabel('Page title')).toHaveValue(`${PREFIX}${project} centre`);
	await noDesktopHints(page);
});
