// 4.2 planner polish (PR 888 A), on the computer: week start, portrait Home, short blocks, due strip, print.
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

// routes are cut here: nothing may be answered from the service worker's copy
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const mk = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/items', body)).item.id as string; // prettier-ignore
const mkBlock = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/blocks', body)).block; // prettier-ignore
const drop = (p: Page, id: string) => call(p, 'DELETE', `/api/items/${id}?scope=all`);
const dropBlock = (p: Page, id: string) => call(p, 'DELETE', `/api/blocks/${id}?scope=all`);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const go = (p: Page, url: string) => p.goto(url, { waitUntil: 'networkidle' });
/** 10:00 in Kuala Lumpur, `min` minutes long */
const at = (day: string, min = 60) => ({ startAt: `${day}T02:00:00Z`, endAt: new Date(Date.parse(`${day}T02:00:00Z`) + min * 60_000).toISOString().slice(0, 19) + 'Z' }); // prettier-ignore

test('Week starts on: Week, Month, Home and Print follow the setting', async ({ page }) => {
	await signIn(page);
	await go(page, '/settings/preferences');
	const set = page.getByRole('group', { name: 'Week starts on' });
	await expect(set.getByRole('radio', { name: 'From region' })).toBeChecked();
	await set.getByRole('radio', { name: 'Sunday' }).check();
	await expect(page.locator('.toast')).toContainText('Saved');
	try {
		await go(page, '/week?w=2031-07-09');
		await expect(page.locator('.wrap h1')).toHaveText('6 – 12 July 2031');
		await expect(page.locator('.wrap .fc-col-header-cell').first()).toContainText('Sun');
		await expect(page.locator('.wm .hd span').nth(1)).toHaveText('S');
		await go(page, '/?m=2031-07');
		await expect(page.locator('.cal .fc-col-header-cell').first()).toContainText(/sun/i);
		await go(page, '/print');
		await expect(page.locator('section.sheet .dh, section.sheet header b').first()).toContainText('Sun');
		await page.setViewportSize({ width: 412, height: 915 });
		await go(page, '/month?m=2031-07');
		await expect(page.locator('.pm .grid .cell').first()).toHaveAttribute('aria-label', /^Sun 29 Jun/);
		await go(page, '/month?m=2031-07&d=2031-07-06');
		await page.locator('.pm .grid .cell[aria-label^="Sun 6 Jul"]').click();
		await expect(page.locator('.pm').getByRole('link', { name: 'Week', exact: true })).toHaveAttribute('href', '/week?w=2031-07-06'); // prettier-ignore
		await go(page, '/today?d=2031-07-09');
		await expect(page.getByRole('navigation', { name: 'This week' }).getByRole('button').first()).toHaveAttribute('aria-label', /\b6 Jul/); // prettier-ignore
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { weekStart: null });
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await go(page, '/week?w=2031-07-09');
	await expect(page.locator('.wrap h1')).toHaveText('7 – 13 July 2031');
});

test('portrait screen: month on top, planner below, each full width', async ({ page }) => {
	await signIn(page);
	for (const size of [
		{ width: 1080, height: 1920 },
		{ width: 768, height: 1024 },
	]) {
		await page.setViewportSize(size);
		await go(page, '/?desktop');
		const cal = (await page.locator('.home .left').boundingBox())!;
		const day = (await page.locator('.home .right').boundingBox())!;
		expect(day.y).toBeGreaterThanOrEqual(cal.y + cal.height);
		expect(day.width).toBeCloseTo(cal.width, 0);
		expect(cal.width).toBeGreaterThan(size.width - 60);
	}
});

test('Week: a click on a block opens the item sheet', async ({ page }) => {
	await signIn(page);
	const label = `Click ${stamp()}`;
	const b = await mkBlock(page, { label, ...at('2031-07-15') });
	await go(page, '/week?w=2031-07-15');
	await page.locator('.wrap .lt-blk .lt-title', { hasText: label }).click();
	await expect(page.getByRole('dialog', { name: 'Item' })).toBeVisible();
	await drop(page, b.itemId);
});

