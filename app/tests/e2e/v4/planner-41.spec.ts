// v4.1.0 easy list: planner + print fixes (#622, #624, #598, #599).
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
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
const day = (page: Page) =>
	page.evaluate(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }));
const plus = (d: string, n: number) =>
	new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

test('#622 a repeating /both entry is one row on Today', async ({ page }) => {
	await signIn(page);
	const d = await day(page);
	const it = (await api(page, 'POST', '/api/items', { title: 'Both probe', date: d, time: '11:00', rrule: 'FREQ=DAILY' })).j.item.id as string; // prettier-ignore
	const blk = (await api(page, 'POST', '/api/blocks', { itemId: it, startAt: `${d}T03:00:00Z`, endAt: `${d}T04:00:00Z`, rrule: 'FREQ=DAILY' })).j.block.id as string; // prettier-ignore
	// review: a block linked to the same item at another hour is a real row, not a duplicate
	const blk2 = (await api(page, 'POST', '/api/blocks', { itemId: it, startAt: `${d}T05:00:00Z`, endAt: `${d}T06:00:00Z`, rrule: 'FREQ=DAILY' })).j.block.id as string; // prettier-ignore
	try {
		await page.goto('/today');
		await expect(page.getByRole('group', { name: 'Both probe' })).toHaveCount(2);
	} finally {
		await api(page, 'DELETE', `/api/blocks/${blk2}?scope=all`);
		await api(page, 'DELETE', `/api/blocks/${blk}?scope=all`);
		await api(page, 'DELETE', `/api/items/${it}`);
	}
});

test('#624 a second empty-slot click does not crash the command popover', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
	const d = await day(page);
	await page.goto('/week');
	const col = (await page.locator(`.fc-timegrid-col[data-date="${d}"]`).boundingBox())!;
	const row = async (t: string) =>
		(await page.locator(`.fc-timegrid-slot-lane[data-time="${t}"]`).boundingBox())!;
	const drag = async (from: string, to: string) => {
		const a = await row(from);
		const b = await row(to);
		await page.mouse.move(col.x + col.width / 2, a.y + 3);
		await page.mouse.down();
		await page.mouse.move(col.x + col.width / 2, b.y + b.height - 3, { steps: 6 });
		await page.mouse.up();
	};
	await drag('08:00:00', '08:30:00');
	await expect(page.getByRole('dialog', { name: 'New entry' })).toBeVisible();
	await drag('14:00:00', '14:30:00'); // no typing in between: the old blur must not null the slot
	expect(errors, errors.join('\n')).toEqual([]);
	const pop = page.getByRole('dialog', { name: 'New entry' });
	await expect(pop).toContainText('14:00');
	await expect(pop.locator('input')).toBeFocused();
	// outwait the 250 ms blur grace timer so a stale blur from the old slot cannot close the new popover
	await page.waitForTimeout(300);
	await expect(pop).toBeVisible();
	await expect(pop.locator('input')).toBeFocused();
	await page.keyboard.type('second slot probe');
	await page.keyboard.press('Enter');
	await expect(pop).toHaveCount(0);
	const b = (await api(page, 'GET', `/api/calendar?from=${d}&to=${plus(d, 1)}`)).j.blocks.find(
		(x: { label: string }) => x.label === 'second slot probe',
	) as { id: string; startAt: string } | undefined;
	expect(b?.startAt).toBe(`${d}T06:00:00Z`); // 14:00 KL
	if (b) await api(page, 'DELETE', `/api/blocks/${b.id}?scope=all`);
});

test('#598 a 7-day print is one A4 page', async ({ page }) => {
	await signIn(page);
	const d = await day(page);
	const ids: string[] = [];
	for (const [t, tm] of [
		['print a', '09:00'],
		['print b', '12:00'],
		['print c', '15:00'],
	] as const)
		ids.push((await api(page, 'POST', '/api/items', { title: t, date: d, time: tm })).j.item.id);
	try {
		await page.goto(`/print?from=${d}&to=${plus(d, 6)}`);
		await page.emulateMedia({ media: 'print' });
		const pdf = await page.pdf({ format: 'A4', landscape: true, printBackground: true });
		const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
		expect(pages).toBe(1);
	} finally {
		for (const id of ids) await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#599 a hidden type does not print', async ({ page }) => {
	await signIn(page);
	const d = await day(page);
	const blk = (await api(page, 'POST', '/api/blocks', { label: 'Hidden block probe', type: 'Work', startAt: `${d}T02:00:00Z`, endAt: `${d}T03:00:00Z` })).j.block.id as string; // prettier-ignore
	await api(page, 'PATCH', '/api/me/prefs', { hiddenTypes: ['Work'] });
	try {
		await page.goto(`/print?from=${d}&to=${plus(d, 6)}`);
		await expect(page.getByText('Hidden block probe')).toHaveCount(0);
	} finally {
		await api(page, 'PATCH', '/api/me/prefs', { hiddenTypes: [] });
		await api(page, 'DELETE', `/api/blocks/${blk}`);
	}
});
