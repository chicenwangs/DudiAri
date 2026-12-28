// PR 883: long unbroken words and big text on every screen, at 320x640 with 200 % text, 412x915 and 915x412.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { api, partner, stamp } from '../hardening-3-setup';
import { bottomBar, signIn } from './helpers';
import { bigText, offenders, settled } from './screen-fit';

const MODES = [
	{ label: '320 x2', width: 320, height: 640, big: true },
	{ label: '360 x2', width: 360, height: 740, big: true }, // the size most small phones have
	{ label: '412', width: 412, height: 915, big: false },
	{ label: '412 x2', width: 412, height: 915, big: true },
	{ label: '915x412', width: 915, height: 412, big: false },
];
/** unbroken, at the field's own limit */
const long = (head: string, n = 200) => (head + 'W'.repeat(n)).slice(0, n);

let admin: Page;
let me: Page;
let them: Page;
const d = {} as {
	day: string;
	item: string;
	repeat: string;
	page: string;
	sub: string;
	dbPage: string;
	record: string;
	db: string;
	note: string;
	list: string;
};

// before the body: the other phone project never seeds, so a test must not read the seed
// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'sets its own sizes'));

test.beforeAll(async ({ browser }, info) => {
	if (info.project.name !== 'phone') return;
	test.setTimeout(180_000);
	admin = await adminPage(browser);
	const tag = stamp();
	me = (await partner(browser, admin, long(`Me${tag}`, 60))).p;
	const other = await partner(browser, admin, long(`Them${tag}`, 60));
	them = other.p;
	await seed(tag, other.username);
});
test.afterAll(async () => {
	for (const p of [admin, me, them]) await p?.context().close();
});

async function adminPage(browser: Browser) {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	const ctx = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL }); // prettier-ignore
	const p = await ctx.newPage();
	await signIn(p);
	return p;
}

async function post<T>(p: Page, url: string, body?: unknown, method = 'POST') {
	const r = await api<T>(p, method, url, body);
	expect(r.status, `${method} ${url}: ${r.text}`).toBeLessThan(300);
	return r.json;
}

/** one person makes a calendar code, the other enters it */
async function shareCalendar(from: Page, to: Page) {
	await from.goto('/settings/sharing');
	await from.getByRole('button', { name: 'Make a code' }).click();
	const code = await from.getByLabel('Your share code').innerText();
	await to.goto('/settings/sharing');
	await to.getByLabel('Code from the other person').fill(code);
	await to.getByRole('button', { name: 'Add calendar' }).click();
	await expect(to.getByText(/You can now see/)).toBeVisible();
}

