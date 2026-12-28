// The new item sheet (docs/v4.2/ITEM-SHEET.md): order, Show on, day and time, Times, page link, blocks open it.
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call } from '../hardening-3-setup';
import { signIn } from '../phone/helpers';

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const mkItem = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/items', body)).item.id as string; // prettier-ignore
const mkBlock = async (p: Page, body: Record<string, unknown>) => (await api(p, 'POST', '/api/blocks', body)).block as { id: string; itemId: string }; // prettier-ignore
const view = (p: Page, id: string) => api(p, 'GET', `/api/items/${id}/view`);
const sheet = (p: Page) => p.getByRole('dialog', { name: 'Item' });
const showOn = (p: Page) => p.getByRole('radiogroup', { name: 'Show on' });
const radio = (p: Page, n: string) => showOn(p).getByRole('radio', { name: n });
const seg = (p: Page, n: string) => showOn(p).getByText(n, { exact: true });
const toast = (p: Page) => p.locator('.toast');
const field = (p: Page, n: string) => p.getByLabel(n, { exact: true });
const times = (p: Page) => p.getByRole('list', { name: 'Times' }).getByRole('listitem');
const commit = async (p: Page, n: string, v: string) => {
	await field(p, n).fill(v);
	await field(p, n).press('Tab');
};
/** 10:00-11:00 in KL on that day */
const at = (d: string) => ({ startAt: `${d}T02:00:00Z`, endAt: `${d}T03:00:00Z` });

test('the order of the sheet, and Close only in the sheet', async ({ page }) => {
	await signIn(page);
	const { itemId } = await mkBlock(page, { label: 'Order 42', ...at('2031-07-01') });
	await page.goto(`/item/${itemId}`);
	const parts = () =>
		page.locator('[data-part]').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.part));
	await expect
		.poll(parts)
		.toEqual(['head', 'when', 'show', 'notes', 'page', 'remind', 'times', 'repeat', 'more', 'end']);
	await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
	await page.goto('/?d=2031-07-01');
	await page.getByRole('group', { name: 'Order 42' }).click();
	await expect(sheet(page).locator('[data-part="end"]').getByRole('button', { name: 'Close' })).toBeVisible();
	await api(page, 'DELETE', `/api/items/${itemId}`);
});

