// 4.3 Export a timeframe: options panel, quick presets, Show toggles, Paper/Layout @page + preview, URL sync.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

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
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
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

const utc = (date: string, hm: string) => new Date(`${date}T${hm}:00+08:00`).toISOString().slice(0, 19) + 'Z';

async function activePageSize(page: Page): Promise<string | null> {
	return page.evaluate(() => {
		let found: string | null = null;
		for (const sheet of Array.from(document.styleSheets)) {
			let rules: CSSRuleList;
			try {
				rules = sheet.cssRules;
			} catch {
				continue;
			}
			for (const r of Array.from(rules)) {
				if (r instanceof CSSPageRule) {
					const val = r.style.getPropertyValue('size').toLowerCase().trim();
					if (val) found = val;
				}
			}
		}
		return found;
	});
}

test('4.3 Show toggles: descriptions, plain-text page shortcuts, done items, all-day row', async ({
	page,
}) => {
	await signIn(page);
	const day = '2033-05-02'; // Monday
	const stamp = Date.now().toString(36);
	const pgTitle = `FYP Plan ${stamp}`;
	const pgRes = await api(page, 'POST', '/api/pages', { title: pgTitle });
	expect(pgRes.s).toBe(201);
	const pageId = pgRes.j.page.id as string;

	const openItemRes = await api(page, 'POST', '/api/items', {
		title: `Open AllDay ${stamp}`,
		date: day,
		type: 'Work',
		notes: 'First note line\n- Bullet detail\n- Second detail',
		pageId,
	});
	expect(openItemRes.s).toBe(201);
	const openItemId = openItemRes.j.item.id as string;

	const doneItemRes = await api(page, 'POST', '/api/items', {
		title: `Done AllDay ${stamp}`,
		date: day,
		status: 'done',
		type: 'Hobby',
	});
	expect(doneItemRes.s).toBe(201);
	const doneItemId = doneItemRes.j.item.id as string;

	const shortItemRes = await api(page, 'POST', '/api/items', {
		title: `Quick Ping ${stamp}`,
		date: day,
		type: 'Event',
		notes: 'Bring folder',
	});
	expect(shortItemRes.s).toBe(201);
	const shortItemId = shortItemRes.j.item.id as string;

	const longBlkRes = await api(page, 'POST', '/api/blocks', {
		label: `Deep Session ${stamp}`,
		itemId: openItemId,
		startAt: utc(day, '09:00'),
		endAt: utc(day, '12:00'),
	});
	expect(longBlkRes.s).toBe(201);
	const longBlkId = longBlkRes.j.block.id as string;

	const shortBlkRes = await api(page, 'POST', '/api/blocks', {
		label: `Quick Ping ${stamp}`,
		itemId: shortItemId,
		startAt: utc(day, '13:00'),
		endAt: utc(day, '13:30'),
	});
	expect(shortBlkRes.s).toBe(201);
	const shortBlkId = shortBlkRes.j.block.id as string;

	const doneBlkRes = await api(page, 'POST', '/api/blocks', {
		label: `Finished Block ${stamp}`,
		startAt: utc(day, '15:00'),
		endAt: utc(day, '16:00'),
	});
	expect(doneBlkRes.s).toBe(201);
	const doneBlkId = doneBlkRes.j.block.id as string;
	expect((await api(page, 'PATCH', `/api/blocks/${doneBlkId}`, { status: 'done' })).s).toBe(200);

	// has a time but no block: it prints in the same row as the all-day items
	const timedRes = await api(page, 'POST', '/api/items', {
		title: `Timed ${stamp}`,
		date: day,
		time: '15:30',
	});
	expect(timedRes.s).toBe(201);

	try {
		await page.goto(`/print?from=${day}&to=2033-05-08`);
		const sheet = page.locator('section.sheet').first();

		// Default toggles: Descriptions on, Page shortcuts, Done items and All-day row on
		await expect(page.getByLabel('Descriptions')).toBeChecked();
		await expect(page.getByLabel('Page shortcuts')).toBeChecked();
		await expect(page.getByLabel('Done items')).toBeChecked();
		await expect(page.getByLabel('All-day items row')).toBeChecked();

		// Descriptions show on long and short blocks
		await expect(sheet).toContainText('First note line');
		await expect(sheet).toContainText('Bullet detail');
		await expect(sheet).toContainText('Bring folder');

		// Page shortcut prints as plain text "→ page name", never as a clickable link
		await expect(sheet).toContainText(`→ ${pgTitle}`);
		await expect(sheet.locator('a', { hasText: pgTitle })).toHaveCount(0);

		// Done items print, as before 4.3
		await expect(sheet).toContainText(`Done AllDay ${stamp}`);
		await expect(sheet).toContainText(`Finished Block ${stamp}`);

		// All-day row is shown by default
		await expect(sheet).toContainText(`Open AllDay ${stamp}`);

		// Print media keeps descriptions and plain page shortcuts visible when enabled
		await page.emulateMedia({ media: 'print' });
		await expect(sheet.getByText('First note line')).toBeVisible();
		await expect(sheet.getByText(`→ ${pgTitle}`)).toHaveCount(2);
		await expect(sheet.getByText(`→ ${pgTitle}`).first()).toBeVisible();
		await page.emulateMedia({ media: 'screen' });

		// Toggle Descriptions off
		await page.getByLabel('Descriptions').uncheck();
		await expect(page).toHaveURL(/desc=0/);
		await expect(sheet).not.toContainText('First note line');
		await expect(sheet).not.toContainText('Bring folder');

		// Toggle Page shortcuts off
		await page.getByLabel('Page shortcuts').uncheck();
		await expect(page).toHaveURL(/pages=0/);
		await expect(sheet).not.toContainText(`→ ${pgTitle}`);

		// Toggle Done items off
		await page.getByLabel('Done items').uncheck();
		await expect(page).toHaveURL(/done=0/);
		await expect(sheet).not.toContainText(`Done AllDay ${stamp}`);
		await expect(sheet).not.toContainText(`Finished Block ${stamp}`);

		// Reload preserves all toggled URL params
		await page.reload();
		await expect(page.getByLabel('Descriptions')).not.toBeChecked();
		await expect(page.getByLabel('Page shortcuts')).not.toBeChecked();
		await expect(page.getByLabel('Done items')).not.toBeChecked();
		await expect(sheet).not.toContainText(`Finished Block ${stamp}`);

		// Toggle All-day items row off
		await page.getByLabel('All-day items row').uncheck();
		await expect(page).toHaveURL(/allDay=0/);
		await expect(sheet).toContainText(`Timed ${stamp}`);
		await expect(sheet.locator('.lab', { hasText: 'All day' })).toHaveCount(0);
		await expect(sheet).not.toContainText(`Open AllDay ${stamp}`);
	} finally {
		await api(page, 'DELETE', `/api/blocks/${doneBlkId}`);
		await api(page, 'DELETE', `/api/blocks/${shortBlkId}`);
		await api(page, 'DELETE', `/api/blocks/${longBlkId}`);
		await api(page, 'DELETE', `/api/items/${shortItemId}`);
		await api(page, 'DELETE', `/api/items/${doneItemId}`);
		await api(page, 'DELETE', `/api/items/${openItemId}`);
		await api(page, 'DELETE', `/api/pages/${pageId}`);
	}
});