async function seed(tag: string, theirName: string) {
	const myName = await me.evaluate(async () => {
		const html = await (await fetch('/settings/account')).text();
		return html.match(/@(hard\d+)/)?.[1] ?? '';
	});
	expect(myName).not.toBe('');
	d.day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
	const type = await post<{ type: { key: string } }>(me, '/api/item-types', { name: long(`Ty${tag}`, 30), bg: '#ced3ee' }); // prettier-ignore
	const item = async (p: Page, over: Record<string, unknown>) =>
		(await post<{ item: { id: string } }>(p, '/api/items', { title: long(`It${tag}`), date: d.day, ...over })).item.id; // prettier-ignore
	d.item = await item(me, { time: '10:00', type: type.type.key, notes: long(`Note${tag}`) });
	await item(me, {});
	d.repeat = await item(me, { title: long(`Rep${tag}`), time: '11:00', rrule: 'FREQ=DAILY;INTERVAL=2' });
	await item(me, { title: long(`Slip${tag}`), date: '2020-01-01' });
	await item(me, { title: long(`Step${tag}`), parentId: d.item, date: null });
	const gone = await item(me, { title: long(`Gone${tag}`) });
	await post(me, `/api/items/${gone}`, undefined, 'DELETE');
	await item(them, { title: long(`Their${tag}`), time: '09:00', type: 'Work' });
	await shareCalendar(them, me);
	await shareCalendar(me, them);

	// Keep
	const label = (await post<{ label: { id: string } }>(me, '/api/keep/labels', { name: long(`La${tag}`, 60) })).label.id; // prettier-ignore
	const binder = (await post<{ binder: { id: string } }>(me, '/api/keep/binders', { name: long(`Bi${tag}`, 60) })).binder.id; // prettier-ignore
	const note = async (p: Page, over: Record<string, unknown>) =>
		(await post<{ note: { id: string } }>(p, '/api/keep/notes', { title: long(`Kn${tag}`), ...over })).note
			.id;
	d.note = long(`Kn${tag}`);
	await note(me, { body: long(`Body${tag}`), labels: [label], binders: [binder] });
	d.list = long(`Ck${tag}`);
	await note(me, { title: d.list, type: 'checklist', items: [{ text: long(`Line${tag}`), checked: false, parentId: null }] }); // prettier-ignore
	await note(me, { title: long(`Arch${tag}`), archived: true });
	await post(
		me,
		`/api/keep/notes/${await note(me, { title: long(`Bin${tag}`) })}`,
		{ trashed: true },
		'PATCH',
	);
	const theirNote = await note(them, { title: long(`Shn${tag}`), body: long(`Sb${tag}`) });
	await post(them, `/api/shares/note/${theirNote}`, { username: myName, permission: 'edit' });

	// Pages
	const newPage = async (p: Page, title: string, parentId: string | null = null) =>
		(await post<{ page: { id: string; revision: number } }>(p, '/api/pages', { title, parentId })).page;
	const top = await newPage(me, long(`Pg${tag}`));
	d.page = top.id;
	await post(me, `/api/pages/${top.id}`, { revision: top.revision, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: long(`Par${tag}`) }] }] } }, 'PATCH'); // prettier-ignore
	await newPage(me, 'Accommodation and meeting notes'); // ordinary words must not break in the middle
	d.sub = (await newPage(me, long(`Sub${tag}`), top.id)).id;
	await post(me, `/api/shares/page/${top.id}`, { username: theirName, permission: 'view' });
	await post(me, `/api/pages/${(await newPage(me, long(`Ar${tag}`))).id}/archive`);
	await post(me, `/api/pages/${(await newPage(me, long(`Tr${tag}`))).id}`, undefined, 'DELETE');
	const theirs = await newPage(them, long(`Shp${tag}`));
	await post(them, `/api/shares/page/${theirs.id}`, { username: myName, permission: 'view' });

	// database: every view, long names everywhere
	const db = (await post<{ database: { id: string; pageId: string } }>(me, '/api/databases', { title: long(`Db${tag}`) })).database; // prettier-ignore
	d.db = db.id;
	d.dbPage = db.pageId;
	const prop = async (name: string, type: string, config: unknown = {}) =>
		(await post<{ prop: { id: string } }>(me, `/api/databases/${db.id}/properties`, { name, type, config })).prop.id; // prettier-ignore
	const pick = await prop(long(`Se${tag}`, 100), 'select', { options: [{ id: 'o1', label: long(`Op${tag}`, 100), color: 'none' }, { id: 'o2', label: 'Open', color: 'none' }] }); // prettier-ignore
	const due = await prop('Due', 'date');
	const text = await prop('Owner', 'text');
	const title = (await post<{ database: { props: { id: string }[] } }>(me, `/api/databases/${db.id}`, undefined, 'GET')).database.props[0]!.id; // prettier-ignore
	const rec = (await post<{ row: { id: string } }>(me, `/api/databases/${db.id}/records`, { values: { [title]: long(`Rc${tag}`), [pick]: 'o1', [due]: d.day, [text]: long(`Tx${tag}`) } })).row.id; // prettier-ignore
	d.record = (await post<{ pageId: string }>(me, `/api/database-records/${rec}/page`, {})).pageId;
	for (const [name, kind, config] of [
		['Board', 'board', { groupBy: pick }],
		['Gallery', 'gallery', { cardProps: [pick, text] }],
		['Calendar', 'calendar', { dateProp: due }],
	] as const) {
		const v = (await post<{ view: { id: string } }>(me, `/api/databases/${db.id}/views`, { name, type: kind })).view; // prettier-ignore
		await post(me, `/api/database-views/${v.id}`, { config }, 'PATCH');
	}
}

