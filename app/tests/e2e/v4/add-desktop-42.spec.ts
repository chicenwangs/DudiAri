// 4.2 Add on the computer (docs/v4.2/ADD-SHEET.md, step 3): one form in the N palette, the drag popup on
// Home and Week, and the month day.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
let page: Page;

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
		for (const pw of [PW, 'reset pass phrase 1']) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

test.beforeAll(async ({ browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());
test.beforeEach(async () => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await page.goto('/today');
	await page.evaluate(() => {
		sessionStorage.clear();
		localStorage.removeItem('lt_action_queue');
	});
});

let n = 0;
const uniq = (s: string) => `${s} ${Date.now().toString(36)}${n++}`;
const palette = () => page.getByRole('dialog', { name: 'Quick add' });
const popup = () => page.getByRole('dialog', { name: 'New entry' });
const title = (box: Locator) => box.getByRole('combobox', { name: 'What and when' });
const chip = (box: Locator, name: string) =>
	box.locator('.chips').getByRole('button', { name: new RegExp(`^${name}\\b`) });
const panel = (box: Locator, name: string) => box.getByRole('group', { name, exact: true });
const submit = (box: Locator) => box.getByRole('button', { name: /^Add to / });

async function openPalette(path = '/today') {
	await page.goto(path, { waitUntil: 'networkidle' });
	await page.keyboard.press('n');
	await expect(title(palette())).toBeFocused();
}
/** the body sent and the answer of one add */
async function added(act: () => Promise<unknown>) {
	const res = page.waitForResponse((r) => r.url().endsWith('/api/quickadd') && r.status() === 201);
	await act();
	const r = await res;
	return { sent: r.request().postDataJSON() as { add: Record<string, unknown> }, got: await r.json() };
}
const found = (name: string, day: string) =>
	page.evaluate(
		async ([t, d]) => {
			const next = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
			const r = await fetch(`/api/calendar?from=${d}&to=${next}`);
			const j = (await r.json()) as { items: { title: string }[]; blocks: { label: string }[] };
			return { items: j.items.filter((i) => i.title === t).length, blocks: j.blocks.filter((b) => b.label === t).length }; // prettier-ignore
		},
		[name, day] as const,
	);

/** drag on the Home planner (07:00 is its top), in minutes */
async function dragHome(day: string, from: number, to: number) {
	await page.goto(`/?d=${day}`, { waitUntil: 'networkidle' });
	const grid = page.locator('.planner .grid');
	const scroller = page.locator('.planner .scroll');
	await scroller.evaluate((el, top) => (el.scrollTop = top), Math.max(0, ((from - 420) * 48) / 60 - 60));
	await grid.scrollIntoViewIfNeeded();
	const g = (await grid.boundingBox())!;
	const y = (min: number) => g.y + ((min - 420) * 48) / 60;
	await page.mouse.move(g.x + 150, y(from) + 2);
	await page.mouse.down();
	await page.mouse.move(g.x + 150, y(to) - 2, { steps: 6 });
	await page.mouse.up();
	await expect(title(popup())).toBeFocused();
}
/** drag on the Week grid; `day` = a date in the shown week */
async function dragWeek(day: string, from: string, to: string) {
	await page.goto(`/week?w=${day}`, { waitUntil: 'networkidle' });
	const lane = async (t: string) => {
		const el = page.locator(`.fc-timegrid-slot-lane[data-time="${t}"]`);
		await el.scrollIntoViewIfNeeded();
		return (await el.boundingBox())!;
	};
	const b = await lane(to);
	const a = await lane(from);
	const col = (await page.locator(`.fc-timegrid-col[data-date="${day}"]`).boundingBox())!;
	const x = col.x + col.width / 2;
	await page.mouse.move(x, a.y + 3);
	await page.mouse.down();
	await page.mouse.move(x, b.y + b.height - 3, { steps: 6 });
	await page.mouse.up();
	await expect(title(popup())).toBeFocused();
}
async function dblDay(day: string) {
	await page.goto(`/?m=${day.slice(0, 7)}&d=${day}`, { waitUntil: 'networkidle' });
	await page.locator(`.fc-daygrid-day[data-date="${day}"] .fc-daygrid-day-top`).dblclick();
	await expect(title(popup())).toBeFocused();
}
/** wholly inside the window */
async function onScreen(box: Locator) {
	const view = page.viewportSize()!;
	await expect
		.poll(async () => {
			const b = (await box.boundingBox())!;
			return b.x >= 0 && b.y >= 0 && b.x + b.width <= view.width && b.y + b.height <= view.height;
		})
		.toBe(true);
}

test('palette: typing fills the chips, the button says where, exactly those fields are sent, Undo takes it back', async () => {
	await openPalette();
	const box = palette();
	await expect(chip(box, 'Time')).toContainText('Pick a time');
	await expect(chip(box, 'Show on')).toContainText('Planner');
	await expect(box.locator('.chips button')).toHaveText([/^Day/, /^Time/, /^Show on/, /^Type/, /^Remind/, /^Repeat/, /^Details/, /^Page/]); // prettier-ignore
	await expect(chip(box, 'Repeat')).toHaveClass(/empty/);
	await expect(box.getByText('Green = filled from what you typed')).toHaveCount(0);
	await expect(submit(box)).toBeDisabled();
	const name = uniq('dinner');
	await title(box).fill(`${name} 2031-03-07 6pm /both`);
	await expect(chip(box, 'Time')).toContainText('18:00 – 19:00');
	for (const f of ['Day', 'Time', 'Show on']) await expect(chip(box, f)).toHaveClass(/typed/);
	await expect(chip(box, 'Type')).not.toHaveClass(/typed/);
	await expect(box.getByText('Green = filled from what you typed')).toHaveCount(1);
	await expect(submit(box)).toHaveText('Add to 7 Mar 2031');
	const { sent } = await added(() => submit(box).click());
	expect(sent).toEqual({
		add: { key: expect.any(String), title: name, date: '2031-03-07', start: 1080, end: 1140, on: 'both', type: null, reminders: [] }, // prettier-ignore
	});
	await expect(title(box)).toHaveValue('');
	await expect(box).toBeVisible(); // the palette stays for the next one
	await expect(page.locator('.toast')).toContainText(`Added "${name}"`);
	await expect.poll(() => found(name, '2031-03-07')).toEqual({ items: 1, blocks: 1 });
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => found(name, '2031-03-07')).toEqual({ items: 0, blocks: 0 });
});

