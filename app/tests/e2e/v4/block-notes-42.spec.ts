// Notes on blocks (docs/v4.2/ITEM-SHEET.md step 4): plain lines that fit the block, the page chip, "n of m".
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

test.describe.configure({ mode: 'serial' });
const DAY = '2031-10-07'; // a Tuesday
const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
/** KL wall clock -> instant */
const z = (day: string, t: string) => new Date(`${day}T${t}:00+08:00`).toISOString().replace('.000', '');
const LINES =
	'- Methods: **rewrite** 3.2 sampling\n- Add the two [survey](https://x.test) charts\n- [ ] Lunch at 13:00\n- [x] Send `draft`\n# Then\n- Check the list';
let page: Page;
let pg = '';
let gone = '';
const made: string[] = [];

/** an item with notes (and a page), planned from..to */
async function plan(title: string, from: string, to: string, more: Record<string, unknown> = {}, day = DAY) {
	const id = (await api(page, 'POST', '/api/items', { title, ...more })).item.id as string;
	const b = (await api(page, 'POST', '/api/blocks', { itemId: id, startAt: z(day, from), endAt: z(day, to) })).block; // prettier-ignore
	made.push(id);
	return { id, block: b.id as string };
}
const blk = (name: string) => page.locator('.planner .blk').filter({ hasText: name });
/** nothing is drawn half: the notes end inside the block, on a whole line */
async function wholeLines(block: Locator, notes = block.locator('.bn')) {
	const m = await notes.evaluate((el) => {
		const lh = parseFloat(getComputedStyle(el).lineHeight);
		const r = el.getBoundingClientRect();
		const box = el.closest('.blk, .fc-event')!.getBoundingClientRect();
		return { rows: r.height / lh, under: r.bottom - box.bottom };
	});
	expect(Math.abs(m.rows - Math.round(m.rows))).toBeLessThan(0.1);
	expect(m.under).toBeLessThanOrEqual(0.5);
	return Math.round(m.rows);
}

test.beforeAll(async ({ browser }) => {
	page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kuala_Lumpur' })).newPage(); // prettier-ignore
	await signIn(page);
	pg = (await api(page, 'POST', '/api/pages', { title: 'Lemon plan', parentId: null })).page.id;
	gone = (await api(page, 'POST', '/api/pages', { title: 'Thrown away', parentId: null })).page.id;
	await plan('Short one', '07:30', '08:00', { notes: '- lemon garlic\n- zest first', pageId: pg });
	await plan('Hour one', '08:30', '09:30', { notes: 'Finish the figures.\nPhone in the other room.' });
	await plan('Long one', '10:00', '15:00', { notes: LINES, pageId: pg });
	await plan('Left one', '15:30', '16:30', { notes: 'left side notes', pageId: pg });
	await plan('Right one', '15:30', '16:30', { notes: 'right side notes' });
	const two = await plan('Twice one', '17:00', '18:30', { notes: '<img src=x onerror="window.__x=1">plain <b>text</b>', pageId: gone }); // prettier-ignore
	await api(page, 'POST', '/api/blocks', {
		itemId: two.id,
		startAt: z(DAY, '20:00'),
		endAt: z(DAY, '21:00'),
	});
	await api(page, 'DELETE', `/api/pages/${gone}`);
});
test.afterAll(async () => {
	for (const id of made) await api(page, 'DELETE', `/api/items/${id}`);
	await api(page, 'DELETE', `/api/pages/${pg}`);
	await page.context().close();
});

test('Home: short = title and first line, longer = as many whole lines as fit', async () => {
	await page.goto(`/?d=${DAY}`);
	const short = blk('Short one');
	await expect(short).toContainText('Short one · • lemon garlic');
	await expect(short).not.toContainText('zest');
	const hour = blk('Hour one');
	await expect(hour.locator('.bn')).toContainText('Finish the figures.');
	expect(await wholeLines(hour)).toBeGreaterThanOrEqual(1);
	const long = blk('Long one');
	await expect(long.locator('.bn')).toContainText('• Methods: rewrite 3.2 sampling');
	await expect(long.locator('.bn')).toContainText('• Add the two survey charts');
	await expect(long.locator('.bn')).toContainText('☐ Lunch at 13:00');
	await expect(long.locator('.bn')).toContainText('☑ Send draft');
	expect(await wholeLines(long)).toBeGreaterThanOrEqual(6);
	await expect(blk('Left one').locator('.lbl')).toBeVisible();
	await wholeLines(blk('Right one'));
	await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
	await page.screenshot({ path: `${process.env.SHOTS ?? 'test-results/notes'}/home-light.png`, fullPage: true }); // prettier-ignore
});

test('the notes are text: no tag from them is ever built', async () => {
	await page.goto(`/?d=${DAY}`);
	const two = blk('Twice one').first();
	await expect(two.locator('.bn')).toHaveText('plain text');
	await expect(page.locator('.planner .blk img, .planner .blk b')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).__x)).toBeUndefined();
});

