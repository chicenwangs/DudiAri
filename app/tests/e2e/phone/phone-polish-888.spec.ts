// PR 888 b: moving a block with pickers, empty days, types in Settings, hidden types, sheet words, Add tabs,
// Turn into, the done count, and a reminder that must not cover an Undo.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, signIn } from './helpers';

let page: Page;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({
			viewport,
			isMobile,
			hasTouch,
			userAgent,
			deviceScaleFactor,
			serviceWorkers: 'block',
		})
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());
test.afterEach(async () => {
	await api('PATCH', '/api/me/prefs', { hiddenTypes: [] });
});

const api = <T = Record<string, never>>(method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return r.json().catch(() => null);
		},
		[method, path, body ?? null] as const,
	) as Promise<T>;

// both phone projects share one database: every title and day is per project
const uniq = (s: string) => `${s} ${test.info().project.name}`;
const year = () => (test.info().project.name === 'phone' ? '2033' : '2034');
const sheet = (name: string | RegExp) => page.getByRole('dialog', { name });
const toast = () => page.locator('.toast');
const go = async (url: string) => {
	await page.goto(url);
	await page.waitForLoadState('networkidle');
};
type Blk = { id: string; itemId: string; label: string; startAt: string; endAt: string };
/** 10:00–11:00 in Kuala Lumpur */
const mkBlock = (label: string, day: string) =>
	api<{ block: Blk }>('POST', '/api/blocks', {
		label,
		startAt: `${day}T02:00:00Z`,
		endAt: `${day}T03:00:00Z`,
	}).then((r) => r.block);
const blocksOn = (day: string, to: string) =>
	api<{ blocks: Blk[] }>('GET', `/api/calendar?from=${day}&to=${to}`).then((r) => r.blocks);
const startOf = async (label: string) =>
	(await blocksOn(`${year()}-03-01`, `${year()}-03-20`)).find((b) => b.label === label)?.startAt;

async function moveSheet(title: string) {
	await page.getByRole('button', { name: `Actions for ${title}` }).click();
	await page.getByRole('button', { name: 'Move…' }).click();
	const s = sheet(`Move ${title}`);
	await expect(s.getByRole('button', { name: 'Today', exact: true })).toBeVisible();
	await expect(s.getByRole('button', { name: 'Tomorrow', exact: true })).toBeVisible();
	await expect(s.getByLabel('Pick a date')).toHaveAttribute('type', 'date');
	await expect(s.getByLabel('Time')).toHaveAttribute('type', 'time');
	return s;
}

test('Move… on a block: day and time with pickers, from Today, Week and Month, with Undo', async () => {
	const title = uniq('Move me');
	const y = year();
	await mkBlock(title, `${y}-03-07`);
	await go(`/today?d=${y}-03-07`);
	let s = await moveSheet(title);
	await expectTargets48(page);
	await s.getByLabel('Pick a date').fill(`${y}-03-09`);
	await s.getByLabel('Time').fill('14:00');
	await s.getByRole('button', { name: 'Move', exact: true }).click();
	await expect.poll(() => startOf(title)).toBe(`${y}-03-09T06:00:00Z`);
	await toast().getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => startOf(title)).toBe(`${y}-03-07T02:00:00Z`);

	await go(`/week?w=${y}-03-07`);
	s = await moveSheet(title);
	await s.getByLabel('Pick a date').fill(`${y}-03-08`);
	await s.getByRole('button', { name: 'Move', exact: true }).click();
	await expect.poll(() => startOf(title)).toBe(`${y}-03-08T02:00:00Z`);

	await go(`/month?m=${y}-03&d=${y}-03-08`);
	s = await moveSheet(title);
	await s.getByLabel('Time').fill('16:30');
	await s.getByRole('button', { name: 'Move', exact: true }).click();
	await expect.poll(() => startOf(title)).toBe(`${y}-03-08T08:30:00Z`);
});

test('Month: a tapped block opens at that time of its item', async () => {
	const title = uniq('Two times');
	const y = year();
	const first = await mkBlock(title, `${y}-04-04`);
	await api('POST', '/api/blocks', {
		itemId: first.itemId,
		startAt: `${y}-04-11T02:00:00Z`,
		endAt: `${y}-04-11T03:00:00Z`,
	});
	await go(`/month?m=${y}-04&d=${y}-04-11`);
	await page.locator('.agenda button.row', { hasText: title }).click();
	await expect(sheet('Item').locator('button.sum', { hasText: 'Day and time' })).toContainText('11 Apr');
});