test('palette: a hand-picked Show on stays, Up brings the last text back, Clear empties', async () => {
	await openPalette();
	const box = palette();
	await chip(box, 'Show on').click();
	await panel(box, 'Show on').getByRole('button', { name: 'Calendar' }).click();
	await expect(panel(box, 'Show on')).toHaveCount(0); // picking closes
	await expect(chip(box, 'Show on')).toContainText('Calendar');
	const name = uniq('stays');
	await title(box).fill(name);
	await added(() => title(box).press('Enter'));
	await expect(chip(box, 'Show on')).toContainText('Calendar');
	await expect(title(box)).toHaveValue('');
	await title(box).press('ArrowUp');
	await expect(title(box)).toHaveValue(name);
	await box.getByRole('button', { name: 'Clear', exact: true }).click();
	await expect(title(box)).toHaveValue('');
	await expect(chip(box, 'Show on')).toContainText('Planner');
	await box.getByRole('button', { name: 'Cancel' }).click();
	await expect(box).toHaveCount(0);
});

test('keyboard only: Tab order, Space opens, arrows move, Escape and picking return to the chip, Ctrl+Enter adds', async () => {
	await page.goto('/today', { waitUntil: 'networkidle' });
	await page.locator('button.opener').focus();
	await page.keyboard.press('n');
	const box = palette();
	await expect(title(box)).toBeFocused();
	const name = uniq('keys');
	await page.keyboard.type(name);
	for (const f of ['Day', 'Time', 'Show on', 'Type', 'Remind', 'Repeat', 'Details', 'Page']) {
		await page.keyboard.press('Tab');
		await expect(chip(box, f)).toBeFocused();
	}
	for (const b of ['Clear', 'Cancel', 'Add to today']) {
		await page.keyboard.press('Tab');
		await expect(box.getByRole('button', { name: b, exact: true })).toBeFocused();
	}
	await chip(box, 'Show on').focus();
	await page.keyboard.press('Space');
	const on = panel(box, 'Show on');
	await expect(on.getByRole('button', { name: /^Planner/ })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(on.getByRole('button', { name: /^Both/ })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(on).toHaveCount(0);
	await expect(chip(box, 'Show on')).toBeFocused();
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('Enter');
	await expect(chip(box, 'Show on')).toBeFocused();
	await expect(chip(box, 'Show on')).toContainText('Calendar');
	await chip(box, 'Details').focus();
	await page.keyboard.press('Enter');
	await expect(box.getByRole('textbox', { name: 'Details' })).toBeFocused();
	await page.keyboard.type('from the keyboard');
	const { sent } = await added(() => page.keyboard.press('Control+Enter'));
	expect(sent.add).toMatchObject({ title: name, on: 'calendar', notes: 'from the keyboard' });
	await page.keyboard.press('Escape');
	await expect(box).toHaveCount(0);
	await expect(page.locator('button.opener')).toBeFocused();
	await page.keyboard.press('n');
	await expect(box).toBeVisible();
});

test('a missing time opens the Time field; the day beside the palette takes drags; Back closes the picker first', async () => {
	await openPalette();
	const box = palette();
	const name = uniq('slot');
	await title(box).fill(`${name} 2031-03-10`);
	await expect(page.locator('.tlp')).toHaveCount(0);
	await title(box).press('Enter');
	const time = panel(box, 'Time');
	await expect(time).toBeVisible();
	const side = page.locator('.tlp');
	await expect(side).toContainText('10 Mar 2031');
	const track = side.getByRole('group', { name: 'Day timeline' });
	await expect(time.getByRole('group', { name: 'Day timeline' })).toHaveCount(0); // one timeline, beside
	await time.getByLabel('Start').fill('10:00');
	await expect(side.locator('.draft')).toContainText('10:00 – 11:00');
	const drag = async (el: Locator, dy: number) => {
		await el.scrollIntoViewIfNeeded();
		const b = (await el.boundingBox())!;
		await page.mouse.move(b.x + b.width / 2, b.y + 6);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2, b.y + 6 + dy, { steps: 6 });
		await page.mouse.up();
	};
	await drag(side.locator('.draft .move'), 56); // one hour
	await expect(time.getByLabel('Start')).toHaveValue('11:00');
	await drag(side.locator('.draft .handle'), 28);
	await expect(time.getByLabel('End', { exact: true })).toHaveValue('12:30');
	await expect(track).toBeVisible();
	await page.waitForTimeout(100);
	await page.goBack();
	await expect(time).toHaveCount(0);
	await expect(box).toBeVisible();
	await page.waitForTimeout(100);
	await page.goBack();
	await expect(box).toHaveCount(0);
});

test('palette drafts keep every field over closing and a reload; an old lt_qa_draft is read once', async () => {
	await openPalette();
	const box = palette();
	await title(box).fill('keep me 3pm');
	await chip(box, 'Day').click();
	await panel(box, 'Day').getByLabel('Date').fill('2031-03-11');
	await page.keyboard.press('Escape');
	await chip(box, 'Details').click();
	await box.getByRole('textbox', { name: 'Details' }).fill('a note');
	await page.keyboard.press('Escape');
	await box.getByRole('button', { name: 'Cancel' }).click();
	await page.reload({ waitUntil: 'networkidle' });
	await page.keyboard.press('n');
	await expect(title(box)).toHaveValue('keep me 3pm');
	await expect(chip(box, 'Day')).toContainText('11 Mar 2031');
	await expect(chip(box, 'Details')).toContainText('a note');
	await box.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(box).toHaveCount(0); // N does nothing while the palette is still fading out
	await page.evaluate(() => sessionStorage.setItem(`lt_qa_draft:${localStorage.getItem('lt_last_user')}`, 'from 4.1')); // prettier-ignore
	await page.keyboard.press('n');
	await expect(title(box)).toHaveValue('from 4.1');
	expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('lt_qa_draft')))).toEqual([]); // prettier-ignore
});

