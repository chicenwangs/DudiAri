// Old item-sheet bugs, each proven on the new sheet (docs/v4.2/ITEM-SHEET.md step 5). #667 is in item-sheet-42.
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

// routes are cut here: nothing may be answered from the service worker's copy
test.use({ serviceWorkers: 'block' });

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const mk = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/items', body)).item.id as string; // prettier-ignore
const view = (p: Page, id: string) => api(p, 'GET', `/api/items/${id}/view`);
const drop = (p: Page, id: string) => call(p, 'DELETE', `/api/items/${id}?scope=all`);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const sheet = (p: Page) => p.getByRole('dialog', { name: 'Item' });
const field = (p: Page, n: string) => p.getByLabel(n, { exact: true });
const toast = (p: Page) => p.locator('.toast');
const commit = async (p: Page, n: string, v: string) => {
	await field(p, n).fill(v);
	await field(p, n).press('Tab');
};
const cancelScope = (p: Page) => p.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
/** the sheet over Home, opened the way a user does: from today's planner */
async function peek(page: Page, title: string, body: Record<string, unknown> = {}) {
	const id = await mk(page, { title, ...body });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: `${today()}T05:00:00Z` });
	await page.goto(`/?d=${today()}`);
	await page.getByRole('group', { name: title }).click();
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText(title);
	return id;
}

test('#670 cancelling "which dates" puts date, time, type and the tick box back', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Cancel ${stamp()}`, date: '2031-11-03', time: '09:00', rrule: 'FREQ=DAILY' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await commit(page, 'Date', '2031-11-20');
	await cancelScope(page);
	await expect(field(page, 'Date')).toHaveValue('2031-11-03');
	await commit(page, 'Time', '14:00');
	await cancelScope(page);
	await expect(field(page, 'Time')).toHaveValue('09:00');
	await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('Work');
	await cancelScope(page);
	await expect(page.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('');
	await page.getByRole('checkbox', { name: /Keep secret/ }).click();
	await cancelScope(page);
	await expect(page.getByRole('checkbox', { name: /Keep secret/ })).not.toBeChecked();
	await drop(page, id);
});

test('#691 offline the sheet says "Waiting to sync", never Saved', async ({ page, context }) => {
	await signIn(page);
	const id = await mk(page, { title: `Wait ${stamp()}`, date: '2031-11-04' });
	await page.goto(`/item/${id}`);
	await expect(field(page, 'Date')).toHaveValue('2031-11-04');
	await context.setOffline(true);
	await commit(page, 'Date', '2031-11-05');
	await expect(toast(page)).toContainText('Waiting to sync');
	await expect(toast(page)).not.toContainText('Saved');
	await page.locator('[data-part="notes"] .empty').click();
	await page.locator('#iv-notes').fill('typed offline');
	await expect(page.locator('.savestate')).toContainText('Waiting to sync');
	await expect(page.locator('.savestate')).not.toContainText('Saved');
	await context.setOffline(false);
	await expect.poll(async () => (await view(page, id)).item.notes).toBe('typed offline');
	await drop(page, id);
});

test('#693 a refused last day goes back to what is saved', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Last ${stamp()}`, date: '2031-11-06' });
	await page.goto(`/item/${id}`);
	await commit(page, 'Last day', '2031-11-08');
	await expect.poll(async () => (await view(page, id)).item.endDate).toBe('2031-11-08');
	await commit(page, 'Last day', '2031-11-01');
	await expect(toast(page)).toContainText('end date');
	await expect(field(page, 'Last day')).toHaveValue('2031-11-08');
	await drop(page, id);
});

test('#710 another repeat keeps the end, on an item and on a planner time', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `End ${stamp()}`, date: '2031-11-03', rrule: 'FREQ=DAILY;UNTIL=20311201' }); // prettier-ignore
	const blk = (await api(page, 'POST', '/api/blocks', { label: `EndB ${stamp()}`, startAt: '2031-11-03T02:00:00Z', rrule: 'FREQ=DAILY;COUNT=9' })).block; // prettier-ignore
	await page.goto(`/item/${id}`);
	await field(page, 'Repeat').selectOption('FREQ=WEEKLY;BYDAY=MO');
	await expect.poll(async () => (await view(page, id)).item.rrule).toContain('FREQ=WEEKLY');
	expect((await view(page, id)).item.rrule).toMatch(/UNTIL=2031-?12-?01/);
	await page.goto(`/item/${blk.itemId}`);
	await field(page, 'Repeat').selectOption('FREQ=WEEKLY;BYDAY=MO');
	await expect.poll(async () => (await view(page, blk.itemId)).blocks[0].rrule).toContain('FREQ=WEEKLY');
	expect((await view(page, blk.itemId)).blocks[0].rrule).toContain('COUNT=9');
	await drop(page, id);
	await drop(page, blk.itemId);
});