/** what is cut or covered inside one block; [] = all of it can be read */
const cut = (p: Page, block: string, title: string, time: string | null, x: string) =>
	p.locator(block).evaluate(
		(el, [title, time, x]) => {
			const out: string[] = [];
			const box = el.getBoundingClientRect();
			for (const sel of time ? [title!, time] : [title!]) {
				const n = el.querySelector<HTMLElement>(sel);
				if (!n) {
					out.push(`${sel} missing`);
					continue;
				}
				const r = n.getBoundingClientRect();
				const clip = n.closest<HTMLElement>('.bnhead')?.getBoundingClientRect() ?? box;
				if (r.top < clip.top - 1 || r.bottom > Math.min(clip.bottom, box.bottom) + 1) out.push(`${sel} cut in height`); // prettier-ignore
				if (n.scrollHeight > n.clientHeight + 1 && n.clientHeight) out.push(`${sel} cut lines`);
				if (sel === time && n.scrollWidth > n.clientWidth + 1) out.push(`${sel} cut in width`);
			}
			const t = el.querySelector<HTMLElement>(title!)!;
			const del = el.querySelector(x!)!.getBoundingClientRect();
			const r = t.getBoundingClientRect();
			const end = r.right - parseFloat(getComputedStyle(t).paddingRight);
			if (end > del.left + 1 && r.top < del.bottom && r.bottom > del.top) out.push('× covers the title');
			return out;
		},
		[title, time, x],
	);

for (const min of [15, 30, 45, 60])
	test(`a ${min}-minute block shows its title whole${min % 30 ? '' : ' and time'}, on Week and Home`, async ({
		page,
	}) => {
		await signIn(page);
		const label = `M${min}x${stamp()}`.slice(0, 7);
		const day = `2031-07-${{ 15: '24', 30: '22', 45: '25', 60: '23' }[min]}`;
		const timed = min % 30 === 0;
		const b = await mkBlock(page, { label, ...at(day, min) });
		await go(page, `/week?w=${day}`);
		expect(
			await cut(page, `.wrap .lt-blk:has-text("${label}")`, '.lt-title', timed ? '.lt-time' : null, '.lt-x'),
		).toEqual([]);
		await go(page, `/?d=${day}`);
		expect(
			await cut(page, `.home .blk[aria-label^="${label},"]`, '.lbl', timed ? '.tm' : null, '.bx'),
		).toEqual([]);
		await drop(page, b.itemId);
	});

test('the delete × on a light block can be seen in dark mode', async ({ page }) => {
	await signIn(page);
	const label = `Dark ${stamp()}`;
	const b = await mkBlock(page, { label, type: 'Work', ...at('2031-07-29') });
	await api(page, 'PATCH', '/api/me/prefs', { themeMode: 'dark' });
	try {
		await go(page, '/?d=2031-07-29');
		const blk = page.locator(`.home .blk[aria-label^="${label},"]`);
		await blk.hover();
		const ratio = await blk.locator('.bx svg').evaluate((svg) => {
			const rgb = (c: string) => {
				const x = document.createElement('canvas').getContext('2d')!;
				x.fillStyle = c;
				x.fillRect(0, 0, 1, 1);
				return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
			};
			const lum = (c: string) => {
				const [r, g, b] = rgb(c).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); // prettier-ignore
				return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
			};
			const a = lum(getComputedStyle(svg.querySelector('circle')!).fill);
			const bb = lum(getComputedStyle(svg).color);
			return (Math.max(a, bb) + 0.05) / (Math.min(a, bb) + 0.05);
		});
		expect(ratio).toBeGreaterThanOrEqual(3);
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { themeMode: 'auto' });
		await drop(page, b.itemId);
	}
});

test('due strip: one header, a clock button inside each chip', async ({ page }) => {
	await signIn(page);
	const name = `Strip ${stamp()}`;
	const id = await mk(page, { title: name, date: today() });
	await go(page, `/?d=${today()}`);
	const due = page.locator('.due');
	await expect(due.locator('.cap')).toHaveText('Due today. Drag to the grid.');
	await expect(due).not.toContainText('Schedule…');
	const button = due.locator('.chip', { hasText: name }).getByRole('button', { name: `Schedule ${name}` });
	const box = (await button.boundingBox())!;
	expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
	await button.focus();
	await page.keyboard.press('Enter');
	const book = page.getByRole('button', { name: 'Block time' });
	await expect(book).toBeVisible();
	const pop = (await page.locator('.due .pop').boundingBox())!;
	expect(pop.x).toBeGreaterThanOrEqual(0);
	expect(pop.x + pop.width).toBeLessThanOrEqual(1440);
	// the pointer rests on the chip's popover: the planner must not paint over it
	await book.click();
	await expect(page.locator('.toast')).toContainText(`Blocked "${name}"`);
	await drop(page, id);
});

