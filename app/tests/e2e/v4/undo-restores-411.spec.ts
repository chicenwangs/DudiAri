// Undo puts the right thing back: a dragged date of a series, one Move all to today, a tick on a shared note.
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

const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const toastUndo = (page: Page) => page.locator('.toast').getByRole('button', { name: 'Undo' });

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

for (const [name, url, cell] of [
	['Month', '/?m=2031-03&d=2031-03-12', (d: string) => `[data-date="${d}"]`],
	['Week', '/week?w=2031-03-10', (d: string) => `.fc-daygrid-day[data-date="${d}"]`],
] as const) {
	test(`#757 ${name}: drag one date of a series, then Undo in the message`, async ({ page }) => {
		const title = `series ${name} ${stamp()}`;
		const day = '2031-03-12';
		const next = '2031-03-13';
		const id = (await api(page, 'POST', '/api/items', { title, date: day, rrule: 'FREQ=WEEKLY' })).j.item.id;
		await page.goto(url);
		const chip = page.locator(`${cell(day)} .fc-event`, { hasText: title });
		const from = (await chip.boundingBox())!;
		const to = (await page.locator(cell(next)).first().boundingBox())!;
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 4, { steps: 4 });
		await page.mouse.move(to.x + to.width / 2, from.y + from.height / 2, { steps: 12 });
		await page.mouse.up();
		await expect(page.locator(`${cell(next)} .fc-event`, { hasText: title })).toBeVisible();
		await toastUndo(page).click();
		await expect(page.locator(`${cell(next)} .fc-event`, { hasText: title })).toHaveCount(0);
		await expect(chip).toHaveCount(1);
		expect((await api(page, 'GET', `/api/items/${id}`)).j.item.exdates ?? []).not.toContain(day);
		await api(page, 'DELETE', `/api/items/${id}?scope=all`);
	});
}

test('#735 a double click on Move all to today: one request, and its Undo works', async ({ page }) => {
	const id = (await api(page, 'POST', '/api/items', { title: `slip ${stamp()}`, date: '2020-01-01' })).j.item
		.id;
	let sent = 0;
	page.on('request', (r) => void (r.url().endsWith('/api/items/move-all') && sent++));
	await page.goto('/');
	const all = page.locator('aside.right .slip .all');
	await all.evaluate((b: HTMLElement) => {
		b.click();
		b.click();
	});
	await expect(page.locator('.toast')).toContainText(/Moved [1-9]/);
	await page.waitForLoadState('networkidle');
	expect(sent).toBe(1);
	await toastUndo(page).click();
	await expect.poll(async () => (await api(page, 'GET', `/api/items/${id}`)).j.item.date).toBe('2020-01-01');
	await api(page, 'DELETE', `/api/items/${id}`);
});

test('shared note: Ctrl+Z on a tick undoes that tick, not an older change', async ({ page, browser }) => {
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="0"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	await page.getByRole('button', { name: 'Make invite code' }).click();
	const code = (await page.locator('[role="status"] code').first().innerText()).trim();
	const who = `mate${stamp()}`;
	const other = await (await browser.newContext()).newPage();
	await other.goto('/signup');
	await other.fill('#code', code);
	await other.fill('#nu', who);
	await other.fill('#dn', 'Mate');
	await other.fill('#np', `${PW} 2`);
	await other.fill('#cp', `${PW} 2`);
	await other.getByRole('button', { name: 'Create account' }).click();
	await other.waitForURL((u) => u.pathname === '/');
	await other.getByRole('button', { name: 'Skip tour' }).click();

	const title = `shared ${stamp()}`;
	const items = [{ text: 'milk', checked: false, parentId: null }];
	const note = (await api(page, 'POST', '/api/keep/notes', { type: 'checklist', title, items })).j.note.id;
	const shared = await api(page, 'POST', `/api/shares/note/${note}`, { username: who, permission: 'edit' });
	expect(shared.s).toBeLessThan(300);
	const older = (await api(other, 'POST', '/api/items', { title: 'older', date: '2031-01-15' })).j.item.id;
	const ticked = async () => (await api(other, 'GET', `/api/keep/notes/${note}`)).j.note.items[0].checked;

	await other.goto(`/notes?scope=shared&note=${note}`);
	const box = other.locator('.note[role="dialog"]').getByRole('checkbox').first();
	await box.check();
	await expect.poll(ticked).toBe(true);
	await box.focus();
	const done = other.waitForResponse((r) => r.url().endsWith('/api/undo'));
	await other.keyboard.press('Control+z');
	await done;
	await expect.poll(ticked).toBe(false);
	await expect(box).not.toBeChecked();
	expect((await api(other, 'GET', `/api/items/${older}`)).s).toBe(200);
});
