// #548 #728 #767: what the app prints follows the account's zone and Region, never the browser's (here
// Los Angeles / en-US), and planner blocks sit on the wall clock on clock-change days.
import Database from 'better-sqlite3';
import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { prettyDate, utcToLocal } from '../../../src/lib/time';
import { signIn } from '../phone/helpers';

test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' });

const KL = 'Asia/Kuala_Lumpur';
const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`);
			return r.json().catch(() => null);
		},
		[m, p, b] as const,
	);
const prefs = (page: Page, b: Record<string, unknown>) => api(page, 'PATCH', '/api/me/prefs', b);
const when = (iso: string) => `${prettyDate(utcToLocal(iso, KL).date)}, ${utcToLocal(iso, KL).time}`;
const day = (iso: string) => prettyDate(utcToLocal(iso, KL).date);

test.beforeEach(async ({ page }) => {
	await signIn(page);
	await prefs(page, { timezone: KL, region: 'my' });
});
test.afterEach(async ({ page }) => {
	await prefs(page, { timezone: KL, region: 'my', visibleHours: '7-24' });
});

test('Keep note "Edited / Created": account zone, 24 h, no seconds', async ({ page }) => {
	const { note } = await api(page, 'POST', '/api/keep/notes', {
		type: 'text',
		title: 'tz note 42',
		body: 'x',
	});
	await page.goto('/notes');
	await page.getByText('tz note 42', { exact: true }).first().click();
	await expect(page.locator('.hint.meta')).toHaveText(
		`Edited ${when(note.updatedAt)} · Created ${day(note.createdAt)}`,
	);
});

test('reminder label: account zone and Region', async ({ page }) => {
	const { item } = await api(page, 'POST', '/api/items', { title: 'remind 42', date: '2031-12-02' });
	await api(page, 'POST', '/api/reminders', {
		source: 'planner_item',
		sourceId: item.id,
		at: '2031-12-02T14:05:00Z',
	});
	await page.goto(`/item/${item.id}`);
	await expect(page.getByText('⏰ Tue 2 Dec 2031, 22:05')).toBeVisible();
	await prefs(page, { region: 'us' });
	await page.reload();
	await expect(page.getByText('⏰ Tue 2 Dec 2031, 10:05pm')).toBeVisible();
	await api(page, 'DELETE', `/api/items/${item.id}`);
});

test('Pages Trash and Archive dates', async ({ page }) => {
	const mk = async (title: string) => (await api(page, 'POST', '/api/pages', { title })).page.id as string;
	const old = await mk('old 42');
	const sql = new Database(join(process.env.E2E_DIR as string, 'app.db'));
	sql
		.prepare('UPDATE pages SET last_opened_at = ?, created_at = ?, updated_at = ? WHERE id = ?')
		.run('2026-01-01T20:00:00Z', '2026-01-01T20:00:00Z', '2026-01-01T20:00:00Z', old);
	sql.close();
	await page.goto('/pages/archive');
	await expect(page.locator('.sugg label', { hasText: 'old 42' })).toContainText(
		'last opened Fri 2 Jan 2026',
	);
	const gone = await mk('gone 42');
	await api(page, 'DELETE', `/api/pages/${gone}`);
	await page.goto('/pages/trash');
	await expect(page.locator('.row', { hasText: 'gone 42' })).toContainText(day(new Date().toISOString()));
	await api(page, 'DELETE', `/api/pages/${old}`);
});

test('database cards: column name with its value, date in the app style; readable in us too', async ({
	page,
}) => {
	const { database } = await api(page, 'POST', '/api/databases', { title: 'cards 42' });
	const g = await api(page, 'GET', `/api/databases/${database.id}`);
	const titleId = g.database.props[0].id as string;
	const prop = async (name: string, type: string) =>
		(await api(page, 'POST', `/api/databases/${database.id}/properties`, { name, type })).prop.id as string;
	const hours = await prop('Hours', 'number');
	const due = await prop('Due', 'date');
	await api(page, 'POST', `/api/databases/${database.id}/records`, {
		values: { [titleId]: 'Report 42', [hours]: 2, [due]: '2026-12-03' },
	});
	for (const type of ['board', 'gallery']) {
		if (type === 'board') await prop('State', 'select');
		await api(page, 'POST', `/api/databases/${database.id}/views`, { name: `v-${type}`, type });
		await page.goto(`/pages/${database.pageId}`);
		await page.getByRole('tab', { name: `v-${type}` }).click();
		const card = page.locator(type === 'board' ? '.col article.card' : '.gcard', { hasText: 'Report 42' });
		await expect(card).toContainText(/Hours\s*2/);
		await expect(card).toContainText(/Due\s*Thu 3 Dec 2026/);
		await expect(card).not.toContainText('2026-12-03');
	}
});

test('Month agenda and Print use 12 h for region us', async ({ page }) => {
	await prefs(page, { region: 'us' });
	const { item } = await api(page, 'POST', '/api/items', {
		title: 'noon 42',
		date: '2031-06-03',
		time: '14:30',
	});
	const { block } = await api(page, 'POST', '/api/blocks', {
		label: 'block 42',
		startAt: '2031-06-03T01:00:00Z', // 09:00 KL
		endAt: '2031-06-03T07:00:00Z', // 15:00 KL
	});
	await page.goto('/month?m=2031-06&d=2031-06-03');
	const agenda = page.getByRole('region', { name: /Agenda for/ });
	await expect(agenda).toContainText('9am');
	await expect(agenda).toContainText('2:30pm');
	await expect(agenda).not.toContainText('14:30');
	await page.goto('/print?from=2031-06-03&to=2031-06-03');
	const sheet = page.getByRole('region', { name: 'Sheet 1' });
	await expect(sheet).toContainText('9am–3pm');
	await expect(sheet).toContainText('2:30pm noon 42');
	await expect(sheet).not.toContainText(/\d\d:\d\d(?![ap\d])/);
	await api(page, 'DELETE', `/api/blocks/${block.id}`);
	await api(page, 'DELETE', `/api/items/${item.id}`);
});

// New York 2031: clocks go forward 9 Mar, back 2 Nov
for (const [d, offset] of [
	['2031-03-09', 4],
	['2031-11-02', 5],
] as const) {
	test(`#728 ${d}: Home and Print draw 09:00 on the 09:00 line; drag and keys keep the real time`, async ({
		page,
	}) => {
		await prefs(page, { timezone: 'America/New_York', visibleHours: '0-24' });
		const z = (h: number) => `${d}T${String(h + offset).padStart(2, '0')}:00:00Z`;
		const { block } = await api(page, 'POST', '/api/blocks', {
			label: 'dst 42',
			startAt: z(9),
			endAt: z(10),
		});
		await page.goto(`/?d=${d}`);
		const blk = page.locator('.blk', { hasText: 'dst 42' });
		const line = (h: string) => page.locator('.planner .hr', { hasText: h });
		await expect(blk).toContainText('09:00 – 10:00');
		const top = async () => (await blk.boundingBox())!.y;
		const lineY = async (h: string) => (await line(h).boundingBox())!.y;
		expect(Math.abs((await top()) - (await lineY('09:00')))).toBeLessThan(2);
		// drag three hours up: 06:00 on the ruler, in the label and in the data
		await blk.scrollIntoViewIfNeeded();
		const b = (await blk.boundingBox())!;
		await page.mouse.move(b.x + b.width / 2, b.y + 20);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2, b.y + 20 - 3 * 48, { steps: 6 });
		await page.mouse.up();
		await expect(blk).toContainText('06:00 – 07:00');
		expect(Math.abs((await top()) - (await lineY('06:00')))).toBeLessThan(2);
		await blk.focus();
		await page.keyboard.press('ArrowDown');
		await expect(blk).toContainText('06:15 – 07:15');
		await page.keyboard.press('ArrowUp');
		await expect(blk).toContainText('06:00 – 07:00');
		await page.goto(`/print?from=${d}&to=${d}`);
		await expect(page.locator('.sheet .blk', { hasText: 'dst 42' })).toContainText('06:00–07:00');
		await expect(page.locator('.sheet .blk', { hasText: 'dst 42' })).toHaveAttribute('style', /top: 0%/);
		await api(page, 'DELETE', `/api/blocks/${block.id}`);
	});
}