test('Home drag: the popup has the dragged range, the block follows the fields, Add closes it', async () => {
	await dragHome('2031-03-12', 540, 600);
	const box = popup();
	await expect(box).toContainText('09:00 – 10:00');
	await expect(chip(box, 'Time')).toContainText('09:00 – 10:00');
	await expect(chip(box, 'Show on')).toContainText('Planner');
	await expect(page.locator('.tlp')).toHaveCount(0); // the page's own timeline is there
	const name = uniq('drag');
	await title(box).fill(`${name} 2pm to 3:30pm`);
	await expect(page.locator('.planner .draft > .tm')).toContainText('14:00 – 15:30');
	const { sent } = await added(() => title(box).press('Enter'));
	expect(sent.add).toMatchObject({ key: expect.any(String), title: name, date: '2031-03-12', start: 840, end: 930, on: 'planner' }); // prettier-ignore
	await expect(box).toHaveCount(0);
	await expect(page.locator(`.blk[aria-label^="${name},"]`)).toBeVisible();
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator(`.blk[aria-label^="${name},"]`)).toHaveCount(0);
});

test('Week drag: chips keep the popup open, a click outside with an empty box closes it, typed text is never lost', async () => {
	await dragWeek('2031-03-13', '08:00:00', '08:30:00');
	const box = popup();
	await expect(box).toContainText('08:00 – 09:00');
	await chip(box, 'Show on').click();
	await panel(box, 'Show on').getByRole('button', { name: /^Both/ }).click();
	await chip(box, 'Type').click();
	await page.waitForTimeout(400);
	await expect(box).toBeVisible();
	await page.mouse.click(5, 880);
	await expect(box).toHaveCount(0);

	await dragWeek('2031-03-13', '09:00:00', '09:30:00');
	await title(popup()).fill('half written');
	await popup().getByRole('button', { name: 'Cancel', exact: true }).last().click();
	await expect(popup()).toHaveCount(0);
	await openPalette();
	await expect(title(palette())).toHaveValue('half written');
	await expect(chip(palette(), 'Time')).toContainText('Pick a time'); // the range stayed with the drag
	await page.keyboard.press('Escape');

	await dragWeek('2031-03-13', '10:00:00', '10:30:00');
	await expect(title(popup())).toHaveValue('half written');
	await expect(chip(popup(), 'Time')).toContainText('10:00 – 11:00');
	const name = uniq('week');
	await title(popup()).fill(name);
	const { sent } = await added(() => submit(popup()).click());
	expect(sent.add).toMatchObject({ date: '2031-03-13', start: 600, end: 660, on: 'planner' });
	await expect(popup()).toHaveCount(0);
});