test('Print says what it changed, and draws no empty grid', async ({ page }) => {
	await signIn(page);
	const note = page.getByRole('group', { name: 'Print range' }).getByRole('status');
	await go(page, '/print?from=2033-03-07&to=2033-03-01');
	await expect(note).toHaveText('The end date is before the start date, so 7 days are shown.');
	await expect(page.locator('section.sheet')).toContainText('Nothing planned in these days.');
	await expect(page.locator('section.sheet .grid')).toHaveCount(0);
	await go(page, '/print?from=2033-03-07&to=2033-06-30');
	await expect(note).toHaveText('You can print 42 days at most, so the range ends early.');
	await go(page, '/print?from=2033-03-07&to=2033-03-13');
	await expect(note).toHaveCount(0);
	// typed in the boxes, the reversed range answers too
	await page.getByLabel('To', { exact: true }).fill('2033-03-02');
	await expect(note).toContainText('before the start date');
	const b = await mkBlock(page, { label: 'Ink', type: 'Work', ...at('2033-03-08') });
	await go(page, '/print?from=2033-03-07&to=2033-03-13');
	const fill = await page.locator('section.sheet .blk').evaluate((el) => {
		const x = document.createElement('canvas').getContext('2d')!;
		x.fillStyle = getComputedStyle(el).backgroundColor;
		x.fillRect(0, 0, 1, 1);
		return Math.min(...[...x.getImageData(0, 0, 1, 1).data].slice(0, 3));
	});
	expect(fill).toBeGreaterThan(190); // a light tint, not solid ink
	await drop(page, b.itemId);
});

test('Week at the end of year 9999 is a page, not an error', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	for (const size of [
		{ width: 1440, height: 900 },
		{ width: 412, height: 915 },
	]) {
		await page.setViewportSize(size);
		for (const w of ['9999-12-31', '9999-12-27']) {
			const r = await page.goto(`/week?w=${w}`, { waitUntil: 'networkidle' });
			expect(r?.status()).toBe(200);
			await expect(page.locator(size.width > 700 ? '.wrap h1' : '.phone .pbar')).toContainText('Dec');
		}
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await api(page, 'PATCH', '/api/me/prefs', { weekStart: 'sun' }).catch(() => {});
	expect((await page.goto('/week?w=9999-12-31'))?.status()).toBe(200);
	await api(page, 'PATCH', '/api/me/prefs', { weekStart: null }).catch(() => {});
	expect(errors).toEqual([]);
});

test('Month "+N more" opens the day with everything on it', async ({ page }) => {
	await signIn(page);
	const ids: string[] = [];
	for (let i = 0; i < 7; i++) ids.push(await mk(page, { title: `More ${i}`, date: '2033-04-06' }));
	await go(page, '/?m=2033-04');
	const cell = page.locator('.cal [data-date="2033-04-06"]');
	await cell.locator('.fc-daygrid-more-link').click();
	const pop = page.locator('.fc-popover');
	await expect(pop).toContainText('6');
	for (let i = 0; i < 7; i++) await expect(pop).toContainText(`More ${i}`);
	for (const id of ids) await drop(page, id);
});

test('a fast second click on a repeat square logs no error', async ({ page }) => {
	await signIn(page);
	const name = `Fast ${stamp()}`;
	const id = await mk(page, { title: name, date: '2033-05-04', rrule: 'FREQ=WEEKLY;COUNT=2' });
	const bad: string[] = [];
	page.on('console', (m) => m.type() === 'error' && bad.push(m.text()));
	page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
	await go(page, '/?m=2033-05');
	const square = page.locator('.cal [data-date="2033-05-04"] .lt-sq');
	await square.evaluate((el: HTMLElement) => {
		el.click();
		el.click();
	});
	await expect(page.locator('.toast')).toContainText(name);
	await page.waitForLoadState('networkidle');
	expect(bad).toEqual([]);
	await drop(page, id);
});

