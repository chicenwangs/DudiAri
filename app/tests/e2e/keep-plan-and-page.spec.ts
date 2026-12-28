// 4.3 Keep links: desktop E2E for "Plan this" and "Make page".
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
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

async function newUser(browser: Browser, username: string, displayName: string) {
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await page.goto('/signup');
	await page.fill('#nu', username);
	await page.fill('#dn', displayName);
	await page.fill('#np', `${PW} 2`);
	await page.fill('#cp', `${PW} 2`);
	await page.getByRole('button', { name: 'Create account' }).click();
	await page.waitForURL((u) => u.pathname === '/');
	await page.getByRole('button', { name: 'Skip tour' }).click();
	return { ctx, page };
}

test('Make page moves note to a top-level page and Undo restores it', async ({ page }) => {
	await signIn(page);
	const title = `Bank note ${Date.now()}`;
	const made = await api(page, 'POST', '/api/keep/notes', {
		title,
		body: 'Card stopped working at the petrol station.',
		color: '#FAEDB8',
	});
	expect(made.s).toBe(201);
	const noteId = made.j.note.id as string;

	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	await expect(dlg).toBeVisible();
	await dlg.getByRole('button', { name: 'Plan this', exact: true }).waitFor();
	await dlg.getByRole('button', { name: 'Make page', exact: true }).click();

	// Navigates to the new page and shows toast with Undo
	await expect(page).toHaveURL(/\/pages\/pg_/);
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Note is now a page');
	await expect(page.getByText('Card stopped working at the petrol station.')).toBeVisible();

	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await api(page, 'GET', `/api/keep/notes/${noteId}`)).s).toBe(200);
	const restored = await api(page, 'GET', `/api/keep/notes/${noteId}`);
	expect(restored.j.note.color).toBe('#FAEDB8');
});

test('Make page takes no typing while the page is being made', async ({ page }) => {
	await signIn(page);
	const title = `Slow page ${Date.now()}`;
	expect((await api(page, 'POST', '/api/keep/notes', { title, body: 'first' })).s).toBe(201);
	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	let go = () => {};
	const held = new Promise<void>((r) => (go = r));
	let asked = false;
	await page.route('**/api/keep/notes/*/page', async (route) => {
		const res = await route.fetch();
		asked = true;
		await held;
		await route.fulfill({ response: res });
	});
	await dlg.getByRole('button', { name: 'Make page', exact: true }).click();
	await expect.poll(() => asked).toBe(true);
	// text typed now would be in neither the page nor the note
	await expect(dlg.getByPlaceholder('Title')).toBeDisabled();
	await expect(dlg.locator('fieldset.plain textarea').first()).toBeDisabled();
	go();
	await expect(page).toHaveURL(/\/pages\/pg_/);
});

test('Plan this opens sheet, moves note with checklist tick boxes, and Undo restores it', async ({
	page,
}) => {
	await signIn(page);
	const title = `Plan note ${Date.now()}`;
	const made = await api(page, 'POST', '/api/keep/notes', {
		title,
		type: 'checklist',
		items: [
			{ text: 'Bring card', checked: false, parentId: null },
			{ text: 'Check PIN', checked: true, parentId: null },
		],
	});
	expect(made.s).toBe(201);
	const noteId = made.j.note.id as string;

	await page.goto('/keep');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const dlg = page.getByRole('dialog', { name: title, exact: true });
	await dlg.getByRole('button', { name: 'Plan this', exact: true }).click();

	const sheet = page.getByRole('dialog', { name: `Plan ${title}` });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByText("The note's text becomes the item's notes.")).toBeVisible();
	await sheet.getByRole('button', { name: 'Tomorrow', exact: true }).click();
	await sheet.locator('label.sopt', { hasText: 'Both' }).click();
	await sheet.getByRole('button', { name: /^Move to / }).click();

	const toast = page.locator('.toast');
	await expect(toast).toContainText('Moved out of Keep');
	await expect.poll(async () => (await api(page, 'GET', `/api/keep/notes/${noteId}`)).s).toBe(404);

	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await api(page, 'GET', `/api/keep/notes/${noteId}`)).s).toBe(200);
});

test('Shared note asks confirmation naming grantee before moving', async ({ page, browser }) => {
	await signIn(page);
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="1"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();

	const stamp = Date.now().toString(36);
	const alex = await newUser(browser, `alex${stamp}`, 'Alex');
	try {
		const title = `Shared move ${stamp}`;
		const made = await api(page, 'POST', '/api/keep/notes', { title, body: 'shared text' });
		const noteId = made.j.note.id as string;
		const shared = await api(page, 'POST', `/api/shares/note/${noteId}`, {
			username: `alex${stamp}`,
			permission: 'edit',
		});
		expect(shared.s).toBe(200);

		await page.goto('/keep');
		await page.locator('article.note', { hasText: title }).getByText(title).click();
		const dlg = page.getByRole('dialog', { name: title, exact: true });
		await dlg.getByRole('button', { name: 'Make page', exact: true }).click();

		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Alex will lose this note');
		await confirm.getByRole('button', { name: 'Cancel' }).click();
		// Still in Keep after cancelling
		expect((await api(page, 'GET', `/api/keep/notes/${noteId}`)).s).toBe(200);

		await dlg.getByRole('button', { name: 'Make page', exact: true }).click();
		await expect(confirm).toContainText('Alex will lose this note');
		await confirm.getByRole('button', { name: 'Move note' }).click();
		await expect(page).toHaveURL(/\/pages\/pg_/);
		expect((await api(alex.page, 'GET', `/api/keep/notes/${noteId}`)).s).toBe(404);
	} finally {
		await alex.ctx.close();
	}
});