test('an empty day has a + that opens Add on that day; today is marked in the week list', async () => {
	const y = year();
	await go(`/week?w=${y}-05-04`);
	const sec = page.locator(`section[data-date="${y}-05-04"]`);
	await sec.getByRole('button', { name: /^Add on .*4 May/ }).click();
	await expect(sheet('Add').getByRole('button', { name: /^Day/ })).toContainText('4 May');
	await page.goBack();
	await expect(sheet('Add')).toBeHidden();
	await expectTargets48(page);

	await go('/week');
	await expect(page.locator('section.today[aria-current="date"]')).toContainText('Today');

	await go(`/month?m=${y}-05&d=${y}-05-05`);
	await page
		.locator('.agenda')
		.getByRole('button', { name: /^Add on .*5 May/ })
		.click();
	await expect(sheet('Add').getByRole('button', { name: /^Day/ })).toContainText('5 May');
	await expect(sheet('Add').getByRole('button', { name: /^Show on/ })).toContainText('Calendar');
});

type TypeRow = { id: string; key: string; name: string };
const types = () => api<{ types: TypeRow[] }>('GET', '/api/item-types').then((r) => r.types);
const nameBoxes = () => page.getByRole('textbox', { name: /^Name of / });
const rowNames = () => nameBoxes().evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

test('Settings: a new type from "+ New type", colour names, reorder, delete of an unused one', async () => {
	const name = test.info().project.name === 'phone' ? 'Zz upright' : 'Zz sideways';
	await go('/settings/types');
	await expect(
		page.getByText('the + at the end of the type bar on Home or Week.', { exact: false }),
	).toHaveCount(0);
	await page.getByRole('button', { name: '+ New type' }).click();
	const form = sheet('New type');
	await expect(form.getByRole('radio', { name: 'Lilac' })).toBeVisible();
	await form.getByLabel('Name').fill(name);
	await expectTargets48(page);
	await form.getByRole('button', { name: 'Add type' }).click();
	await expect(form).toBeHidden();
	await expect(page.getByRole('textbox', { name: `Name of ${name}` })).toBeVisible();

	// swatch + colour name, not the raw hex
	await expect(
		page.getByRole('combobox', { name: `Colour of ${name}` }).locator('option:checked'),
	).toHaveText('Lilac');
	for (const t of await page.locator('select.color option').allTextContents()) expect(t).not.toMatch(/#/);

	// reorder by tap
	const up = page.getByRole('button', { name: `Move ${name} up` });
	await expect(up).toBeVisible();
	const at = (await rowNames()).indexOf(name);
	await up.click();
	await expect.poll(async () => (await rowNames()).indexOf(name)).toBe(at - 1);
	await page.getByRole('button', { name: `Move ${name} down` }).click();
	await expect.poll(async () => (await rowNames()).indexOf(name)).toBe(at);
	await expectTargets48(page);

	const row = page
		.locator('tbody tr')
		.filter({ has: page.getByRole('textbox', { name: `Name of ${name}` }) });
	await row.getByRole('button', { name: 'Delete', exact: true }).click();
	const ask = sheet(`Delete type ${name}?`);
	await expect(ask).toBeVisible();
	await expect(ask.getByText('Move them to')).toHaveCount(0);
	await expect(ask).toContainText('5 seconds');
	await ask.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(toast()).toContainText(`Deleted type "${name}"`);
});

test('Settings: one user of a type is "1 item or block"; ten types switch "+ New type" off', async () => {
	const name = test.info().project.name === 'phone' ? 'Yy upright' : 'Yy sideways';
	const made = await api<{ type: TypeRow }>('POST', '/api/item-types', { name, bg: '#E5D4F5' });
	await api('POST', '/api/items', { title: uniq('One user'), type: made.type.key });
	await go('/settings/types');
	const row = page
		.locator('tbody tr')
		.filter({ has: page.getByRole('textbox', { name: `Name of ${name}` }) });
	await row.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(sheet(`Delete "${name}"?`)).toContainText('1 item or block uses it');
	await page.goBack();

	const extra: string[] = [made.type.id];
	while ((await types()).length < 10)
		extra.push(
			(await api<{ type: TypeRow }>('POST', '/api/item-types', { name: `F${extra.length}`, bg: '#E5D4F5', slug: `fill${extra.length}` })).type.id, // prettier-ignore
		);
	await go('/settings/types');
	await expect(page.getByRole('button', { name: '+ New type' })).toBeDisabled();
	for (const id of extra) await api('DELETE', `/api/item-types/${id}`, { moveTo: null });
});

test('a hidden type is said, also later, with "Show all"; Week and Month have the filter', async () => {
	const work = (await types()).find((t) => t.name === 'Work') as TypeRow;
	for (const url of ['/today', '/week', '/month']) {
		await api('PATCH', '/api/me/prefs', { hiddenTypes: [work.key] });
		await go(url);
		const note = page.getByRole('status').filter({ hasText: 'Work hidden' });
		await expect(note).toBeVisible();
		await expectTargets48(page);
		await note.getByRole('button', { name: 'Show all' }).click();
		await expect(note).toBeHidden();
		await go(url);
		await expect(page.getByText('Work hidden')).toHaveCount(0);
	}
	for (const url of ['/week', '/month']) {
		await go(url);
		await page.getByRole('button', { name: 'Types', exact: true }).click();
		const box = sheet('Item types').getByRole('checkbox', { name: 'Work' });
		await expect(box).toBeChecked();
		await expectTargets48(page);
		await box.click();
		await page.goBack();
		await expect(page.getByText('Work hidden')).toBeVisible();
		await go(url); // saved
		await expect(page.getByText('Work hidden')).toBeVisible();
		await page.getByRole('button', { name: 'Show all' }).click();
		await expect(page.getByText('Work hidden')).toHaveCount(0);
	}
});

test('item sheet: the toast says what changed, Postpone shows the date, "Keep secret" stays on one line', async () => {
	const title = uniq('Words');
	const today = await page.evaluate(() =>
		new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }),
	);
	const item = await api<{ item: { id: string } }>('POST', '/api/items', { title, date: today });
	await go(`/item/${item.item.id}`);
	await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('FREQ=DAILY');
	await expect(toast()).toContainText('Repeats daily');
	await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('');
	const all = sheet(/Edit repeating item/);
	if (await all.isVisible().catch(() => false)) await all.getByRole('button', { name: 'Save' }).click();
	await expect(toast()).toContainText('Does not repeat');

	await page.locator('summary', { hasText: 'More' }).click();
	const one = await page.getByText('Keep secret', { exact: true }).evaluate((n) => {
		const r = document.createRange();
		r.selectNodeContents(n);
		return r.getClientRects().length;
	});
	expect(one).toBe(1);
	await page.getByRole('button', { name: /Postpone/ }).click();
	const list = page.getByRole('group', { name: 'Postpone' });
	await expect(list.getByRole('button', { name: /^Tomorrow · \w{3} \d{1,2} \w{3}$/ })).toBeVisible();
	await expect(list.getByRole('button', { name: /^Next week · \w{3} \d{1,2} \w{3}$/ })).toBeVisible();
	await expect(list.getByText('+1 week')).toHaveCount(0);
});