test('month day: Calendar by default, a type from the grid, Add closes it', async () => {
	await dblDay('2031-03-14');
	const box = popup();
	await expect(box).toContainText('all day');
	await expect(chip(box, 'Show on')).toContainText('Calendar');
	await expect(chip(box, 'Time')).toContainText('All day');
	await chip(box, 'Type').click();
	await panel(box, 'Type').getByRole('button', { name: 'Work' }).click();
	await expect(chip(box, 'Type')).toContainText('Work');
	await expect(chip(box, 'Type')).toBeFocused();
	const name = uniq('month');
	await title(box).fill(name);
	const { sent, got } = await added(() => title(box).press('Enter'));
	expect(sent.add).toMatchObject({ title: name, date: '2031-03-14', on: 'calendar', type: 'Work' });
	expect(sent.add).not.toHaveProperty('start');
	expect(got.item.time).toBeNull();
	await expect(box).toHaveCount(0);
	await expect(page.locator('.lt-chip', { hasText: name })).toBeVisible();
});

test('offline popup add is queued with its draft; refused, it opens in the palette once with every field', async () => {
	await dragHome('2031-03-17', 540, 600);
	const name = uniq('offline');
	await title(popup()).fill(name);
	await chip(popup(), 'Details').click();
	await popup().getByRole('textbox', { name: 'Details' }).fill('do not lose me');
	await page.route('**/api/quickadd', (route) => route.abort('internetdisconnected'));
	await submit(popup()).click();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	await expect(popup()).toHaveCount(0);
	const queued = await page.evaluate(() => localStorage.getItem('lt_action_queue'));
	expect(queued).toContain('"add":{"key"');
	expect(queued).toContain('"draft"');
	await page.unroute('**/api/quickadd');
	await page.route(
		'**/api/quickadd',
		(route) =>
		route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'bad', message: 'That type is gone.' } }) }), // prettier-ignore
	);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	const box = palette();
	await expect(box).toBeVisible({ timeout: 45_000 });
	await expect(box.getByRole('alert')).toContainText('That type is gone.');
	await expect(title(box)).toHaveValue(name);
	await expect(chip(box, 'Day')).toContainText('17 Mar 2031');
	await expect(chip(box, 'Time')).toContainText('09:00 – 10:00');
	await expect(chip(box, 'Details')).toContainText('do not lose me');
	await expect(page.getByRole('dialog', { name: 'Add', exact: true })).toHaveCount(0); // not the phone sheet too
	await page.unroute('**/api/quickadd');
	await added(() => submit(box).click());
	await expect.poll(() => found(name, '2031-03-17')).toEqual({ items: 0, blocks: 1 });
	await page.keyboard.press('Escape');
	await page.evaluate(() => window.dispatchEvent(new Event('lt:queue')));
	await page.waitForTimeout(300);
	await expect(box).toHaveCount(0);
});