test('plain words: repeat sign, mini month legend, Not scheduled hint', async ({ page }) => {
	await signIn(page);
	const label = `Sign ${stamp()}`;
	const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at('2033-06-07') });
	await go(page, '/?d=2033-06-07');
	const text = await page.locator(`.home .blk[aria-label^="${label},"] .lbl`).evaluate((el) => (el as HTMLElement).innerText); // prettier-ignore
	expect(text.replace(/\u00a0/g, ' ')).toContain(`↻ ${label}`);
	await go(page, '/week?w=2033-06-07');
	await expect(page.locator('.wm .legend')).toContainText('Planned hours');
	await expect(page.locator('.wm .legend')).toContainText('All-day item with no time');
	await expect(page.locator('.notsch .hint')).toContainText('items with no date');
	await dropBlock(page, b.id);
});

test('an open item whose only block has passed is in Not scheduled', async ({ page }) => {
	await signIn(page);
	const label = `Lost ${stamp()}`;
	const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10); // listed for 14 days
	const b = await mkBlock(page, { label, ...at(day) });
	await go(page, '/week?w=2033-07-04');
	const list = page.getByRole('region', { name: 'Not scheduled' });
	await expect(list.getByRole('link', { name: label })).toBeVisible();
	await api(page, 'PATCH', `/api/items/${b.itemId}`, { status: 'done' });
	await go(page, '/week?w=2033-07-04');
	await expect(list.getByRole('link', { name: label })).toHaveCount(0);
	await drop(page, b.itemId);
});

test('offline, a new time for one date of a series shows at once', async ({ page, context }) => {
	await signIn(page);
	const label = `Off ${stamp()}`;
	const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at('2033-08-01') });
	await go(page, '/?d=2033-08-08');
	await page.getByRole('group', { name: label }).click();
	const sheet = page.getByRole('dialog', { name: 'Item' });
	const start = sheet.getByLabel('Start', { exact: true });
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue('2033-08-08');
	await context.setOffline(true);
	await start.fill('10:30');
	await start.blur();
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await expect(start).toHaveValue('10:30');
	await context.setOffline(false);
	await dropBlock(page, b.id);
});

test('Print: an empty week does not push the next week across two pages', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Whole week', ...at('2034-03-15') });
	await go(page, '/print?from=2034-03-06&to=2034-03-19');
	await page.emulateMedia({ media: 'print' });
	const sheets = page.locator('section.sheet');
	await expect(sheets).toHaveCount(2);
	await expect(sheets.first()).toContainText('Nothing planned in these days.');
	// a sheet moves to the next page whole, it is never cut where the page ends
	expect(await sheets.evaluateAll((els) => els.map((e) => getComputedStyle(e).breakInside))).toEqual(['avoid', 'avoid']); // prettier-ignore
	const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
	expect(pdf.match(/\/Type\s*\/Page[^s]/g)).toHaveLength(2);
	if (process.env.E2E_PDF) await page.pdf({ path: process.env.E2E_PDF, preferCSSPageSize: true });
	await drop(page, b.itemId);
});

test('item sheet: after a change made offline to one date is sent, the sheet edits the new row', async ({
	page,
	context,
}) => {
	await signIn(page);
	const label = `Sync ${stamp()}`;
	const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at('2033-09-05') });
	const failed: string[] = [];
	page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
	await go(page, '/?d=2033-09-12');
	await page.getByRole('group', { name: label }).click();
	const sheet = page.getByRole('dialog', { name: 'Item' });
	const start = sheet.getByLabel('Start', { exact: true });
	const end = sheet.getByLabel('End', { exact: true });
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue('2033-09-12');
	await context.setOffline(true);
	await start.fill('10:30');
	await start.blur();
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	// an end still being typed while the queue is sent
	await end.focus();
	await page.keyboard.press('ArrowUp');
	const typed = await end.inputValue();
	expect(typed).not.toBe('11:00');
	await context.setOffline(false);
	await expect(page.locator('.toast')).toContainText('synced');
	await expect(start).toHaveValue('10:30');
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue('2033-09-12');
	await expect(end).toHaveValue(typed);
	await expect(end).toBeFocused();
	// left: it is saved on the new row, and the sheet loads and points at that row
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	const reloaded = page.waitForResponse((r) => r.url().includes('/view'));
	await end.blur();
	expect((await saved).status()).toBe(200);
	await reloaded;
	const times = sheet.getByRole('list', { name: 'Times' });
	await expect(times.getByRole('listitem')).toHaveCount(2);
	await expect(start).toHaveValue('10:30');
	await expect(end).toHaveValue(typed);
	// and the next edit goes to the new row too
	const again = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await start.fill('09:30');
	await start.blur();
	expect((await again).status()).toBe(200);
	await expect(start).toHaveValue('09:30');
	expect(failed).toEqual([]);
	await dropBlock(page, b.id);
});

