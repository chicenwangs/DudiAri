// Blind tests for card 25 (database gallery view) on desktop, from its Done-when lines only: C1 (+ offers
// Gallery, view_type gallery, ⚙ Card size S/M/L + two Card shows defaulting to the first two non-title
// properties, both survive a reload), C2 (180/240/320 px cards, a 16:9 cover, no visible scrollbar), C3 (the
// cover falls back to --ground + the page icon, else the neutral glyph; rows carry the icon so no page is
// fetched per card), C4 (two-line title, two asText chips, click and Enter open the record), C5 (filter and
// sort decide the cards), C6 (the 500-row ask and Showing N of M), C7 (No records yet. + New record; a
// filtered-out set keeps the line and the pill), C9 (loading, unavailable, offline, read-only share), C10
// (tokens in both themes), C11 (each view setting is one undo entry, with no toast). No builder test was opened.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts may reset jeremy's password earlier in the run
const PREFIX = 'Blind25 ';

let page: Page;
let partner: Page;
let partnerUser = '';
const made = new Set<string>();

interface Reply {
	status: number;
	json: unknown;
}
async function api(p: Page, method: string, path: string, body?: unknown): Promise<Reply> {
	return p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
		},
		[method, path, body ?? null] as const,
	);
}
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
		for (const pw of [PW, RESET_PW]) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

interface Prop {
	id: string;
	name: string;
	type: string;
}
interface Row {
	id: string;
	pageId: string | null;
	icon: string | null;
	coverId: string | null;
	values: Record<string, unknown>;
}
interface DbDTO {
	id: string;
	props: Prop[];
	views: { id: string; name: string; type: string; config: Record<string, unknown> }[];
	viewId: string;
	rows: Row[];
	total: number;
}
async function getDb(dbId: string): Promise<DbDTO> {
	const r = await api(page, 'GET', `/api/databases/${dbId}?limit=500`);
	expect(r.status, JSON.stringify(r.json)).toBe(200);
	return (r.json as { database: DbDTO }).database;
}
async function getJson<T>(p: Page, method: string, path: string, body?: unknown): Promise<T> {
	const r = await api(p, method, path, body);
	expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
	return r.json as T;
}
const titleOf = (d: DbDTO) => d.props.find((p) => p.type === 'title')?.id as string;
const nonTitle = (d: DbDTO) => d.props.filter((p) => p.type !== 'title');
const cards = () => page.locator('.gcard');
const card = (title: string) => page.getByRole('button', { name: `Open ${title}` });
const tab = (name: string, p: Page = page) => p.getByRole('tab', { name: new RegExp(name) });
const settings = (p: Page = page) => p.getByRole('group', { name: 'View settings' });
const SETTINGS = { name: 'View settings' };

/** a page with one database block, its title property and any extra properties */
async function makeDbPage(
	label: string,
	specs: { name: string; type: string; config?: unknown }[] = [],
	p: Page = page,
): Promise<{ pageId: string; dbId: string }> {
	const created = await getJson<{ page: { id: string } }>(p, 'POST', '/api/pages', {
		parentId: null,
		title: PREFIX + label,
	});
	made.add(created.page.id);
	const db = await getJson<{ database: { id: string } }>(p, 'POST', '/api/databases', {
		pageId: created.page.id,
		title: PREFIX + 'db ' + label,
	});
	await getJson(p, 'PATCH', `/api/pages/${created.page.id}`, {
		doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: db.database.id } }] },
		revision: 1,
	});
	for (const s of specs)
		await getJson(p, 'POST', `/api/databases/${db.database.id}/properties`, {
			name: s.name,
			type: s.type,
			config: s.config ?? {},
		});
	return { pageId: created.page.id, dbId: db.database.id };
}
async function addGallery(dbId: string, name = 'Blind25 Gallery'): Promise<{ id: string }> {
	return (
		await getJson<{ view: { id: string } }>(page, 'POST', `/api/databases/${dbId}/views`, {
			name,
			type: 'gallery',
		})
	).view;
}
async function addRecord(dbId: string, values: Record<string, unknown>): Promise<Row> {
	return (await getJson<{ row: Row }>(page, 'POST', `/api/databases/${dbId}/records`, { values })).row;
}
async function openDb(pageId: string, p: Page = page) {
	await p.goto(`/pages/${pageId}`);
	await expect(p.locator('section.dbv')).toBeVisible();
}
async function openGallery(p: Page = page) {
	await tab('Gallery', p).click();
	await expect(p.locator('.gal, .hint').first()).toBeVisible();
}

