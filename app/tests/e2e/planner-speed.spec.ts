// #546: planner speed, capped long lists (20 + "N more"), MonthCalendar burst cap, and navigation loading bar.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const PREFIX = `spd546-${Date.now().toString(36)}`;

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

async function api(page: Page, method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b !== undefined ? { 'Content-Type': 'application/json' } : undefined,
				body: b !== undefined ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => ({})) };
		},
		[method, path, body],
	);
}

async function makeItems(
	page: Page,
	list: Array<{ title: string; date: string | null; time?: string | null }>,
) {
	const ids: string[] = [];
	for (const it of list) {
		const r = await api(page, 'POST', '/api/items', it);
		expect(r.s).toBe(201);
		ids.push(r.j.item.id as string);
	}
	return ids;
}

async function deleteAll(page: Page, ids: string[]) {
	for (const id of ids) {
		await api(page, 'DELETE', `/api/items/${encodeURIComponent(id)}`);
	}
}

test('small-data Home, Week, and Month each open in under 1.5 s', async ({ page }) => {
	await signIn(page);
	for (const path of ['/', '/week', '/month']) {
		// best of up to three loads: one slow moment on a test machine must not fail this
		let best = Infinity;
		for (let n = 0; n < 3 && best >= 1500; n++) {
			const t0 = Date.now();
			await page.goto(path, { waitUntil: 'networkidle' });
			best = Math.min(best, Date.now() - t0);
		}
		expect(best, `${path} took ${best} ms`).toBeLessThan(1500);
	}
});

test('Due today caps at 20 chips with expandable "N more", and MonthCalendar caps burst cell DOM while keeping honest count', async ({
	page,
}) => {
	await signIn(page);
	const today = await page.evaluate(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
	// Use a dedicated date in this month for the burst cell check so existing data doesn't interfere
	const burstDate = `${today.slice(0, 7)}-${today.endsWith('15') ? '16' : '15'}`;
	const ids: string[] = [];
	try {
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} due ${String(i).padStart(2, '0')}`,
					date: today,
				})),
			)),
		);
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} burst ${String(i).padStart(2, '0')}`,
					date: burstDate,
				})),
			)),
		);

		await page.goto(`/?d=${today}`, { waitUntil: 'networkidle' });

		// Due today capped at 20 chips initially, with "N more" button showing the rest
		const due = page.locator('.due');
		const initialChips = await due.locator('.chip').count();
		expect(initialChips).toBe(20);
		const moreBtn = due.getByRole('button', { name: /\d+ more/i });
		await expect(moreBtn).toBeVisible();
		await moreBtn.click();
		expect(await due.locator('.chip').count()).toBeGreaterThanOrEqual(25);

		// Burst day cell keeps honest +N more count while keeping FullCalendar DOM bounded (<= 20 harnesses in cell)
		const cell = page.locator(`.fc-daygrid-day[data-date="${burstDate}"]`);
		const cellEvents = await cell.locator('.fc-daygrid-event-harness').count();
		expect(cellEvents).toBeLessThanOrEqual(20);
		const moreLink = cell.locator('.fc-daygrid-more-link');
		await expect(moreLink).toBeVisible();
		const text = ((await moreLink.textContent()) ?? '').trim();
		const m = /^\+(\d+)\s*more$/i.exec(text);
		expect(m, `unexpected more link text: ${text}`).not.toBeNull();
		// 25 items on burstDate, 4 shown visibly -> at least +21 more
		expect(Number(m![1])).toBeGreaterThanOrEqual(21);
	} finally {
		await deleteAll(page, ids);
	}
});

