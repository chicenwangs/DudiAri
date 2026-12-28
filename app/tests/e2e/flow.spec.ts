// P1 acceptance (REQUIREMENTS §6) end to end on a fresh DB. Runs in order.
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

test.describe.configure({ mode: 'serial' });

const PW = 'good pass phrase';
let page: Page;

async function api(m: string, p: string, b?: unknown) {
	return page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);
}
const today = () =>
	page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
const utc = (d: string, hm: string) => new Date(`${d}T${hm}:00+08:00`).toISOString().slice(0, 19) + 'Z';
const plusDay = (d: string, n: number) =>
	new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

test.beforeAll(async ({ browser }) => {
	page = await (await browser.newContext()).newPage();
});

test('fresh DB -> /setup -> admin; /setup then 404', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await expect(page.locator('#u')).toHaveValue(''); // nobody else's name
	await page.fill('#tk', 'e2e-setup-token-long-enough');
	await page.fill('#u', 'jeremy');
	await page.fill('#dn', 'Jeremy');
	await page.fill('#p', PW);
	await page.fill('#cp', PW);
	await page.click('button[type=submit]');
	await expect(page).toHaveURL(/\/$/);
	// ONB-001/002/004: the tour opens on first sign-in, Skip is saved, it never comes back by itself
	const tour = page.getByRole('dialog', { name: 'Welcome to DudiAri' });
	await expect(tour).toBeVisible();
	await tour.getByRole('button', { name: 'Skip tour' }).click();
	await expect(tour).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Skip tour' })).toHaveCount(0);
	const r = await page.request.get('/setup');
	expect(r.status()).toBe(404);
});

test('remember ON = Max-Age cookie; OFF = session cookie', async ({ browser }) => {
	for (const remember of [true, false]) {
		const ctx = await browser.newContext();
		const p = await ctx.newPage();
		await p.goto('/login');
		await p.fill('#u', 'jeremy');
		await p.fill('#p', PW);
		if (!remember) await p.uncheck('input[name=remember]');
		await p.click('button[type=submit]');
		await expect(p).toHaveURL(/\/$/);
		const c = (await ctx.cookies()).find((x) => x.name === 'lt_session');
		expect(c?.httpOnly).toBe(true);
		if (remember) expect(c?.expires ?? -1).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
		else expect(c?.expires).toBe(-1);
		await ctx.close();
	}
});

test('5 bad passwords -> locked message with minutes', async ({ browser }) => {
	const p = await (await browser.newContext()).newPage();
	for (let i = 0; i < 4; i++) {
		await p.goto('/login');
		await p.fill('#u', 'jeremy');
		await p.fill('#p', 'wrong-password-' + i);
		await p.click('button[type=submit]');
		await expect(p.locator('.alert')).toContainText(`${4 - i} tr`);
	}
	await p.fill('#p', 'wrong-again-x');
	await p.click('button[type=submit]');
	await expect(p.locator('.alert')).toContainText(/Too many tries. Try again in \d+ min/);
	// lift the 15-minute lock now: if a later test in this serial file fails, the rest of the shard
	// must still be able to sign in as jeremy (it used to stay locked and fail every later spec)
	const db = new Database(join(process.env.E2E_DIR as string, 'app.db'));
	db.prepare(
		"DELETE FROM rate_limits WHERE substr(key, 1, 15) = 'login:u:jeremy|' OR key = 'login:u:jeremy'",
	).run();
	db.close();
});

test('month shows colour chips; square cycles + persists', async () => {
	const d = await today();
	// courses + goals were removed (2026-11-08): their API is gone
	expect((await api('POST', '/api/courses', { code: 'DS', name: 'x' })).s).toBe(404);
	expect((await api('GET', '/api/goals')).s).toBe(404);
	expect((await api('POST', '/api/items', { title: 'DS Quiz', type: 'Exam', date: d })).s).toBe(201);
	expect((await api('POST', '/api/items', { title: 'Groceries', type: 'Event', date: d })).s).toBe(201);
	await page.goto('/');
	const chip = page.locator('.lt-chip', { hasText: 'DS Quiz' });
	await expect(chip).toBeVisible();
	await expect(chip).toHaveCSS('background-color', 'rgb(184, 74, 68)'); // Deadline (Exam) bg #B84A44, 5.1:1 with white (v2)
	await chip.locator('.lt-sq').click();
	await expect(chip.locator('.lt-sq')).toHaveAttribute('aria-label', /In progress/);
	await page.reload();
	await expect(page.locator('.lt-chip', { hasText: 'DS Quiz' }).locator('.lt-sq')).toHaveAttribute(
		'aria-label',
		/In progress/,
	);
});

test('planner: drag 13:00-14:30, resize to 14:45; 23:00-06:00 on both days', async () => {
	const grid = page.locator('.planner .grid');
	const gb = (await grid.boundingBox())!;
	const y = (min: number) => gb.y + ((min - 7 * 60) * 48) / 60; // grid starts 07:00 (default roll)
	await page.mouse.move(gb.x + 150, y(13 * 60) + 2);
	await page.mouse.down();
	await page.mouse.move(gb.x + 150, y(14 * 60 + 30) - 2, { steps: 8 });
	await page.mouse.up();
	const box = page.locator('.planner .lt-slotcmd input');
	await expect(box).toBeFocused();
	await box.fill('Prep');
	await page.keyboard.press('Enter');
	const blk = page.locator('.blk[aria-label^="Prep,"]');
	await expect(blk).toHaveAttribute('aria-label', /13:00 – 14:30/);
	const bb = (await blk.boundingBox())!;
	await page.mouse.move(bb.x + 40, bb.y + bb.height - 2);
	await page.mouse.down();
	await page.mouse.move(bb.x + 40, bb.y + bb.height + 10, { steps: 6 });
	await page.mouse.up();
	await expect(blk).toHaveAttribute('aria-label', /13:00 – 14:45/);

	const d = await today();
	expect(
		(
			await api('POST', '/api/blocks', {
				label: 'Sleep',
				startAt: utc(d, '23:00'),
				endAt: utc(plusDay(d, 1), '06:00'),
			})
		).s,
	).toBe(201);
	await page.goto(`/?d=${d}`);
	await expect(page.locator('.blk[aria-label^="Sleep, 23:00 – …"]')).toBeVisible();
	await page.goto(`/?d=${plusDay(d, 1)}`);
	// 00:00-07:00 is rolled up by default: the strip names what is hidden, click shows it
	const top = page.getByRole('separator', { name: /Timeline starts at 07:00/ });
	await expect(top).toContainText('00:00 – 07:00');
	await expect(top).toContainText('Sleep');
	await expect(page.locator('.blk[aria-label^="Sleep, … – 06:00"]')).toHaveCount(0);
	await top.click();
	await expect(page.locator('.blk[aria-label^="Sleep, … – 06:00"]')).toBeVisible();
	// drag the top edge back down 7 h (row-resize), grid stays top-justified, survives reload
	const h = page.getByRole('separator', { name: /Timeline starts at 00:00/ });
	await expect(h).toHaveCSS('cursor', 'row-resize');
	const hb = (await h.boundingBox())!;
	await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
	await page.mouse.down();
	await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 7 * 48, { steps: 10 });
	await page.mouse.up();
	await expect(page.getByRole('separator', { name: /Timeline starts at 07:00/ })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('separator', { name: /Timeline starts at 07:00/ })).toContainText('Sleep');
	const g = (await page.locator('.planner .grid').boundingBox())!;
	const sc = (await page.locator('.planner .scroll').boundingBox())!;
	expect(g.y - sc.y).toBeLessThan(30); // top-justified under the strip
	await page.goto('/');
});

test('drag "DS Quiz" chip to planner -> linked red block', async () => {
	const grid = page.locator('.planner .grid');
	await page
		.locator('.due .chip', { hasText: 'DS Quiz' })
		.dragTo(grid, { targetPosition: { x: 150, y: (16 - 7) * 48 + 5 } });
	const b = page.locator('.blk[aria-label^="DS Quiz,"]');
	await expect(b).toHaveAttribute('aria-label', /16:00 – 17:00/);
	await expect(b).toHaveCSS('background-color', 'rgb(184, 74, 68)');
});

test('quick add palette: planner by default, /calendar big events, /both', async () => {
	await page.locator('body').click({ position: { x: 5, y: 880 } });
	await page.keyboard.press('n');
	const dlg = page.getByRole('dialog', { name: 'Quick add' });
	await expect(dlg).toBeVisible();
	// slash menu
	await page.keyboard.type('ds quiz fri 2pm /ex');
	await expect(dlg.getByRole('listbox')).toContainText('/deadline'); // v2: Exam shows as Deadline, /ex still finds it
	await page.keyboard.press('Tab');
	const chip = (name: string) =>
		dlg.locator('.chips').getByRole('button', { name: new RegExp(`^${name}\\b`) });
	const box = dlg.getByRole('combobox');
	const clear = () => dlg.getByRole('button', { name: 'Clear', exact: true }).click();
	await expect(chip('Type')).toContainText('Deadline');
	// # is plain title text now (no course menu)
	await page.keyboard.type('#ds');
	await expect(dlg.getByRole('listbox')).toHaveCount(0);
	await expect(chip('Show on')).toContainText('Planner');
	// time typed -> live timeline window beside the palette, draft follows the typing
	const tl = page.locator('.tlp');
	await expect(tl).toBeVisible();
	await expect(tl.locator('.draft')).toContainText('14:00 – 15:00');
	// problems only on Enter
	await clear();
	await expect(tl).toHaveCount(0);
	await page.keyboard.type('call mum tommorow');
	// a missing time is not refused with words: Add opens the Time field
	await expect(dlg.getByRole('group', { name: 'Time', exact: true })).toHaveCount(0);
	await page.keyboard.press('Enter');
	await expect(dlg.getByRole('group', { name: 'Time', exact: true })).toBeVisible();
	await page.keyboard.press('Escape'); // the picker
	await clear();
	// big event -> calendar only
	await page.keyboard.type('ds quiz fri 2pm /exam /calendar ');
	await page.keyboard.press('Enter');
	await expect(page.locator('.toast')).toContainText('Added "ds quiz"');
	await expect(box).toHaveValue('');
	// filler -> planner only, snapped, typo day word
	await page.keyboard.type('e2e drive tommorow 6:07pm to 8pm');
	await page.keyboard.press('Enter');
	await expect(page.locator('.toast')).toContainText('Added "e2e drive"');
	await expect(box).toHaveValue('');
	// both
	await page.keyboard.type('/hobby e2e outing tmrw 2pm to 4pm /both ');
	await page.keyboard.press('Enter');
	await expect(page.locator('.toast')).toContainText('Added "e2e outing"');
	await expect(box).toHaveValue('');
	await page.keyboard.press('Escape');
	await expect(dlg).toHaveCount(0);

	const d = await today();
	const r = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 8)}`);
	const j = r.j as {
		items: { id: string; title: string; type: string; time: string; date: string }[];
		blocks: { label: string; itemId: string | null; startAt: string; endAt: string }[];
	};
	const quiz = j.items.find((i) => i.title === 'ds quiz');
	expect(quiz).toMatchObject({ type: 'Exam', time: '14:00' });
	expect(new Date(quiz!.date + 'T00:00:00Z').getUTCDay()).toBe(5); // a Friday
	expect(j.blocks.some((b) => b.itemId === quiz?.id)).toBe(false);
	// planner-only: block, no calendar item
	expect(j.items.some((i) => i.title === 'e2e drive')).toBe(false);
	const drive = j.blocks.find((b) => b.label === 'e2e drive');
	// planner-only still has an item of its own, without a date
	const own = (await api('GET', `/api/items/${drive?.itemId}`)).j as {
		item: { title: string; date: string | null };
	};
	expect(own.item).toMatchObject({ title: 'e2e drive', date: null });
	expect(drive?.startAt.slice(11, 16)).toBe('10:00'); // 18:00 KL
	expect(drive?.endAt.slice(11, 16)).toBe('12:00');
	// both: item + linked block
	const outing = j.items.find((i) => i.title === 'e2e outing');
	expect(outing?.time).toBe('14:00');
	expect(j.blocks.find((b) => b.itemId === outing?.id)?.startAt.slice(11, 16)).toBe('06:00');
});

test('planner drag box takes commands: typed time moves the box, /calendar option', async () => {
	await page.goto('/');
	const grid = page.locator('.planner .grid');
	const gb = (await grid.boundingBox())!;
	const y = (min: number) => gb.y + ((min - 7 * 60) * 48) / 60; // grid starts 07:00 (default roll)
	await page.mouse.move(gb.x + 150, y(9 * 60) + 2);
	await page.mouse.down();
	await page.mouse.move(gb.x + 150, y(10 * 60) - 2, { steps: 6 });
	await page.mouse.up();
	const box = page.locator('.planner .lt-slotcmd input');
	await expect(box).toBeFocused();
	await page.keyboard.type('e2e cmd block /hobby 5pm to 6:30pm');
	// the block's own label (the popup inside it says the same time)
	await expect(page.locator('.planner .draft > .tm')).toContainText('17:00 – 18:30');
	await page.keyboard.press('Enter');
	await expect(page.locator('.blk[aria-label^="e2e cmd block,"]')).toHaveAttribute(
		'aria-label',
		/17:00 – 18:30/,
	);
	// calendar option via the Show on chip
	await page.mouse.move(gb.x + 150, y(19 * 60) + 2);
	await page.mouse.down();
	await page.mouse.move(gb.x + 150, y(20 * 60) - 2, { steps: 6 });
	await page.mouse.up();
	await page.keyboard.type('e2e cal from drag');
	const slot = page.locator('.planner .lt-slotcmd');
	await slot.getByRole('button', { name: /^Show on/ }).click();
	await slot.getByRole('button', { name: /^Calendar/ }).click();
	await expect(slot.getByRole('button', { name: /^Show on/ })).toContainText('Calendar');
	await expect(box).toHaveValue('e2e cal from drag');
	await box.press('Enter');
	await expect(box).toHaveCount(0);
	const d = await today();
	const r = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 1)}`);
	const j = r.j as { items: { title: string; time: string | null }[] };
	expect(j.items.find((i) => i.title === 'e2e cal from drag')?.time).toBe('19:00');
});