test('an ended session: a month add is queued and sent after sign-in', async () => {
	await dblDay('2031-03-18');
	const name = uniq('expired');
	await title(popup()).fill(name);
	await page.context().clearCookies();
	await title(popup()).press('Enter');
	await expect(page).toHaveURL(/\/login/);
	await expect.poll(() => page.evaluate(() => localStorage.getItem('lt_action_queue') ?? '')).toContain(name);
	await signIn(page);
	await expect.poll(async () => (await found(name, '2031-03-18')).items, { timeout: 45_000 }).toBe(1);
});

test('the last hour, the last column and a small window: the popup stays on screen (#663)', async () => {
	await page.setViewportSize({ width: 1024, height: 700 });
	await dragWeek('2031-03-16', '23:00:00', '23:30:00'); // Sunday = last column
	const box = popup();
	await onScreen(box);
	const closed = (await box.boundingBox())!;
	for (const f of ['Time', 'Type', 'Remind', 'Day']) {
		await chip(box, f).click();
		await onScreen(box);
	}
	await page.keyboard.press('Escape');
	await expect.poll(async () => (await box.boundingBox())!).toEqual(closed);
	await page.keyboard.press('Escape');
	await dragHome('2031-03-19', 1380, 1440);
	await onScreen(popup());
	await chip(popup(), 'Time').click();
	await onScreen(popup());
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await dblDay('2031-03-30'); // last row, last column
	await onScreen(popup());
});

test('Escape from the box itself: picker first, then the form', async () => {
	await openPalette();
	for (const open of [palette(), popup()]) {
		if ((await open.count()) === 0) await dblDay('2031-03-20');
		await chip(open, 'Type').click();
		await expect(panel(open, 'Type')).toBeVisible();
		// the box's blank space: no control has the focus
		await open.click({ position: { x: 3, y: 3 } });
		await page.keyboard.press('Escape');
		await expect(panel(open, 'Type')).toHaveCount(0);
		await expect(open).toBeVisible();
		await open.click({ position: { x: 3, y: 3 } });
		await page.keyboard.press('Escape');
		await expect(open).toHaveCount(0);
	}
});

test('an add answered late does not close the box opened after it', async () => {
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/api/quickadd', async (route) => (await held, route.continue()));
	await dblDay('2031-03-24');
	await title(popup()).fill(uniq('late'));
	const answered = page.waitForResponse('**/api/quickadd');
	await title(popup()).press('Enter');
	await page.locator('.fc-daygrid-day[data-date="2031-03-07"] .fc-daygrid-day-top').dblclick();
	await expect(popup()).toContainText('7 Mar');
	release();
	await answered;
	await expect(page.getByText(/Added/).first()).toBeVisible();
	await expect(popup()).toContainText('7 Mar');
	await page.unroute('**/api/quickadd');
});

/** the next add is answered only after `release()` */
async function hold() {
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/api/quickadd', async (route) => (await held, route.continue()));
	const answered = page.waitForResponse('**/api/quickadd');
	return async () => {
		release();
		await answered;
		await expect(page.getByText(/^Added/).first()).toBeVisible();
		await page.unroute('**/api/quickadd');
	};
}