test('#756 the reminders are those of the row on screen', async ({ page }) => {
	await signIn(page);
	const title = `Remind ${stamp()}`;
	const id = await mk(page, { title, date: today(), time: '23:00', rrule: 'FREQ=DAILY' });
	await api(page, 'POST', '/api/reminders', { source: 'planner_item', sourceId: id, offset: '1d' });
	await page.goto(`/item/${id}@${today()}`);
	const remind = page.locator('[data-part="remind"]');
	await expect(remind).toContainText('1 day before');
	await field(page, 'Time').fill('22:00');
	await field(page, 'Time').press('Tab');
	const ask = page.getByRole('alertdialog');
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(page).not.toHaveURL(new RegExp(id));
	const row = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);
	const has = (await api(page, 'GET', `/api/reminders?source=planner_item&id=${row}`)).reminders.length;
	await expect(remind.getByRole('button', { name: /^Remove reminder/ })).toHaveCount(has);
	await drop(page, row);
	await drop(page, id);
});

test('#763 closing during a note save leaves the address alone', async ({ page }) => {
	await signIn(page);
	const id = await peek(page, `Close ${stamp()}`, { date: today(), rrule: 'FREQ=DAILY' });
	await sheet(page).locator('[data-part="notes"] .empty').click();
	const ask = page.getByRole('alertdialog');
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Edit' }).click();
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await page.locator('#iv-notes').fill('typed, then closed at once');
	await sheet(page).locator('header .close').click();
	await saved;
	await expect(sheet(page)).toBeHidden();
	await page.waitForLoadState('networkidle');
	expect(new URL(page.url()).pathname).toBe('/');
	await drop(page, id);
});

test('a link in the notes, with Postpone open, leaves the sheet for that page', async ({ page }) => {
	await signIn(page);
	const id = await peek(page, `Link ${stamp()}`, { date: today(), notes: '[to the week](/week)' });
	await sheet(page)
		.getByRole('button', { name: /Postpone/ })
		.click();
	await expect(page.getByRole('group', { name: 'Postpone' })).toBeVisible();
	await sheet(page).getByRole('link', { name: 'to the week' }).click();
	await expect(page).toHaveURL(/\/week$/);
	await expect(sheet(page)).toBeHidden();
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`\\?d=${today()}`));
	await expect(sheet(page)).toBeHidden();
	await expect(page.getByRole('region', { name: /^Planner for/ })).toBeVisible();
	await drop(page, id);
});

test('Ctrl+K to another page closes the sheet', async ({ page }) => {
	await signIn(page);
	const id = await peek(page, `Palette ${stamp()}`);
	await page.keyboard.press('Control+k');
	await page.getByRole('combobox', { name: 'Search' }).fill('Go to Week');
	await expect(page.locator('[id^="cmdk-"][aria-selected="true"]')).toContainText('Go to Week'); // after its search wait
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/week$/);
	await expect(sheet(page)).toBeHidden();
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`\\?d=${today()}`));
	await expect(page.getByRole('region', { name: /^Planner for/ })).toBeVisible();
	await drop(page, id);
});

test('Back while a repeating title is typed asks or keeps it', async ({ page }) => {
	await signIn(page);
	const old = `Typed ${stamp()}`;
	const id = await peek(page, old, { date: today(), rrule: 'FREQ=DAILY' });
	await sheet(page).locator('.title-btn').click();
	await page.locator('#iv-title').fill(`${old} new`);
	await page.goBack();
	const ask = page.getByRole('alertdialog', { name: /Edit repeating item/ });
	await expect(ask).toBeVisible();
	await page.waitForTimeout(500); // it stays up
	await ask.getByText('All', { exact: false }).first().click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect.poll(async () => (await view(page, id)).item.title).toBe(`${old} new`);
	await drop(page, id);
});

