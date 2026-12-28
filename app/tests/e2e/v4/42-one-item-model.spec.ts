// 4.2: a block made without an item now has one. What a user does with such a block, in the real screens.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';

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
		for (const pw of [PW, 'reset pass phrase 1']) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);
const today = (page: Page) =>
	page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
const utc = (d: string, hm: string) => new Date(`${d}T${hm}:00+08:00`).toISOString().slice(0, 19) + 'Z';

async function makeBlock(page: Page, label: string, from = '10:00', to = '11:00') {
	const d = await today(page);
	const r = await api(page, 'POST', '/api/blocks', { label, startAt: utc(d, from), endAt: utc(d, to) });
	expect(r.s).toBe(201);
	return r.j.block as { id: string; itemId: string };
}
const itemStatus = async (page: Page, id: string) => (await api(page, 'GET', `/api/items/${id}`)).s;
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Item' });
const ev = (page: Page, label: string) => page.locator('.lt-blk', { hasText: label });
const toastUndo = (page: Page) => page.locator('.toast').getByRole('button', { name: 'Undo' });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x + 30, from.y + 30, { steps: 5 });
	await page.mouse.move(to.x, to.y, { steps: 12 });
	await page.mouse.up();
}

test.beforeEach(async ({ page }) => signIn(page));

test('a block opens its item from Today and Week; deleting it inside the sheet takes the item, Undo and Trash bring both back', async ({
	page,
}) => {
	const label = 'e2e one item';
	const b = await makeBlock(page, label);

	await page.goto('/today');
	await page.getByRole('button', { name: label, exact: true }).click();
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText(label);

	await page.goto('/week');
	await ev(page, label).scrollIntoViewIfNeeded();
	await ev(page, label).click();
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText(label);

	// the sheet's own timeline: delete the last block
	const mine = sheet(page).locator('.planner .blk', { hasText: label });
	await mine.scrollIntoViewIfNeeded();
	await mine.focus();
	await page.keyboard.press('Delete');
	await expect(sheet(page)).toContainText('This item was deleted.');
	await expect.poll(() => itemStatus(page, b.itemId)).toBe(404);
	await toastUndo(page).click();
	await expect(sheet(page).locator('.title-btn .tt')).toHaveText(label);
	await expect(sheet(page).locator('.planner .blk', { hasText: label })).toBeVisible();

	// again, then restore from Trash
	await mine.focus();
	await page.keyboard.press('Delete');
	await expect(sheet(page)).toContainText('This item was deleted.');
	await page.goto('/trash');
	const row = page.locator('.panel .r').filter({ hasText: label });
	await expect(row.first()).toBeVisible();
	await row
		.first()
		.getByRole('button', { name: /Restore/ })
		.click();
	await expect.poll(() => itemStatus(page, b.itemId)).toBe(200);
	await page.goto('/week');
	await expect(ev(page, label)).toHaveCount(1);
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});

test('Week: a block dragged to Not scheduled and back, each with Undo', async ({ page }) => {
	const label = 'e2e out and back';
	const b = await makeBlock(page, label, '12:00', '13:00');
	await page.goto('/week');
	const notsch = page.getByRole('region', { name: 'Not scheduled' });
	const row = notsch.locator('.row', { hasText: label });
	const blockOf = async () => {
		const d = await today(page);
		const r = await api(
			page,
			'GET',
			`/api/calendar?from=${d}&to=${d.slice(0, 8)}${String(Number(d.slice(8)) + 1).padStart(2, '0')}`,
		);
		return (r.j.blocks as { label: string; itemId: string }[])
			.filter((x) => x.label === label)
			.map((x) => x.itemId);
	};
	const centre = async (l: ReturnType<Page['locator']>) => {
		const r = (await l.boundingBox())!;
		return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 30) };
	};
	const out = async () => {
		await ev(page, label).scrollIntoViewIfNeeded();
		await drag(page, await centre(ev(page, label)), await centre(notsch));
		await expect(ev(page, label)).toHaveCount(0);
		await expect(row).toBeVisible();
	};

	await out();
	await toastUndo(page).click();
	await expect(ev(page, label)).toHaveCount(1);
	await expect(row).toHaveCount(0);
	await expect.poll(blockOf).toEqual([b.itemId]);

	await out();
	const col = page.locator('.fc-timegrid-col.fc-day-today');
	const slot = page.locator('.fc-timegrid-slot-lane[data-time="15:00:00"]');
	await slot.scrollIntoViewIfNeeded();
	const c = (await col.boundingBox())!;
	const s = (await slot.boundingBox())!;
	await drag(page, await centre(row), { x: c.x + c.width / 2, y: s.y + 4 });
	await expect(ev(page, label)).toHaveCount(1);
	await expect(row).toHaveCount(0);
	await expect.poll(blockOf).toEqual([b.itemId]); // the same item, not a second one
	// the drop makes no message of its own: Ctrl+Z takes it back
	await page.keyboard.press('Control+z');
	await expect(ev(page, label)).toHaveCount(0);
	await expect(row).toBeVisible();
	await api(page, 'DELETE', `/api/items/${b.itemId}`);
});
