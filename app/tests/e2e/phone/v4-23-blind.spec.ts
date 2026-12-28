// Blind tests for card 23 (database board view) on the phone projects, from C11 and the phone rule it names:
// one column at a time with a chips row on top, swipe left/right between columns (peers only, never tabs),
// long press picks a card up, the card ⋯ sheet holds Move to, chips/cards/⋯ are ≥ 48 dp, no desktop wording
// and Back closes the sheet before the page. No builder test was opened.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { HINTS, expectTappable, longPress, noDesktopHints, setHints, swipe } from './helpers';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1';
const PREFIX = 'Blind23p ';

let page: Page;
const made = new Set<string>();

interface Reply<T> {
	status: number;
	json: T;
}
async function api<T = unknown>(p: Page, method: string, path: string, body?: unknown): Promise<Reply<T>> {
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
	) as Promise<Reply<T>>;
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
	await setHints(p, HINTS);
}

interface Opt {
	id: string;
	label: string;
	color: string;
}
interface Prop {
	id: string;
	name: string;
	type: string;
	config: { options?: Opt[] };
}
interface ViewDto {
	id: string;
	name: string;
	type: string;
}
interface RowDto {
	id: string;
	values: Record<string, unknown>;
}
interface DbDto {
	id: string;
	pageId: string;
	props: Prop[];
	views: ViewDto[];
	rows: RowDto[];
	total: number;
}

const OPS: Opt[] = [
	{ id: 'opt_backlog', label: 'Backlog', color: 'work' },
	{ id: 'opt_doing', label: 'Doing', color: 'hobby' },
	{ id: 'opt_done', label: 'Done', color: 'exam' },
];

async function makeBoard(title: string) {
	const created = await api<{ database: { id: string; pageId: string } }>(page, 'POST', '/api/databases', {
		title,
	});
	expect(created.status, JSON.stringify(created.json)).toBe(201);
	const { id: dbId, pageId } = created.json.database;
	made.add(pageId);
	const status = await api<{ prop: Prop }>(page, 'POST', `/api/databases/${dbId}/properties`, {
		name: 'Status',
		type: 'select',
		config: { options: OPS },
	});
	expect(status.status, JSON.stringify(status.json)).toBe(201);
	await api(page, 'POST', `/api/databases/${dbId}/properties`, { name: 'Owner', type: 'text' });
	const board = await api<{ view: ViewDto }>(page, 'POST', `/api/databases/${dbId}/views`, {
		name: 'Board',
		type: 'board',
	});
	expect(board.status, JSON.stringify(board.json)).toBe(201);
	const nameId = (
		await api<{ database: DbDto }>(page, 'GET', `/api/databases/${dbId}`)
	).json.database.props.find(
		// prettier-ignore
		(p) => p.type === 'title',
	)!.id;
	const add = async (title2: string, opt: string | null) => {
		const r = await api<{ row: RowDto }>(page, 'POST', `/api/databases/${dbId}/records`, {
			values: { [nameId]: title2, ...(opt ? { [status.json.prop.id]: opt } : {}) },
		});
		expect(r.status, JSON.stringify(r.json)).toBe(201);
	};
	await add('Blind23p A', 'opt_backlog');
	await add('Blind23p B', 'opt_backlog');
	await add('Blind23p C', 'opt_doing');
	return { dbId, pageId, nameId, status: status.json.prop, board: board.json.view };
}

const section = () => page.locator('section.dbv').first();
const boardEl = () => section().locator('.board');
const chipsBar = () => boardEl().getByRole('tablist', { name: 'Board columns' });
const chip = (label: string) => chipsBar().getByRole('tab', { name: label, exact: true });
const visCol = () => page.locator('.board .col:visible');
const card = (title: string) => boardEl().locator('article.card').filter({ hasText: title });
const size = async (el: Locator) => {
	const b = (await el.boundingBox())!;
	return { w: Math.round(b.width), h: Math.round(b.height) };
};
async function openBoard() {
	const tab = section().getByRole('tab', { name: /Board/ });
	await expect(tab).toBeVisible();
	if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
	await expect(boardEl()).toBeVisible();
	await expect(chipsBar()).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});

test.afterAll(async () => {
	await page.context().close();
});

test.afterEach(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	made.clear();
});

