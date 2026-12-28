// 4.2 Add, phone sheet (docs/v4.2/ADD-SHEET.md): type the title, tap the rest.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { bottomBar, expectTargets48, finger, noDesktopHints, signIn } from './helpers';

let page: Page;
const run = () => `${test.info().project.name === 'phone' ? 'p' : 'l'}${Date.now().toString(36)}`;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = info.project.use;
	page =
		await (await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL, serviceWorkers: 'block' })) // prettier-ignore
			.newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

const sheet = () => page.getByRole('dialog', { name: 'Add', exact: true });
const title = () => sheet().getByRole('combobox', { name: 'What and when' });
const row = (name: string) => sheet().getByRole('button', { name: new RegExp(`^${name}\\b`) });
const submit = () => sheet().getByRole('button', { name: /^Add to / });
const picker = (name: string) => page.getByRole('dialog', { name, exact: true });
const done = async (name: string) => {
	await picker(name).getByRole('button', { name: 'Done' }).click();
	await expect(picker(name)).toBeHidden();
	await page.waitForTimeout(100); // its history entry is given back before a test presses Back itself
};
const more = () =>
	sheet()
		.getByRole('button', { name: /^Repeat, details, page/ })
		.click();

/** a clean sheet on a fixed quiet day */
async function open(day = '2030-01-15') {
	await page.goto(`/today?d=${day}`);
	await page.evaluate(() => sessionStorage.clear());
	await page.waitForLoadState('networkidle');
	await bottomBar(page).locator('button.add').click();
	await expect(title()).toBeVisible();
	await page.waitForTimeout(300); // the sheet grows out of the + (#93)
}
/** press Add and return what was sent and what came back */
async function add() {
	const res = page.waitForResponse((r) => r.url().endsWith('/api/quickadd') && r.status() === 201);
	await submit().click();
	const r = await res;
	return { sent: r.request().postDataJSON() as { add: Record<string, unknown> }, got: await r.json() };
}
const count = (name: string, day = '2030-01-15') =>
	page.evaluate(
		async ([t, d]) => {
			const r = await fetch(`/api/calendar?from=${d}&to=${d!.slice(0, 8)}${String(Number(d!.slice(8)) + 1).padStart(2, '0')}`); // prettier-ignore
			const j = (await r.json()) as { items: { title: string }[]; blocks: { label: string }[] };
			return { items: j.items.filter((i) => i.title === t).length, blocks: j.blocks.filter((b) => b.label === t).length }; // prettier-ignore
		},
		[name, day],
	);

test('typing fills the rows, the button says where, and exactly those fields are sent', async () => {
	await open();
	await expect(row('Day')).toContainText('Tue 15 Jan 2030');
	await expect(row('Time')).toContainText('Pick a time');
	await expect(row('Show on')).toContainText('Planner');
	await expect(row('Type')).toContainText('No type');
	await expect(submit()).toBeDisabled();
	const name = `rows ${run()}`;
	await title().fill(`${name} 7pm /both`);
	await expect(row('Time')).toContainText('19:00 – 20:00');
	await expect(row('Show on')).toContainText('Both');
	await expect(submit()).toHaveText('Add to 15 Jan 2030');
	const { sent, got } = await add();
	expect(sent).toEqual({
		add: { key: expect.any(String), title: name, date: '2030-01-15', start: 1140, end: 1200, on: 'both', type: null, reminders: [] }, // prettier-ignore
	});
	expect(got.item.time).toBe('19:00');
	await expect(page.locator('.toast')).toContainText(/15 Jan.*19:00/);
	await expect(title()).toHaveValue(''); // the sheet stays open for the next one
	await expect(row('Show on')).toContainText('Planner');
});