test('week drag box: same commands, typed time moves the selection', async () => {
	const d = await today();
	await page.goto('/week');
	const col = (await page.locator(`.fc-timegrid-col[data-date="${d}"]`).boundingBox())!;
	const row = async (t: string) =>
		(await page.locator(`.fc-timegrid-slot-lane[data-time="${t}"]`).boundingBox())!;
	const a = await row('08:00:00');
	const b = await row('08:30:00');
	await page.mouse.move(col.x + col.width / 2, a.y + 3);
	await page.mouse.down();
	await page.mouse.move(col.x + col.width / 2, b.y + b.height - 3, { steps: 6 });
	await page.mouse.up();
	const pop = page.getByRole('dialog', { name: 'New entry' });
	await expect(pop).toContainText('08:00 – 09:00');
	await expect(pop.locator('input')).toBeFocused();
	await page.keyboard.type('e2e week cmd /work 9:15am to 10am');
	await expect(page.locator('.fc-highlight, .fc-event-mirror').first()).toBeVisible();
	await page.waitForTimeout(300);
	await page.keyboard.press('Enter');
	await expect(pop).toHaveCount(0);
	const r = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 1)}`);
	const j = r.j as { blocks: { label: string; startAt: string; endAt: string; type: string | null }[] };
	const blk = j.blocks.find((x) => x.label === 'e2e week cmd');
	expect(blk && [blk.startAt, blk.endAt, blk.type]).toEqual([utc(d, '09:15'), utc(d, '10:00'), 'Work']);
	// Esc cancels
	await page.mouse.move(col.x + col.width / 2, a.y + 3);
	await page.mouse.down();
	await page.mouse.move(col.x + col.width / 2, b.y + b.height - 3, { steps: 6 });
	await page.mouse.up();
	await expect(pop).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(pop).toHaveCount(0);
	// month heatmap on top of the side column, this week highlighted
	const map = page.getByRole('region', { name: 'Month overview' });
	await expect(map).toContainText(/Week \d of \d/);
	await expect(map.locator('.row.on')).toHaveCount(1);
	// one dashed box while selecting (no doubled highlight)
	await page.mouse.move(col.x + col.width / 2, a.y + 3);
	await page.mouse.down();
	await page.mouse.move(col.x + col.width / 2, b.y + b.height - 3, { steps: 6 });
	await page.mouse.up();
	await expect(page.locator('.fc-highlight').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(page.locator('.fc-event-mirror')).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(pop).toHaveCount(0);
	// drag a plain block onto Not scheduled -> becomes an all-day item there, block gone
	const notsch = page.getByRole('region', { name: 'Not scheduled' });
	const ev = page.locator('.lt-blk', { hasText: 'e2e week cmd' });
	await ev.scrollIntoViewIfNeeded();
	const eb = (await ev.boundingBox())!;
	const nb = (await notsch.boundingBox())!;
	await page.mouse.move(eb.x + 30, eb.y + 8);
	await page.mouse.down();
	await page.mouse.move(eb.x + 60, eb.y + 40, { steps: 5 });
	await expect(notsch).toHaveClass(/drop/);
	await page.mouse.move(nb.x + nb.width / 2, nb.y + 30, { steps: 12 });
	await page.mouse.up();
	await expect(page.locator('.lt-blk', { hasText: 'e2e week cmd' })).toHaveCount(0);
	await expect(notsch.locator('.row', { hasText: 'e2e week cmd' })).toBeVisible();
	// ⊗ on the list row deletes it (undo toast like Home)
	await notsch.locator('.row', { hasText: 'e2e week cmd' }).hover();
	await notsch.getByRole('button', { name: 'Delete e2e week cmd' }).click();
	await expect(notsch.locator('.row', { hasText: 'e2e week cmd' })).toHaveCount(0);
	await expect(page.locator('.toast, [role=status]').first()).toContainText('Deleted');
	// ⊗ on a timeline block
	const drive = page.locator('.lt-blk', { hasText: 'e2e drive' });
	if (await drive.count()) {
		await drive.hover();
		await drive.getByRole('button', { name: 'Delete e2e drive' }).click();
		await expect(page.locator('.lt-blk', { hasText: 'e2e drive' })).toHaveCount(0);
	}
	// gap between all-day row and first hour; bottom edge rolls late hours (shared setting)
	const allDay = (await page.locator('.fc-daygrid-body').first().boundingBox())!;
	const first = await row('07:00:00');
	expect(first.y - (allDay.y + allDay.height)).toBeGreaterThanOrEqual(18);
	const bot = page.getByRole('separator', { name: /Timeline ends at 24:00/ });
	await bot.scrollIntoViewIfNeeded();
	const bb = (await bot.boundingBox())!;
	await page.mouse.move(bb.x + 200, bb.y + bb.height / 2);
	await page.mouse.down();
	await page.mouse.move(bb.x + 200, bb.y + bb.height / 2 - 48, { steps: 6 });
	await page.mouse.up();
	await expect(page.getByRole('separator', { name: /Timeline ends at 23:00/ })).toContainText('Sleep');
	await expect(page.locator('.fc-timegrid-slot-lane[data-time="23:00:00"]')).toHaveCount(0);
	await page.getByRole('separator', { name: /Timeline ends at 23:00/ }).click();
	await expect(page.locator('.fc-timegrid-slot-lane[data-time="23:00:00"]')).toHaveCount(1);
});

// #565: dragging one date of a repeating block to Not scheduled must be undoable from its toast
test('week: unscheduling a repeating block occurrence is undoable', async () => {
	const d = await today();
	const made = await api('POST', '/api/blocks', {
		label: 'e2e repeat unsch',
		startAt: utc(d, '13:00'),
		endAt: utc(d, '14:00'),
		rrule: 'FREQ=DAILY',
	});
	const series = (made.j as { block: { id: string } }).block.id;
	try {
		await page.goto('/week');
		const ev = page.locator('.lt-blk', { hasText: 'e2e repeat unsch' }).first();
		await ev.scrollIntoViewIfNeeded();
		const eb = (await ev.boundingBox())!;
		const notsch = page.getByRole('region', { name: 'Not scheduled' });
		const nb = (await notsch.boundingBox())!;
		await page.mouse.move(eb.x + 30, eb.y + 8);
		await page.mouse.down();
		await page.mouse.move(eb.x + 60, eb.y + 40, { steps: 5 });
		await page.mouse.move(nb.x + nb.width / 2, nb.y + 30, { steps: 12 });
		await page.mouse.up();
		// the date left the grid, an all-day item took its place
		const state = async () => {
			const r = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 1)}`);
			const j = r.j as { items: { title: string }[]; blocks: { label: string; startAt: string }[] };
			return [
				j.blocks.some((b) => b.label === 'e2e repeat unsch' && b.startAt === utc(d, '13:00')),
				j.items.some((i) => i.title === 'e2e repeat unsch'),
			];
		};
		await expect.poll(state).toEqual([false, true]);
		await expect(notsch.locator('.row', { hasText: 'e2e repeat unsch' })).toBeVisible();
		// Undo puts the occurrence back and removes the item
		await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
		await expect.poll(state).toEqual([true, false]);
	} finally {
		await api('DELETE', `/api/blocks/${series}?scope=all`);
	}
});

test('item opens as centre peek: blur, rename in place, notes, linked block, hover X', async () => {
	const d = await today();
	await page.goto(`/?d=${d}`);
	const chip = page.locator('.lt-chip', { hasText: /DS Quiz/ });
	// exam countdown on the chip
	await expect(chip.locator('.lt-dl')).toHaveText('Today');
	await chip.locator('.lt-title').click();
	const dlg = page.getByRole('dialog', { name: 'Item' });
	await expect(dlg).toBeVisible();
	await expect(page).toHaveURL(/\/item\/itm_/);
	await expect(page.locator('.scrim')).toHaveCSS('backdrop-filter', /blur/);
	await expect(dlg.locator('.count')).toHaveText('Due today');
	// rename on the title itself
	await dlg.locator('.title-btn').click();
	await dlg.locator('#iv-title').fill('DS Quiz 2');
	await page.keyboard.press('Enter');
	await expect(dlg.locator('.title-btn .tt')).toHaveText('DS Quiz 2');
	// markdown page
	await dlg.locator('.empty').click();
	await dlg.locator('#iv-notes').fill('# Plan\n- chapter 3');
	await expect(dlg.locator('.savestate')).toContainText('Saved');
	await page.keyboard.press('Escape');
	await expect(dlg.locator('.rendered h1')).toHaveText('Plan');
	// drag empty time in the item's timeline -> linked block in item colour
	const grid = dlg.locator('.planner .grid');
	await grid.scrollIntoViewIfNeeded();
	const sc = dlg.locator('.planner .scroll');
	await sc.evaluate((el) => (el.scrollTop = 2 * 48));
	const gb = (await grid.boundingBox())!;
	const y = (min: number) => gb.y + ((min - 7 * 60) * 48) / 60; // grid starts 07:00 (default roll)
	await page.mouse.move(gb.x + 150, y(10 * 60) + 2);
	await page.mouse.down();
	await page.mouse.move(gb.x + 150, y(11 * 60) - 2, { steps: 8 });
	await page.mouse.up();
	const b = dlg.locator('.blk[aria-label^="DS Quiz 2, 10:00 – 11:00"]');
	await expect(b).toBeVisible();
	await expect(b).toHaveCSS('background-color', 'rgb(184, 74, 68)');
	// Esc closes, home planner shows the same linked block
	await page.keyboard.press('Escape');
	await expect(dlg).toBeHidden();
	await expect(page).toHaveURL(/\/(\?d=.*)?$/);
	const home = page.locator('.home .blk[aria-label^="DS Quiz 2, 10:00 – 11:00"]');
	await expect(home).toBeAttached();
	// hover X deletes it (with undo)
	await home.scrollIntoViewIfNeeded();
	await home.hover();
	await expect(home.locator('.bx')).toHaveCSS('opacity', '1');
	await home.locator('.bx').click();
	await expect(page.locator('.toast')).toContainText('Deleted');
	await expect(home).toHaveCount(0);
	await page.locator('.toast .undo').click();
	await expect(home).toBeAttached();
});