for (const which of ['planner square', 'row square'])
	test(`item sheet: a fast double tick on a ${which} of a series ticks once`, async ({ page }) => {
		await signIn(page);
		const label = `Twice ${stamp()}`;
		const day = which === 'row square' ? '2033-10-03' : '2033-11-07';
		const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at(day) });
		const bad: string[] = [];
		page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
		await go(page, `/?d=${day}`);
		await page.getByRole('group', { name: label }).locator('.lbl').click();
		const sheet = page.getByRole('dialog', { name: 'Item' });
		const square =
			which === 'row square'
				? sheet.getByRole('list', { name: 'Times' }).getByRole('button', { name: /Activate to/ })
				: sheet.locator(`.blk[aria-label^="${label},"] .sq`);
		await square.evaluate((el: HTMLElement) => {
			el.click();
			el.click();
		});
		await page.waitForLoadState('networkidle');
		await expect(page.locator('.toast')).toContainText(label);
		await expect(page.locator('.toast').getByRole('button', { name: 'Undo' })).toBeVisible();
		expect(bad).toEqual([]);
		await drop(page, b.itemId);
	});

test('Week stats say "1 item"', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `One ${stamp()}`, date: '2035-05-08' });
	await api(page, 'PATCH', `/api/items/${id}`, { status: 'done' });
	await go(page, '/week?w=2035-05-08');
	await expect(page.locator('.wrap .stats')).toContainText('Completed1 item');
	await expect(page.locator('.wrap .stats')).not.toContainText('1 items');
	await drop(page, id);
});

test('desktop Week, Home and Month say which types are hidden, with "Show all"', async ({ page }) => {
	await signIn(page);
	try {
		for (const url of ['/week?w=2035-06-04', '/?m=2035-06']) {
			await go(page, url);
			await page.getByRole('group', { name: 'Item types: show or hide' }).getByRole('button', { name: 'Work' }).click(); // prettier-ignore
			const note = page.getByRole('status').filter({ hasText: 'Work hidden' });
			await expect(note).toHaveCount(1);
			await expect(note).toBeVisible();
			const all = note.getByRole('button', { name: 'Show all' });
			expect((await all.boundingBox())!.height).toBeLessThan(40);
			await all.click();
			await expect(note).toHaveCount(0);
		}
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { hiddenTypes: [] });
	}
});

test('item sheet: a sent offline change is loaded at once when nothing is being typed', async ({
	page,
	context,
}) => {
	await signIn(page);
	const label = `Calm ${stamp()}`;
	const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at('2033-12-05') });
	const failed: string[] = [];
	page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
	await go(page, '/?d=2033-12-12');
	await page.getByRole('group', { name: label }).click();
	const sheet = page.getByRole('dialog', { name: 'Item' });
	const start = sheet.getByLabel('Start', { exact: true });
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue('2033-12-12');
	await context.setOffline(true);
	await start.fill('10:30');
	await start.blur();
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await context.setOffline(false);
	await expect(sheet.getByRole('list', { name: 'Times' }).getByRole('listitem')).toHaveCount(2);
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue('2033-12-12');
	await expect(start).toHaveValue('10:30');
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await sheet.getByLabel('End', { exact: true }).fill('12:30');
	await sheet.getByLabel('End', { exact: true }).blur();
	expect((await saved).status()).toBe(200);
	expect(failed).toEqual([]);
	await dropBlock(page, b.id);
});