test('no time on Planner: Add opens the Time picker; a tapped slot and a length chip make the block', async () => {
	await open();
	const name = `slot ${run()}`;
	await title().fill(name);
	let posts = 0;
	const seen = (r: { url(): string; method(): string }) => {
		if (r.method() === 'POST' && r.url().endsWith('/api/quickadd')) posts++;
	};
	page.on('request', seen);
	await submit().click();
	const time = picker('Time');
	await expect(time).toBeVisible();
	expect(posts).toBe(0);
	page.off('request', seen);
	const track = time.getByRole('group', { name: 'Day timeline' });
	const hour = async (h: number) => {
		const el = track.getByText(`${String(h).padStart(2, '0')}:00`, { exact: true });
		await el.evaluate((n) => n.scrollIntoView({ block: 'start' }));
		return (await el.boundingBox())!;
	};
	const at = await hour(14);
	await page.mouse.click(at.x + 150, at.y + 2);
	await time.getByRole('button', { name: '1 h 30' }).click();
	await expect(time.getByRole('textbox', { name: 'Start' }).or(time.getByLabel('Start'))).toHaveValue(
		'14:00',
	);
	await expect(time.getByLabel('End', { exact: true })).toHaveValue('15:30');
	await done('Time');
	await expect(row('Time')).toContainText('14:00 – 15:30');
	const { sent } = await add();
	expect(sent.add).toMatchObject({ start: 840, end: 930, on: 'planner' });
	expect(await count(name)).toMatchObject({ blocks: 1 });
});

test('Time: two inputs, end before start runs over midnight, drag the block and its handle', async () => {
	await open();
	await title().fill('drag probe 10am');
	await row('Time').click();
	const time = picker('Time');
	await time.getByLabel('Start').fill('23:00');
	await time.getByLabel('End', { exact: true }).fill('01:00');
	await done('Time');
	await expect(row('Time')).toContainText('23:00 – 01:00');
	await row('Time').click();
	await time.getByLabel('Start').fill('10:00');
	await time.getByLabel('End', { exact: true }).fill('11:00');
	const drag = async (el: Locator, dy: number) => {
		await el.evaluate((n) => n.scrollIntoView({ block: 'center' }));
		const b = (await el.boundingBox())!;
		const x = b.x + b.width / 2;
		const y = b.y + Math.min(b.height / 2, 20);
		const scrolled = () => time.evaluate((d) => [...d.querySelectorAll('*')].map((n) => n.scrollTop).join());
		const before = await scrolled();
		const f = await finger(page);
		await f.send('touchStart', x, y);
		for (let i = 1; i <= 8; i++) await f.send('touchMove', x, y + (dy * i) / 8);
		await f.send('touchEnd');
		await f.done();
		expect(await scrolled()).toBe(before); // a slot drag never scrolls the sheet
	};
	// one hour is 56 px
	await drag(time.locator('.draft .move'), 56);
	await expect(time.getByLabel('Start')).toHaveValue('11:00');
	await expect(time.getByLabel('End', { exact: true })).toHaveValue('12:00');
	await drag(time.locator('.draft .handle'), 28);
	await expect(time.getByLabel('End', { exact: true })).toHaveValue('12:30');
	await page.goBack();
	await expect(time).toBeHidden();
	await page.goBack();
});

test('All day goes to the Calendar; Show on Planner then asks for a time again', async () => {
	await open();
	await title().fill(`allday ${run()}`);
	await row('Time').click();
	await picker('Time').getByRole('button', { name: 'All day' }).click();
	await expect(row('Time')).toContainText('All day');
	await expect(row('Show on')).toContainText('Calendar');
	await row('Show on').click();
	await picker('Show on').getByRole('button', { name: 'Planner' }).click();
	await done('Show on');
	await expect(row('Time')).toContainText('Pick a time');
	await row('Show on').click();
	await picker('Show on').getByRole('button', { name: 'Calendar' }).click();
	await done('Show on');
	const { sent, got } = await add();
	expect(sent.add).toMatchObject({ on: 'calendar' });
	expect(sent.add).not.toHaveProperty('start');
	expect(got.item.time).toBeNull();
	await expect(row('Show on')).toContainText('Calendar'); // chosen by hand: stays for the next add
});