test('notes on a repeating item send the chosen scope (#243)', async () => {
	const d = plusDay(await today(), 1);
	const made = await api('POST', '/api/items', {
		title: 'Scope notes probe',
		date: d,
		time: '09:00',
		rrule: 'FREQ=DAILY;COUNT=3',
	});
	expect(made.s).toBe(201);
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}`);
		// #251: items have the same click/keyboard copy path as blocks
		await page.getByRole('button', { name: 'Duplicate' }).click();
		await expect(page.locator('.toast')).toContainText('Copy "Scope notes probe"');
		const dupCal = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 1)}`);
		const copy = (dupCal.j.items as { id: string; title: string }[]).find(
			(i) => i.title === 'Scope notes probe' && i.id !== id,
		);
		if (copy) await api('DELETE', `/api/items/${copy.id}`);
		await page.getByRole('button', { name: 'Click to write. Use - for a list, # for a heading.' }).click();
		await page.getByRole('radio', { name: 'This item' }).check();
		await page.getByRole('button', { name: 'Edit', exact: true }).click();
		const textarea = page.locator('#iv-notes');
		await expect(textarea).toBeVisible();
		const sent = page.waitForRequest(
			(r) => r.method() === 'PATCH' && r.url().includes(`/api/items/`) && !!r.postData()?.includes('notes'),
		);
		await textarea.fill('only on this date');
		await textarea.press('Escape');
		const req = await sent;
		expect(JSON.parse(req.postData() as string)).toMatchObject({ scope: 'this', notes: 'only on this date' });
		// the next occurrence still has no note: the whole series was not rewritten
		const cal = await api('GET', `/api/calendar?from=${plusDay(d, 1)}&to=${plusDay(d, 2)}`);
		const next = (cal.j.items as { seriesId?: string; notes?: string | null }[]).find(
			(i) => i.seriesId === id,
		);
		expect(next?.notes ?? null).toBeNull();
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

test('repeat occurrence view follows a detached row and recovers after Undo (#278)', async () => {
	const made = await api('POST', '/api/items', {
		title: 'Stale view probe',
		date: '2031-07-01',
		rrule: 'FREQ=WEEKLY;COUNT=6',
	});
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}@2031-07-08`);
		const sq = page.locator('button.sq').first();
		await expect(sq).toHaveAttribute('aria-label', /Not started/);
		await sq.click();
		await expect(sq).toHaveAttribute('aria-label', /In progress/);
		await expect(page).not.toHaveURL(/@/); // the address is the detached row now
		await page.keyboard.press('Control+z');
		await expect(sq).toHaveAttribute('aria-label', /Not started/); // not the deleted row
		expect(decodeURIComponent(page.url())).toContain(`${id}@2031-07-08`);
		await sq.click(); // acts on a live row: no 404
		await expect(sq).toHaveAttribute('aria-label', /In progress/);
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

test('"This and following" edit keeps the item page; Undo moves the sheet back (#362, #278)', async () => {
	const made = await api('POST', '/api/items', {
		title: 'Split probe',
		date: '2031-07-01',
		rrule: 'FREQ=WEEKLY;COUNT=6',
	});
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}@2031-07-08`);
		await page.locator('.title-btn').click();
		await page.locator('#iv-title').fill('Split probe 2');
		await page.locator('#iv-title').press('Enter');
		await page.getByLabel('This and following').check();
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page.getByRole('heading', { level: 1, name: /Split probe 2/ })).toBeVisible();
		await page.waitForLoadState('networkidle'); // the refresh after Save re-runs the route load
		await expect(page.getByText('Not found')).toHaveCount(0); // #362
		await expect(page).not.toHaveURL(/@/);
		await page.mouse.click(5, 300); // a non-field area
		await page.keyboard.press('Control+z');
		await expect(page.getByRole('heading', { level: 1, name: 'Split probe', exact: true })).toBeVisible(); // #278: the sheet follows the restored series
		await expect(page.getByText('Not found')).toHaveCount(0);
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

test('Undo after a reload on the split row moves the sheet back (#278)', async () => {
	const made = await api('POST', '/api/items', {
		title: 'Reload probe',
		date: '2031-07-01',
		rrule: 'FREQ=WEEKLY;COUNT=6',
	});
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}@2031-07-08`);
		await page.locator('.title-btn').click();
		await page.locator('#iv-title').fill('Reload probe 2');
		await page.locator('#iv-title').press('Enter');
		await page.getByLabel('This and following').check();
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page.getByRole('heading', { level: 1, name: /Reload probe 2/ })).toBeVisible();
		await expect(page).not.toHaveURL(/@/);
		await page.reload();
		await expect(page.getByRole('heading', { level: 1, name: /Reload probe 2/ })).toBeVisible();
		await page.mouse.click(5, 300);
		await page.keyboard.press('Control+z');
		await expect(page.getByRole('heading', { level: 1, name: 'Reload probe', exact: true })).toBeVisible();
		await expect(page.getByText('Not found')).toHaveCount(0);
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

for (const how of ['tick', 'rename this and following', 'rename this item'] as const) {
	test(`toast Undo after a repeating-item ${how} keeps the sheet on a live row (#375)`, async () => {
		const title = `Toast undo ${how}`;
		const made = await api('POST', '/api/items', { title, date: '2031-07-01', rrule: 'FREQ=WEEKLY;COUNT=6' });
		const id = made.j.item.id as string;
		const toast = page.locator('.toast');
		try {
			await page.goto(`/item/${id}@2031-07-08`);
			if (how === 'tick') {
				await page.locator('button.sq').first().click();
				await expect(toast).toContainText('Started');
			} else {
				await page.locator('.title-btn').click();
				await page.locator('#iv-title').fill(`${title} 2`);
				await page.locator('#iv-title').press('Enter');
				await page
					.getByRole('radio', { name: how === 'rename this item' ? 'This item' : 'This and following' })
					.check();
				await page.getByRole('button', { name: 'Save', exact: true }).click();
				await expect(toast).toContainText('Renamed');
			}
			await expect(page).not.toHaveURL(/@/); // on the new row
			await page.waitForLoadState('networkidle');
			await toast.getByRole('button', { name: 'Undo' }).click();
			await expect(page).toHaveURL(/%40|@/); // the address leaves the deleted row
			await page.waitForLoadState('networkidle');
			await expect(page.getByText('Not found')).toHaveCount(0); // page card and toast
			await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
			expect(decodeURIComponent(page.url())).toContain(`${id}@2031-07-08`);
		} finally {
			await api('DELETE', `/api/items/${id}`);
		}
	});
}