test('a change made offline right after an online one keeps showing both', async ({ page, context }) => {
	await signIn(page);
	const id = await mk(page, { title: `Both ${stamp()}`, date: '2031-11-10' });
	await page.goto(`/item/${id}`);
	await expect(field(page, 'Date')).toHaveValue('2031-11-10');
	// the reload after the first save never arrives
	await page.route(`**/api/items/${id}/view`, () => {});
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
	await commit(page, 'Date', '2031-11-11');
	await saved;
	await context.setOffline(true);
	await commit(page, 'Time', '14:00');
	await expect(toast(page)).toContainText('Waiting to sync');
	await expect(field(page, 'Date')).toHaveValue('2031-11-11');
	await expect(field(page, 'Time')).toHaveValue('14:00');
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await context.setOffline(false);
	await drop(page, id);
});

test('closing the tab while typing a title sends it', async ({ page, context }) => {
	await signIn(page);
	const old = `Tab ${stamp()}`;
	const id = await mk(page, { title: old });
	const second = await context.newPage();
	await second.goto(`/item/${id}`);
	await second.locator('.title-btn').click();
	await second.locator('#iv-title').fill(`${old} new`);
	await second.close({ runBeforeUnload: true });
	await page.goto('/');
	await expect.poll(async () => (await view(page, id)).item.title).toBe(`${old} new`);
	await drop(page, id);
});

test('a background refresh cut off by a lost connection never reloads the page', async ({ page }) => {
	await signIn(page);
	const id = await peek(page, `Cut ${stamp()}`);
	await sheet(page).locator('[data-part="notes"] .empty').click();
	await page.locator('#iv-notes').fill('still here');
	await page.evaluate(() => ((window as any).__same = true));
	let cut = 0;
	await page.route('**/__data.json*', (r) => (cut++, r.abort('internetdisconnected')));
	await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // Home refreshes itself
	await expect.poll(() => cut).toBeGreaterThan(0);
	await page.waitForTimeout(1500);
	expect(await page.evaluate(() => (window as any).__same)).toBe(true);
	await expect(page.locator('#iv-notes')).toHaveValue('still here');
	await expect(page.getByRole('region', { name: /^Planner for/ }).first()).toBeVisible();
	// and it refreshes again once the line is back
	await page.unrouteAll();
	const b = (await api(page, 'POST', '/api/blocks', { label: `Later ${id}`, startAt: `${today()}T09:00:00Z` })).block; // prettier-ignore
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(page.getByRole('group', { name: `Later ${id}` }).first()).toBeAttached();
	await drop(page, b.itemId);
	await drop(page, id);
});

// ---------- review of PR 884: the date and time fields on a slow connection ----------
const slowSaves = (page: Page, ms: number) =>
	page.route(/\/api\/(blocks|items)\/[^/]+$/, async (r) => {
		if (r.request().method() === 'PATCH') await new Promise((ok) => setTimeout(ok, ms));
		await r.continue().catch(() => {});
	});
const block = async (p: Page, id: string) => {
	const b = (await view(p, id)).blocks[0];
	return `${b.startAt} ${b.endAt}`;
};
const typeIn = async (p: Page, n: string, v: string) => {
	await field(p, n).press('Home'); // typed: it waits for leave or Enter
	await field(p, n).fill(v);
};

test('Start, then End before the first save is back: both are kept', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Both ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await slowSaves(page, 1200);
	await typeIn(page, 'Start', '08:00');
	await field(page, 'Start').blur(); // Tab only goes from hours to minutes
	await typeIn(page, 'End', '11:00');
	await field(page, 'End').blur(); // Tab only goes from hours to minutes
	await expect.poll(() => block(page, id)).toBe('2031-11-03T00:00:00Z 2031-11-03T03:00:00Z');
	await expect(field(page, 'Start')).toHaveValue('08:00');
	await expect(field(page, 'End')).toHaveValue('11:00');
	await drop(page, id);
});