test('the page chip: icon or icon and title, 24 px, Page in Trash, and "1 of 2"', async () => {
	await page.goto(`/?d=${DAY}`);
	for (const name of ['Short one', 'Long one', 'Left one']) {
		const chip = blk(name).getByRole('link', { name: 'Open page Lemon plan' });
		const box = (await chip.boundingBox())!;
		expect(box.width).toBeGreaterThanOrEqual(23.5);
		expect(box.height).toBeGreaterThanOrEqual(23.5);
	}
	await expect(blk('Long one').locator('.pagechip')).toContainText('Lemon plan');
	await expect(blk('Short one').locator('.pagechip')).not.toContainText('Lemon plan');
	await expect(blk('Left one').locator('.pagechip')).not.toContainText('Lemon plan'); // side by side
	await expect(blk('Right one').locator('.pagechip')).toHaveCount(0);
	const two = blk('Twice one').first();
	await expect(two.getByTitle('Page in Trash')).toContainText('Page in Trash');
	await expect(two.getByRole('link')).toHaveCount(0);
	await expect(two).toContainText('1 of 2');
	await expect(blk('Twice one').last()).toContainText('2 of 2');
});

test('the chip opens the page and never drags the block', async () => {
	await page.goto(`/?d=${DAY}`);
	const chip = blk('Long one').getByRole('link', { name: 'Open page Lemon plan' });
	const before = (await api(page, 'GET', `/api/calendar?from=${DAY}&to=2031-10-08`)).blocks.map(
		(b: any) => b.startAt,
	);
	const b = (await chip.boundingBox())!;
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
	await page.mouse.down();
	await page.mouse.move(b.x + b.width / 2, b.y - 100, { steps: 5 });
	await page.mouse.up();
	await page.goto(`/?d=${DAY}`);
	expect((await api(page, 'GET', `/api/calendar?from=${DAY}&to=2031-10-08`)).blocks.map((b: any) => b.startAt)).toEqual(before); // prettier-ignore
	await chip.click();
	await expect(page).toHaveURL(new RegExp(`/pages/${pg}$`));
});

test('move, resize and tick keep the notes on the block', async () => {
	await page.goto(`/?d=${DAY}`);
	const hour = blk('Hour one');
	const has = () => expect(hour.locator('.bn')).toContainText('Finish the figures.');
	await has();
	await hour.focus();
	await page.keyboard.press('ArrowDown');
	await expect(hour).toContainText('08:45');
	await has();
	await page.keyboard.press('Shift+ArrowDown');
	await expect(hour).toContainText('08:45 – 10:00');
	await has();
	await hour.locator('button.sq').click();
	await expect(hour.locator('button.sq')).toHaveAttribute('aria-label', /In progress/);
	await has();
});

test('Week: the same notes and chips', async () => {
	await page.goto(`/week?w=${DAY}`);
	const ev = (name: string) => page.locator('.fc-timegrid-event').filter({ hasText: name });
	await expect(ev('Short one')).toContainText('• lemon garlic');
	await expect(ev('Short one')).not.toContainText('zest');
	await expect(ev('Long one').locator('.bn')).toContainText('• Methods');
	expect(await wholeLines(ev('Long one'))).toBeGreaterThanOrEqual(4);
	await wholeLines(ev('Hour one'));
	await expect(ev('Twice one').first().locator('.bn')).toHaveText('plain text');
	await expect(ev('Twice one').first()).toContainText('1 of 2');
	await expect(page.locator('.fc-timegrid-event img, .fc-timegrid-event b')).toHaveCount(0);
	await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
	await page.screenshot({ path: `${process.env.SHOTS ?? 'test-results/notes'}/week-light.png`, fullPage: true }); // prettier-ignore
	const tick = ev('Hour one').locator('.lt-sq');
	await tick.click();
	await expect(ev('Hour one').locator('.bn')).toContainText('Finish the figures.');
	await page.emulateMedia({ media: 'print' });
	await expect(page.locator('.bn:visible, .pagechip:visible')).toHaveCount(0);
	await page.emulateMedia({ media: 'screen' });
	await ev('Long one').getByRole('link', { name: 'Open page Lemon plan' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${pg}$`));
});

test('the item sheet planner draws them too, also for a time just added', async () => {
	const t = `Sheet ${stamp()}`;
	const { id } = await plan(t, '11:00', '14:00', { notes: 'sheet notes' }, '2031-10-09');
	await page.goto(`/item/${id}`);
	const b = blk(t);
	await expect(b.first().locator('.bn')).toContainText('sheet notes');
	// drag on empty time: a second time of this item, drawn with the notes
	const grid = page.locator('.planner .grid');
	await grid.scrollIntoViewIfNeeded();
	const box = (await b.first().boundingBox())!;
	await page.mouse.move(box.x + 40, box.y + box.height + 10);
	await page.mouse.down();
	await page.mouse.move(box.x + 40, box.y + box.height + 70, { steps: 5 });
	await page.mouse.up();
	await expect(b).toHaveCount(2);
	await expect(b.nth(1).locator('.bn')).toContainText('sheet notes');
	await expect(b.nth(1)).toContainText('2 of 2');
});

test('dark', async () => {
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.goto(`/?d=${DAY}`);
	await expect(blk('Long one').locator('.bn')).toBeVisible();
	await page.screenshot({ path: `${process.env.SHOTS ?? 'test-results/notes'}/home-dark.png`, fullPage: true }); // prettier-ignore
	await page.goto(`/week?w=${DAY}`);
	await expect(
		page.locator('.fc-timegrid-event').filter({ hasText: 'Long one' }).locator('.bn'),
	).toBeVisible();
	await page.screenshot({ path: `${process.env.SHOTS ?? 'test-results/notes'}/week-dark.png`, fullPage: true }); // prettier-ignore
});