test('Back closes the picker first, then the sheet', async () => {
	await open();
	await row('Day').click();
	await expect(picker('Day')).toBeVisible();
	await page.goBack();
	await expect(picker('Day')).toBeHidden();
	await expect(sheet()).toBeVisible();
	await row('Day').click();
	await picker('Day').getByLabel('Date').fill('2030-03-02');
	await done('Day');
	await expect(row('Day')).toContainText('Sat 2 Mar 2030');
	await title().fill('x sat');
	await expect(row('Day')).toContainText('Sat 2 Mar 2030'); // picked wins over typed
	await row('Day').click();
	await picker('Day').getByRole('button', { name: 'Clear choice' }).click();
	await done('Day');
	await expect(row('Day')).not.toContainText('2030'); // the typed Saturday counts from today again
	await page.goBack();
	await expect(sheet()).toBeHidden();
});

test('Type: nothing preselected, a colour grid, No type and + New type', async () => {
	await open();
	await row('Type').click();
	const types = picker('Type');
	await expect(types.getByRole('button', { name: 'No type' })).toHaveAttribute('aria-pressed', 'true');
	await types.getByRole('button', { name: 'Work' }).click();
	await done('Type');
	await expect(row('Type')).toContainText('Work');
	const name = `T${run()}`.slice(0, 20);
	await row('Type').click();
	await types.getByRole('button', { name: '+ New type' }).click();
	await types.getByLabel('Name').fill(name);
	await types.getByRole('radio').nth(2).click();
	await types.getByRole('button', { name: 'Create type' }).click();
	await expect(types.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
	await done('Type');
	await expect(row('Type')).toContainText(name);
	await page.evaluate(async (n) => {
		const j = (await (await fetch('/api/item-types')).json()) as { types: { id: string; name: string }[] };
		const t = j.types.find((x) => x.name === n);
		if (t) await fetch(`/api/item-types/${t.id}`, { method: 'DELETE' });
	}, name);
});

test('Remind: chips, a number and a unit, no doubles, removable', async () => {
	await open();
	await title().fill(`remind ${run()} 6pm /calendar`);
	await row('Remind').click();
	const r = picker('Remind me');
	await r.getByRole('button', { name: '1 h', exact: true }).click();
	await r.getByLabel('Number').fill('60');
	await r.getByLabel('Unit').selectOption('min');
	await r.getByRole('button', { name: 'Add reminder' }).click();
	await expect(r.getByRole('button', { name: /^Remove/ })).toHaveCount(1);
	await r.getByLabel('Number').fill('2');
	await r.getByLabel('Unit').selectOption('day');
	await r.getByRole('button', { name: 'Add reminder' }).click();
	await r.getByRole('button', { name: 'At start' }).click();
	await r.getByRole('button', { name: 'Remove At start' }).click();
	await r.getByLabel('Number').fill('9');
	await r.getByLabel('Unit').selectOption('week');
	await r.getByRole('button', { name: 'Add reminder' }).click();
	await expect(r.getByRole('alert')).toBeVisible(); // over 4 weeks
	await r.getByLabel('Number').fill(''); // Done stays while the time typed is not valid
	await done('Remind me');
	await expect(row('Remind')).toContainText('1 hour before, 2 days before');
	const { sent } = await add();
	expect(sent.add.reminders).toEqual([{ offset: '1h' }, { offset: '2d' }]);
});

test('Repeat, notes and page are saved', async () => {
	await open();
	const name = `extra ${run()}`;
	const pageTitle = `Addpage ${run()}`;
	await page.evaluate(
		(t) => fetch('/api/pages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: t }) }), // prettier-ignore
		pageTitle,
	);
	await title().fill(`${name} /calendar`);
	await more();
	await row('Repeat').click();
	await picker('Repeat').getByRole('button', { name: 'Daily' }).click();
	await done('Repeat');
	await expect(row('Repeat')).toContainText('Daily');
	await sheet().getByLabel('Details').fill('line one');
	await row('Page').click();
	await picker('Page').getByLabel('Find a page').fill(pageTitle);
	await picker('Page').getByRole('button', { name: pageTitle }).click();
	await done('Page');
	await expect(row('Page')).toContainText(pageTitle);
	const { sent, got } = await add();
	expect(sent.add).toMatchObject({ rrule: 'FREQ=DAILY', notes: 'line one', pageId: expect.any(String) });
	expect(got.item.rrule).toBe('FREQ=DAILY');
	await page.evaluate((i) => fetch(`/api/items/${i}`, { method: 'DELETE' }), got.item.id as string);
});

test('understood words are marked; a tap or the keyboard keeps one as text and gives it back', async () => {
	await open();
	await title().fill('Watch Friday');
	await expect(sheet().locator('mark')).toHaveText(['Friday']);
	await expect(row('Day')).not.toContainText('Tue 15 Jan 2030');
	const chip = sheet().getByRole('button', { name: 'Keep "Friday" as text' });
	await expect(chip).toHaveAttribute('aria-pressed', 'false');
	await chip.focus();
	await page.keyboard.press('Enter');
	await expect(chip).toHaveAttribute('aria-pressed', 'true');
	await expect(row('Day')).toContainText('Tue 15 Jan 2030');
	await chip.click();
	await expect(chip).toHaveAttribute('aria-pressed', 'false');
	// a tap inside the word is for correcting the text: no field changes
	const day = await row('Day').innerText();
	const word = (await sheet().locator('mark').boundingBox())!;
	await page.mouse.click(word.x + word.width / 2, word.y + word.height / 2);
	await expect(title()).toBeFocused();
	await expect(chip).toHaveAttribute('aria-pressed', 'false');
	await expect(row('Day')).toHaveText(day, { useInnerText: true });
	await chip.click();
	await title().fill('Re-watch Friday'); // the kept word moves with the text
	await expect(row('Day')).toContainText('Tue 15 Jan 2030');
	await page.goBack();
});

test('a title over 200 is said while typing and nothing is cut', async () => {
	await open();
	const long = 'a'.repeat(201);
	await title().fill(long);
	await expect(sheet().getByRole('alert')).toContainText('Title can be at most 200 characters (201 now).');
	await expect(title()).toHaveValue(long);
	await title().fill('b '.repeat(260));
	await expect(sheet().getByRole('alert')).toContainText('Text can be at most 500 characters');
	await page.goBack();
});

test('the draft keeps every field over closing and a reload, and is gone after the add', async () => {
	await open();
	const name = `draft ${run()}`;
	await title().fill(name);
	await row('Time').click();
	await picker('Time').getByLabel('Start').fill('09:00');
	await done('Time');
	await row('Type').click();
	await picker('Type').getByRole('button', { name: 'Work' }).click();
	await done('Type');
	await more();
	await sheet().getByLabel('Details').fill('kept notes');
	await sheet().getByRole('button', { name: 'Close' }).click();
	await expect(sheet()).toBeHidden();
	await page.reload();
	await page.waitForLoadState('networkidle');
	await bottomBar(page).locator('button.add').click();
	await expect(title()).toHaveValue(name);
	await expect(row('Time')).toContainText('09:00');
	await expect(row('Type')).toContainText('Work');
	await expect(sheet().getByLabel('Details')).toHaveValue('kept notes');
	await add();
	await sheet().getByRole('button', { name: 'Close' }).click();
	await bottomBar(page).locator('button.add').click();
	await expect(title()).toHaveValue('');
	await expect(row('Type')).toContainText('No type');
	await page.goBack();
});

test('what is typed while an add is on its way stays', async () => {
	await open();
	await title().fill(`going ${run()} 3pm`);
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/api/quickadd', async (route) => (await held, route.continue()));
	await submit().click();
	await title().fill('the next one');
	release();
	await expect(page.locator('.toast')).toContainText('Added');
	await page.unroute('**/api/quickadd');
	await expect(title()).toHaveValue('the next one');
	await sheet().getByRole('button', { name: 'Clear' }).click();
	await page.goBack();
});

test('a lost answer sent again makes one item: the same key on every retry', async () => {
	await open();
	const name = `lost ${run()}`;
	await title().fill(`${name} 3pm /calendar`);
	const keys: string[] = [];
	await page.route('**/api/quickadd', async (route) => {
		keys.push((route.request().postDataJSON() as { add: { key: string } }).add.key);
		if (keys.length > 1) return route.continue();
		await route.fetch(); // the server saves it, the answer never arrives
		await route.abort('connectionfailed');
	});
	await submit().click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => keys.length, { timeout: 45_000 }).toBeGreaterThan(1);
	expect(new Set(keys).size).toBe(1);
	await page.unroute('**/api/quickadd');
	expect(await count(name)).toMatchObject({ items: 1 });
	await title().fill(`${name} 4pm /calendar`);
	const { sent } = await add();
	expect(sent.add.key).not.toBe(keys[0]);
});

test('offline: queued as waiting; a refused add opens again with every field', async () => {
	await open();
	const name = `refused ${run()}`;
	await title().fill(`${name} 3pm /calendar`);
	await more();
	await sheet().getByLabel('Details').fill('do not lose me');
	await page.route('**/api/quickadd', (route) => route.abort('internetdisconnected'));
	await submit().click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await expect(page.getByText(/Waiting to sync \(1\)/)).toBeVisible();
	await expect(title()).toHaveValue('');
	await sheet().getByRole('button', { name: 'Close' }).click();
	await page.unroute('**/api/quickadd');
	await page.route(
		'**/api/quickadd',
		(route) =>
		route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'bad', message: 'That type is gone.' } }) }), // prettier-ignore
	);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(sheet()).toBeVisible({ timeout: 45_000 });
	await expect(sheet().getByRole('alert')).toContainText('That type is gone.');
	await expect(title()).toHaveValue(`${name} 3pm /calendar`);
	await expect(sheet().getByLabel('Details')).toHaveValue('do not lose me');
	await page.unroute('**/api/quickadd');
	await add();
	expect(await count(name)).toMatchObject({ items: 1 });
	await page.goBack();
});