test('a click or Enter on a planner block opens its item; no block menu', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Opens 42', ...at('2031-07-02') });
	await page.goto('/?d=2031-07-02');
	const blk = page.getByRole('group', { name: 'Opens 42' });
	await blk.click();
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText('Opens 42');
	await expect(page.getByRole('textbox', { name: 'Block label' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(sheet(page)).toBeHidden();
	await blk.focus();
	await page.keyboard.press('Enter');
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText('Opens 42');
	await expect(field(sheet(page) as never, 'Day')).toHaveValue('2031-07-02');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('Show on: what it is now, needs a time, arrow keys, asks before removing several, Undo', async ({
	page,
}) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Switch 42' });
	await page.goto(`/item/${id}`);
	await expect(showOn(page)).toBeVisible();
	await expect(page.getByText('Not planned yet')).toBeVisible();
	for (const n of ['Calendar', 'Planner', 'Both']) await expect(radio(page, n)).not.toBeChecked();
	// Calendar without a date: the Date field
	await seg(page, 'Calendar').click();
	await expect(toast(page)).toContainText('Pick a date first');
	await expect(field(page, 'Date')).toBeFocused();
	await commit(page, 'Date', '2031-07-03');
	await expect(radio(page, 'Calendar')).toBeChecked();
	// no time: the time row opens, the switch stays
	await seg(page, 'Planner').click();
	const row = page.getByRole('group', { name: 'New time' });
	await expect(row).toBeVisible();
	await expect(radio(page, 'Calendar')).toBeChecked();
	await expect(row.getByLabel('Day', { exact: true })).toHaveValue('2031-07-03');
	await row.getByLabel('Start', { exact: true }).fill('10:00');
	await row.getByLabel('End', { exact: true }).fill('11:00');
	await row.getByRole('button', { name: 'Add time' }).click();
	await expect(radio(page, 'Planner')).toBeChecked();
	await expect(row).toBeHidden();
	await expect.poll(async () => (await view(page, id)).item.date).toBe(null);
	await toast(page).getByRole('button', { name: 'Undo' }).click();
	await expect(radio(page, 'Calendar')).toBeChecked();
	// arrow keys move the choice
	await radio(page, 'Calendar').focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('group', { name: 'New time' })).toBeVisible();
	// several times: Calendar asks first
	for (const d of ['2031-07-04', '2031-07-05']) await mkBlock(page, { itemId: id, ...at(d) });
	await page.reload();
	await expect(radio(page, 'Both')).toBeChecked();
	await seg(page, 'Calendar').click();
	const ask = page.getByRole('alertdialog', { name: 'Remove 2 planned times?' });
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(radio(page, 'Both')).toBeChecked();
	await seg(page, 'Calendar').click();
	await ask.getByRole('button', { name: 'Remove' }).click();
	await expect(radio(page, 'Calendar')).toBeChecked();
	await expect.poll(async () => (await view(page, id)).blocks.length).toBe(0);
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('Show on: a refusal is said and nothing moves; reminders that moved are told; Month off is said', async ({
	page,
}) => {
	await signIn(page);
	const id = await mkItem(page, {
		title: 'Refuse 42',
		date: '2031-07-07',
		time: '09:00',
		rrule: 'FREQ=DAILY',
	});
	await api(page, 'PATCH', `/api/items/${id}`, { repeatFromCompletion: true });
	await page.goto(`/item/${id}`);
	await expect(page.getByText('Applies to the whole series')).toBeVisible();
	await seg(page, 'Planner').click();
	await expect(toast(page)).toContainText('cannot go to Planner');
	await expect(radio(page, 'Calendar')).toBeChecked();

	const r = await mkItem(page, { title: 'Remind 42', date: '2031-07-08', time: '09:00' });
	await api(page, 'POST', '/api/reminders', { source: 'planner_item', sourceId: r, offset: '1d' });
	await page.goto(`/item/${r}`);
	await seg(page, 'Planner').click();
	await expect(radio(page, 'Planner')).toBeChecked();
	// the reminder went with the time and is still listed
	await expect(page.locator('[data-part="remind"]')).toContainText('1 day before');

	const type = (await api(page, 'POST', '/api/item-types', { name: `Off ${Date.now()}`, bg: '#ced3ee', onCalendar: false })).type; // prettier-ignore
	const off = await mkItem(page, { title: 'Off 42', date: '2031-07-09', type: type.key });
	await page.goto(`/item/${off}`);
	await expect(page.getByText('Hidden in Month by its type')).toBeVisible();
	await expect(page.locator('[data-part="show"]').getByRole('link')).toHaveAttribute(
		'href',
		'/settings/types',
	);
	for (const i of [id, r, off]) await api(page, 'DELETE', `/api/items/${i}`);
});

test('day and time of one block: what is shown is what is saved', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Edit 42', ...at('2031-07-10') });
	const saved = async () => {
		const x = (await view(page, b.itemId)).blocks[0];
		return [x.startAt, x.endAt];
	};
	await page.goto(`/item/${b.itemId}`);
	await expect(field(page, 'Day')).toHaveValue('2031-07-10');
	await expect(field(page, 'Start')).toHaveValue('10:00');
	await expect(field(page, 'End')).toHaveValue('11:00');
	await expect(field(page, 'Ends on')).toHaveCount(0);
	// emptied: refused and put back
	await commit(page, 'Start', '');
	await expect(field(page, 'Start')).toHaveValue('10:00');
	// before the start = next day, and it says so
	await commit(page, 'End', '09:00');
	await expect(field(page, 'Ends on')).toHaveValue('2031-07-11');
	await expect.poll(saved).toEqual(['2031-07-10T02:00:00Z', '2031-07-11T01:00:00Z']);
	// more than 24 h
	await commit(page, 'Ends on', '2031-07-13');
	await expect.poll(saved).toEqual(['2031-07-10T02:00:00Z', '2031-07-13T01:00:00Z']);
	await commit(page, 'Start', '12:00');
	await expect(field(page, 'Ends on')).toHaveValue('2031-07-13');
	// a refused end goes back
	await commit(page, 'Ends on', '2031-07-25');
	await expect(toast(page)).toContainText('7 days');
	await expect(field(page, 'Ends on')).toHaveValue('2031-07-13');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('a repeating block asks which dates, and a held Enter never answers', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Weekly 42', ...at('2031-07-07'), rrule: 'FREQ=WEEKLY' });
	await page.goto('/?d=2031-07-14');
	await page.getByRole('group', { name: 'Weekly 42' }).click();
	await expect(field(page, 'Day')).toHaveValue('2031-07-14'); // the tapped date, not the first
	await field(page, 'Start').fill('10:30');
	await field(page, 'Start').focus();
	await page.keyboard.down('Enter');
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await expect(ask).toBeVisible();
	for (let i = 0; i < 3; i++) await page.keyboard.down('Enter'); // held: repeats
	await page.keyboard.up('Enter');
	await expect(ask).toBeVisible();
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect(field(page, 'Start')).toHaveValue('10:30');
	const cal = await api(page, 'GET', '/api/calendar?from=2031-07-07&to=2031-07-22');
	expect(cal.blocks.filter((x: { itemId: string }) => x.itemId === b.itemId).map((x: { startAt: string }) => x.startAt)).toEqual(['2031-07-07T02:00:00Z', '2031-07-14T02:30:00Z', '2031-07-21T02:00:00Z']); // prettier-ignore
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('a repeating block is repeated from the sheet, with its end', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Class 42', ...at('2031-07-07') });
	await page.goto(`/item/${b.itemId}`);
	await page.getByLabel('Repeat', { exact: true }).selectOption('FREQ=WEEKLY;BYDAY=MO');
	await expect.poll(async () => (await view(page, b.itemId)).blocks[0].rrule).toBe('FREQ=WEEKLY;BYDAY=MO');
	await page.getByLabel('Repeat ends').selectOption('count');
	await commit(page, 'Occurrences', '14');
	await expect.poll(async () => (await view(page, b.itemId)).blocks[0].rrule).toContain('COUNT=14');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('Times: rows, another time, a tick says what is left, delete, the planner follows a row', async ({
	page,
}) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Sittings 42' });
	for (const d of ['2031-07-15', '2031-07-17']) await mkBlock(page, { itemId: id, ...at(d) });
	await page.goto(`/item/${id}`);
	await expect(times(page)).toHaveCount(2);
	await expect(times(page).first()).toContainText('Tue 15 Jul');
	await expect(times(page).first()).toContainText('10–11');
	await page.getByRole('button', { name: '+ Another time' }).click();
	const row = page.getByRole('group', { name: 'New time' });
	await row.getByLabel('Day', { exact: true }).fill('2031-07-22');
	await row.getByRole('button', { name: 'Add time' }).click();
	await expect(times(page)).toHaveCount(3);
	const tick = times(page).first().locator('button.sq');
	await tick.click(); // started
	await expect(tick).toHaveAttribute('aria-label', /In progress/);
	await tick.click(); // done
	await expect(toast(page)).toContainText('Done. 2 left, Thu 17 Jul');
	await toast(page).getByRole('button', { name: 'Undo' }).click();
	await expect(tick).toHaveAttribute('aria-label', /In progress/);
	await times(page)
		.nth(1)
		.getByRole('button', { name: /^Thu 17 Jul/ })
		.click();
	await expect(page.getByRole('region', { name: 'Planner for Thu 17 Jul 2031' })).toBeVisible();
	await page.getByRole('button', { name: 'Delete time Tue 22 Jul' }).click();
	await expect(times(page)).toHaveCount(2);
	await toast(page).getByRole('button', { name: 'Undo' }).click();
	await expect(times(page)).toHaveCount(3);
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('the page row: pick, open, remove, Page in Trash', async ({ page }) => {
	await signIn(page);
	const name = `Chapter plan ${Date.now()}`;
	const pg = (await api(page, 'POST', '/api/pages', { title: name, parentId: null })).page.id as string;
	const id = await mkItem(page, { title: 'Linked 42', date: '2031-07-23' });
	await page.goto(`/item/${id}`);
	const part = page.locator('[data-part="page"]');
	await part.getByRole('button', { name: 'Add page' }).click();
	await part.getByRole('searchbox', { name: 'Find a page' }).fill(name);
	await part.getByRole('button', { name }).click();
	await expect(part.getByRole('link', { name })).toHaveAttribute('href', `/pages/${pg}`);
	await part.getByRole('button', { name: 'Remove page link' }).click();
	await expect(part.getByRole('button', { name: 'Add page' })).toBeVisible();
	await api(page, 'PATCH', `/api/items/${id}`, { pageId: pg });
	await api(page, 'DELETE', `/api/pages/${pg}`);
	await page.reload();
	await expect(part).toContainText('Page in Trash');
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('#667 deleting from the item page goes to the day, not to an error', async ({ page }) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Gone 42', date: '2031-07-24' });
	await page.goto(`/item/${id}`);
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page).toHaveURL(/\/\?d=2031-07-24/);
	await expect(toast(page)).toContainText('Deleted');
});

// ---------- review of step 3 ----------
const starts = async (p: Page, id: string) => (await view(p, id)).blocks.map((b: any) => b.startAt).sort();
const row = (p: Page, day: string) => times(p).getByRole('button', { name: new RegExp(`^(↻ )?${day}`) });
const opened = (p: Page) => times(p).locator('[aria-expanded="true"]');

test('several times: a row opens its fields, one at a time, and stays on the edited time', async ({
	page,
}) => {
	await signIn(page);
	const id = await mkItem(page, { title: 'Rows 42' });
	for (const d of ['2031-09-02', '2031-09-04']) await mkBlock(page, { itemId: id, ...at(d) });
	await page.goto(`/item/${id}`);
	await expect(opened(page)).toHaveCount(0);
	await row(page, 'Tue 2 Sep').click();
	await expect(row(page, 'Tue 2 Sep')).toHaveAttribute('aria-expanded', 'true');
	await expect(field(page, 'Day')).toHaveValue('2031-09-02');
	await row(page, 'Thu 4 Sep').click(); // one open at a time
	await expect(opened(page)).toHaveCount(1);
	await expect(field(page, 'Day')).toHaveValue('2031-09-04');
	await expect(page.getByRole('region', { name: 'Planner for Thu 4 Sep 2031' })).toBeVisible();
	await commit(page, 'Day', '2031-09-01'); // now the first of the two
	await expect(row(page, 'Mon 1 Sep')).toHaveAttribute('aria-expanded', 'true');
	await expect(field(page, 'Day')).toHaveValue('2031-09-01');
	await commit(page, 'End', '12:00');
	await expect.poll(async () => (await view(page, id)).blocks.map((b: any) => b.endAt).sort()[0]).toBe('2031-09-01T04:00:00Z'); // prettier-ignore
	await row(page, 'Mon 1 Sep').click();
	await expect(opened(page)).toHaveCount(0);
	await expect(field(page, 'Day')).toHaveCount(0);
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('several times: the tapped block is the open row, also after its series is split', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Split row 42', ...at('2031-09-08'), rrule: 'FREQ=DAILY;COUNT=3' });
	await mkBlock(page, { itemId: b.itemId, startAt: '2031-09-20T02:00:00Z', endAt: '2031-09-20T03:00:00Z' });
	await page.goto('/?d=2031-09-09');
	await page.getByRole('group', { name: 'Split row 42' }).click();
	await expect(row(page, 'Tue 9 Sep')).toHaveAttribute('aria-expanded', 'true');
	await field(page, 'Start').fill('09:00');
	const ask = page.getByRole('alertdialog', { name: /repeating block/ });
	await ask.getByText('This item', { exact: true }).click();
	await ask.getByRole('button', { name: 'Save' }).click();
	await expect.poll(() => starts(page, b.itemId)).toContain('2031-09-09T01:00:00Z');
	await expect(row(page, 'Tue 9 Sep')).toHaveAttribute('aria-expanded', 'true');
	await expect(field(page, 'Start')).toHaveValue('09:00');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('reminders of the item and of its blocks are all listed and removable', async ({ page }) => {
	await signIn(page);
	const list = page.locator('[data-part="remind"]');
	const gone = list.getByRole('button', { name: /^Remove reminder/ });
	const id = await mkItem(page, { title: 'Remind 42', date: '2031-09-12', time: '10:00' });
	await api(page, 'POST', '/api/reminders', {
		source: 'planner_item',
		sourceId: id,
		at: '2031-09-11T01:00:00Z',
	});
	await page.goto(`/item/${id}`);
	await expect(gone).toHaveCount(1);
	await seg(page, 'Planner').click();
	await expect(radio(page, 'Planner')).toBeChecked();
	await expect(gone).toHaveCount(1); // the exact time stayed on the item
	await gone.click();
	await expect(gone).toHaveCount(0);
	await toast(page).getByRole('button', { name: 'Undo' }).click();
	await expect(gone).toHaveCount(1);
	// a second time with its own reminder: listed with its day, in due order
	const b = await mkBlock(page, { itemId: id, ...at('2031-09-15') });
	await api(page, 'POST', '/api/reminders', { source: 'planner_block', sourceId: b.id, offset: '1d' });
	await page.reload();
	await expect(gone).toHaveCount(2);
	await expect(list.locator('.row').nth(1)).toContainText('Mon 15 Sep');
	await api(page, 'DELETE', `/api/items/${id}`);
});

for (const [name, rrule] of [
	['a', null],
	['a repeating', 'FREQ=DAILY;COUNT=3'],
] as const) {
	test(`Duplicate of ${name} planner time: a planner copy of the shown time, one Undo`, async ({ page }) => {
		await signIn(page);
		const day = rrule ? '2031-09-23' : '2031-09-17';
		const title = `Twin ${rrule ? 'r ' : ''}42`;
		const id = await mkItem(page, { title, type: 'Work', notes: 'carry me', private: true });
		await mkBlock(page, { itemId: id, ...at(rrule ? '2031-09-22' : day), ...(rrule ? { rrule } : {}) });
		const mine = async () =>
			(await api(page, 'GET', `/api/calendar?from=${day}&to=2031-09-24`)).blocks.filter(
				(x: any) => x.label === title && x.startAt === `${day}T02:00:00Z`,
			);
		await page.goto(`/?d=${day}`);
		await page.getByRole('group', { name: title }).click();
		await sheet(page).getByRole('button', { name: 'Duplicate' }).click();
		await expect(toast(page)).toContainText('Copy');
		await expect.poll(async () => (await mine()).length).toBe(2);
		const copy = (await mine()).find((x: any) => x.itemId !== id);
		expect(copy.endAt).toBe(`${day}T03:00:00Z`);
		const { item, blocks } = await view(page, copy.itemId);
		expect([item.date, item.title, item.type, item.notes, item.private]).toEqual([
			null,
			title,
			'Work',
			'carry me',
			true,
		]);
		expect([blocks.length, blocks[0].rrule ?? null]).toEqual([1, null]);
		expect((await view(page, id)).blocks).toHaveLength(1); // the original got no block
		await toast(page).getByRole('button', { name: 'Undo' }).click();
		await expect.poll(async () => (await mine()).length).toBe(1);
		await api(page, 'DELETE', `/api/items/${id}`);
	});
}

test('a link clicked while a save refreshes the page is still followed', async ({ page, context }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Leave 44', ...at('2031-09-26') });
	await page.goto(`/item/${b.itemId}`);
	// the save is answered, and refreshes, while the next page is still on its way
	await context.route('**/week/__data.json**', async (r) => {
		await new Promise((ok) => setTimeout(ok, 1500));
		await r.continue().catch(() => {});
	});
	await field(page, 'Start').press('Home');
	await field(page, 'Start').fill('08:30');
	await page.getByRole('link', { name: 'Week', exact: true }).first().click();
	await expect(page).toHaveURL(/\/week/);
	await context.unroute('**/week/__data.json**');
	await expect.poll(() => starts(page, b.itemId).then((s) => s[0])).toBe('2031-09-26T00:30:00Z');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('a value typed by hand is saved when the sheet closes or the page is left', async ({ page }) => {
	await signIn(page);
	const b = await mkBlock(page, { label: 'Typed 42', ...at('2031-09-25') });
	const first = () => starts(page, b.itemId).then((s) => s[0]);
	const type = async (v: string) => {
		await field(page, 'Start').press('Home'); // typed: it waits for leave or Enter
		await field(page, 'Start').fill(v);
	};
	await page.goto('/?d=2031-09-25');
	await page.getByRole('group', { name: 'Typed 42' }).click();
	await type('08:00');
	await page.goBack();
	await expect(sheet(page)).toBeHidden();
	await expect.poll(first).toBe('2031-09-25T00:00:00Z');
	await page.getByRole('group', { name: 'Typed 42' }).click();
	await type('08:15');
	await sheet(page).locator('[data-part="end"]').getByRole('button', { name: 'Close' }).click();
	await expect.poll(first).toBe('2031-09-25T00:15:00Z');
	await page.goto(`/item/${b.itemId}`);
	await type('08:30');
	await page.getByRole('link', { name: 'Week', exact: true }).first().click();
	await expect(page).toHaveURL(/\/week/);
	await expect.poll(first).toBe('2031-09-25T00:30:00Z');
	// Back from the item page itself: nothing takes the focus away first
	await page.goto('/?d=2031-09-25');
	await page.getByRole('group', { name: 'Typed 42' }).click();
	await sheet(page).getByRole('link', { name: 'Open as page' }).click();
	await expect(page).toHaveURL(new RegExp(`/item/${b.itemId}$`));
	await expect(sheet(page)).toBeHidden();
	await type('08:45');
	await page.goBack();
	await expect(page).not.toHaveURL(/\/item\//);
	await expect.poll(first).toBe('2031-09-25T00:45:00Z');
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});