// ---- C11 ---------------------------------------------------------------------------------------------------
test('C11 phone: one column at a time + chips row, swipe between columns, long press picks up, ⋯ sheet Move to, 48 dp, Back, no desktop hints', async () => {
	const db = await makeBoard(PREFIX + 'C11');
	await page.goto(`/pages/${db.pageId}`);
	await openBoard();

	// a chips row on top: "Backlog 2 · Doing 1 · …"
	expect(await chipsBar().getByRole('tab').allInnerTexts()).toEqual([
		'Backlog 2',
		'Doing 1',
		'Done 0',
		'No value 0',
	]);
	await expect(chip('Backlog 2')).toHaveAttribute('aria-selected', 'true');
	// one column at a time
	await expect(visCol()).toHaveCount(1);
	await expect(visCol()).toHaveAttribute('data-column', 'Backlog');
	await expect(card('Blind23p A')).toBeVisible();
	await expect(card('Blind23p C')).toBeHidden();
	// chips, cards and the menu opener are ≥ 48 dp
	expect((await size(chip('Backlog 2'))).h).toBeGreaterThanOrEqual(48);
	expect((await size(card('Blind23p A').locator('.ct'))).h).toBeGreaterThanOrEqual(48);
	const more = await size(card('Blind23p A').getByRole('button', { name: 'Card actions for Blind23p A' }));
	expect(more.w).toBeGreaterThanOrEqual(48);
	expect(more.h).toBeGreaterThanOrEqual(48);
	await expectTappable(chip('Backlog 2'));
	await expectTappable(card('Blind23p A').locator('.ct'));

	// tapping a chip shows that column
	await chip('Doing 1').click();
	await expect(chip('Doing 1')).toHaveAttribute('aria-selected', 'true');
	await expect(visCol()).toHaveAttribute('data-column', 'Doing');
	await expect(card('Blind23p C')).toBeVisible();

	// swipe left/right between columns (peers): the view tab never changes
	const boardTab = section().getByRole('tab', { name: /Board/ });
	await swipe(page, boardEl().locator('.cols'), 'left');
	await expect(visCol()).toHaveAttribute('data-column', 'Done');
	await expect(chip('Done 0')).toHaveAttribute('aria-selected', 'true');
	await expect(boardTab).toHaveAttribute('aria-selected', 'true');
	await swipe(page, boardEl().locator('.cols'), 'right');
	await expect(visCol()).toHaveAttribute('data-column', 'Doing');
	await expect(page).toHaveURL(new RegExp(`/pages/${db.pageId}$`));

	// long press picks a card up, then a column chip drops it there
	await chip('Backlog 2').click();
	await longPress(page, card('Blind23p A'));
	await expect(boardEl().getByText('Moving "Blind23p A". Tap a column.')).toBeVisible();
	const moved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/database-records/'),
	);
	await chip('Doing 1').click();
	expect((await moved).status()).toBe(200);
	await expect(page.locator('.toast')).toContainText('Moved to Doing');
	await expect(chip('Doing 2')).toHaveAttribute('aria-selected', 'true');
	await expect(chip('Backlog 1')).toBeVisible();
	await expect(visCol()).toHaveAttribute('data-column', 'Doing');
	await expect(card('Blind23p A')).toBeVisible();
	await expect(boardEl().getByText('Moving "Blind23p A". Tap a column.')).toHaveCount(0);

	// card ⋯ opens the shared sheet with Move to rows; Back closes the sheet first
	const opener = card('Blind23p A').getByRole('button', { name: 'Card actions for Blind23p A' });
	expect((await size(opener)).w).toBeGreaterThanOrEqual(48);
	await opener.click();
	const sheet = page.getByRole('dialog', { name: 'Actions for Blind23p A' });
	await expect(sheet).toBeVisible();
	const rows = sheet.locator('button.act');
	expect(await rows.allInnerTexts()).toEqual([
		'Open',
		'Move to Backlog',
		'Move to Doing',
		'Move to Done',
		'Move to No value',
		'Delete',
	]);
	for (const row of await rows.all()) {
		expect((await size(row)).h).toBeGreaterThanOrEqual(48);
	}
	await expectTappable(sheet.getByRole('button', { name: 'Move to Done' }));

	await page.goBack();
	await expect(sheet).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/pages/${db.pageId}$`));
	await expect(visCol()).toHaveAttribute('data-column', 'Doing');

	await noDesktopHints(page);
});