// the sheet of a planner block: Enter on it opens its item
async function openBlock(page: Page, label: string) {
	await page.locator('.blk', { hasText: label }).focus();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: 'Item' });
	await expect(sheet.locator('.title-btn .tt')).toHaveText(label);
	return sheet;
}

test.describe('a browser far from the account zone', () => {
	// in a US browser the old code found the second 01:30 by luck
	test.use({ timezoneId: KL });
	test('#728 renaming the second 01:30 block leaves its time alone', async ({ page }) => {
		await prefs(page, { timezone: 'America/New_York', visibleHours: '0-24' });
		const startAt = '2031-11-02T06:30:00Z'; // 01:30 EST, the second one
		const { block } = await api(page, 'POST', '/api/blocks', {
			label: 'twice 42',
			startAt,
			endAt: '2031-11-02T07:00:00Z',
		});
		try {
			await page.goto('/?d=2031-11-02');
			const sheet = await openBlock(page, 'twice 42');
			await sheet.locator('.title-btn').click();
			await sheet.locator('#iv-title').fill('renamed 42');
			await sheet.locator('#iv-title').press('Enter');
			const home = page
				.getByRole('complementary', { name: 'Daily planner' })
				.locator('.blk', { hasText: 'renamed 42' });
			await expect(home).toBeVisible();
			const cal = await api(page, 'GET', '/api/calendar?from=2031-11-02&to=2031-11-03');
			expect(cal.blocks.find((b: { id: string }) => b.id === block.id).startAt).toBe(startAt);
		} finally {
			await api(page, 'DELETE', `/api/blocks/${block.id}`);
		}
	});

	test('the sheet on the day the clock goes back: a new end stays the same day', async ({ page }) => {
		await prefs(page, { timezone: 'America/New_York', visibleHours: '0-24' });
		const startAt = '2031-11-02T06:30:00Z'; // the second 01:30
		const { block } = await api(page, 'POST', '/api/blocks', {
			label: 'back 42',
			startAt,
			endAt: '2031-11-02T07:00:00Z',
		});
		await page.goto('/?d=2031-11-02');
		const sheet = await openBlock(page, 'back 42');
		await sheet.getByLabel('End', { exact: true }).fill('01:45');
		const saved = async () => {
			const cal = await api(page, 'GET', '/api/calendar?from=2031-11-01&to=2031-11-04');
			const b = cal.blocks.find((x: { id: string }) => x.id === block.id);
			return [b.startAt, b.endAt];
		};
		await expect.poll(saved).toEqual([startAt, '2031-11-02T06:45:00Z']);
		await api(page, 'DELETE', `/api/blocks/${block.id}`);
	});
});

