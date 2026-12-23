// #774 #836 #841: a partner's rows on the phone are marked the same way everywhere, readable in every look and
// theme, and never open anything. The partner can be turned off and on again from Week and Month.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { signIn, swipe } from './helpers';
import { api, partner, stamp } from '../hardening-3-setup';

type Account = Awaited<ReturnType<typeof partner>>;
let admin: BrowserContext;
let ana: Account; // shares her rows
let ben: Account; // looks at them
let cat: Account; // nobody shares with them
const tag = stamp();
const BUILTIN = ['Work', 'Exam', 'Event', 'Hobby', 'Dating'];
const local = (offsetDays = 0) =>
	new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(Date.now() + offsetDays * 86_400_000); // prettier-ignore
// far enough ahead that no other spec's rows are there, and not "past" (greyed)
const DAY = local(40);
const MONTH = `/month?m=${DAY.slice(0, 7)}&d=${DAY}`;
const t = (name: string) => `${name} ${tag}`;
const NOW = t('Now');
const ITEMS = [...BUILTIN.map(t), t('Plain'), t('Allday'), t('Block')];
const BUSY_ROWS = 3; // a private item, a hidden type's item and a hidden type's block

async function share(from: Page, to: Page, types: string[]) {
	const post = (p: Page, action: string, fields: [string, string][]) =>
		p.evaluate(
			async ({ action, fields }) =>
				(
					await fetch(`/settings/sharing?/${action}`, {
						method: 'POST',
						headers: { 'x-sveltekit-action': 'true' },
						body: new URLSearchParams(fields),
					})
				).text(),
			{ action, fields },
		);
	const made = await post(from, 'make', [
		...types.map((k): [string, string] => ['types', k]),
		['hiddenAs', 'busy'],
		['expiry', '24h'],
	]);
	const code = /LT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(made)?.[0];
	expect(code, made).toBeTruthy();
	expect(await post(to, 'redeem', [['code', code!]])).toContain('"success"');
}

const make = async (p: Page, url: string, body: object) =>
	expect((await api(p, 'POST', url, body)).status, JSON.stringify(body)).toBe(201);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	test.setTimeout(120_000);
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	admin = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL });
	const boss = await admin.newPage();
	await signIn(boss);
	ana = await partner(browser, boss);
	ben = await partner(browser, boss);
	cat = await partner(browser, boss);
	await api(ana.p, 'PATCH', '/api/me/prefs', { displayName: 'Ana Sharer' });
	const secret = (
		await api<{ type: { key: string } }>(ana.p, 'POST', '/api/item-types', { name: 'Zed', bg: '#C9DAE7' })
	).json.type.key;
	await share(ana.p, ben.p, [...BUILTIN, 'None', 'Blocks']);
	await share(ben.p, ana.p, [...BUILTIN, 'None', 'Blocks']);

	for (const [i, type] of BUILTIN.entries())
		await make(ana.p, '/api/items', { title: t(type), type, date: DAY, time: `0${i + 1}:00` });
	await make(ana.p, '/api/items', { title: t('Plain'), type: null, date: DAY, time: '07:00' });
	await make(ana.p, '/api/items', { title: t('Allday'), type: 'Work', date: DAY });
	await make(ana.p, '/api/items', { title: t('Private'), type: 'Work', date: DAY, time: '08:00', private: true }); // prettier-ignore
	await make(ana.p, '/api/items', { title: t('Zed'), type: secret, date: DAY, time: '09:00' });
	// 10:00 in Kuala Lumpur
	await make(ana.p, '/api/blocks', { label: t('Block'), type: 'Event', startAt: `${DAY}T02:00:00Z` });
	await make(ana.p, '/api/blocks', { label: t('Zedblock'), type: secret, startAt: `${DAY}T03:30:00Z` });
	const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
	await make(ana.p, '/api/blocks', { label: NOW, type: 'Work', startAt: at(-20), endAt: at(40) });
});
test.afterAll(async () => {
	for (const a of [ana, ben, cat]) await a?.ctx.close();
	await admin?.close();
});

/** the three phone places a partner's row for DAY shows */
const screens = [
	{ path: `/today?d=${DAY}`, row: '.tl .ent .box', allDay: false },
	{ path: `/week?w=${DAY}`, row: '.pweek .row', allDay: true },
	{ path: MONTH, row: '.agenda .row', allDay: true },
];

