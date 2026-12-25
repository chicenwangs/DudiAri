// Blind tests for card 25 (database gallery view) on the phone projects, from C8 only: exactly 2 columns at
// every card size (S, M and L; the phone caps the configured width, so this is a column count and not a pixel
// width), a ≥ 48 dp card holding the cover and the title, a tap opens the record, cards neither drag nor swipe,
// and no "Ctrl"/"Click"/Esc wording is shown or read out. Runs in both phone projects (portrait + landscape).
// No builder test was opened.
import { expect, test, type Page } from '@playwright/test';
import { HINTS, expectTargets48, expectTappable, noDesktopHints, setHints, signIn, swipe } from './helpers';

const PREFIX = 'Blind25p ';
const WIDTHS = { s: 180, m: 240, l: 320 } as const;

let page: Page;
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
async function getJson<T>(method: string, path: string, body?: unknown): Promise<T> {
	const r = await api(page, method, path, body);
	expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
	return r.json as T;
}
interface Prop {
	id: string;
	name: string;
	type: string;
}
interface Row {
	id: string;
	values: Record<string, unknown>;
}
const cards = () => page.locator('.gcard');
const settings = () => page.getByRole('group', { name: 'View settings' });

/** a page with a gallery database block: title + two non-title properties, one gallery view, three records */
async function makeGalleryPage(label: string) {
	const created = await getJson<{ page: { id: string } }>('POST', '/api/pages', {
		parentId: null,
		title: PREFIX + label,
	});
	made.add(created.page.id);
	const db = await getJson<{ database: { id: string } }>('POST', '/api/databases', {
		pageId: created.page.id,
		title: PREFIX + 'db ' + label,
	});
	await getJson('PATCH', `/api/pages/${created.page.id}`, {
		doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: db.database.id } }] },
		revision: 1,
	});
	for (const p of [
		{ name: 'Status', type: 'select', config: { options: [{ id: 'opt_doing', label: 'Doing', color: 'event' }] } }, // prettier-ignore
		{ name: 'Note', type: 'text' },
	])
		await getJson('POST', `/api/databases/${db.database.id}/properties`, { name: p.name, type: p.type, config: p.config ?? {} }); // prettier-ignore
	const d = await getJson<{ database: { props: Prop[] } }>('GET', `/api/databases/${db.database.id}`); // prettier-ignore
	const title = d.database.props.find((p) => p.type === 'title')!.id;
	const [status, note] = d.database.props.filter((p) => p.type !== 'title');
	for (const n of ['one', 'two', 'three'])
		await getJson<{ row: Row }>('POST', `/api/databases/${db.database.id}/records`, {
			values: { [title]: `${PREFIX}C8 ${n}`, [status!.id]: 'opt_doing', [note!.id]: 'Hello' },
		});
	await getJson('POST', `/api/databases/${db.database.id}/views`, {
		name: 'Blind25p Gallery',
		type: 'gallery',
	});
	return { pageId: created.page.id, dbId: db.database.id };
}
async function openGallery(pageId: string) {
	await page.goto(`/pages/${pageId}`);
	await expect(page.locator('section.dbv')).toBeVisible();
	await page.getByRole('tab', { name: /Gallery/ }).click();
	await expect(cards()).toHaveCount(3);
}
/** change Card size through ⚙ and wait for the PATCH to land */
async function setSize(size: 's' | 'm' | 'l') {
	if (
		!(await settings()
			.isVisible()
			.catch(() => false))
	)
		await page.getByRole('button', { name: 'View settings' }).click();
	await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/database-views/')), // prettier-ignore
		settings().getByLabel('Card size').selectOption(size),
	]);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	await setHints(page, HINTS);
});

test.afterAll(async () => {
	for (const id of [...made]) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
});

test('C8 phone: 2 columns at S, M and L, a ≥ 48 dp card holding cover + title, a tap opens, no drag/swipe, no desktop hints', async () => {
	const f = await makeGalleryPage('C8');
	await openGallery(f.pageId);

	// every size: exactly two columns, the card width is min(configured, (grid − gap) / 2), no overflow
	for (const size of ['s', 'm', 'l'] as const) {
		await setSize(size);
		// wait for Svelte to apply the new --cw custom property and lay out the grid after the PATCH lands
		await expect
			.poll(() => page.locator('.gal').evaluate((n) => getComputedStyle(n).getPropertyValue('--cw').trim()))
			.toBe(`${WIDTHS[size]}px`);
		await expect
			.poll(
				async () => {
					const galWidth = await page.locator('.gal').evaluate((n) => n.getBoundingClientRect().width);
					const cap = (galWidth - 10) / 2;
					const expected = Math.min(WIDTHS[size], cap);
					const vpW = page.viewportSize()!.width;
					const boxes = await cards().evaluateAll((els) =>
						els.map((e) => {
							const r = e.getBoundingClientRect();
							return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right };
						}),
					);
					return (
						boxes.length === 3 &&
						new Set(boxes.map((b) => Math.round(b.x))).size === 2 &&
						boxes.every((b) => Math.abs(b.w - expected) <= 1 && b.right <= vpW && b.h >= 48) &&
						Math.round(boxes[0]!.y) === Math.round(boxes[1]!.y) &&
						boxes[2]!.y > boxes[0]!.y
					);
				},
				{ message: `settled 2-column layout at ${size}` },
			)
			.toBe(true);
	}

	// the whole card is the ≥ 48 dp tap target and the cover + title sit inside it
	const first = cards().first();
	const cardBox = (await first.boundingBox())!;
	expect(Math.round(cardBox.height)).toBeGreaterThanOrEqual(48);
	for (const part of ['.cover', '.ttl']) {
		const b = (await first.locator(part).boundingBox())!;
		expect(b.y).toBeGreaterThanOrEqual(cardBox.y - 0.5);
		expect(b.y + b.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 0.5);
	}
	await expectTappable(first);
	await noDesktopHints(page);

	// no drag affordance and neither a left nor a right swipe acts on a card
	expect(await first.getAttribute('draggable')).not.toBe('true');
	const url = page.url();
	await swipe(page, first, 'left');
	await expect(cards()).toHaveCount(3);
	await swipe(page, cards().first(), 'right');
	await page.waitForTimeout(250);
	expect(page.url()).toBe(url);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(cards()).toHaveCount(3);

	// a tap opens that record's page
	await cards().first().click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C8 one');

	// the gallery itself keeps 48 dp controls and phone wording
	await openGallery(f.pageId);
	await expectTargets48(page);
	await noDesktopHints(page);
});