/** open a screen in the three sizes and collect what does not fit */
/** `only` = measure just this overlay (a toast is meant to lie over the page) */
async function fits(path: string, open?: (p: Page) => Promise<unknown>, p: Page = me, only = '') {
	test.setTimeout(120_000);
	const bad: string[] = [];
	for (const m of MODES) {
		await p.setViewportSize(m);
		expect((await p.goto(path))?.status(), path).toBe(200); // a "Not found" page always fits
		await p.waitForLoadState('networkidle');
		if (open) await open(p);
		// a sheet fetches its item first: text that comes later would miss bigText
		await expect(p.getByText('Loading…')).toHaveCount(0);
		await p.waitForLoadState('networkidle');
		if (m.big) await bigText(p);
		await settled(p);
		const found = await offenders(p, only);
		if (found.length) {
			await p.screenshot({ path: test.info().outputPath(`${m.width}.png`) });
			bad.push(...found.map((f) => `[${m.label}] ${f}`));
		}
	}
	expect(bad, `\n${bad.join('\n')}\n`).toEqual([]);
}

const tab = (view: string) => async (p: Page) => {
	await p.getByRole('tab', { name: view }).click();
	await p.waitForLoadState('networkidle');
};

test('Today and slipped (#708 #780, was #590)', () => fits('/today'));
test('Week (#837)', () => fits('/week'));
test('Month (#779 #842)', () => fits(`/month?m=${d.day.slice(0, 7)}&d=${d.day}`));
test('row actions sheet', () =>
	fits('/today', (p) =>
		p
			.getByRole('button', { name: /^Actions for It/ })
			.first()
			.click(),
	));
test('item sheet (#708 #731)', () =>
	fits('/today', async (p) => {
		await p.locator('.tl button.t', { hasText: 'It' }).first().click();
		await expect(p.getByRole('dialog').locator('.props').first()).toBeVisible();
	}));
test('item sheet, custom repeat (#692)', () =>
	fits('/today', async (p) => {
		await p.locator('.tl button.t', { hasText: 'Rep' }).first().click();
		await p.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('__custom__');
	}));
// 4.2 item sheet: the states that only open on a tap
const itemSheet = async (p: Page) => {
	await p.locator('.tl button.t', { hasText: 'It' }).first().click();
	await expect(p.getByRole('dialog').locator('.props').first()).toBeVisible();
	return p.getByRole('dialog', { name: 'Item' });
};
test('item sheet, More open (4.2)', () =>
	fits('/today', async (p) => {
		await (await itemSheet(p)).locator('summary', { hasText: 'More' }).click();
	}));
test('item sheet, page search (4.2)', () =>
	fits('/today', async (p) => {
		await (await itemSheet(p)).getByRole('button', { name: 'Add page' }).click();
		await expect(p.getByRole('searchbox', { name: 'Find a page' })).toBeVisible();
	}));
test('item sheet, Times and a new time (4.2)', () =>
	fits('/today', async (p) => {
		const title = long(`Many${stamp()}`);
		const { item } = await post<{ item: { id: string } }>(p, '/api/items', { title, date: d.day, time: '12:00' }); // prettier-ignore
		for (const h of ['02', '05'])
			await post(p, '/api/blocks', { itemId: item.id, startAt: `${d.day}T${h}:00:00Z` });
		await p.reload({ waitUntil: 'networkidle' });
		await p.locator('.tl button.t', { hasText: title }).first().click();
		const sheet = p.getByRole('dialog', { name: 'Item' });
		await sheet.getByRole('button', { name: /^Times/ }).click();
		await sheet.getByRole('button', { name: '+ Another time' }).click();
		await expect(sheet.getByRole('group', { name: 'New time' })).toBeVisible();
	}));
test('item page (#850 #708)', () => fits(`/item/${d.item}`));
test('add sheet', () => fits('/today', (p) => bottomBar(p).locator('button.add').click()));
test('add sheet, Plan it', () =>
	fits('/today', async (p) => {
		await bottomBar(p).locator('button.add').click();
		await p.getByRole('tab', { name: 'Plan it' }).click();
	}));
/** the Add sheet with a long title and long notes, then one of its pickers */
const addWith = (rowName?: string) => async (p: Page) => {
	await p.evaluate(() => sessionStorage.clear()); // the draft of the size before would be restored
	await bottomBar(p).locator('button.add').click();
	const sheet = p.getByRole('dialog', { name: 'Add', exact: true });
	await sheet
		.getByRole('combobox', { name: 'What and when' })
		.fill(`${long('Add', 60)} fri 7pm /both /remind 1d`);
	await sheet.getByRole('button', { name: /^Repeat, details, page/ }).click();
	await sheet.getByLabel('Details').fill(long('Notes'));
	if (rowName) await sheet.getByRole('button', { name: new RegExp(`^${rowName}\\b`) }).click();
};
test('add sheet, every row filled', () => fits('/today', addWith()));
for (const name of ['Day', 'Time', 'Show on', 'Type', 'Remind', 'Repeat', 'Page'])
	test(`add sheet, ${name} picker`, () => fits('/today', addWith(name)));