test('the sheet and every picker: 48 px targets, no desktop words', async () => {
	await open();
	await title().fill('sizes fri 6pm');
	await more();
	await expectTargets48(page);
	await noDesktopHints(page);
	for (const [name, label] of [
		['Day', 'Day'],
		['Time', 'Time'],
		['Show on', 'Show on'],
		['Type', 'Type'],
		['Remind', 'Remind me'],
		['Repeat', 'Repeat'],
		['Page', 'Page'],
	] as const) {
		// prettier-ignore
		await row(name).click();
		await expect(picker(label)).toBeVisible();
		await page.waitForTimeout(300);
		await expectTargets48(page);
		await noDesktopHints(page);
		await page.goBack();
		await expect(picker(label)).toBeHidden();
	}
	await page.goBack();
});

test('the + on Today keeps the day and follows the quick-add setting; a tapped Month day is Calendar', async () => {
	const setting = (qaTarget: string) =>
		page.evaluate(
			(v) => fetch('/api/me/prefs', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ qaTarget: v }) }).then((r) => r.status), // prettier-ignore
			qaTarget,
		);
	await page.goto('/today');
	expect(await setting('calendar')).toBeLessThan(300);
	try {
		await open();
		await expect(row('Show on')).toContainText('Calendar');
		await expect(row('Day')).toContainText('Tue 15 Jan 2030');
		await page.goBack();
		await page.goto('/today?d=2031-05-05'); // an empty day has its own button
		await page.getByRole('button', { name: '+ Add something' }).click();
		await expect(row('Show on')).toContainText('Calendar');
		await expect(row('Day')).toContainText('Mon 5 May 2031');
		await page.goBack();
	} finally {
		expect(await setting('timeline')).toBeLessThan(300);
	}
	await page.goto('/month?m=2030-01&d=2030-01-15');
	await page.waitForLoadState('networkidle');
	await bottomBar(page).locator('button.add').click();
	await expect(row('Show on')).toContainText('Calendar');
	await expect(row('Day')).toContainText('Tue 15 Jan 2030');
	await page.goBack();
});