async function marked(p: Page, row: string, title: string) {
	const el = p.locator(row, { hasText: title }).first();
	await expect(el, title).toHaveClass(/\blt-theirs\b/);
	await expect(el).toHaveCSS('outline-style', 'dashed');
	await expect(el).toHaveCSS('background-image', /repeating-linear-gradient/);
	await expect(el.getByRole('img', { name: "Ana Sharer's" })).toHaveClass(/\blt-who\b/);
	await expect(el.getByRole('img', { name: "Ana Sharer's" })).toHaveText('A');
}

/** lowest text contrast of each element over its own fill, with and without each stripe colour on it */
const contrasts = (p: Page, row: string) =>
	p.locator(row).evaluateAll((els) => {
		const c = document.createElement('canvas');
		c.width = c.height = 1;
		const g = c.getContext('2d', { willReadFrequently: true })!;
		const paint = (layers: string[]) => {
			g.clearRect(0, 0, 1, 1);
			for (const l of layers) {
				g.fillStyle = l;
				g.fillRect(0, 0, 1, 1);
			}
			return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
		};
		const lum = (rgb: number[]) => {
			const [r, gr, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); // prettier-ignore
			return 0.2126 * r! + 0.7152 * gr! + 0.0722 * b!;
		};
		const ratio = (a: number[], b: number[]) => {
			const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
			return (x + 0.05) / (y + 0.05);
		};
		return els.map((el) => {
			const under: string[] = [];
			for (let n: Element | null = el; n; n = n.parentElement) {
				const s = getComputedStyle(n);
				under.unshift(s.backgroundColor);
				if (n.classList.contains('card')) break;
			}
			const s = getComputedStyle(el);
			const stops = s.backgroundImage.match(/(?:rgba?|oklch|oklab|color)\([^()]*\)/g) ?? [];
			const text = paint([s.color]);
			return {
				row: (el as HTMLElement).innerText.replace(/\s+/g, ' '),
				ratio: Math.min(...[...stops, 'transparent'].map((stop) => ratio(text, paint([...under, stop])))),
				stripes: stops.length,
			};
		});
	});

async function look(p: Page, lookName: 'classic' | 'duck', theme: 'light' | 'dark') {
	await p.context().addCookies([{ name: 'lt_look', value: lookName, url: test.info().project.use.baseURL! }]);
	await api(p, 'PATCH', '/api/me/prefs', { themeMode: theme });
}

async function readable(p: Page, note: string) {
	const bad: string[] = [];
	for (const look_ of ['classic', 'duck'] as const)
		for (const theme of ['light', 'dark'] as const) {
			await look(p, look_, theme);
			for (const s of screens) {
				await p.goto(s.path);
				await expect(p.locator(s.row, { hasText: t('Work') }).first()).toBeVisible();
				await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
				await expect(p.locator('html')).toHaveAttribute('data-look', look_);
				const rows = await contrasts(p, s.row);
				expect(rows.length).toBeGreaterThanOrEqual(ITEMS.length - 1 + BUSY_ROWS);
				for (const r of rows)
					if (r.ratio < 4.5 || !r.stripes)
						bad.push(`${note} ${look_} ${theme} ${s.path.split('?')[0]} "${r.row}" ${r.ratio.toFixed(2)} stripes=${r.stripes}`); // prettier-ignore
				await p.screenshot({
					path: `test-results/partner-rows/${test.info().project.name}-${note}-${look_}-${theme}-${s.path.slice(1).split('?')[0]}.png`,
					fullPage: true,
				});
			}
		}
	await look(p, 'classic', 'light');
	expect(bad).toEqual([]);
}

test('every partner row is striped, dashed and badged on Today, Week and Month', async () => {
	const p = ben.p;
	for (const s of screens) {
		await p.goto(s.path);
		for (const title of ITEMS) if (s.allDay || title !== t('Allday')) await marked(p, s.row, title);
		const busy = p.locator(s.row, { hasText: 'Busy' });
		await expect(busy, s.path).toHaveCount(BUSY_ROWS);
		for (const b of await busy.all()) await expect(b).toHaveClass(/\blt-theirs\b.*\blt-busy\b/);
		await expect(p.getByText(t('Private'))).toHaveCount(0);
		await expect(p.getByText(t('Zed'))).toHaveCount(0);
	}
});

test("the Now card shows the partner's block as the partner's", async () => {
	await ben.p.goto('/today');
	await marked(ben.p, '.now .cur', NOW);
	await ben.p.screenshot({ path: `test-results/partner-rows/${test.info().project.name}-now.png` });
});