test('delete toast (#699)', () =>
	fits(
		'/today',
		async (p) => {
			const title = long(`Toast${stamp()}`);
			await post(p, '/api/items', { title, date: d.day, time: '12:00' });
			await p.reload({ waitUntil: 'networkidle' });
			await p.getByRole('button', { name: `Actions for ${title}` }).click();
			await p.getByRole('button', { name: 'Delete', exact: true }).click();
			await expect(p.locator('.toast').getByRole('button', { name: 'Undo' })).toBeVisible();
		},
		me,
		'.toast',
	));
test('Keep (binders, labels)', () => fits('/notes'));
test('Keep note', () => fits('/notes', (p) => p.locator('article.note').getByText(d.note).first().click()));
test('Keep checklist', () =>
	fits('/notes', (p) => p.locator('article.note').getByText(d.list).first().click()));
test('Keep labels and binders sheet (was #285)', () =>
	fits('/notes', async (p) => {
		await p.locator('article.note').getByText(d.note).first().click();
		await p.getByRole('button', { name: 'Note menu' }).click();
		await p.getByRole('button', { name: 'Labels and binders' }).click();
	}));
test('Notes archive', () => fits('/notes?scope=archive'));
test('Keep trash', () => fits('/notes?scope=trash'));
test('Keep shared', () => fits('/notes?scope=shared'));
test('Pages', () => fits('/pages'));
test('new page sheet', () => fits('/pages', (p) => bottomBar(p).locator('button.add').click()));
test('page (#820, was #634)', () => fits(`/pages/${d.page}`));
test('page, typing tool bar (was #634)', () =>
	fits(`/pages/${d.page}`, (p) => p.locator('.pm p').first().click()));
test('sub page breadcrumb (#820)', () => fits(`/pages/${d.sub}`));
test('page menu', () =>
	fits(`/pages/${d.page}`, (p) => p.getByRole('button', { name: 'Page menu' }).click()));
test('share dialog (#821 #823)', () =>
	fits(`/pages/${d.page}`, async (p) => {
		await p.getByRole('button', { name: 'Page menu' }).click();
		await p.getByRole('menuitem', { name: 'Share…' }).click();
		await expect(p.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
	}));
test('database table (#858)', () => fits(`/pages/${d.dbPage}`));
test('database board (#700)', () => fits(`/pages/${d.dbPage}`, tab('Board')));
test('database gallery (#859)', () => fits(`/pages/${d.dbPage}`, tab('Gallery')));
test('database calendar (#856)', () => fits(`/pages/${d.dbPage}`, tab('Calendar')));
test('record page (#700, was #285)', () => fits(`/pages/${d.record}`));
test('record page, Back to is 48 px (was #285)', async () => {
	await me.setViewportSize({ width: 412, height: 915 });
	await me.goto(`/pages/${d.record}`);
	const back = me.getByRole('link', { name: /Back to/ });
	// a short database name: a long one wraps and is tall anyway
	await back.evaluate((a) => (a.textContent = '← Back to Db'));
	const box = await back.boundingBox();
	expect(box!.height).toBeGreaterThanOrEqual(48);
});
test('graph list (#781 #849)', () => fits('/pages/graph'));
test('Pages archive (#848 #720)', () => fits('/pages/archive'));
test('Pages shared (#788)', () => fits('/pages/shared'));
test('Pages trash', () => fits('/pages/trash'));
test('Trash (#771)', () => fits('/trash'));
test('More (was #116)', () => fits('/more'));
test('account sheet', () => fits('/today', (p) => p.getByRole('button', { name: 'Account menu' }).click()));
test('search', () => fits('/today', (p) => p.getByRole('button', { name: 'Search', exact: true }).click()));
for (const s of [
	'',
	'/account',
	'/preferences',
	'/notifications',
	'/sessions',
	'/types',
	'/calendar-feed',
	'/help',
])
	test(`settings${s}`, () => fits(`/settings${s}`));
test('settings/sharing (#824)', () => fits('/settings/sharing'));
test('settings/users', () => fits('/settings/users', undefined, admin));
test('settings/import', () => fits('/settings/import', undefined, admin));