test('open sign-up + swap share codes: partner calendar read-only, hidden types Busy, overlap switch', async ({
	browser,
}) => {
	const d = await today();
	// Jeremy makes a code: Event + Dating + Blocks visible, rest Busy
	await page.goto('/settings/sharing');
	await expect(page.getByText('Nobody. Your calendar is private.')).toBeVisible();
	await page.getByRole('button', { name: 'Make a code' }).click();
	const jCode = (await page.getByLabel('Your share code').textContent())!.trim();
	expect(jCode).toMatch(/^LT-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
	await expect(page.getByText(/Shows Event, Date, Planner blocks · until/)).toBeVisible();

	// new installs start invite-only: Jeremy opens sign-up first
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="1"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();

	// Neina makes her own account (no invite code while sign-up is open)
	const n = await (await browser.newContext()).newPage();
	await n.goto('/signup');
	await expect(n.getByLabel('Invite code')).toHaveCount(0);
	await n.fill('#nu', 'neina');
	await n.fill('#dn', 'Neina');
	await n.fill('#np', PW + ' 2');
	await n.fill('#cp', PW + ' 2');
	await n.getByRole('button', { name: 'Create account' }).click();
	await n.waitForURL((u) => u.pathname === '/');
	await n.getByRole('button', { name: 'Skip tour' }).click();
	// her calendar starts empty: none of Jeremy's things
	await expect(n.locator('.lt-chip', { hasText: 'Groceries' })).toHaveCount(0);
	// she enters his code
	await n.goto('/settings/sharing');
	await n.getByLabel('Code from the other person').fill(jCode.toLowerCase());
	await n.getByRole('button', { name: 'Add calendar' }).click();
	await expect(n.getByText(/You can now see Jeremy's calendar/)).toBeVisible();
	// the same code cannot be used twice
	await n.getByLabel('Code from the other person').fill(jCode);
	await n.getByRole('button', { name: 'Add calendar' }).click();
	await expect(n.getByRole('alert')).toContainText('not valid');

	// Home: Groceries (Event) shown with J badge, read-only; DS Quiz (Exam) only as Busy
	await n.goto('/');
	const groc = n.locator('.lt-chip.lt-theirs', { hasText: 'Groceries' });
	await expect(groc).toBeVisible();
	await expect(groc.locator('.lt-who')).toHaveText('J');
	await expect(groc.locator('.lt-sq')).toHaveCount(0);
	await expect(n.locator('.lt-chip', { hasText: 'DS Quiz' })).toHaveCount(0);
	await expect(n.locator('.lt-chip.lt-busy', { hasText: 'Busy' }).first()).toBeVisible();
	const r = await n.evaluate(
		async (q) => (await fetch(q)).text(),
		`/api/calendar?from=${d}&to=${plusDay(d, 1)}`,
	);
	expect(r).not.toContain('DS Quiz');
	// overlap switch hides them
	const sw = n.getByRole('switch', { name: /Overlap/ });
	await expect(sw).toHaveAttribute('aria-checked', 'true');
	await sw.click();
	await expect(sw).toHaveAttribute('aria-checked', 'false');
	await expect(n.locator('.lt-chip.lt-theirs')).toHaveCount(0);
	await sw.click();
	await expect(n.locator('.lt-chip.lt-theirs').first()).toBeVisible();

	// Neina's code -> Jeremy (mutual)
	await n.goto('/settings/sharing');
	await n.getByRole('button', { name: 'Make a code' }).click();
	const nCode = (await n.getByLabel('Your share code').textContent())!.trim();
	await page.goto('/settings/sharing');
	await page.getByLabel('Code from the other person').fill(jCode);
	await page.getByRole('button', { name: 'Add calendar' }).click();
	await expect(page.getByRole('alert')).toContainText(/own code|not valid/);
	await page.getByLabel('Code from the other person').fill(nCode);
	await page.getByRole('button', { name: 'Add calendar' }).click();
	await expect(page.getByText(/You can now see Neina's calendar/)).toBeVisible();
	await page.reload();
	await expect(page.locator('.person', { hasText: 'Neina' })).toHaveCount(2); // sees mine + I see hers

	// Jeremy removes her: she no longer sees his calendar
	await page
		.locator('section', { hasText: 'Who can see my calendar' })
		.getByRole('button', { name: 'Remove' })
		.click();
	await expect(page.getByText('Removed. They can no longer see your calendar.')).toBeVisible();
	await n.goto('/');
	await expect(n.locator('.lt-chip.lt-theirs')).toHaveCount(0);
	await expect(n.getByRole('switch', { name: /Overlap/ })).toHaveCount(0);
	await n.context().close();
});

test('month: double-click a day opens the add box; N palette covers the whole screen', async () => {
	await page.goto('/');
	const d = plusDay(await today(), 2);
	const cell = page.locator(`.fc-daygrid-day[data-date="${d}"]`);
	await cell.locator('.fc-daygrid-day-top').dblclick();
	const box = page.locator('.slotpop .lt-slotcmd input');
	await expect(box).toBeFocused();
	await expect(page.locator('.slotpop')).toContainText('all day');
	await box.fill('Picnic dblclick');
	await page.keyboard.press('Enter');
	await expect(page.locator('.slotpop')).toHaveCount(0);
	await expect(cell.locator('.lt-chip', { hasText: 'Picnic dblclick' })).toBeVisible();
	await expect(cell.locator('.lt-chip', { hasText: 'Picnic dblclick' })).toHaveClass(/t-none/); // no /type = No type
	// quick add overlay is full screen (not trapped in the header)
	await page.keyboard.press('n');
	const scrim = page.locator('.scrim');
	await expect(scrim).toBeVisible();
	const sb = (await scrim.boundingBox())!;
	expect(sb.height).toBeGreaterThan(600);
	await page.keyboard.press('Escape');
	await expect(scrim).toHaveCount(0);
	// #250: the palette's Quick add action must actually open Quick add
	await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Search and go' });
	await expect(palette).toBeVisible();
	await palette.getByRole('option', { name: /Quick add/ }).click();
	await expect(page.getByRole('dialog', { name: 'Quick add' })).toBeVisible();
	await page.keyboard.press('Escape');
	// closed, or its step back in history cuts off the next test's goto
	await expect(page.getByRole('dialog', { name: 'Quick add' })).toHaveCount(0);
});

test('theme: new account = Auto (D-07); sun/moon = fixed choice; Auto schedule recalculates at once', async () => {
	await page.goto('/');
	const btn = page.locator('header button.theme[aria-pressed]');
	await expect(btn).toHaveClass(/auto/);
	await expect(btn).toHaveAttribute('title', /^Auto:/);
	const start = (await page.locator('html').getAttribute('data-theme')) as string;
	const other = start === 'dark' ? 'light' : 'dark';
	await btn.click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', other);
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', other);
	await expect(btn).not.toHaveClass(/auto/);
	// Auto with a light window that covers now -> light; one that excludes now -> dark (no reload)
	await page.goto('/settings/preferences');
	// one save at a time: fill() on a time input already fires change, and a late "Saved" toast would cover the
	// D-08 error below (one toast slot; an extra dispatchEvent('change') used to save twice, seen in CI)
	const saved = () =>
		page.waitForResponse((r) => r.url().endsWith('/api/me/prefs') && r.request().method() === 'PATCH');
	let done = saved();
	await page.getByRole('radio', { name: 'Auto' }).check();
	await done;
	done = saved();
	await page.getByLabel('Light from').fill('00:00');
	await done;
	done = saved();
	await page.getByLabel('Dark from').fill('23:59');
	await done;
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	// D-08: same start time refused
	await page.getByLabel('Light from').fill('23:59');
	await expect(page.locator('.toast')).toContainText('different start times');
	await page.getByRole('radio', { name: 'Dark', exact: true }).check();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('v2 P1: type bar hides a type, new custom type, Ctrl+Z undo, 24 px hit area, Schedule…', async () => {
	const d = await today();
	// today's cell can be crowded with seeded + earlier-test events; use a quiet day next month for the chip
	const rd = `${new Date(Date.parse(d + 'T00:00:00Z') + 35 * 864e5).toISOString().slice(0, 7)}-10`;
	await page.goto('/');
	// new type from the type bar
	await page.getByRole('button', { name: 'New type' }).click();
	await page.getByLabel('Name').fill('Bills');
	await page.getByRole('button', { name: 'Add type' }).click();
	await expect(page.getByRole('button', { name: /Bills/, pressed: true })).toBeVisible();
	await expect(page.locator('.count')).toContainText('6 / 10 types');
	// quick add with its slug lands as that type
	const r = await api('POST', '/api/quickadd', { text: `rent ${rd} /calendar /bills` });
	expect(r.s).toBe(201);
	await page.goto(`/?m=${rd.slice(0, 7)}`);
	const chip = page.locator('.lt-chip', { hasText: 'rent' });
	await expect(chip).toBeVisible();
	// hide Bills -> chip gone (only for me), show again -> back
	await page.getByRole('button', { name: /Bills/ }).click();
	await expect(chip).toHaveCount(0);
	await page.getByRole('button', { name: /Bills/ }).click();
	await expect(chip).toBeVisible();
	// 24 px: a click 10 px left of the square's centre still hits it
	const sq = chip.locator('.lt-sq');
	const box = await sq.boundingBox();
	expect(box).toBeTruthy();
	const hit = await page.evaluate(
		([x, y]) => (document.elementFromPoint(x as number, y as number) as HTMLElement | null)?.className ?? '',
		[(box?.x ?? 0) + (box?.width ?? 0) / 2 - 10, (box?.y ?? 0) + (box?.height ?? 0) / 2] as const,
	);
	expect(hit).toContain('lt-sq');
	// rename via the item view, then Ctrl+Z (focus outside fields) undoes it
	const id = (r.j as { item: { id: string } }).item.id;
	expect((await api('PATCH', `/api/items/${id}`, { title: 'rent paid' })).s).toBe(200);
	await page.reload();
	await expect(page.locator('.lt-chip', { hasText: 'rent paid' })).toBeVisible();
	await page.locator('body').click({ position: { x: 5, y: 880 } });
	await page.keyboard.press('Control+z');
	await expect(page.locator('.undid')).toContainText('Undid: Rename "rent"');
	await expect(page.locator('.lt-chip', { hasText: 'rent paid' })).toHaveCount(0);
	await expect(page.locator('.lt-chip', { hasText: /^.*rent$/ })).toBeVisible();
	// Schedule… on a due chip = linked block without dragging
	await page.goto(`/?d=${rd}`);
	await page.getByRole('button', { name: 'Schedule rent' }).click();
	await page.locator('.sched .pop').getByLabel('Start').fill('20:00');
	await page.getByRole('button', { name: 'Block time' }).click();
	await expect(page.locator('.toast')).toContainText('Blocked "rent" 20:00, 60 min');
	const cal = await api('GET', `/api/calendar?from=${rd}&to=${plusDay(rd, 1)}`);
	expect((cal.j as { blocks: { itemId: string | null }[] }).blocks.some((b) => b.itemId === id)).toBe(true);
});

test('v2 P2 Keep: note, checklist nesting, label + binder filters, pin/archive/trash, search', async () => {
	await page.goto('/notes');
	await expect(page.getByText('No notes yet.')).toBeVisible();
	// KEEP-001: title + body, autosave, close
	await page.getByRole('button', { name: 'New note' }).first().click();
	await page.locator('div.note').getByPlaceholder('Title').fill('Groceries');
	await page.locator('div.note').getByPlaceholder('Note', { exact: true }).fill('milk and eggs');
	await expect(page.locator('.note .state')).toContainText('Saved');
	await page.keyboard.press('Escape');
	await expect(page.locator('article.note', { hasText: 'Groceries' })).toBeVisible();
	// empty note is dropped on close
	await page.getByRole('button', { name: 'New note' }).first().click();
	await page.keyboard.press('Escape');
	await expect(page.locator('article.note')).toHaveCount(1);
	// KEEP-005/006: checklist, nested child, check one item only
	await page.getByRole('button', { name: 'New note' }).first().click();
	await page.locator('div.note').getByPlaceholder('Title').fill('Trip');
	await page.getByRole('button', { name: 'Checklist' }).click();
	await page.getByRole('button', { name: '+ List item' }).click();
	await page.keyboard.type('pack');
	await page.keyboard.press('Enter');
	await page.keyboard.type('buy rambutan');
	await page.keyboard.press('Tab'); // nest under "pack"
	await page.getByRole('checkbox', { name: 'Done: buy rambutan' }).check();
	// label from inside the note
	await page.getByLabel('New label').fill('travel');
	await page.getByLabel('New label').press('Enter');
	await expect(page.locator('.note .state')).toContainText('Saved');
	await page.keyboard.press('Escape');
	const trip = page.locator('article.note', { hasText: 'Trip' });
	await expect(trip.locator('li.done')).toHaveText(/buy rambutan/);
	await expect(trip.locator('li').first()).not.toHaveClass(/done/);
	// KEEP-014 search finds checklist text
	await page.getByLabel('Search notes').fill('rambutan');
	await expect(page.locator('article.note')).toHaveCount(1);
	await page.getByRole('button', { name: 'Clear' }).first().click();
	await expect(page.locator('article.note')).toHaveCount(2);
	// label filter
	await page
		.getByRole('button', { name: /#travel/ })
		.first()
		.click();
	await expect(page.locator('article.note')).toHaveCount(1);
	await page
		.getByRole('button', { name: /#travel/ })
		.first()
		.click();
	// KEEP-010: pin then archive -> not pinned; KEEP-011 archive -> restore
	await trip.getByRole('button', { name: 'Pin' }).click();
	await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();
	await page.locator('article.note', { hasText: 'Trip' }).getByRole('button', { name: 'Archive' }).click();
	await expect(page.getByRole('heading', { name: 'Pinned' })).toHaveCount(0);
	await page.goto('/notes?scope=archive');
	await page.locator('article.note', { hasText: 'Trip' }).getByRole('button', { name: 'Unarchive' }).click();
	await expect(page.locator('article.note', { hasText: 'Trip' })).toHaveCount(0);
	await page.goto('/notes');
	await expect(page.locator('article.note', { hasText: 'Trip' })).toBeVisible();
	// KEEP-012/013: trash -> delete forever needs a confirm
	await page
		.locator('article.note', { hasText: 'Groceries' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(page.locator('article.note', { hasText: 'Groceries' })).toHaveCount(0); // delete landed
	await page.goto('/notes?scope=trash');
	// #244: Restore must bring the owner's note back instead of 404ing
	await page
		.locator('article.note', { hasText: 'Groceries' })
		.getByRole('button', { name: 'Restore' })
		.click();
	await expect(page.getByText('Trash is empty.')).toBeVisible();
	await page.goto('/notes');
	await expect(page.locator('article.note', { hasText: 'Groceries' })).toBeVisible();
	// trash again, then delete forever (needs a confirm)
	await page
		.locator('article.note', { hasText: 'Groceries' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await page.goto('/notes?scope=trash');
	await page.getByRole('button', { name: 'Delete forever' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click(); // in-app confirm (#109)
	await expect(page.getByText('Trash is empty.')).toBeVisible();
});

test('repeat end is editable on the normal row without Custom (#263)', async () => {
	const t = await today();
	const made = await api('POST', '/api/items', {
		title: 'Repeat end probe',
		date: plusDay(t, 1),
		time: '09:00',
		rrule: 'FREQ=WEEKLY',
	});
	expect(made.s).toBe(201);
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}`);
		await page.getByLabel('Repeat ends').selectOption('until');
		await page.getByLabel('End date').fill('2027-05-18');
		await page.getByLabel('End date').press('Tab');
		await expect
			.poll(async () => ((await api('GET', `/api/items/${id}`)).j.item as { rrule: string }).rrule)
			.toContain('UNTIL=2027-05-18');
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

test('repeat "On date" keeps the series; an end before the start is refused (#296)', async () => {
	const made = await api('POST', '/api/items', {
		title: 'Repeat ondate probe',
		date: '2028-01-03',
		rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
	});
	const id = made.j.item.id as string;
	try {
		await page.goto(`/item/${id}`);
		await page.getByLabel('Repeat ends').selectOption('until');
		await expect
			.poll(async () => ((await api('GET', `/api/items/${id}`)).j.item as { rrule: string }).rrule)
			.toBe('FREQ=WEEKLY;BYDAY=MO;UNTIL=2028-02-02'); // start + 30 days, not the start itself
		await expect(page.locator('.toast')).toContainText('Repeats '); // one toast slot: this save's toast first
		await page.getByLabel('End date').fill('2027-12-01');
		await page.getByLabel('End date').press('Tab');
		await expect(page.locator('.toast')).toContainText('on or after the start');
		expect(((await api('GET', `/api/items/${id}`)).j.item as { rrule: string }).rrule).toContain('UNTIL=2028-02-02'); // prettier-ignore
		expect((await api('PATCH', `/api/items/${id}`, { rrule: 'FREQ=DAILY;UNTIL=2027-12-01' })).s).toBe(400);
	} finally {
		await api('DELETE', `/api/items/${id}`);
	}
});

test('v2 P2 phone: opens on Today, Now card, + Add, Keep quick note, no sideways scroll at 360 px', async ({
	browser,
}) => {
	const ctx = await browser.newContext({
		storageState: await page.context().storageState(),
		viewport: { width: 390, height: 844 },
		timezoneId: 'Asia/Kuala_Lumpur',
		hasTouch: true,
	});
	const ph = await ctx.newPage();
	await ph.goto('/');
	await expect(ph).toHaveURL(/\/today$/); // MOB-001
	await expect(ph.getByRole('navigation', { name: 'Phone navigation' })).toBeVisible();
	await expect(ph.locator('.now')).toContainText(/Now/); // MOB-002 (in a block, a gap, or free)
	// MOB-003: + Add -> Plan it makes a block
	await ph.getByRole('button', { name: 'Add', exact: true }).click();
	await ph.keyboard.type('stretch 23:00 to 23:30');
	await ph.getByRole('button', { name: /^Add to / }).click();
	await expect(ph.locator('.toast')).toContainText('Added "stretch"');
	await ph.getByRole('dialog', { name: 'Add' }).getByRole('button', { name: 'Close' }).click();
	await expect(ph.getByRole('dialog', { name: 'Add' })).toBeHidden();
	await expect(ph.locator('.wheel')).toContainText('stretch');
	// MOB-005: square cycles by tap
	const row = ph.locator('.ent', { hasText: 'stretch' });
	await row.locator('button.sq').click();
	await expect(row.locator('button.sq')).toHaveAttribute('aria-label', /In progress/);
	// MOB-004: Keep -> quick note saves
	await ph.getByRole('button', { name: 'Add', exact: true }).click();
	await ph.getByRole('tab', { name: 'Quick note' }).click();
	await ph.getByLabel('Note').fill('phone idea');
	await ph.getByRole('button', { name: 'Save note' }).click();
	await expect(ph.locator('.toast')).toContainText('Note saved');
	await expect(ph.getByRole('dialog', { name: 'Add' })).toBeHidden();
	await ph.getByRole('link', { name: 'Notes' }).click();
	await expect(ph.locator('article.note', { hasText: 'phone idea' })).toBeVisible();
	// MOB-008: no horizontal overflow at 360 px on the phone screens
	await ph.setViewportSize({ width: 360, height: 780 });
	for (const p of ['/today', '/notes', '/more'])
		await ph
			.goto(p)
			.then(async () =>
				expect(await ph.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360),
			);
	await ctx.close();
});

test('v2 P3 Pages: tree, slash menu, internal link survives rename, pin cap, archive, Ctrl+K', async () => {
	await page.goto('/pages');
	await page.getByRole('button', { name: 'New page' }).last().click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const parentUrl = page.url();
	await page.getByLabel('Page title').fill('Gym');
	await expect(page.locator('.state')).toContainText('Saved');
	// "/" menu: heading, then a to-do
	const ed = page.locator('.pm');
	await ed.click();
	await page.keyboard.type('/head');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toContainText('Heading 1');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Plan');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/zzz');
	await page.keyboard.press('Escape'); // cancel keeps the text as typed
	await expect(ed).toContainText('/zzz');
	await expect(page.locator('.state')).toContainText('Saved');
	await expect(ed.locator('h1')).toHaveText('Plan');
	// child page via the tree "+"
	await page.getByRole('button', { name: 'New page inside Gym' }).click();
	await page.waitForURL((u) => u.href !== parentUrl && /\/pages\/pg_/.test(u.pathname));
	await expect(page.getByLabel('Page title')).toHaveValue('');
	await page.getByLabel('Page title').fill('Leg day');
	await expect(page.locator('.state')).toContainText('Saved');
	const childUrl = page.url();
	// link from the parent to the child, then rename the child: link shows the new title
	await page.goto(parentUrl);
	await page.locator('.pm').click();
	await page.keyboard.press('Control+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/link');
	await page.keyboard.press('Enter'); // card 19: inserts "[[" and opens the page picker
	await page.keyboard.type('Leg');
	await page.getByRole('listbox', { name: 'Link to page' }).getByRole('option').first().click();
	await expect(page.locator('.state')).toContainText('Saved');
	await page.goto(childUrl);
	await expect(page.locator('.pm')).toBeVisible(); // hydrated (the editor mounts on the client)
	await expect(page.getByLabel('Page title')).toHaveValue('Leg day');
	await page.getByLabel('Page title').fill('Legs');
	await expect(page.locator('.state')).toContainText('Saved');
	await page.goto(parentUrl);
	await expect(page.locator('a.pl')).toHaveText('↗ Legs');
	// pin cap: 3 pins ok, 4th refused
	const made: string[] = [];
	for (const t of ['P1', 'P2', 'P3']) made.push((await api('POST', '/api/pages', { title: t })).j.page.id);
	expect((await api('PUT', '/api/page-shortcuts', { ids: made })).s).toBe(200);
	await page.reload();
	await expect(page.locator('nav a.pin')).toHaveCount(3);
	await page.getByRole('button', { name: 'Pin', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('pin 3 pages');
	// reorder pins in Settings › Preferences (FEATURES §2): header follows
	await page.goto('/settings/preferences');
	await page.getByRole('button', { name: 'Move P1 down' }).click();
	await expect(page.locator('nav a.pin').first()).toContainText('P2');
	await page.goto(parentUrl);
	// archive parent takes the child; gone from tree; link target page still opens
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Archive' }).click();
	await expect(page.locator('.toast')).toContainText('Archived with 1 subpages');
	await expect(page.getByRole('tree', { name: 'Page tree' })).not.toContainText('Gym');
	await page.goto(childUrl);
	await expect(page.locator('.arch')).toContainText('Archived');
	// Ctrl+K finds archived only with the toggle; finds a Keep note too
	await page.waitForLoadState('networkidle'); // a key pressed before the page has started is lost
	await page.keyboard.press('Control+k');
	await page.keyboard.type('Legs');
	await expect(page.getByRole('listbox', { name: 'Results' })).not.toContainText('Legs');
	await page.getByLabel('Include archived').check();
	await expect(page.getByRole('option', { name: /Legs/ })).toBeVisible();
	await page.keyboard.press('Escape');
	// restore from Archive view: back under its old parent
	await page.goto('/pages/archive');
	await page
		.locator('.row')
		.filter({ has: page.getByRole('link', { name: 'Gym', exact: true }) })
		.getByRole('button', { name: 'Restore' })
		.click();
	await expect(page.getByRole('tree', { name: 'Page tree' })).toContainText('Gym');
});

test('v2 P4 Databases: new database, number property rejects text, records, sort, record opens as page', async () => {
	await page.goto('/pages');
	await page.getByRole('button', { name: 'New database' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const db = page.locator('section.dbv').first();
	await expect(db).toBeVisible();
	// add a number property
	await db.getByRole('button', { name: 'Add property' }).first().click();
	await db.getByLabel('Property name').fill('kg');
	await db.getByRole('button', { name: '# Number' }).click();
	await expect(db.getByLabel('Column kg')).toBeVisible();
	// two records
	for (const [n, w] of [
		['Bench', '60'],
		['Row', '80'],
	] as const) {
		await db.getByRole('button', { name: 'New record', exact: true }).click();
		const name = db.getByLabel('Name of Untitled').last();
		await name.fill(n);
		await name.press('Enter');
		const kg = db.getByLabel(`kg of ${n}`);
		await kg.fill(w);
		const saved = page.waitForResponse((r) => r.url().includes('/api/database-records/') && r.request().method() === 'PATCH'); // prettier-ignore
		await kg.press('Enter');
		await saved; // the next edit must not race this save's reply
	}
	// PAGE-012: text in a number cell is refused with a readable message
	await db.getByLabel('kg of Row').fill('heavy');
	await db.getByLabel('kg of Row').press('Enter');
	await expect(page.locator('.toast, [role=alert]').first()).toContainText(/Number/);
	await db.getByLabel('kg of Row').fill('80');
	await db.getByLabel('kg of Row').press('Enter');
	// PAGE-014: sort by kg desc -> Row first, and it sticks after reload
	await db.getByRole('button', { name: '+ Sort' }).click();
	await db.getByLabel('Sort column').selectOption({ label: 'kg' });
	await db.getByLabel('Sort direction').selectOption('desc');
	await db.getByRole('button', { name: 'Sort', exact: true }).click();
	await expect(
		db
			.locator('tbody tr')
			.first()
			.getByLabel(/^Name of/),
	).toHaveValue('Row');
	await page.reload();
	const db2 = page.locator('section.dbv').first();
	await expect(
		db2
			.locator('tbody tr')
			.first()
			.getByLabel(/^Name of/),
	).toHaveValue('Row');
	// PAGE-015: record opens as a page with the same title
	await db2.getByRole('button', { name: 'Open Bench as page' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue('Bench');
});

test('v2 P5 Graph: shows my pages, archived toggle, list fallback, node select opens page', async () => {
	await page.goto('/pages/graph');
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	await expect(page.locator('.canvas canvas').first()).toBeVisible(); // sigma mounted (WebGL)
	// list fallback = the keyboard/phone path; holds the same pages
	await page.getByRole('button', { name: 'Show as list instead' }).click();
	const list = page.getByRole('list', { name: 'Pages and their links' });
	await expect(list.getByRole('link', { name: 'Gym' })).toBeVisible();
	await expect(list.getByRole('link', { name: 'Legs' })).toBeVisible();
	// keyboard on the graph: first arrow selects a page, Enter opens it (PAGE-018)
	await page.getByRole('button', { name: 'Show graph' }).click();
	await page.getByRole('application').focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('complementary', { name: 'Selected page' })).toBeVisible();
	const name = await page.getByRole('complementary', { name: 'Selected page' }).locator('b').textContent();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue(name === 'Untitled' ? '' : (name ?? ''));
});

test('v2 P6 Reminders: /remind in quick add, editor on the item, in-app reminder fires, push state honest', async () => {
	const d = await today();
	const tmr = plusDay(d, 2); // 2 days out: "1d before" must still be ahead at any time of day
	const r = await api('POST', '/api/quickadd', { text: `dentist ${tmr} 3pm /calendar /remind 1d 2h` });
	expect(r.s).toBe(201);
	const id = (r.j as { item: { id: string } }).item.id;
	await page.goto(`/item/${id}`);
	const box = page.locator('.rem');
	await expect(box.locator('.row:not(.add)')).toHaveCount(2); // NOTIF-002 two coexist
	await box
		.getByRole('button', { name: /Remove reminder/ })
		.first()
		.click(); // NOTIF-004 remove one only
	await expect(box.locator('.row:not(.add)')).toHaveCount(1);
	// a reminder a few seconds from now: the runner sends it, the app shows it in-app (no push keys in tests)
	const at = new Date(Date.now() + 4000).toISOString().slice(0, 19) + 'Z';
	expect((await api('POST', '/api/reminders', { source: 'planner_item', sourceId: id, at })).s).toBe(201);
	await page.waitForTimeout(7000);
	await page.reload();
	await expect(page.locator('.toast')).toContainText('⏰ dentist');
	// NOTIF-005: push not set up -> says so, button off, app fine
	await page.goto('/settings/notifications');
	await expect(page.getByText('No (the admin has not set it up')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Turn push on for this device' })).toBeDisabled();
});

test('v2 P7 Sharing: share a page view-only, they read it but cannot edit, revoke = gone next request', async ({
	browser,
}) => {
	const p = (await api('POST', '/api/pages', { parentId: null, title: 'Trip plan' })).j as {
		page: { id: string };
	};
	const id = p.page.id;
	await api('PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Day 1: Penang' }] }] } }); // prettier-ignore
	// a note too: it shows in her Keep › Shared with me (v2.0.2)
	const note = (await api('POST', '/api/keep/notes', { title: 'Packing list', body: 'passport' })).j as { note: { id: string } }; // prettier-ignore
	expect((await api('POST', `/api/shares/note/${note.note.id}`, { username: 'neina', permission: 'view' })).s).toBe(200); // prettier-ignore
	await page.goto(`/pages/${id}`);
	await page.locator('.pagev .bar').getByRole('button', { name: 'Share', exact: true }).click();
	const dlg = page.getByRole('dialog', { name: /Share/ });
	await dlg.getByLabel('Username').fill('neina');
	await dlg.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(dlg.getByText('@neina')).toBeVisible();
	await dlg.getByRole('button', { name: 'Done' }).click();

	const n = await (await browser.newContext()).newPage();
	await n.goto('/login');
	await n.fill('#u', 'neina');
	await n.fill('#p', PW + ' 2');
	await n.click('button[type=submit]');
	await n.waitForURL((u) => u.pathname === '/');
	await n.goto('/notes?scope=shared');
	await expect(n.locator('article.note', { hasText: 'Packing list' })).toContainText('view only');
	await n.goto('/shared'); // old URL -> Pages › Shared with me
	await expect(n).toHaveURL(/\/pages\/shared$/);
	await n.getByRole('link', { name: /Trip plan/ }).click();
	await expect(n.getByText('Shared with you · view only')).toBeVisible();
	await expect(n.locator('.pm')).toContainText('Day 1: Penang');
	await expect(n.locator('.pm')).toHaveAttribute('contenteditable', 'false');
	await expect(n.getByLabel('Page title')).toHaveAttribute('readonly', '');
	const w = await n.evaluate(async (u) => (await fetch(u, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'hacked' }) })).status, `/api/pages/${id}`); // prettier-ignore
	expect(w).toBe(403);

	// revoke: her very next request is denied, and the 404 says nothing about the page
	await page.locator('.pagev .bar').getByRole('button', { name: 'Share', exact: true }).click();
	await dlg.getByRole('button', { name: 'Remove' }).click();
	await expect(dlg.getByText('Private. Only you can open it.')).toBeVisible();
	const r = await n.goto(`/pages/${id}`);
	expect(r?.status()).toBe(404);
	await expect(n.locator('body')).not.toContainText('Trip plan');
	await n.context().close();
});

test('v2 P8: phone Week/Month/More, PWA manifest, offline badge + Keep queue, Help restarts the tour', async ({
	browser,
}) => {
	const ctx = await browser.newContext({
		storageState: await page.context().storageState(),
		viewport: { width: 360, height: 780 },
		timezoneId: 'Asia/Kuala_Lumpur',
		hasTouch: true,
	});
	const ph = await ctx.newPage();
	const noSideScroll = async () =>
		expect(await ph.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	// MOB-007: More reaches Week, Month, Pages; phone Week = read-first agenda, Month = compact grid
	await ph.goto('/more');
	await ph.getByRole('navigation', { name: 'More' }).getByRole('link', { name: /^Week/ }).click();
	await expect(ph.getByRole('main', { name: 'Week agenda' })).toBeVisible();
	await expect(ph.locator('.pweek .day')).toHaveCount(7);
	await noSideScroll();
	await ph.goto('/more');
	await ph
		.getByRole('navigation', { name: 'More' })
		.getByRole('link', { name: /^Month/ })
		.click();
	await expect(ph.locator('.grid .cell')).toHaveCount(42);
	await noSideScroll();
	await ph.locator('.cell.today').click();
	await expect(ph).toHaveURL(/\/month\?m=.*&d=/); // #95: a day's agenda shows below, you stay in Calendar
	await expect(ph.getByRole('region', { name: /Agenda for/ })).toBeVisible();
	for (const p of ['/settings/preferences', '/settings/help', '/pages', '/pages/shared']) {
		await ph.goto(p);
		await noSideScroll();
	}
	// perf target: Home loads in < 1.5 s on the LAN (here: local preview server)
	await ph.goto('/?desktop=1');
	const ms = await ph.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd); // prettier-ignore
	expect(ms).toBeLessThan(1500);
	// MOB-009: installable shell
	const m = await (await ph.request.get('/manifest.webmanifest')).json();
	expect(m.display).toBe('standalone');
	expect(m.icons.map((i: { sizes: string }) => i.sizes)).toEqual(
		expect.arrayContaining(['192x192', '512x512']),
	);
	expect((await ph.request.get('/icon-512.png')).status()).toBe(200);
	await ph.close();

	// MOB-010: offline is visible; a Keep edit waits on the device and is sent when back online
	const d = await ctx.newPage();
	await d.setViewportSize({ width: 1280, height: 800 });
	await d.goto('/notes');
	await d.getByRole('button', { name: 'New note' }).click();
	await d.getByPlaceholder('Title').fill('offline idea');
	await expect(d.locator('[role=dialog].note .state')).toHaveText('Saved');
	await ctx.setOffline(true);
	await expect(d.getByText("Offline · changes aren't saved")).toBeVisible();
	await d.locator('[role=dialog].note textarea.body').fill('written on the train');
	await expect(d.locator('[role=dialog].note .state')).toContainText("will save when you're back");
	await d.locator('[role=dialog].note').getByRole('button', { name: 'Close' }).click();
	await ctx.setOffline(false);
	await expect(d.locator('.toast')).toContainText('Back online: 1 note sent');
	await expect(d.locator('article.note', { hasText: 'written on the train' })).toBeVisible();

	// ONB-005/006: Help restarts the tour; a resize mid-tour keeps it usable; Finish is saved
	await d.goto('/settings/help');
	await d.getByRole('button', { name: 'Restart the tour' }).click();
	await expect(d.getByRole('dialog', { name: 'Welcome to DudiAri' })).toBeVisible();
	await d.locator('.tcard').getByRole('button', { name: 'Next', exact: true }).click();
	await d.setViewportSize({ width: 380, height: 780 });
	for (
		let i = 0;
		i < 8 && (await d.locator('.tcard').getByRole('button', { name: 'Next', exact: true }).count());
		i++
	)
		await d.locator('.tcard').getByRole('button', { name: 'Next', exact: true }).click();
	await d.locator('.tcard').getByRole('button', { name: 'Finish' }).click();
	await expect(d.locator('.tcard')).toHaveCount(0);
	await d.reload();
	await expect(d.locator('.tcard')).toHaveCount(0);
	await ctx.close();
});

test('v2 P8 a11y: axe finds no serious or critical issues on the main screens (light + dark, PC + phone)', async ({
	browser,
}) => {
	test.setTimeout(180_000); // 44 page loads + axe runs; 60 s was right at the edge
	const bad: string[] = [];
	for (const [w, h] of [
		[1280, 800],
		[360, 780],
	] as const)
		for (const scheme of ['light', 'dark'] as const) {
			const ctx = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: w, height: h }, timezoneId: 'Asia/Kuala_Lumpur', reducedMotion: 'reduce' }); // prettier-ignore
			const p = await ctx.newPage();
			await p.goto('/');
			await p.evaluate((s) => document.documentElement.setAttribute('data-theme', s), scheme);
			for (const url of ['/?desktop=1', '/today', '/week', '/month', '/notes', '/pages', '/pages/shared', '/notes?scope=shared', '/settings/preferences', '/settings/help', '/more']) {
				await p.goto(url);
				await p.evaluate((s) => document.documentElement.setAttribute('data-theme', s), scheme);
				await p.waitForTimeout(700); // let theme transitions finish
				const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa']).analyze();
				for (const v of r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
					for (const n of v.nodes.slice(0, 4)) bad.push(`${w}px ${scheme} ${url}: ${v.id} ${n.target.join(' ')} ${JSON.stringify((n.any[0]?.data ?? {}) as object).slice(0, 160)}`);
			} // prettier-ignore
			await ctx.close();
		}
	expect(bad).toEqual([]);
});

test('accessible names contain visible text, external links are underlined and 24 px (#284)', async () => {
	await api('POST', '/api/keep/notes', {
		type: 'text',
		title: 'Penang food',
		body: 'Char kuey teow\nCendol',
	});
	const pg = (await api('POST', '/api/pages', { title: 'Links' })).j.page.id;
	const link = { type: 'text', text: 'example', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }] }; // prettier-ignore
	await api('PATCH', `/api/pages/${pg}`, { revision: 1, doc: { type: 'doc', content: [{ type: 'paragraph', content: [link] }] } }); // prettier-ignore
	for (const url of ['/', '/week', '/notes', `/pages/${pg}`]) {
		await page.goto(url);
		await page.waitForLoadState('networkidle');
		const r = await new AxeBuilder({ page })
			.withRules(['label-content-name-mismatch', 'target-size'])
			.analyze();
		expect(r.violations.map((v) => `${url} ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]); // prettier-ignore
	}
	await expect(page.locator('.pm a[target=_blank]')).toHaveCSS('text-decoration-line', 'underline');
});

test('#298 24 h region: month chip reads 14:00; visible labels are in the accessible name', async () => {
	const now = new Date();
	const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-15`;
	await api('POST', '/api/items', { title: 'Clock24 dentist', date: day, time: '14:00' });
	await page.goto('/?desktop=1');
	await expect(page.locator('.lt-title', { hasText: 'Clock24 dentist' }).first()).toHaveText('14:00 Clock24 dentist'); // prettier-ignore
	for (const [w, url] of [
		[1280, '/today'],
		[1280, '/month'],
		[1280, '/week'],
		[1280, '/?desktop=1'],
		[390, '/today'],
		[390, '/month'],
	] as const) {
		// prettier-ignore
		await page.setViewportSize({ width: w, height: 800 });
		await page.goto(url);
		await page.waitForTimeout(500);
		const r = await new AxeBuilder({ page }).withRules(['label-content-name-mismatch']).analyze();
		const bad = r.violations.flatMap((v) => v.nodes.map((n) => `${url} ${n.target.join(' ')}`));
		expect(bad.filter((s) => !s.includes(' .search'))).toEqual([]); // header Search button: batch E (AppHeader names)
	}
	await page.setViewportSize({ width: 1440, height: 900 });
});

test('checklist Tab with nothing to indent moves focus on, does not trap (#281)', async () => {
	const items = ['a', 'b'].map((id) => ({ id, text: id, checked: false, parentId: null }));
	const n = await api('POST', '/api/keep/notes', { type: 'checklist', title: 'Tab trap', items });
	await page.goto(`/notes?note=${n.j.note.id}`);
	const grip = page.locator('.grip').first(); // desktop: not a Tab stop, hidden from screen readers (#285)
	await expect(grip).toHaveAttribute('tabindex', '-1');
	await expect(grip).toHaveAttribute('aria-hidden', 'true');
	await page.locator('#ci-0').focus();
	await page.keyboard.press('Tab'); // first item: no sibling above, cannot indent
	expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('ci-0');
	await page.locator('#ci-1').focus();
	await page.keyboard.press('Tab'); // second item indents under the first
	expect(await page.evaluate(() => document.activeElement?.id)).toBe('ci-1');
	await page.keyboard.press('Shift+Tab'); // outdent
	expect(await page.evaluate(() => document.activeElement?.id)).toBe('ci-1');
	await page.keyboard.press('Shift+Tab'); // top level: leaves the field
	expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('ci-1');
});

test('modals keep focus and Escape: share over note, palette, shortcuts, account menu (#279)', async () => {
	const n = await api('POST', '/api/keep/notes', { type: 'text', title: 'Esc note', body: 'x' });
	await page.goto(`/notes?note=${n.j.note.id}`);
	const inside = (sel: string) => page.evaluate((s) => !!document.activeElement?.closest(s), sel);
	await expect(page.locator('.note[role=dialog]')).toBeVisible();
	await page.getByRole('button', { name: 'Share…' }).click();
	await expect(page.locator('.dlg[role=dialog]')).toBeVisible();
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('Tab');
		expect(await inside('.dlg[role=dialog]')).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(page.locator('.dlg[role=dialog]')).toHaveCount(0);
	await expect(page.locator('.note[role=dialog]')).toBeVisible();
	for (let i = 0; i < 40; i++) {
		await page.keyboard.press('Tab');
		expect(await inside('.note[role=dialog]')).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(page.locator('.note[role=dialog]')).toHaveCount(0);
	// palette: Tab stays in, Escape works from the archived checkbox
	await page.goto('/week');
	await page.waitForLoadState('networkidle'); // hydrated: the Ctrl+K listener is on
	await page.keyboard.press('Control+k');
	const pal = page.getByRole('dialog', { name: 'Search and go' });
	await expect(pal).toBeVisible();
	for (let i = 0; i < 8; i++) {
		await page.keyboard.press('Tab');
		expect(await inside('[aria-label="Search and go"]')).toBe(true);
	}
	await pal.getByLabel('Include archived').focus();
	await page.keyboard.press('Escape');
	await expect(pal).toHaveCount(0);
	// shortcuts: focus moves in, Tab stays
	await page.keyboard.press('?');
	const keys = page.getByRole('dialog', { name: 'Shortcuts' });
	await expect(keys).toBeVisible();
	expect(await inside('[aria-labelledby="keys-h"]')).toBe(true);
	for (let i = 0; i < 4; i++) {
		await page.keyboard.press('Tab');
		expect(await inside('[aria-labelledby="keys-h"]')).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(keys).toHaveCount(0);
	// account menu closes on Escape
	await page.getByRole('button', { name: 'Account menu' }).click();
	await expect(page.locator('header .menu')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.locator('header .menu')).toHaveCount(0);
});

test('database view: filter + sort add without errors, valid tablist and names, Clear all (#297)', async () => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/pages');
	await page.getByRole('button', { name: 'New database' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const db = page.locator('section.dbv').first();
	await db.getByRole('button', { name: 'Add property' }).first().click();
	await db.getByLabel('Property name').fill('kg');
	await db.getByRole('button', { name: '# Number' }).click();
	await expect(db.getByLabel('Column kg')).toBeVisible();
	await db.getByRole('button', { name: '+ Filter' }).click();
	await db.getByLabel('Filter column').selectOption({ label: 'kg' });
	await db.getByLabel('Filter value').fill('40');
	await db.getByRole('button', { name: 'Add filter' }).click();
	await expect(db.getByRole('button', { name: /Remove filter: kg/ })).toBeVisible();
	await db.getByRole('button', { name: '+ Sort' }).click();
	await db.getByLabel('Sort column').selectOption({ label: 'kg' });
	await db.getByRole('button', { name: 'Sort', exact: true }).click();
	await expect(db.getByRole('button', { name: /Remove sort: kg/ })).toBeVisible();
	const r = await new AxeBuilder({ page }).include('section.dbv').withRules(['aria-required-children', 'label-content-name-mismatch', 'target-size']).analyze(); // prettier-ignore
	expect(r.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]); // prettier-ignore
	// a second filter: Clear all removes both
	await db.getByRole('button', { name: '+ Filter' }).click();
	await db.getByLabel('Filter column').selectOption({ label: 'kg' });
	await db.getByLabel('Filter value').fill('90');
	await db.getByRole('button', { name: 'Add filter' }).click();
	await db.getByRole('button', { name: 'Clear all' }).click();
	await expect(db.getByRole('button', { name: /Remove filter/ })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('desktop hit targets are at least 24 px: repeat controls, new label, breadcrumb, palette checkbox (#283)', async () => {
	const small = (sel: string) =>
		page.evaluate((s) => {
			const bad: string[] = [];
			for (const el of document.querySelectorAll<HTMLElement>(s)) {
				const r = el.getBoundingClientRect();
				if (r.width && (r.height < 23.9 || r.width < 23.9)) bad.push(`${s} ${el.getAttribute('aria-label') ?? el.className} ${r.width}x${r.height}`); // prettier-ignore
			}
			return bad;
		}, sel);
	const d = await today();
	const made = await api('POST', '/api/items', { title: 'Targets', date: d, rrule: 'FREQ=WEEKLY;COUNT=6' });
	await page.goto(`/item/${made.j.item.id}`);
	await page.getByLabel('Repeat', { exact: true }).selectOption('__custom__');
	await expect(page.locator('.cust-rep')).toBeVisible();
	expect(await small('.cust-rep select, .cust-rep input, select[aria-label="Repeat ends"], .kick')).toEqual(
		[],
	);
	const n = await api('POST', '/api/keep/notes', { type: 'text', title: 'Lbl', body: 'x' });
	await page.goto(`/notes?note=${n.j.note.id}`);
	await expect(page.locator('.newl')).toBeVisible();
	expect(await small('.newl')).toEqual([]);
	const parent = (await api('POST', '/api/pages', { title: 'Parent' })).j.page.id;
	const child = (await api('POST', '/api/pages', { title: 'Child', parentId: parent })).j.page.id;
	await page.goto(`/pages/${child}`);
	await expect(page.locator('.crumbs a').first()).toBeVisible();
	expect(await small('.crumbs a')).toEqual([]);
	await page.keyboard.press('Control+k');
	await expect(page.getByRole('dialog', { name: 'Search and go' })).toBeVisible();
	expect(await small('.arch')).toEqual([]);
});

test('Help: Quick add section teaches the repeat grammar (#303)', async () => {
	await page.goto('/settings/help');
	const sec = page.locator('section.desk', { has: page.getByRole('heading', { name: 'Quick add (N)' }) });
	await expect(sec).toContainText('every');
	await expect(sec).toContainText('until');
	await expect(sec).toContainText('for N days|weeks|months|years');
});

test('tour: Quick add step spotlights the + Add opener and Help states the step count (#280)', async () => {
	await page.goto('/settings/help');
	await expect(page.getByText('7 short steps (8 on a phone)')).toBeVisible();
	await page.getByRole('button', { name: 'Restart the tour' }).click();
	const next = page.locator('.tcard').getByRole('button', { name: 'Next', exact: true });
	await expect(page.locator('.tcard')).toContainText('1 of 7');
	for (let i = 0; i < 3; i++) await next.click();
	await expect(page.locator('.tcard')).toContainText('Quick add');
	const opener = (await page.locator('.hdr .opener').boundingBox())!;
	await expect // the hole animates to its target
		.poll(async () => {
			const h = (await page.locator('.hole').boundingBox())!;
			return h.x <= opener.x && h.x + h.width >= opener.x + opener.width;
		})
		.toBe(true);
	await page.locator('.tcard').getByRole('button', { name: 'Skip tour' }).click();
});

test('tinted note stays readable in dark and a title-only card target is 24 px (#299)', async () => {
	const n = await api('POST', '/api/keep/notes', {
		type: 'text',
		title: 'Tinted',
		body: 'x',
		color: '#FAEDB8',
	});
	await api('POST', '/api/keep/notes', { type: 'text', title: 'Short', body: '' });
	const dark = () => page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	await page.goto('/notes');
	await dark();
	await page.waitForTimeout(700); // theme transition
	const list = await new AxeBuilder({ page })
		.include('main')
		.withRules(['color-contrast', 'target-size'])
		.analyze();
	expect(list.violations.map((v) => `${v.id} ${v.nodes.map((x) => x.target.join(' ')).join(' | ')}`)).toEqual([]); // prettier-ignore
	await page.goto(`/notes?note=${n.j.note.id}`);
	await dark();
	await page.waitForTimeout(700);
	const dlg = await new AxeBuilder({ page })
		.include('.note[role=dialog]')
		.withRules(['color-contrast'])
		.analyze();
	expect(dlg.violations.map((v) => `${v.id} ${v.nodes.map((x) => x.target.join(' ')).join(' | ')}`)).toEqual([]); // prettier-ignore
});

test('plan ahead "before bed": after today ends, Home opens on tomorrow', async () => {
	const d = await today();
	// a block that ended 1 min ago today (if it is just past midnight there is no "today" before now; skip)
	const nowMin = await page.evaluate(() => {
		const p = new Intl.DateTimeFormat('en-GB', {
			timeZone: 'Asia/Kuala_Lumpur',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
		}).format(new Date());
		const [h, m] = p.split(':').map(Number);
		return (h ?? 0) * 60 + (m ?? 0);
	});
	test.skip(nowMin < 20, 'too close to midnight');
	// clear today's later blocks so "last item" is in the past
	const cal = await api('GET', `/api/calendar?from=${d}&to=${plusDay(d, 1)}`);
	for (const b of (cal.j as { blocks: { id: string }[] }).blocks) await api('DELETE', `/api/blocks/${b.id}`);
	for (const i of (cal.j as { items: { id: string; time: string | null }[] }).items)
		if (i.time) await api('PATCH', `/api/items/${i.id}`, { time: null });
	const hm = (m: number) =>
		`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
	const done = await api('POST', '/api/blocks', {
		label: 'Done thing',
		startAt: utc(d, hm(nowMin - 16)),
		endAt: utc(d, hm(nowMin - 1)),
	});
	expect(done.s).toBe(201);
	await page.goto('/settings/preferences');
	await page.getByLabel('Before bed').check();
	await expect(page.locator('.toast')).toContainText('Saved');
	await page.goto('/');
	await expect(page.locator('.ahead')).toBeVisible();
	await expect(page.locator('.planner [aria-label^="Planner for"]')).toHaveAttribute(
		'aria-label',
		new RegExp(`\\b${Number(plusDay(d, 1).slice(8))}\\b`),
	);
	await page.goto('/settings/preferences');
	await page.getByLabel('Off').check();
	await page.goto('/');
	await expect(page.locator('.ahead')).toHaveCount(0);
	// it sits at the real time: around 02:00 the Today test of planner-speed.spec.ts would find it
	await api('DELETE', `/api/blocks/${(done.j as { block: { id: string } }).block.id}`);
});

test('owner test pass 2026-11-16: chips, popups, Keep, Pages undo + dark, pins, phone Today, storage', async ({
	browser,
}) => {
	test.setTimeout(120_000);
	const d = await today();
	// today's cell gets crowded by earlier tests; put the long-title chip on a quiet day next month
	const rd = `${new Date(Date.parse(d + 'T00:00:00Z') + 35 * 864e5).toISOString().slice(0, 7)}-10`;
	// calendar chip: name on two lines, X drawn on the chip colour (visible in dark), one pop per tick (#70 #71 #77)
	const long = 'Owner test a really long calendar title that wraps';
	expect((await api('POST', '/api/items', { title: long, date: rd })).s).toBe(201);
	await page.goto(`/?m=${rd.slice(0, 7)}&desktop=1`);
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	const chip = page.locator('.lt-chip', { hasText: 'Owner test a really long' });
	await expect(chip).toBeVisible();
	const look = await chip.evaluate((el) => {
		const t = getComputedStyle(el.querySelector('.lt-title') as HTMLElement);
		return {
			clamp: t.webkitLineClamp,
			ws: t.whiteSpace,
			fill: getComputedStyle(el.querySelector('.lt-x circle') as SVGElement).fill,
			bg: getComputedStyle(el).backgroundColor,
		};
	});
	expect(look).toMatchObject({ clamp: '2', ws: 'normal', fill: look.bg });
	await chip.locator('.lt-sq').click();
	await expect(chip.locator('.lt-sq')).toHaveAttribute('aria-label', /In progress/);
	await chip.locator('.lt-sq').click();
	await expect(chip.locator('.lt-sq')).toHaveAttribute('aria-label', /Completed/);
	expect(await page.locator('.grid .lt-sq.pop').count()).toBeLessThanOrEqual(1);
	// header pins: no page icon (#63)
	await expect(page.locator('nav a.pin svg')).toHaveCount(0);

	// N palette: no /type = No type; /remind shows in its own slot (#81)
	await page.locator('button.opener').click();
	await page.keyboard.type('e2e remind slot fri 3pm /remind 2h');
	const qa = page.getByRole('dialog', { name: 'Quick add' });
	await expect(qa.locator('[data-chip="type"]')).toHaveClass(/empty/);
	await expect(qa.locator('[data-chip="remind"]')).toContainText('2 hours before');
	await qa.getByRole('button', { name: 'Clear', exact: true }).click(); // a draft is kept otherwise
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Quick add' })).toHaveCount(0);

	// week drag popup: same slots; grey hint follows long text (#81)
	await page.goto('/week');
	const col = (await page.locator(`.fc-timegrid-col[data-date="${d}"]`).boundingBox())!;
	const lane = async (t: string) => (await page.locator(`.fc-timegrid-slot-lane[data-time="${t}"]`).boundingBox())!; // prettier-ignore
	// a free hour today: earlier tests leave blocks whose times depend on when the suite runs
	let a = await lane('10:00:00');
	for (const t of ['10:00:00', '08:00:00', '09:00:00', '12:00:00', '15:00:00', '18:00:00', '21:00:00']) {
		a = await lane(t);
		const busy = await page.evaluate(
			([x, y1, y2]: [number, number, number]) =>
				[y1, y2].some((y) => document.elementFromPoint(x, y)?.closest('.fc-event')),
			[col.x + col.width / 2, a.y + 3, a.y + a.height * 2 - 3] as [number, number, number],
		);
		if (!busy) break;
	}
	await page.mouse.move(col.x + col.width / 2, a.y + 3);
	await page.mouse.down();
	await page.mouse.move(col.x + col.width / 2, a.y + a.height * 2 - 3, { steps: 6 });
	await page.mouse.up();
	const pop = page.getByRole('dialog', { name: 'New entry' });
	await expect(pop.locator('input')).toBeFocused();
	await page.keyboard.type('a very long entry title that scrolls the input sideways for sure /remind 1d');
	await expect(pop.locator('[data-chip="type"]')).toHaveClass(/empty/);
	await expect(pop.locator('[data-chip="remind"]')).toContainText('1 day before');
	const scroll = await pop.evaluate((el) => [el.querySelector('.ghost')!.scrollLeft, el.querySelector('input')!.scrollLeft]); // prettier-ignore
	expect(scroll[1]).toBeGreaterThan(0);
	expect(scroll[0]).toBe(scroll[1]);
	for (let i = 0; i < 3 && (await pop.count()); i++) await page.keyboard.press('Escape');
	await expect(pop).toHaveCount(0);

	// Keep: big dialog, no form history, N does nothing over a note, drag + Alt+arrow reorder (#65 #66 #67 #68)
	const n = await api('POST', '/api/keep/notes', { type: 'checklist', title: 'Drag list', items: ['one', 'two', 'three'].map((text) => ({ text, checked: false, parentId: null })) }); // prettier-ignore
	await page.goto(`/notes?note=${n.j.note.id}`);
	const note = page.getByRole('dialog', { name: 'Drag list' });
	await expect(note).toBeVisible();
	expect((await note.boundingBox())!.width).toBeGreaterThan(900);
	await expect(note.locator('input.it').first()).toHaveAttribute('autocomplete', 'off');
	await note.getByRole('radio', { name: 'No colour' }).click();
	await page.keyboard.press('n');
	await expect(page.getByRole('dialog', { name: 'Quick add' })).toHaveCount(0);
	const rows = () =>
		note.locator('input.it').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
	const g3 = (await note.locator('.grip').nth(2).boundingBox())!;
	const r1 = (await note.locator('li').first().boundingBox())!;
	await page.mouse.move(g3.x + g3.width / 2, g3.y + g3.height / 2);
	await page.mouse.down();
	await page.mouse.move(g3.x + g3.width / 2, r1.y + r1.height / 2, { steps: 8 });
	await page.mouse.up();
	await expect.poll(rows).toEqual(['three', 'one', 'two']);
	await note.locator('input.it').first().focus();
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(rows).toEqual(['one', 'three', 'two']);
	await page.keyboard.press('Escape');
	await expect(note).toHaveCount(0);

	// Pages: Ctrl+Z after a block-menu click undoes in the page (#61); code block readable in dark (#78)
	const pg = await api('POST', '/api/pages', { title: 'Undo page' });
	await page.goto(`/pages/${pg.j.page.id}`);
	await page.locator('.pm').click();
	await page.keyboard.type('undo me');
	const first = page.locator('.pm > p').first();
	await first.hover();
	const at = await first.evaluate((n) => Array.from(n.parentElement!.children).indexOf(n));
	await page.locator(`.gutter .bh[data-i="${at}"]`).click();
	await page
		.getByRole('menu', { name: 'Block actions' })
		.getByRole('menuitem', { name: 'Duplicate' })
		.click();
	await expect(page.locator('.pm p', { hasText: 'undo me' })).toHaveCount(2);
	await page.keyboard.press('Control+z');
	await expect(page.locator('.pm p', { hasText: 'undo me' })).toHaveCount(1);
	// focus returns to the text on the next frame: on a slow machine Enter was pressed before it and got lost
	await expect(page.getByRole('textbox', { name: 'Page content' })).toBeFocused();
	await page.keyboard.press('Control+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/code');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toContainText('Code');
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm pre')).toHaveCount(1);
	await page.keyboard.type('x = 1');
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
	expect(await page.locator('.pm pre').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(0, 0, 61)');

	// Settings › Users: storage per person (#85)
	await page.goto('/settings/users');
	await expect(page.locator('table')).toContainText('Storage');
	await expect(page.locator('td.store').first()).toContainText('of 2.00 GB');

	// phone: no "To do today" card; delete a timeline row with Undo (#74 #75; #96: swipe left or ⋯, not hold);
	// "/" list opens upward (#80)
	expect((await api('POST', '/api/blocks', { label: 'hold me', startAt: utc(d, '22:00'), endAt: utc(d, '22:30') })).s).toBe(201); // prettier-ignore
	const ctx = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kuala_Lumpur', hasTouch: true }); // prettier-ignore
	const ph = await ctx.newPage();
	await ph.goto('/today');
	await expect(ph.locator('main')).not.toContainText('To do today');
	const held = ph.locator('.ent', { hasText: 'hold me' });
	await expect(held).toBeVisible();
	await held.getByRole('button', { name: 'Actions for hold me' }).click();
	await ph
		.getByRole('dialog', { name: 'Actions for hold me' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(ph.locator('.toast')).toContainText('Deleted "hold me"');
	await ph.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(held).toBeVisible();
	await ph.getByRole('button', { name: 'Add', exact: true }).click();
	await ph.keyboard.type('gym tmr 6pm /');
	await expect(ph.getByRole('dialog', { name: 'Add' }).locator('.menu.up')).toBeVisible();
	await ctx.close();
});

// #277: on Home, a tick and a quick add made offline wait in the queue instead of being dropped.
// The chip goes on a quiet fixed day: today's month cell is crowded by earlier tests and FullCalendar
// hides anything past dayMaxEvents (4) behind "+N more", and the browser clock must not pick the day.
test('Home offline: tick and quick add are queued as Waiting to sync', async ({ browser }) => {
	const ctx = await browser.newContext({ storageState: await page.context().storageState(), serviceWorkers: 'block' }); // prettier-ignore
	const h = await ctx.newPage();
	const T = 'Offline home tick';
	const day = '2032-09-10'; // no other spec uses this day
	// create it through the app, on the typed date (no browser clock, no server-day guess)
	await h.goto('/');
	await h.locator('button.opener').click();
	const qa = h.getByRole('dialog', { name: 'Quick add' });
	await expect(qa).toBeVisible();
	await h.keyboard.type(`${T} ${day} 09:00 /calendar `);
	await h.keyboard.press('Enter');
	await expect(h.locator('.toast')).toContainText(`Added "${T}"`);
	await h.keyboard.press('Escape');
	await expect(qa).toHaveCount(0);
	await h.goto(`/?m=${day.slice(0, 7)}&d=${day}`, { waitUntil: 'networkidle' });
	await expect(h.locator('.lt-chip', { hasText: T })).toBeVisible(); // the day cell holds one event
	await ctx.setOffline(true);
	await h.locator('.lt-chip', { hasText: T }).locator('.lt-sq').click();
	await expect(h.getByText(/Waiting to sync/).first()).toBeVisible();
	expect(await h.evaluate(() => localStorage.getItem('lt_action_queue'))).toContain('"status":"doing"');
	await h.locator('body').click({ position: { x: 5, y: 500 } });
	await h.keyboard.press('n');
	await expect(h.getByRole('dialog', { name: 'Quick add' })).toBeVisible();
	await h.keyboard.type('offline quick 15:00 ');
	await h.keyboard.press('Enter');
	await expect(h.getByText(/Added .offline quick. · Waiting to sync/)).toBeVisible();
	expect(await h.evaluate(() => localStorage.getItem('lt_action_queue'))).toContain('/api/quickadd');
	await ctx.close();
});

test('reset-password script works', async ({ browser }) => {
	execFileSync('node', ['scripts/reset-password.mjs', 'jeremy'], {
		input: 'reset pass phrase 1\n',
		env: { ...process.env, DATABASE_PATH: join(process.env.E2E_DIR as string, 'app.db') },
	});
	const p = await (await browser.newContext()).newPage();
	await p.goto('/login');
	await p.fill('#u', 'jeremy');
	await p.fill('#p', 'reset pass phrase 1');
	await p.click('button[type=submit]');
	await expect(p).toHaveURL(/\/$/);
	// old session killed
	const r = await page.request.get('/api/calendar?from=2026-01-01&to=2026-01-02');
	expect(r.status()).toBe(401);
	// leave the suite's normal password behind: a later spec file (or the other shard) logs in as jeremy,
	// and a fresh DB must not spend a wrong attempt finding out which one wins
	execFileSync('node', ['scripts/reset-password.mjs', 'jeremy'], {
		input: 'good pass phrase\n',
		env: { ...process.env, DATABASE_PATH: join(process.env.E2E_DIR as string, 'app.db') },
	});
});