test('Add sheet: no clipped placeholder, the chosen tab stands out from the sheet', async () => {
	await go('/today');
	await page
		.getByRole('navigation', { name: 'Phone navigation' })
		.getByRole('button', { name: /Add/ })
		.click();
	const add = sheet('Add');
	const clipped = await add
		.locator('.ghost')
		.first()
		.evaluate((n) => n.scrollWidth > n.clientWidth);
	expect(clipped).toBe(false);
	const bg = (l: ReturnType<Page['locator']>) => l.evaluate((n) => getComputedStyle(n).backgroundColor);
	for (const scheme of ['light', 'dark'] as const) {
		await page.evaluate((s) => (document.documentElement.dataset.theme = s), scheme);
		await expect.poll(async () => (await bg(add.getByRole('tab', { selected: true }))) !== (await bg(add))).toBe(true); // prettier-ignore
	}
});

test('page editor: the block sheet has "Turn into…" with the desktop kinds, Undo and Back', async () => {
	const r = await api<{ page: { id: string } }>('POST', '/api/pages', {
		parentId: null,
		title: uniq('Turn'),
	});
	await go(`/pages/${r.page.id}`);
	await page.locator('.pm').tap();
	await page.keyboard.type('Big words');
	const openTurn = async () => {
		await page.getByRole('button', { name: 'Block actions' }).click();
		await page.getByRole('button', { name: 'Turn into…' }).click();
		await expect(sheet('Actions for Turn into')).toBeVisible();
	};
	await openTurn();
	for (const label of [
		'Text',
		'H1',
		'H2',
		'H3',
		'Bullet list',
		'Numbered list',
		'To-do list',
		'Quote',
		'Callout',
		'Toggle',
	])
		await expect(sheet('Actions for Turn into').getByRole('button', { name: label })).toBeVisible();
	await page.goBack();
	await expect(sheet('Actions for Turn into')).toBeHidden();
	expect(new URL(page.url()).pathname).toBe(`/pages/${r.page.id}`);

	await openTurn();
	await sheet('Actions for Turn into').getByRole('button', { name: 'H1' }).click();
	await expect(page.locator('.pm h1')).toHaveText('Big words');
	await toast().getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('.pm h1')).toHaveCount(0);
	await expect(page.locator('.pm p').first()).toHaveText('Big words');
});