/** 501 records straight into the e2e DB: 501 API posts would only slow the suite (C6) */
function seedRecords(dbId: string, titleProp: string, n: number) {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const sqlite = new Database(join(dir, 'app.db'));
	sqlite.pragma('busy_timeout = 5000');
	const now = new Date().toISOString();
	const rec = sqlite.prepare(
		'INSERT INTO database_records (id, database_id, page_id, position, created_at, updated_at, revision) VALUES (?, ?, NULL, ?, ?, ?, 1)',
	);
	const val = sqlite.prepare(
		'INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?)',
	);
	sqlite.transaction(() => {
		for (let i = 0; i < n; i++) {
			const id = `dr_blind25_${dbId}_${String(i).padStart(4, '0')}`; // a retry seeds a new database
			rec.run(id, dbId, i + 1, now, now);
			val.run(id, titleProp, JSON.stringify(`${PREFIX}C6 row ${String(i).padStart(3, '0')}`), now);
		}
	})();
	sqlite.close();
}
/** undo journal straight from the e2e DB: each view setting writes one row (C11) */
function journalCount(): number {
	const dir = process.env.E2E_DIR;
	if (!dir) throw new Error('E2E_DIR missing');
	const db = new Database(join(dir, 'app.db'), { readonly: true });
	try {
		return (db.prepare('SELECT count(*) AS n FROM undo_actions').get() as { n: number }).n;
	} finally {
		db.close();
	}
}
/** a colour token resolved in the current theme (C10) */
async function token(name: string): Promise<string> {
	return page.evaluate((n) => {
		const el = document.createElement('span');
		el.style.color = `var(${n})`;
		document.body.append(el);
		const c = getComputedStyle(el).color;
		el.remove();
		return c;
	}, name);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);

	// a second account for the read-only share. Invite only: the open route is capped per IP.
	partnerUser = `b25${Date.now().toString(36).slice(-8)}`;
	partner = await (await browser.newContext()).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		const codeEl = page.locator('[role="status"] code').first();
		await expect(codeEl).toBeVisible();
		const code = (await codeEl.innerText()).trim();
		expect(code).toMatch(/^INV-/);
		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind25 partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		const skip = partner.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
	} finally {
		await inviteOnly().catch(() => {}); // leave the shared e2e DB invite-only
	}
});