test('4.3 Paper, Layout, presets, summary header, and print buttons', async ({ page }) => {
	await signIn(page);
	await page.goto('/print?from=2033-05-02&to=2033-05-08');

	const sheet = page.locator('section.sheet').first();
	const previewMeta = page.locator('.preview-head');
	await expect(previewMeta).toContainText('Preview · sheet 1 of 1');
	await expect(previewMeta).toContainText('A4 landscape');
	expect(await activePageSize(page)).toBe('a4 landscape');

	const a4Land = (await sheet.boundingBox())!;
	expect(a4Land.width).toBeGreaterThan(a4Land.height);

	// Switch to Letter + Portrait
	await page.getByRole('group', { name: 'Paper' }).getByRole('button', { name: 'Letter' }).click();
	await expect(page).toHaveURL(/paper=letter/);
	await expect(previewMeta).toContainText('Letter landscape');
	expect(await activePageSize(page)).toBe('letter landscape');

	await page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Portrait' }).click();
	await expect(page).toHaveURL(/layout=portrait/);
	await expect(previewMeta).toContainText('Letter portrait');
	// Chromium CSSOM normalizes default orientation ("letter portrait" -> "letter")
	expect(await activePageSize(page)).toMatch(/^letter(\s+portrait)?$/);
	expect(await page.locator('#lt-print-page').textContent()).toMatch(/size:\s*letter portrait/i);

	const letterPort = (await sheet.boundingBox())!;
	expect(letterPort.height).toBeGreaterThan(letterPort.width);

	// Reload keeps paper + layout
	await page.reload();
	await expect(
		page.getByRole('group', { name: 'Paper' }).getByRole('button', { name: 'Letter' }),
	).toHaveAttribute('aria-pressed', 'true');
	await expect(
		page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Portrait' }),
	).toHaveAttribute('aria-pressed', 'true');
	expect(await activePageSize(page)).toMatch(/^letter(\s+portrait)?$/);
	expect(await page.locator('#lt-print-page').textContent()).toMatch(/size:\s*letter portrait/i);

	// Presets update URL range
	await page.getByRole('button', { name: 'This month' }).click();
	await expect(page).toHaveURL(/from=\d{4}-\d{2}-01/);
	await expect(previewMeta).toContainText(/Preview · \d+ sheets/);

	await page.getByRole('button', { name: 'Next week' }).click();
	await expect(page.locator('section.sheet')).toHaveCount(1);

	await page.getByRole('button', { name: 'This week' }).click();
	await expect(page.locator('section.sheet')).toHaveCount(1);

	// Save as PDF and Print both invoke window.print()
	await page.evaluate(() => {
		(window as unknown as { __printCalls: number }).__printCalls = 0;
		window.print = () => {
			(window as unknown as { __printCalls: number }).__printCalls += 1;
		};
	});
	await page.getByRole('button', { name: 'Save as PDF' }).click();
	await page.getByRole('button', { name: 'Print', exact: true }).click();
	expect(await page.evaluate(() => (window as unknown as { __printCalls: number }).__printCalls)).toBe(2);
});