test('the sheet of an overnight block: a new start keeps the shown end', async ({ page }) => {
	for (const [start, startAt, endAt] of [
		['06:00', '2031-06-03T22:00:00Z', '2031-06-03T23:00:00Z'], // same day: 06:00-07:00
		['23:00', '2031-06-04T15:00:00Z', '2031-06-04T23:00:00Z'], // still over midnight
	] as const) {
		const { block } = await api(page, 'POST', '/api/blocks', {
			label: 'night 42',
			startAt: '2031-06-04T14:00:00Z', // Wed 22:00-07:00 in KL
			endAt: '2031-06-04T23:00:00Z',
		});
		await page.goto('/?d=2031-06-04');
		const sheet = await openBlock(page, 'night 42');
		await sheet.getByLabel('Start', { exact: true }).fill(start);
		const saved = async () => {
			const cal = await api(page, 'GET', '/api/calendar?from=2031-06-03&to=2031-06-06');
			const b = cal.blocks.find((x: { id: string }) => x.id === block.id);
			return [b.startAt, b.endAt];
		};
		await expect.poll(saved).toEqual([startAt, endAt]);
		await api(page, 'DELETE', `/api/blocks/${block.id}`);
	}
});

test('the sheet of a repeating block: a new start alone keeps the shown end, for every scope', async ({
	page,
}) => {
	for (const scope of ['This item', 'This and following', 'All items']) {
		await api(page, 'POST', '/api/blocks', {
			label: 'daily 42',
			startAt: '2031-06-04T01:00:00Z', // 09:00-11:00 in KL
			endAt: '2031-06-04T03:00:00Z',
			rrule: 'FREQ=DAILY;COUNT=5',
		});
		await page.goto('/?d=2031-06-05');
		const field = (await openBlock(page, 'daily 42')).getByLabel('Start', { exact: true });
		await field.press('Home'); // typed by hand: it saves on Enter, not on each key
		await field.fill('10:00');
		// Enter in a field asks which dates too: it must not answer the question by itself
		await field.press('Enter');
		const ask = page.getByRole('alertdialog', { name: /repeating block/ });
		await ask.getByText(scope, { exact: true }).click();
		await ask.getByRole('button', { name: 'Save' }).click();
		// the open sheet has a planner of its own: look at Home's
		const home = page.getByRole('complementary', { name: 'Daily planner' }).locator('.blk', { hasText: 'daily 42' }); // prettier-ignore
		await expect(home).toContainText('10:00 – 11:00');
		await page.goto('/?d=2031-06-05'); // a reload would be the sheet's own address
		await expect(page.locator('.blk', { hasText: 'daily 42' })).toContainText('10:00 – 11:00');
		const cal = await api(page, 'GET', '/api/calendar?from=2031-06-03&to=2031-06-12');
		const ids = cal.blocks
			.filter((x: { label: string }) => x.label === 'daily 42')
			.map((x: { id: string }) => x.id.split('@')[0]);
		for (const id of new Set(ids)) await api(page, 'DELETE', `/api/blocks/${id}?scope=all`);
	}
});

test('planner Trash shows the account day', async ({ page }) => {
	const { item } = await api(page, 'POST', '/api/items', { title: 'binned 42' });
	await api(page, 'DELETE', `/api/items/${item.id}`);
	await page.goto('/trash');
	await expect(page.locator('.r', { hasText: 'binned 42' })).toContainText(
		`deleted ${day(new Date().toISOString())}`,
	);
});