/** a weekly 10:00 block, its sheet open on `day`, then offline */
async function offlineOn(page: Page, first: string, day: string) {
	await signIn(page);
	const label = `Late ${stamp()}`;
	const b = await mkBlock(page, { label, rrule: 'FREQ=WEEKLY', ...at(first) });
	await go(page, `/?d=${day}`);
	await page.getByRole('group', { name: label }).click();
	const sheet = page.getByRole('dialog', { name: 'Item' });
	await expect(sheet.getByLabel('Day', { exact: true })).toHaveValue(day);
	await page.context().setOffline(true);
	return { b, sheet, field: (name: string) => sheet.getByLabel(name, { exact: true }) };
}
const answer = async (page: Page, which: 'This item' | 'All items') => {
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await expect(ask).toBeVisible();
	await ask.getByText(which, { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
};
const patched = (page: Page) => page.waitForRequest((r) => r.method() === 'PATCH');

test('item sheet: after "All items" is sent while a field is typed, that field still works on the shown date', async ({
	page,
	context,
}) => {
	const { b, field } = await offlineOn(page, '2032-03-01', '2032-03-08');
	await field('Start').fill('10:30');
	await field('Start').blur();
	await answer(page, 'All items');
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await field('End').focus();
	await page.keyboard.press('ArrowUp');
	await context.setOffline(false);
	await expect(page.locator('.toast')).toContainText('synced');
	await field('End').blur();
	const sent = patched(page);
	await answer(page, 'This item');
	const r = await sent;
	expect(decodeURIComponent(r.url())).toContain(`${b.id}@2032-03-08`);
	expect(r.postDataJSON().startAt).toBe('2032-03-08T02:30:00Z');
	await dropBlock(page, b.id);
});

for (const [way, first, day, to] of [
	['back', '2033-02-07', '2033-02-14', '2033-02-13'],
	['forward', '2033-04-04', '2033-04-11', '2033-04-12'],
] as const)
	test(`item sheet: a day moved ${way} for all items, sent later, stays the shown date`, async ({
		page,
		context,
	}) => {
		const { b, field } = await offlineOn(page, first, day);
		await field('Day').fill(to);
		await field('Day').blur();
		await answer(page, 'All items');
		await expect(page.locator('.toast')).toContainText('Waiting to sync');
		const loaded = page.waitForResponse((r) => r.url().includes('/view'));
		await context.setOffline(false);
		await loaded;
		await page.waitForLoadState('networkidle');
		await expect(field('Day')).toHaveValue(to);
		await field('End').fill('12:30');
		const sent = patched(page);
		await field('End').blur();
		await answer(page, 'This item');
		expect(decodeURIComponent((await sent).url())).toContain(`${b.id}@${to}`);
		await dropBlock(page, b.id);
	});

for (const [how, first, day, other, slow] of [
	['', '2032-05-03', '2032-05-03', '2032-05-10', 0],
	[', also when loading is slow', '2032-07-05', '2032-07-05', '2032-07-12', 1500],
] as const)
	test(`item sheet: two dates sent later, the sheet stays on the one it shows${how}`, async ({
		page,
		context,
	}) => {
		const { b, field } = await offlineOn(page, first, day);
		await field('Start').fill('10:30');
		await field('Start').blur();
		await answer(page, 'This item');
		await expect(page.locator('.toast')).toContainText('Waiting to sync');
		// the other date, changed offline on another screen
		await page.evaluate(
			([id, d]) => {
				const q = JSON.parse(localStorage.getItem('lt_action_queue')!);
				const path = `/api/blocks/${id}@${d}`;
				q.push({ ...q[0], key: path, path, opId: 'op_other_date_00000001', payload: { startAt: `${d}T03:00:00Z`, endAt: `${d}T04:00:00Z`, scope: 'this' } }); // prettier-ignore
				localStorage.setItem('lt_action_queue', JSON.stringify(q));
			},
			[b.id, other] as const,
		);
		await page.route('**/view', async (route) => {
			await new Promise((r) => setTimeout(r, slow));
			await route.continue();
		});
		await context.setOffline(false);
		await expect(page.locator('.toast')).toContainText('synced');
		await page.waitForTimeout(slow * 2);
		await page.waitForLoadState('networkidle');
		await expect(field('Day')).toHaveValue(day);
		await expect(field('Start')).toHaveValue('10:30');
		await dropBlock(page, b.id);
	});