test('Time: an end on another day shows Ends on, up to 7 days', async () => {
	await open();
	const name = `days ${run()}`;
	await title().fill(name);
	await row('Time').click();
	const time = picker('Time');
	const ends = time.getByLabel('Ends on');
	await time.getByLabel('Start').fill('10:00');
	await time.getByLabel('End', { exact: true }).fill('11:00');
	await expect(ends).toBeHidden();
	await time.getByLabel('End', { exact: true }).fill('09:00'); // end before start = next day
	await expect(ends).toHaveValue('2030-01-16');
	await expect(ends).toHaveAttribute('min', '2030-01-15');
	await ends.fill('2030-01-18');
	await time.getByLabel('End', { exact: true }).fill('12:00'); // keeps that day
	await expect(ends).toHaveValue('2030-01-18');
	await time.getByLabel('Start').fill('14:00'); // keeps the length
	await expect(time.getByLabel('End', { exact: true })).toHaveValue('16:00');
	await expect(ends).toHaveValue('2030-01-18');
	await ends.fill('2030-01-25');
	await expect(time.getByRole('alert')).toContainText('at most 7 days');
	await ends.fill('2030-01-18');
	await expect(time.getByRole('alert')).toHaveCount(0);
	await done('Time');
	await expect(row('Time')).toContainText('14:00 – 16:00 (ends Fri 18 Jan)');
	const { sent } = await add();
	expect(sent.add).toMatchObject({ start: 840, end: 3 * 1440 + 960 });
});