test('Week "Not scheduled" caps at 20 rows with real total and expandable "N more"', async ({ page }) => {
	await signIn(page);
	const ids: string[] = [];
	try {
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} unsch ${String(i).padStart(2, '0')}`,
					date: null,
				})),
			)),
		);
		await page.goto('/week', { waitUntil: 'networkidle' });
		const region = page.getByRole('region', { name: 'Not scheduled' });
		const countText = (await region.locator('h2 .n').textContent()) ?? '0';
		expect(Number(countText)).toBeGreaterThanOrEqual(25);
		await expect(region.locator('.row')).toHaveCount(20);
		const moreBtn = region.getByRole('button', { name: /\d+ more/i });
		await expect(moreBtn).toBeVisible();
		await moreBtn.click();
		expect(await region.locator('.row').count()).toBeGreaterThanOrEqual(25);
	} finally {
		await deleteAll(page, ids);
	}
});

test('MonthCalendar and WeekCalendar capped +N more links keep honest tooltips and popover notes', async ({
	page,
}) => {
	await signIn(page);
	const today = await page.evaluate(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
	const burstDate = `${today.slice(0, 7)}-${today.endsWith('18') ? '19' : '18'}`;
	const ids: string[] = [];
	try {
		ids.push(
			...(await makeItems(
				page,
				Array.from({ length: 25 }, (_, i) => ({
					title: `${PREFIX} pop ${String(i).padStart(2, '0')}`,
					date: burstDate,
				})),
			)),
		);

		// MonthCalendar (Home)
		await page.goto(`/?d=${burstDate}`, { waitUntil: 'networkidle' });
		const mCell = page.locator(`.fc-daygrid-day[data-date="${burstDate}"]`);
		const mMore = mCell.locator('.fc-daygrid-more-link');
		await expect(mMore).toBeVisible();
		const mText = ((await mMore.textContent()) ?? '').trim();
		const mNum = Number(/^\+(\d+)\s*more$/i.exec(mText)?.[1] ?? 0);
		expect(mNum).toBeGreaterThanOrEqual(21);
		await expect(mMore).toHaveAttribute('title', `Show ${mNum} more events`);
		await mMore.click();
		const mNote = page.locator('.fc-popover .lt-more-note');
		await expect(mNote).toBeVisible();
		await expect(mNote).toHaveText('5 more');
		await expect(mMore).toHaveAttribute('title', `Show ${mNum} more events`);

		// WeekCalendar (Week)
		await page.goto(`/week?w=${burstDate}`, { waitUntil: 'networkidle' });
		const wCell = page.locator(`.fc-daygrid-day[data-date="${burstDate}"]`);
		const wMore = wCell.locator('.fc-daygrid-more-link');
		await expect(wMore).toBeVisible();
		const wText = ((await wMore.textContent()) ?? '').trim();
		const wNum = Number(/^\+(\d+)\s*more$/i.exec(wText)?.[1] ?? 0);
		expect(wNum).toBe(5);
		await expect(wMore).toHaveAttribute('title', `Show ${wNum} more events`);
		await wMore.click();
		const wNote = page.locator('.fc-popover .lt-more-note');
		await expect(wNote).toBeVisible();
		await expect(wNote).toHaveText('4 more');
		await expect(wMore).toHaveAttribute('title', `Show ${wNum} more events`);
	} finally {
		await deleteAll(page, ids);
	}
});

test.describe('popover date key in UTC-negative timezone', () => {
	test.use({ timezoneId: 'America/New_York' });
	test('MonthCalendar burst popover finds the right day extra count in America/New_York', async ({
		page,
	}) => {
		await signIn(page);
		const burstDate = '2036-05-14';
		const ids: string[] = [];
		try {
			ids.push(
				...(await makeItems(
					page,
					Array.from({ length: 25 }, (_, i) => ({
						title: `${PREFIX} ny ${String(i).padStart(2, '0')}`,
						date: burstDate,
					})),
				)),
			);
			await page.goto(`/?m=2036-05&d=2036-05-12`, { waitUntil: 'networkidle' });
			const cell = page.locator(`.fc-daygrid-day[data-date="${burstDate}"]`);
			const more = cell.locator('.fc-daygrid-more-link');
			await expect(more).toBeVisible();
			await more.click();
			const note = page.locator('.fc-popover .lt-more-note');
			await expect(note).toBeVisible();
			await expect(note).toHaveText('5 more');
		} finally {
			await deleteAll(page, ids);
		}
	});
});

test.describe('navigation progress bar', () => {
	test.use({ serviceWorkers: 'block' });
	test('navigation progress bar appears during slow client-side navigation and clears after', async ({
		page,
	}) => {
		await signIn(page);
		await page.goto('/', { waitUntil: 'networkidle' });
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const pred = (url: URL) => url.pathname.includes('/week');
		const slow = async (route: import('@playwright/test').Route) => {
			await gate;
			await route.continue().catch(() => {});
		};
		await page.route(pred, slow);
		try {
			const bar = page.locator('[role="progressbar"]');
			await page.click('nav a[href="/week"]');
			await expect(bar).toBeVisible({ timeout: 2000 });
			release();
			await page.waitForURL('**/week');
			await expect(bar).toHaveCount(0);
		} finally {
			release();
			await page.unroute(pred, slow);
		}
	});
});

const titles = (tag: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${PREFIX} ${tag} ${String(i).padStart(2, '0')}`);

/** `open` items and one done item that sorts last */
async function openPlusDone(page: Page, tag: string, date: string, open: number) {
	const ids = await makeItems(
		page,
		[...titles(tag, open), `${PREFIX} ${tag} zz done`].map((title) => ({ title, date })),
	);
	expect((await api(page, 'PATCH', `/api/items/${ids[open]}`, { status: 'done' })).s).toBe(200);
	return ids;
}

const cellOf = (page: Page, date: string) => page.locator(`.fc-daygrid-day[data-date="${date}"]`);

// Week feeds 21 a day (one over, so FullCalendar shows its link), Month 20
for (const v of [
	{ name: 'Month', url: '/?m=2037-03&d=2037-03-02', date: '2037-03-11', open: 20, keys: false },
	{ name: 'Week', url: '/week?w=2037-04-08', date: '2037-04-08', open: 21, keys: false },
	{ name: 'Week by keyboard', url: '/week?w=2037-04-15', date: '2037-04-15', open: 21, keys: true },
]) {
	test(`${v.name}: "+N more" then "1 more" reaches and opens the item past the limit`, async ({ page }) => {
		await signIn(page);
		let ids: string[] = [];
		try {
			const tag = v.name.replaceAll(' ', '');
			ids = await openPlusDone(page, tag, v.date, v.open);
			await page.goto(v.url, { waitUntil: 'networkidle' });
			const link = cellOf(page, v.date).locator('.fc-daygrid-more-link');
			const pop = page.locator('.fc-popover');
			if (v.keys) {
				await link.focus();
				await page.keyboard.press('Enter');
			} else await link.click();
			await expect(pop).toBeVisible();
			const done = pop.getByText(`${PREFIX} ${tag} zz done`);
			await expect(done).toHaveCount(0);
			const btn = pop.getByRole('button', { name: /^1 more on / });
			await expect(btn).toHaveText('1 more');
			expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(24);
			if (v.keys) {
				await pop.locator('a[href], button').nth(-2).focus();
				await page.keyboard.press('Tab');
				await expect(btn).toBeFocused();
				await page.keyboard.press('Enter');
			} else await btn.click();
			await expect(pop).toBeVisible();
			await expect(done).toBeVisible();
			await expect(btn).toHaveCount(0);
			await expect(pop.locator('.fc-daygrid-event')).toHaveCount(v.open + 1);
			// focus lands on the newly shown item
			const focused = pop.locator(':focus');
			await expect(focused).toHaveAccessibleName(new RegExp(`${tag} zz done`));
			await done.click();
			await expect(page.getByRole('dialog', { name: 'Item' }).locator('.title-btn .tt')).toHaveText(
				`${PREFIX} ${tag} zz done`,
			);
		} finally {
			await deleteAll(page, ids);
		}
	});
}

for (const c of [
	{ n: 8, multi: 0, date: '2037-05-06' },
	{ n: 20, multi: 0, date: '2037-05-13' },
	{ n: 21, multi: 0, date: '2037-05-20' },
	{ n: 25, multi: 0, date: '2037-05-27' },
	{ n: 22, multi: 2, date: '2037-06-03' },
]) {
	test(`Week all-day row with ${c.n} items (${c.multi} multi-day)`, async ({ page }) => {
		await signIn(page);
		let ids: string[] = [];
		try {
			const end = c.date.replace(/\d\d$/, (d) => String(Number(d) + 1).padStart(2, '0'));
			ids = await makeItems(
				page,
				titles(`w${c.n}-${c.multi}`, c.n).map((title, i) => ({
					title,
					date: c.date,
					...(i < c.multi ? { endDate: end } : {}),
				})),
			);
			await page.goto(`/week?w=${c.date}`, { waitUntil: 'networkidle' });
			const shownN = Math.min(c.n, 20);
			await expect(page.locator('.fc-daygrid-event:visible')).toHaveCount(shownN);
			const link = cellOf(page, c.date).locator('.fc-daygrid-more-link');
			if (c.n <= 20) return await expect(link).toHaveCount(0);
			await expect(link).toHaveText(`+${c.n - 20} more`);
			await link.click();
			const pop = page.locator('.fc-popover');
			const fed = Math.min(c.n, 21 + c.multi);
			await expect(pop.locator('.fc-daygrid-event')).toHaveCount(fed);
			const btn = pop.locator('.lt-more-note');
			if (c.n > fed) {
				await expect(btn).toHaveText(`${c.n - fed} more`);
				await btn.click();
			}
			await expect(pop.locator('.fc-daygrid-event')).toHaveCount(c.n);
			await expect(btn).toHaveCount(0);
			await expect(link).toHaveText(`+${c.n - 20} more`);
		} finally {
			await deleteAll(page, ids);
		}
	});
}

for (const c of [
	{ n: 25, before: '5 more', after: '4 more', date: '2037-07-08' },
	{ n: 21, before: '1 more', after: null, date: '2037-07-15' },
]) {
	test(`Month popover follows a delete with ${c.n} items`, async ({ page }) => {
		await signIn(page);
		let ids: string[] = [];
		try {
			const names = titles(`del${c.n}`, c.n);
			ids = await makeItems(
				page,
				names.map((title) => ({ title, date: c.date })),
			);
			await page.goto(`/?m=2037-07&d=2037-07-01`, { waitUntil: 'networkidle' });
			await cellOf(page, c.date).locator('.fc-daygrid-more-link').click();
			const pop = page.locator('.fc-popover');
			const btn = pop.locator('.lt-more-note');
			await expect(btn).toHaveText(c.before);
			await pop.locator('.fc-daygrid-event', { hasText: names[0] }).hover();
			await pop.getByRole('button', { name: `Delete ${names[0]}` }).click();
			await expect(pop.getByText(names[0]!)).toHaveCount(0);
			if (c.after) await expect(btn).toHaveText(c.after);
			else await expect(btn).toHaveCount(0);
			await expect(cellOf(page, c.date).locator('.fc-daygrid-more-link')).toHaveText(`+${c.n - 1 - 4} more`);
		} finally {
			await deleteAll(page, ids);
		}
	});
}

test('Today keeps the expanded list after a refresh, not on another day', async ({ page }) => {
	await signIn(page);
	let ids: string[] = [];
	try {
		ids = await makeItems(
			page,
			titles('today', 25).map((title, i) => ({
				title,
				date: '2037-08-11',
				time: `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
			})),
		);
		await page.goto('/today?d=2037-08-11', { waitUntil: 'networkidle' });
		const rows = page.locator('.tl .ent');
		await expect(rows).toHaveCount(20);
		await page.locator('.tl').getByRole('button', { name: '5 more' }).click();
		await expect(rows).toHaveCount(25);
		const reloaded = page.waitForResponse((r) => r.url().includes('__data.json'));
		await rows.first().locator('.box button').first().click();
		await reloaded;
		await page.waitForTimeout(500);
		await expect(rows).toHaveCount(25);
		const strip = page.getByRole('navigation', { name: 'This week' });
		await strip.getByRole('button', { name: /\b12 Aug\b/ }).click();
		await expect(rows).toHaveCount(0);
		await strip.getByRole('button', { name: /\b11 Aug\b/ }).click();
		await expect(rows).toHaveCount(20);
	} finally {
		await deleteAll(page, ids);
	}
});

test('Week "Not scheduled" stays expanded after a refresh, not in another week', async ({ page }) => {
	await signIn(page);
	let ids: string[] = [];
	try {
		const names = titles('keep', 25);
		ids = await makeItems(
			page,
			names.map((title) => ({ title, date: null })),
		);
		await page.goto('/week?w=2037-09-09', { waitUntil: 'networkidle' });
		const region = page.getByRole('region', { name: 'Not scheduled' });
		const rows = region.locator('.row');
		await region.getByRole('button', { name: /\d+ more/ }).click();
		const total = Number(await region.locator('h2 .n').textContent());
		await expect(rows).toHaveCount(total);
		await region.getByRole('button', { name: `Delete ${names[0]}` }).click();
		await expect(region.getByText(names[0]!)).toHaveCount(0);
		await page.waitForTimeout(500);
		await expect(rows).toHaveCount(total - 1);
		await page.getByRole('button', { name: 'Next week' }).click();
		await expect(page).toHaveURL(/w=2037-09-1/);
		await expect(rows).toHaveCount(20);
	} finally {
		await deleteAll(page, ids);
	}
});

test('Today with more than 20 entries still shows and scrolls to the next one', async ({ page }) => {
	await signIn(page);
	const today = await page.evaluate(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
	// a fixed clock just after the early entries, so the test is the same at any hour
	await page.clock.setFixedTime(new Date(`${today}T02:00:00+08:00`));
	const ids: string[] = [];
	try {
		const times = [
			...Array.from({ length: 22 }, (_, i) => `00:${String(i).padStart(2, '0')}`),
			'02:01',
			'03:30',
		];
		for (const time of times) {
			const r = await api(page, 'POST', '/api/items', { title: `${PREFIX} now ${time}`, date: today, time });
			expect(r.s).toBe(201);
			ids.push(r.j.item.id as string);
		}
		await page.goto('/today', { waitUntil: 'networkidle' });
		const now = page.locator('.tl .ent[data-now]');
		await expect(now).toHaveAttribute('aria-label', `${PREFIX} now 02:01`);
		// scrolled to it: it sits at the top of the wheel, or as high as the list can go
		await expect
			.poll(() =>
				now.evaluate((el) => {
					const w = el.closest('.wheel')!;
					const d = el.getBoundingClientRect().top - w.getBoundingClientRect().top;
					return d >= -1 && (d < 2 || w.scrollTop + w.clientHeight >= w.scrollHeight - 2);
				}),
			)
			.toBe(true);
		const rows = page.locator('.tl .ent');
		const shown = await rows.count();
		const more = page.locator('.tl').getByRole('button', { name: /^\d+ more$/ });
		const left = Number((await more.textContent())!.trim().split(' ')[0]);
		await more.click();
		await expect(rows).toHaveCount(shown + left);
	} finally {
		await deleteAll(page, ids);
	}
});

/** press "N more" with the keyboard: focus must land in the first newly shown row */
async function focusAfterMore(page: Page, list: Locator, rows: string) {
	const items = list.locator(rows);
	await expect(items).toHaveCount(20);
	const more = list.getByRole('button', { name: /^\d+ more$/ });
	await more.focus();
	await page.keyboard.press('Enter');
	await expect(more).toHaveCount(0);
	await expect.poll(() => items.nth(20).evaluate((el) => el.contains(document.activeElement))).toBe(true);
}

for (const k of [
	{
		name: 'Due today chips',
		url: '/?m=2038-01&d=2038-01-12',
		date: '2038-01-12',
		list: '.due',
		rows: '.chip',
	},
	{ name: 'Not scheduled', url: '/week?w=2038-01-20', date: null, list: '.notsch', rows: '.row' },
	{ name: 'Today', url: '/today?d=2038-02-09', date: '2038-02-09', list: '.tl .wheel', rows: '.ent' },
]) {
	test(`focus moves to the first new row after "N more": ${k.name}`, async ({ page }) => {
		await signIn(page);
		let ids: string[] = [];
		try {
			ids = await makeItems(
				page,
				titles('focus', 25).map((title, i) => ({
					title,
					date: k.date,
					...(k.name === 'Today' ? { time: `10:${String(i).padStart(2, '0')}` } : {}),
				})),
			);
			await page.goto(k.url, { waitUntil: 'networkidle' });
			await focusAfterMore(page, page.locator(k.list), k.rows);
		} finally {
			await deleteAll(page, ids);
		}
	});
}

test('Week prints every all-day item, and the screen is capped again afterwards', async ({ page }) => {
	await signIn(page);
	const date = '2038-03-10';
	let ids: string[] = [];
	try {
		ids = await makeItems(
			page,
			titles('print', 26).map((title) => ({ title, date })),
		);
		await page.goto(`/week?w=${date}`, { waitUntil: 'networkidle' });
		const events = page.locator('.wk .fc-daygrid-event:visible');
		const link = cellOf(page, date).locator('.fc-daygrid-more-link');
		const screen = async () => {
			await expect(events).toHaveCount(20);
			await expect(link).toHaveText('+6 more');
		};
		const paper = async () => {
			await expect(events).toHaveCount(26);
			await expect(link).toHaveCount(0);
		};
		await screen();
		await page.emulateMedia({ media: 'print' });
		await paper();
		await page.emulateMedia({ media: 'screen' });
		await screen();
		// the events a real print fires
		await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
		await paper();
		await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
		await screen();
		// opened straight into print media
		await page.emulateMedia({ media: 'print' });
		await page.reload({ waitUntil: 'networkidle' });
		await paper();
		await page.emulateMedia({ media: 'screen' });
		await screen();
		// Month prints as before: 4 shown and the true number for the rest
		await page.goto(`/?m=2038-03&d=${date}`, { waitUntil: 'networkidle' });
		await page.emulateMedia({ media: 'print' });
		await expect(link).toHaveText('+22 more');
	} finally {
		await deleteAll(page, ids);
	}
});

test('a day with more than 20 items shows the same first items as a day with fewer', async ({ page }) => {
	await signIn(page);
	const date = '2038-04-14';
	let ids: string[] = [];
	try {
		// titles go up while the times go down: the cell lists by title, not by time
		const two = (n: number) => String(n).padStart(2, '0');
		const all = titles('order', 25).sort();
		ids = await makeItems(
			page,
			all.map((title, i) => ({ title, date, time: `${two(23 - Math.floor(i / 2))}:${i % 2 ? '00' : '30'}` })),
		);
		await page.goto(`/?m=2038-04&d=${date}`, { waitUntil: 'networkidle' });
		const chips = cellOf(page, date).locator('.fc-daygrid-event:visible');
		await expect(chips).toHaveCount(4);
		for (let i = 0; i < 4; i++) await expect(chips.nth(i)).toContainText(all[i] as string);
	} finally {
		await deleteAll(page, ids);
	}
});