test('Today counts what is done, and ticks once when the last one is', async () => {
	const y = year();
	await mkBlock(uniq('Count one'), `${y}-06-06`);
	await mkBlock(uniq('Count two'), `${y}-06-06`);
	await go(`/today?d=${y}-06-06`);
	await expect(page.getByText('0 of 2 done')).toBeVisible();
	for (const [n, name] of ['Count one', 'Count two'].entries()) {
		await page
			.getByRole('group', { name: uniq(name) })
			.getByRole('button', { name: `Actions for ${uniq(name)}` })
			.click();
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await expect(page.getByText(`${n + 1} of 2 done`)).toBeVisible();
	}
	await expect(page.locator('.alldone.pop')).toBeVisible();
});

test('a reminder already on its way waits for the Undo toast to go', async () => {
	const y = year();
	const title = uniq(`Undo stays ${test.info().retry}`); // a retry must not find the first try's entry
	await mkBlock(title, `${y}-07-07`);
	let release: (() => void) | undefined;
	let armed = false;
	await page.route('**/api/reminders/inbox', async (route) => {
		if (!armed) return route.fulfill({ json: { reminders: [] } });
		armed = false;
		await new Promise<void>((r) => (release = r));
		await route.fulfill({ json: { reminders: [{ id: 'r1', title: 'Late rem', route: '/', late: false }] } });
	});
	await go(`/today?d=${y}-07-07`);
	armed = true;
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await expect.poll(() => !!release).toBe(true);
	await page.getByRole('button', { name: `Actions for ${title}` }).click();
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(toast()).toContainText(`Done: "${title}"`);
	release?.();
	await page.waitForTimeout(1000);
	await expect(toast()).toContainText(`Done: "${title}"`);
	await expect(toast().getByRole('button', { name: 'Undo' })).toBeVisible();
	await expect(toast()).toContainText('Late rem', { timeout: 10_000 });
	await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('phone Week and Month: a "Today" link while another week or month is shown, also at 320 px', async () => {
	const size = page.viewportSize()!;
	try {
		for (const [url, bar, now] of [
			[`/week?w=${year()}-03-07`, '.phone .pbar', '/week'],
			[`/month?m=${year()}-03`, '.pm .bar', '/month'],
		] as const) {
			await page.setViewportSize(size);
			await go(url);
			const link = page.locator(bar).getByRole('link', { name: 'Today', exact: true });
			await expect(link).toBeVisible();
			await expectTargets48(page);
			await page.setViewportSize({ width: 320, height: 640 });
			const over = await page.locator(bar).evaluate((n) => {
				const right = n.getBoundingClientRect().right;
				return [...n.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().right > right + 1).length;
			});
			expect(over, url).toBe(0);
			expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(48);
			await link.click();
			await expect(page).toHaveURL(new RegExp(`${now}$`));
			await expect(page.locator(bar).getByRole('link', { name: 'Today', exact: true })).toHaveCount(0);
		}
	} finally {
		await page.setViewportSize(size);
	}
});

test('Today: an item on the calendar and in the planner at one time counts once', async () => {
	const day = `${year()}-08-08`;
	const item = await api<{ item: { id: string } }>('POST', '/api/items', {
		title: uniq('Both ways'),
		date: day,
		time: '10:00',
	});
	await api('POST', '/api/blocks', {
		itemId: item.item.id,
		startAt: `${day}T02:00:00Z`,
		endAt: `${day}T03:00:00Z`,
	});
	await go(`/today?d=${day}`);
	await expect(page.getByRole('group', { name: uniq('Both ways') })).toHaveCount(2); // the rows stay
	await expect(page.getByText('0 of 1 done')).toBeVisible();
});

test('Move…: when only the time is taken away the message says so', async () => {
	const title = uniq('No time');
	const day = `${year()}-09-09`;
	await api('POST', '/api/items', { title, date: day, time: '10:00' });
	await go(`/today?d=${day}`);
	const s = await moveSheet(title);
	await s.getByLabel('Time').fill('');
	await s.getByRole('button', { name: 'Move', exact: true }).click();
	await expect(toast()).toContainText(`Time removed from "${title}"`);
});