test('Remind: a number typed but not added is added by Done and by Back, never the untouched one', async () => {
	await open();
	await title().fill(`pending ${run()} 6pm /calendar`);
	const r = picker('Remind me');
	await row('Remind').click();
	await expect(page.locator('.iw [role=listbox]')).toHaveCount(0); // leaving the title closed its "/" menu
	await done('Remind me');
	await expect(row('Remind')).toContainText('None');

	await row('Remind').click();
	await r.getByLabel('Number').fill('30');
	await r.getByLabel('Unit').selectOption('min');
	await done('Remind me');
	await expect(row('Remind')).toContainText('30 min before');

	await row('Remind').click();
	await r.getByLabel('Unit').selectOption('day'); // the unit alone counts as touched
	await page.goBack();
	await expect(r).toBeHidden();
	await expect(row('Remind')).toContainText('30 min before, 1 day before');

	await row('Remind').click();
	await r.getByLabel('Number').fill('9');
	await r.getByLabel('Unit').selectOption('week');
	await r.getByRole('button', { name: 'Done' }).click();
	await expect(r.getByRole('alert')).toBeVisible();
	await page.goBack();
	await expect(r.getByRole('alert')).toBeVisible();
	await expect(r).toBeVisible();
	await page.waitForTimeout(200); // the picker takes its history entry again
	await r.getByLabel('Number').fill('2');
	await page.goBack();
	await expect(r).toBeHidden();
	await expect(sheet()).toBeVisible();
	await expect(row('Remind')).toContainText('2 weeks before');
	await page.goBack();
	await expect(sheet()).toBeHidden();
});