test('text on a partner row has 4.5:1 on stripe and gap, every type colour, both looks and themes', async () => {
	test.setTimeout(150_000);
	await readable(ben.p, 'builtin');
});

test("the same with the viewer's own dark and light type colours", async () => {
	test.setTimeout(150_000);
	const types = (await api<{ types: { id: string; key: string }[] }>(ben.p, 'GET', '/api/item-types')).json.types; // prettier-ignore
	const paint = async (key: string, bg: string) =>
		expect((await api(ben.p, 'PATCH', `/api/item-types/${types.find((x) => x.key === key)!.id}`, { bg })).status).toBe(200); // prettier-ignore
	await paint('Work', '#3D5A80'); // dark, white text
	await paint('Event', '#E5D4F5'); // light, navy text
	await readable(ben.p, 'custom');
});

test("a partner's row and a Busy row open nothing and offer nothing", async () => {
	const p = ben.p;
	for (const s of screens) {
		await p.goto(s.path);
		await p.waitForLoadState('networkidle');
		for (const title of [t('Work'), t('Block'), 'Busy']) {
			const el = p.locator(s.row, { hasText: title }).first();
			const wrap = el.locator('xpath=..');
			await expect(wrap.getByRole('button', { name: /Actions for/ })).toHaveCount(0);
			await expect(wrap.getByRole('button', { name: /started|done|progress/i })).toHaveCount(0);
			await expect(wrap.getByRole('link')).toHaveCount(0);
			await el.evaluate((n) => n.scrollIntoView({ block: 'center' })); // clear of the bottom bar
			await el.getByText(title).tap({ force: true }); // a disabled label is part of the check
			await p.waitForTimeout(300);
			await expect(p.getByRole('dialog'), `${s.path} ${title}`).toHaveCount(0);
			await expect(p.getByText('This item was deleted')).toHaveCount(0);
			expect(new URL(p.url()).pathname).not.toMatch(/^\/item\//);
			// a swipe over it is no row action (it may still page the day or the month, like the space around it)
			for (const dir of ['right', 'left'] as const) {
				await swipe(p, el, dir);
				await p.waitForTimeout(300);
				await expect(p.getByRole('button', { name: 'Undo' }), `${s.path} ${title} ${dir}`).toHaveCount(0);
				await p.goto(s.path);
				await p.waitForLoadState('networkidle');
				await expect(el).toBeVisible();
			}
		}
	}
});

test('the switch turns partner rows off and on from Week and Month; absent without a shared calendar', async () => {
	for (const s of screens.slice(1)) {
		const p = ben.p;
		await p.goto(s.path);
		await p.waitForLoadState('networkidle');
		const sw = p.getByRole('switch', { name: 'Overlap' });
		await expect(sw).toBeVisible();
		expect((await sw.boundingBox())!.height).toBeGreaterThanOrEqual(48);
		await expect(sw).toHaveAttribute('aria-checked', 'true');
		await sw.tap();
		await expect(p.locator(s.row, { hasText: t('Work') })).toHaveCount(0);
		await expect(sw).toHaveAttribute('aria-checked', 'false');
		await sw.tap();
		await expect(p.locator(s.row, { hasText: t('Work') })).toHaveCount(1);

		await cat.p.goto(s.path);
		await expect(cat.p.getByRole('navigation', { name: 'Calendar view' })).toBeVisible();
		await expect(cat.p.getByRole('switch', { name: 'Overlap' })).toHaveCount(0);
	}
});

test('desktop keeps its own partner look and switch', async ({ browser }) => {
	const ctx = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		baseURL: test.info().project.use.baseURL,
		timezoneId: 'Asia/Kuala_Lumpur',
		storageState: await ben.ctx.storageState(),
	});
	const p = await ctx.newPage();
	await p.goto(`/week?w=${DAY}`);
	const theirs = p.locator('main.wrap .fc .lt-theirs').first();
	await expect(theirs).toBeVisible();
	// the shared stripe: 14 % of the text colour
	await expect(theirs).toHaveCSS('background-image', /0\.14\)/);
	await expect(theirs).toHaveCSS('outline-style', 'dashed');
	await expect(p.locator('main.wrap .lt-row')).toHaveCount(0);
	const sw = p.locator('main.wrap .bar .ov');
	expect((await sw.boundingBox())!.height).toBe(32);
	await ctx.close();
});