test.afterAll(async () => {
	await page.context().close();
	await partner.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: + offers Gallery, the view stores view_type gallery, ⚙ shows Card size S/M/L + two Card shows (first two non-title) and both survive a reload', async () => {
	const f = await makeDbPage('C1', [
		{ name: 'Status', type: 'select', config: { options: [{ id: 'opt_doing', label: 'Doing', color: 'event' }] } }, // prettier-ignore
		{ name: 'Note', type: 'text' },
		{ name: 'Extra', type: 'number' },
	]);
	const d0 = await getDb(f.dbId);
	const [status, note, extra] = nonTitle(d0);
	await addRecord(f.dbId, { [titleOf(d0)]: PREFIX + 'C1 card' });
	await openDb(f.pageId);

	// card 23's + picker, widened by card 25
	await page.getByRole('button', { name: '+ Add view' }).click();
	const panel = page.getByRole('group', { name: 'New view' });
	await expect(panel).toBeVisible();
	expect(await panel.locator('.types button').allInnerTexts()).toEqual([
		'Table',
		'Board',
		'Calendar',
		'Gallery',
	]);
	await panel.locator('.types button').filter({ hasText: 'Gallery' }).click();
	await panel.getByLabel('View name').fill('Blind25 Gallery');
	await panel.getByRole('button', { name: 'Add view' }).click();
	await expect(cards()).toHaveCount(1);

	// the created view is stored as view_type = 'gallery' and is the open one (the cards above prove the latter)
	const d1 = await getDb(f.dbId);
	const gallery = d1.views.find((v) => v.name === 'Blind25 Gallery');
	expect(gallery?.type).toBe('gallery');

	// ⚙: exactly Card size S/M/L and the two Card shows pickers; defaults = the first two non-title properties
	await page.getByRole('button', SETTINGS).click();
	const s = settings();
	await expect(s).toBeVisible();
	expect(await s.locator('select').count()).toBe(3);
	await expect(s.getByLabel('Card size').locator('option')).toHaveText(['S', 'M', 'L']);
	await expect(s.getByLabel('Card size')).toHaveValue('m');
	await expect(s.getByLabel('Card shows 1')).toHaveValue(status!.id);
	await expect(s.getByLabel('Card shows 2')).toHaveValue(note!.id);
	await expect(s.getByLabel('Group by')).toHaveCount(0);
	await expect(s.getByLabel('Date property')).toHaveCount(0);

	// choose L and swap the first chip to Extra: both go through PATCH and into config_json
	await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
		s.getByLabel('Card size').selectOption('l'),
	]);
	await expect.poll(async () => Math.round((await cards().first().boundingBox())!.width)).toBe(320);
	await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
		s.getByLabel('Card shows 1').selectOption(extra!.id),
	]);
	const saved = (await getDb(f.dbId)).views.find((v) => v.id === gallery!.id)!;
	expect(saved.config.cardSize).toBe('l');
	expect(saved.config.cardProps).toEqual([extra!.id, note!.id]);

	// a reload keeps the chosen size and shows
	await page.reload();
	await openGallery();
	await page.getByRole('button', SETTINGS).click();
	await expect(settings().getByLabel('Card size')).toHaveValue('l');
	await expect(settings().getByLabel('Card shows 1')).toHaveValue(extra!.id);
	await expect(settings().getByLabel('Card shows 2')).toHaveValue(note!.id);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: cards are 180 / 240 / 320 px wide with a 16:9 cover and the grid hides its scrollbar', async () => {
	const f = await makeDbPage('C2', [{ name: 'Note', type: 'text' }]);
	const d = await getDb(f.dbId);
	for (const t of ['C2 one', 'C2 two', 'C2 three']) await addRecord(f.dbId, { [titleOf(d)]: PREFIX + t });
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();

	const widths = { s: 180, m: 240, l: 320 } as const;
	await page.getByRole('button', SETTINGS).click();
	for (const [size, px] of Object.entries(widths)) {
		await Promise.all([
			page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
			settings().getByLabel('Card size').selectOption(size),
		]);
		await expect.poll(async () => Math.round((await cards().first().boundingBox())!.width)).toBe(px);
		const cover = (await cards().first().locator('.cover').boundingBox())!;
		expect(Math.abs(cover.width / cover.height - 16 / 9)).toBeLessThan(0.02);
	}

	// no visible scrollbar: the grid may scroll sideways but hides the bar (CLAUDE.md phone rules)
	const css = await page.locator('.gal').evaluate((n) => ({
		bar: getComputedStyle(n).scrollbarWidth,
		overflowX: getComputedStyle(n).overflowX,
	}));
	expect(css.overflowX).toBe('auto');
	expect(css.bar).toBe('none');
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: a card cover is --ground with the record page icon, else the neutral glyph, and rows carry the icon', async () => {
	const f = await makeDbPage('C3', [{ name: 'Note', type: 'text' }]);
	const d = await getDb(f.dbId);
	const title = titleOf(d);
	const icon = await addRecord(f.dbId, { [title]: PREFIX + 'C3 icon' });
	const iconPage = await getJson<{ pageId: string }>(page, 'POST', `/api/database-records/${icon.id}/page`); // prettier-ignore
	await getJson(page, 'PATCH', `/api/pages/${iconPage.pageId}`, { icon: '📘', revision: 1 });
	const plain = await addRecord(f.dbId, { [title]: PREFIX + 'C3 plain page' });
	await getJson(page, 'POST', `/api/database-records/${plain.id}/page`); // a page without an icon
	const bare = await addRecord(f.dbId, { [title]: PREFIX + 'C3 no page yet' });
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();

	// page icon wins; a page with no cover draws the glyph, and a page-less record draws it too
	await expect(card(PREFIX + 'C3 icon').locator('.ico')).toHaveText('📘');
	await expect(card(PREFIX + 'C3 plain page').locator('.glyph')).toHaveText('▤');
	await expect(card(PREFIX + 'C3 no page yet').locator('.glyph')).toHaveText('▤');
	for (const c of await cards().all()) await expect(c.locator('img')).toHaveCount(0);

	// every cover sits on --ground (no per-card page fetch, no hardcoded colour)
	const ground = await token('--ground');
	for (const c of await cards().all())
		expect(await c.locator('.cover').evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(ground); // prettier-ignore

	// DatabaseDTO.rows carries the record page's icon; null with no page
	const rows = (await getDb(f.dbId)).rows;
	expect(rows.find((r) => r.id === icon.id)?.icon).toBe('📘');
	expect(rows.find((r) => r.id === plain.id)?.icon).toBeNull();
	expect(rows.find((r) => r.id === bare.id)?.icon).toBeNull();
	expect(rows.find((r) => r.id === bare.id)?.coverId).toBeNull();
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: a card shows a two-line clipped title + two asText chips, and click or Enter opens the record page', async () => {
	const f = await makeDbPage('C4', [
		{ name: 'Status', type: 'select', config: { options: [{ id: 'opt_doing', label: 'Doing', color: 'event' }] } }, // prettier-ignore
		{ name: 'Note', type: 'text' },
	]);
	const d = await getDb(f.dbId);
	const title = titleOf(d);
	const [status, note] = nonTitle(d);
	const long = PREFIX + 'C4 ' + 'a very long card title '.repeat(9);
	const first = await addRecord(f.dbId, {
		[title]: long.trim(),
		[status!.id]: 'opt_doing',
		[note!.id]: 'Hello',
	});
	const second = await addRecord(f.dbId, { [title]: PREFIX + 'C4 second' });
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();

	// the whole card is one control named after the title
	const c = card(long.trim());
	await expect(c).toHaveCount(1);
	// chips are asText: a select shows its option label, text as written
	await expect(c.locator('.chip')).toHaveText(['Doing', 'Hello']);
	// the title clamps at two lines with an ellipsis, not a growing card
	const clipped = await c.locator('.ttl').evaluate((n) => {
		const s = getComputedStyle(n);
		return {
			clamp: s.getPropertyValue('-webkit-line-clamp'),
			overflow: s.overflow,
			height: n.clientHeight,
			scroll: n.scrollHeight,
			line: parseFloat(s.lineHeight),
		};
	});
	expect(clipped.clamp).toBe('2');
	expect(clipped.overflow).toBe('hidden');
	expect(clipped.height).toBeLessThanOrEqual(Math.ceil(clipped.line * 2) + 1);
	expect(clipped.scroll).toBeGreaterThan(clipped.height);

	// clicking the body opens the record's page (the same page every time)
	const recordPage = (await getJson<{ pageId: string }>(page, 'POST', `/api/database-records/${first.id}/page`)).pageId; // prettier-ignore
	await c.click();
	await expect(page).toHaveURL(new RegExp(`/pages/${recordPage}$`));

	// Enter on a focused card opens its record too
	await openDb(f.pageId);
	await openGallery();
	const secondPage = (await getJson<{ pageId: string }>(page, 'POST', `/api/database-records/${second.id}/page`)).pageId; // prettier-ignore
	await card(PREFIX + 'C4 second').focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/pages/${secondPage}$`));
});

// ---- C5 ----------------------------------------------------------------------------------------------------
test('C5 desktop: the view filter leaves a filtered-out record without a card, and the sort orders the remaining cards', async () => {
	const f = await makeDbPage('C5', [{ name: 'Note', type: 'text' }]);
	const d = await getDb(f.dbId);
	const title = titleOf(d);
	for (const t of ['C5 Alpha keep', 'C5 Zulu keep', 'C5 Bravo drop'])
		await addRecord(f.dbId, { [title]: PREFIX + t });
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();
	await expect(cards()).toHaveCount(3);

	// + Filter: Name contains keep
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption({ label: 'Name' });
	await page.getByLabel('Filter rule').selectOption('contains');
	await page.getByLabel('Filter value').fill('keep');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cards()).toHaveCount(2);
	await expect(page.locator('.gcard .ttl')).toHaveText([PREFIX + 'C5 Alpha keep', PREFIX + 'C5 Zulu keep']); // prettier-ignore
	await expect(page.getByText(PREFIX + 'C5 Bravo drop')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Remove filter: Name contains keep/ })).toBeVisible();

	// + Sort: Name descending flips the same two cards
	await page.getByRole('button', { name: '+ Sort' }).click();
	await page.getByLabel('Sort column').selectOption({ label: 'Name' });
	await page.getByLabel('Sort direction').selectOption('desc');
	await page.getByRole('button', { name: 'Sort', exact: true }).click();
	await expect(page.locator('.gcard .ttl')).toHaveText([PREFIX + 'C5 Zulu keep', PREFIX + 'C5 Alpha keep']);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: the gallery asks for 500 rows and its footer says Showing N of M', async () => {
	const f = await makeDbPage('C6', [{ name: 'Note', type: 'text' }]);
	const title = titleOf(await getDb(f.dbId));
	await addGallery(f.dbId);
	seedRecords(f.dbId, title, 501);
	await openDb(f.pageId);
	await expect(page.locator('section.dbv')).toBeVisible();

	// the gallery read is the 500-row request, not the table's 100
	const ask = page.waitForRequest(
		(r) =>
			r.method() === 'GET' && r.url().includes(`/api/databases/${f.dbId}?`) && r.url().includes('limit=500'),
	);
	await tab('Gallery').click();
	expect((await ask).url()).toContain('limit=500');
	await expect(cards()).toHaveCount(500);
	// no card is silently missing: the footer names the filtered total
	await expect(page.getByText('Showing 500 of 501', { exact: true })).toBeVisible();
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: no records shows No records yet. + New record; an all-filtered-out set keeps the line and the filter pill', async () => {
	const f = await makeDbPage('C7', [{ name: 'Note', type: 'text' }]);
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();
	await expect(
		page.getByText('No cards yet. Use New (top right) to add one.', { exact: true }),
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record' })).toBeVisible();

	// one record, then a filter that excludes it
	await page.getByRole('button', { name: 'New record' }).click();
	await expect(cards()).toHaveCount(1);
	await page.getByRole('button', { name: '+ Filter' }).click();
	await page.getByLabel('Filter column').selectOption({ label: 'Name' });
	await page.getByLabel('Filter rule').selectOption('is');
	await page.getByLabel('Filter value').fill('nothing matches this');
	await page.getByRole('button', { name: 'Add filter' }).click();
	await expect(cards()).toHaveCount(0);
	await expect(
		page.getByText('No cards yet. Use New (top right) to add one.', { exact: true }),
	).toBeVisible();
	await expect(page.getByRole('button', { name: /^Remove filter: .*nothing matches this/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record' })).toBeVisible();
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: loading / unavailable / offline / read-only each show the designed state', async () => {
	const f = await makeDbPage('C9', [{ name: 'Note', type: 'text' }]);
	const d = await getDb(f.dbId);
	const title = titleOf(d);
	const withPage = await addRecord(f.dbId, { [title]: PREFIX + 'C9 has a page' });
	const recordPage = (await getJson<{ pageId: string }>(page, 'POST', `/api/database-records/${withPage.id}/page`)).pageId; // prettier-ignore
	await addRecord(f.dbId, { [title]: PREFIX + 'C9 no page' });
	await addGallery(f.dbId);

	// loading: hold the database GET until the state has been seen
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const match = `**/api/databases/${f.dbId}*`;
	await page.route(match, async (route) => {
		await gate;
		await route.continue();
	});
	await page.goto(`/pages/${f.pageId}`);
	await expect(page.getByText('Loading database…', { exact: true })).toBeAttached();
	release();
	await expect(page.locator('section.dbv')).toBeVisible();
	await page.unroute(match);

	// error: a block whose database is gone
	const ghost = await getJson<{ page: { id: string } }>(page, 'POST', '/api/pages', {
		parentId: null,
		title: PREFIX + 'C9 ghost',
	});
	made.add(ghost.page.id);
	await getJson(page, 'PATCH', `/api/pages/${ghost.page.id}`, {
		doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: 'pdb_0000000000000000' } }] },
		revision: 1,
	});
	await page.goto(`/pages/${ghost.page.id}`);
	await expect(page.getByText('This database is unavailable.', { exact: true })).toBeVisible();

	// any other server failure goes through showError (the error toast), not the unavailable copy
	const broken = `**/api/databases/${f.dbId}*`;
	await page.route(broken, (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ error: { code: 'boom', message: 'Blind25 could not load this' } }),
		}),
	);
	await page.goto(`/pages/${f.pageId}`);
	await expect(page.locator('.toast')).toContainText('Blind25 could not load this');
	await page.unroute(broken);

	// offline: the loaded gallery still renders, New record is disabled with the helper
	await openDb(f.pageId);
	await openGallery();
	await expect(cards()).toHaveCount(2);
	await page.context().setOffline(true);
	await expect(page.getByText("You're offline", { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New record' })).toBeDisabled();
	await expect(cards()).toHaveCount(2);
	await page.context().setOffline(false);
	await expect(page.getByText("You're offline", { exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'New record' })).toBeEnabled();

	// read-only share: no New record, the settings write controls are disabled, cards open only
	expect(
		(await api(page, 'POST', `/api/shares/page/${f.pageId}`, { username: partnerUser, permission: 'view' })).status, // prettier-ignore
	).toBe(200);
	await partner.goto(`/pages/${f.pageId}`);
	await expect(partner.locator('section.dbv')).toBeVisible();
	await openGallery(partner);
	await expect(partner.locator('.gcard')).toHaveCount(2);
	await expect(partner.getByRole('button', { name: 'New record' })).toHaveCount(0);
	await partner.getByRole('button', SETTINGS).click();
	await expect(settings(partner).getByLabel('Card size')).toBeDisabled();
	await expect(settings(partner).getByLabel('Card shows 1')).toBeDisabled();
	// a page-less record cannot be opened (making its page needs write access); the paged one opens
	await expect(partner.getByRole('button', { name: `Open ${PREFIX}C9 no page` })).toBeDisabled();
	await partner.getByRole('button', { name: `Open ${PREFIX}C9 has a page` }).click();
	await expect(partner).toHaveURL(new RegExp(`/pages/${recordPage}$`));
});

// ---- C10 ---------------------------------------------------------------------------------------------------
test('C10 desktop: every gallery colour is a token pair in light and dark', async () => {
	const f = await makeDbPage('C10', [
		{ name: 'Status', type: 'select', config: { options: [{ id: 'opt_doing', label: 'Doing', color: 'event' }] } }, // prettier-ignore
		{ name: 'Note', type: 'text' },
	]);
	const d = await getDb(f.dbId);
	const [status, note] = nonTitle(d);
	await addRecord(f.dbId, {
		[titleOf(d)]: PREFIX + 'C10 card',
		[status!.id]: 'opt_doing',
		[note!.id]: 'Hello',
	});
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();

	const seen: Record<string, string> = {};
	for (const theme of ['light', 'dark'] as const) {
		await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
		const t = {
			card: await token('--card'),
			ground: await token('--ground'),
			ink: await token('--ink'),
			rule: await token('--rule'),
			pill: await token('--pill'),
			pillInk: await token('--pill-ink'),
		};
		const c = cards().first();
		expect(await c.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(t.card);
		expect(await c.evaluate((n) => getComputedStyle(n).color)).toBe(t.ink);
		expect(await c.evaluate((n) => getComputedStyle(n).boxShadow)).toContain(t.rule);
		const cover = c.locator('.cover');
		expect(await cover.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(t.ground);
		const chip = c.locator('.chip').first();
		expect(await chip.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(t.pill);
		expect(await chip.evaluate((n) => getComputedStyle(n).color)).toBe(t.pillInk);
		seen[theme] = t.card;
	}
	expect(seen.light).not.toBe(seen.dark); // the card really follows the theme, not one fixed colour
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 desktop: the card size and Card shows each write one undo entry and show no toast', async () => {
	const f = await makeDbPage('C11', [
		{ name: 'Note', type: 'text' },
		{ name: 'Extra', type: 'number' },
	]);
	const d = await getDb(f.dbId);
	await addRecord(f.dbId, { [titleOf(d)]: PREFIX + 'C11 card' });
	await addGallery(f.dbId);
	await openDb(f.pageId);
	await openGallery();
	await page.getByRole('button', SETTINGS).click();
	await expect(page.locator('.toast')).toHaveCount(0);

	const before = journalCount();
	await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
		settings().getByLabel('Card size').selectOption('s'),
	]);
	await expect.poll(async () => Math.round((await cards().first().boundingBox())!.width)).toBe(180);
	const sized = (await getDb(f.dbId)).views.find((v) => v.type === 'gallery')!.config;
	await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
		settings().getByLabel('Card shows 2').selectOption(''),
	]);
	await page.waitForTimeout(300); // a toast would have risen by now
	await expect(page.locator('.toast')).toHaveCount(0);
	expect(journalCount()).toBe(before + 2);
	// the last one back = the second card field again, the size stays
	await getJson(page, 'POST', '/api/undo', {});
	expect((await getDb(f.dbId)).views.find((v) => v.type === 'gallery')!.config).toEqual(sized);
});