test('one date of a series, two quick edits: the second goes to the date that was split off', async ({
	page,
}) => {
	await signIn(page);
	const id = await mk(page, { title: `Split ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z', rrule: 'FREQ=DAILY;COUNT=3' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await slowSaves(page, 1200);
	await typeIn(page, 'Start', '08:00');
	await field(page, 'Start').blur(); // Tab only goes from hours to minutes
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(ask).toBeHidden();
	await typeIn(page, 'End', '11:00');
	await field(page, 'End').blur(); // Tab only goes from hours to minutes
	const all = async () =>
		(await view(page, id)).blocks.map((b: any) => `${b.startAt} ${b.endAt} ${b.rrule ? 'series' : 'one'}`).sort(); // prettier-ignore
	await expect.poll(all, { timeout: 10_000 }).toContain('2031-11-03T00:00:00Z 2031-11-03T03:00:00Z one');
	expect(await all()).toHaveLength(2);
	await expect(page.getByRole('alertdialog')).toBeHidden();
	await drop(page, id);
});

test('the same field changed again during its save keeps the newer value', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Again ${stamp()}`, date: '2031-11-03', time: '09:00' });
	await page.goto(`/item/${id}`);
	await slowSaves(page, 1200);
	await typeIn(page, 'Time', '10:00');
	await field(page, 'Time').press('Enter');
	await typeIn(page, 'Time', '11:00');
	await field(page, 'Time').press('Enter');
	await expect.poll(async () => (await view(page, id)).item.time, { timeout: 10_000 }).toBe('11:00');
	await expect(field(page, 'Time')).toHaveValue('11:00');
	await drop(page, id);
});

test('closing the tab while typing a time sends it, on an item and on a planner time', async ({
	page,
	context,
}) => {
	await signIn(page);
	const id = await mk(page, { title: `Left ${stamp()}`, date: '2031-11-03', time: '09:00' });
	const planned = await mk(page, { title: `Left too ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: planned, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z' }); // prettier-ignore
	for (const [it, name, v] of [
		[id, 'Time', '15:00'],
		[planned, 'End', '12:00'],
	] as const) {
		const tab = await context.newPage();
		await tab.goto(`/item/${it}`);
		await typeIn(tab, name, v);
		await tab.close({ runBeforeUnload: true });
	}
	await page.goto('/');
	await expect.poll(async () => (await view(page, id)).item.time).toBe('15:00');
	await expect.poll(() => block(page, planned)).toBe('2031-11-03T01:00:00Z 2031-11-03T04:00:00Z');
	await drop(page, id);
	await drop(page, planned);
});

test('Add time tapped twice on a slow connection makes one time', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Twice ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await page.route('**/api/blocks', async (r) => {
		await new Promise((ok) => setTimeout(ok, 800));
		await r.continue();
	});
	await page.getByRole('button', { name: /Another time/ }).click();
	await page.getByRole('button', { name: 'Add time' }).dblclick();
	await expect.poll(async () => (await view(page, id)).blocks.length).toBe(2);
	await page.waitForTimeout(1200);
	expect((await view(page, id)).blocks).toHaveLength(2);
	await drop(page, id);
});

test('three quick edits across a split: the third keeps the second', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Third ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z', rrule: 'FREQ=DAILY;COUNT=3' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await slowSaves(page, 2500); // all three before the first is back
	await typeIn(page, 'Start', '08:00');
	await field(page, 'Start').blur();
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await typeIn(page, 'End', '11:00');
	await field(page, 'End').blur();
	await typeIn(page, 'Start', '07:00');
	await field(page, 'Start').blur();
	const one = async () => {
		const b = (await view(page, id)).blocks.find((x: any) => !x.rrule);
		return b && `${b.startAt} ${b.endAt}`;
	};
	await expect.poll(one, { timeout: 10_000 }).toBe('2031-11-02T23:00:00Z 2031-11-03T03:00:00Z');
	await drop(page, id);
});

test('leaving the page with one time saving and another typed sends both', async ({ page }) => {
	await signIn(page);
	const id = await mk(page, { title: `Leave ${stamp()}` });
	await api(page, 'POST', '/api/blocks', { itemId: id, startAt: '2031-11-03T01:00:00Z', endAt: '2031-11-03T02:00:00Z' }); // prettier-ignore
	await page.goto(`/item/${id}`);
	await slowSaves(page, 1000);
	const bodies: any[] = [];
	page.on('request', (r) => r.method() === 'PATCH' && bodies.push(r.postDataJSON()));
	await typeIn(page, 'End', '11:00');
	await field(page, 'End').blur();
	await typeIn(page, 'Start', '08:00');
	await page.evaluate(() => void dispatchEvent(new Event('beforeunload')));
	await expect.poll(() => bodies.length).toBeGreaterThan(1);
	expect(bodies.at(-1)).toEqual({ startAt: '2031-11-03T00:00:00Z', endAt: '2031-11-03T03:00:00Z' });
	await expect.poll(() => block(page, id)).toBe('2031-11-03T00:00:00Z 2031-11-03T03:00:00Z');
	await drop(page, id);
});