test('what is typed or picked while an add is on its way stays, in the palette and the popup', async () => {
	await openPalette();
	await title(palette()).fill(`${uniq('first')} 7pm`);
	let release = await hold();
	await title(palette()).press('Enter');
	await title(palette()).fill('the next one');
	await release();
	await expect(title(palette())).toHaveValue('the next one');
	await page.reload({ waitUntil: 'networkidle' });
	await page.keyboard.press('n');
	await expect(title(palette())).toHaveValue('the next one');
	await palette().getByRole('button', { name: 'Clear' }).click();
	await page.keyboard.press('Escape');

	await dblDay('2031-03-24');
	await title(popup()).fill(uniq('second'));
	release = await hold();
	await title(popup()).press('Enter');
	await title(popup()).fill('and another');
	await release();
	await expect(title(popup())).toHaveValue('and another');
});

test('a pick made while an add is on its way stays alone: the sent picks go', async () => {
	await openPalette();
	await title(palette()).fill(`${uniq('picked')} 7pm`);
	await chip(palette(), 'Details').click();
	await palette().getByRole('textbox', { name: 'Details' }).fill('sent note');
	const release = await hold();
	await title(palette()).press('Control+Enter');
	await chip(palette(), 'Show on').click();
	await panel(palette(), 'Show on').getByRole('button', { name: 'Calendar' }).click();
	await release();
	await expect(title(palette())).toHaveValue('');
	await expect(chip(palette(), 'Show on')).toContainText('Calendar');
	await expect(chip(palette(), 'Details')).not.toContainText('sent note');
	await expect(palette().getByRole('textbox', { name: 'Details' })).toHaveCount(0);
});

test('a queued add keeps the fields it was sent with, not what was picked since', async () => {
	await dblDay('2031-03-24');
	await title(popup()).fill(uniq('queued'));
	await chip(popup(), 'Details').click();
	await popup().getByRole('textbox', { name: 'Details' }).fill('sent note');
	let fail = () => {};
	const held = new Promise<void>((r) => (fail = r));
	await page.route('**/api/quickadd', async (route) => (await held, route.abort('internetdisconnected')));
	await submit(popup()).click();
	await popup().getByRole('textbox', { name: 'Details' }).fill('newer note');
	fail();
	await expect(page.locator('.toast')).toContainText('Waiting to sync');
	const queued = await page.evaluate(() => localStorage.getItem('lt_action_queue') ?? '');
	expect(queued).toContain('sent note');
	expect(queued).not.toContain('newer note');
	await expect(popup().getByRole('textbox', { name: 'Details' })).toHaveValue('newer note');
});

test('a late answer leaves the draft of the form opened since alone', async () => {
	await dblDay('2031-03-24');
	await title(popup()).fill(uniq('slow'));
	const release = await hold();
	await title(popup()).press('Enter');
	await title(popup()).press('Escape');
	await expect(popup()).toBeHidden();
	await page.keyboard.press('n');
	await title(palette()).fill('a new draft');
	await release();
	await expect(title(palette())).toHaveValue('a new draft');
	await page.reload({ waitUntil: 'networkidle' });
	await page.keyboard.press('n');
	await expect(title(palette())).toHaveValue('a new draft');
});

test('24 px targets and 200 % text at 1024 x 700', async () => {
	await page.setViewportSize({ width: 1024, height: 700 });
	await openPalette();
	const box = palette();
	await title(box).fill('sizes fri 6pm');
	const small = () =>
		box.evaluate((d) =>
			[...d.querySelectorAll<HTMLElement>('button, input, select, textarea')]
				.filter((el) => el.offsetParent && !el.closest('.track'))
				.filter((el) => el.getBoundingClientRect().height < 24 || el.getBoundingClientRect().width < 24)
				.map((el) => el.outerHTML.slice(0, 80)),
		);
	expect(await small()).toEqual([]);
	// the day is beside the palette, not below the fold
	const [pal, side] = [(await box.boundingBox())!, (await page.locator('.tlp').boundingBox())!];
	expect(side.x).toBeGreaterThanOrEqual(pal.x + pal.width);
	expect(side.x + side.width).toBeLessThanOrEqual(1024);
	for (const f of ['Day', 'Time', 'Show on', 'Type', 'Remind', 'Repeat', 'Details', 'Page']) {
		await chip(box, f).click();
		expect([f, await small()]).toEqual([f, []]);
	}
	await page.evaluate(() => {
		const all = [...document.querySelectorAll<HTMLElement>('body *')];
		const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
		all.forEach((el, i) => (el.style.fontSize = `${sizes[i]! * 2}px`));
	});
	expect(await box.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1);
});
