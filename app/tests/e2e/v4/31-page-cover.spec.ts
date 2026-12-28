// Card 31 (D-V4-47, DESIGN §2.1): an uploaded image becomes a 180 px page cover with hover controls,
// referenced as page_cover so a shared viewer can load it; Remove/Undo and the editor revision stay honest.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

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
		for (const pw of PASSWORDS) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (p: Page, method: string, path: string, body?: unknown) =>
	p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
/** a real 1x1 PNG: the browser must be able to decode the banner */
const PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const png = () => Buffer.from(PNG, 'base64');
/** upload through the page so the request carries the session + origin like the real client */
const uploadFile = (page: Page, name: string) =>
	page.evaluate(
		async ([n, b64]) => {
			const bin = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
			const r = await fetch(`/api/attachments?name=${encodeURIComponent(n as string)}`, {
				method: 'POST',
				headers: { 'content-type': 'image/png' },
				body: bin,
			});
			const j = (await r.json().catch(() => null)) as { attachment?: { id: string } } | null;
			return { status: r.status, id: j?.attachment?.id };
		},
		[name, PNG] as const,
	);
async function mkPage(page: Page, title: string, icon?: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (icon) await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, icon });
	return id;
}
const cover = (page: Page) => page.locator('.cover');
const coverImg = (page: Page) => page.locator('.cover img');
const input = (page: Page) => page.getByLabel('Cover image');
const upload = (page: Page, name = 'cover.png') =>
	input(page).setInputFiles({ name, mimeType: 'image/png', buffer: png() });

async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `cover${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Cover Viewer');
	await p2.fill('#np', 'cover viewer phrase');
	await p2.fill('#cp', 'cover viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 C2 C3 C4 Add cover uploads a png, shows the 180 px banner over the icon, Change/Remove work and Undo restores', async ({
	page,
}) => {
	const id = await mkPage(page, `Cover main ${stamp()}`, '📄');
	await page.goto(`/pages/${id}`);
	const add = page.getByRole('button', { name: 'Add cover' });
	await expect(add).toBeVisible();
	await expect(cover(page)).toHaveCount(0);
	// C1: beside the icon button above the title, >= 24 px
	const addBox = (await add.boundingBox())!;
	const addIcon = (await page.getByRole('button', { name: 'Page icon 📄' }).boundingBox())!;
	expect(addBox.height).toBeGreaterThanOrEqual(24);
	// owner review 2026-12-01: the Add cover row sits under the icon and above the title
	expect(addBox.y).toBeGreaterThanOrEqual(addIcon.y + addIcon.height - 1);
	expect(addBox.y + addBox.height).toBeLessThanOrEqual(
		(await page.getByLabel('Page title').boundingBox())!.y + 1,
	);

	await upload(page, 'first.png');
	await expect(coverImg(page)).toBeVisible();
	await expect(coverImg(page)).toHaveAttribute('alt', '');
	expect(await coverImg(page).evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
	const firstSrc = await coverImg(page).getAttribute('src');
	expect(firstSrc).toMatch(/^\/api\/attachments\/att_/);

	// 180 px, object-fit cover, full column width
	const box = (await cover(page).boundingBox())!;
	const body = (await page.locator('.body').boundingBox())!;
	expect(Math.round(box.height)).toBe(180);
	expect(Math.abs(box.width - (body.width - 112))).toBeLessThanOrEqual(1);
	expect(await coverImg(page).evaluate((n) => getComputedStyle(n).objectFit)).toBe('cover');

	// the 56 px icon overlaps the banner bottom by 28 px; the Add cover entry is gone
	const icon = (await page.getByRole('button', { name: 'Page icon 📄' }).boundingBox())!;
	expect(Math.round(icon.y)).toBe(Math.round(box.y + box.height - 28));
	await expect(add).toHaveCount(0);

	// reload keeps the banner + the page_cover column
	await page.reload();
	await expect(coverImg(page)).toHaveAttribute('src', firstSrc!);
	expect(((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { coverAttachmentId: string } }).page.coverAttachmentId).toBeTruthy(); // prettier-ignore

	// Change cover: second upload, new id, Undo restores the old image
	await cover(page).hover();
	const change = page.getByRole('button', { name: 'Change cover' });
	await expect(change).toBeVisible();
	await expect(page.getByRole('group', { name: 'Page cover' })).toBeVisible();
	expect((await change.boundingBox())!.height).toBeGreaterThanOrEqual(24);
	expect((await page.getByRole('button', { name: 'Remove', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(24); // prettier-ignore
	await change.click();
	await upload(page, 'second.png');
	await expect(coverImg(page)).not.toHaveAttribute('src', firstSrc!);
	const secondSrc = await coverImg(page).getAttribute('src');
	await expect(page.locator('.toast')).toContainText('Cover changed');
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(coverImg(page)).toHaveAttribute('src', firstSrc!);

	// Remove clears the banner and its layout; Undo brings the same image back; focus returns to Add cover
	await cover(page).hover();
	await page.getByRole('button', { name: 'Remove', exact: true }).click();
	await expect(cover(page)).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add cover' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add cover' })).toBeFocused();
	await expect(page.locator('.toast')).toContainText('Cover removed');
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(coverImg(page)).toHaveAttribute('src', firstSrc!);
	expect(secondSrc).not.toBe(firstSrc);
});

test('C9 C10 a cover set between edits does not 409 the editor; a failed PATCH keeps the old cover', async ({
	page,
}) => {
	const name = `Cover editor ${stamp()}`;
	const id = await mkPage(page, name);
	await page.goto(`/pages/${id}`);
	// C9: a title save still in flight must land before the cover PATCH, or it would hand the editor an
	// old revision and the next text save would be a 409
	await page.route('**/api/pages/*', async (route) => {
		const b = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
		if (route.request().method() === 'PATCH' && 'title' in b && !('doc' in b) && !('coverAttachmentId' in b))
			await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	});
	const title = page.getByLabel('Page title');
	await title.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' retitled');
	await page.waitForTimeout(600); // the title timer has fired: its PATCH is in flight and delayed
	await upload(page, 'first.png');
	await expect(coverImg(page)).toBeVisible();
	const firstSrc = await coverImg(page).getAttribute('src');
	await expect(page.locator('.toast')).toContainText('Cover set');
	await page.unroute('**/api/pages/*');

	// the open editor's revision was moved with the cover PATCH: the next text save is not a conflict
	await page.locator('.pm').click();
	await page.keyboard.type('after the cover');
	await expect(page.locator('.pagev .state')).toContainText('Saved');
	await page.reload();
	await expect(coverImg(page)).toHaveAttribute('src', firstSrc!);
	await expect(title).toHaveValue(`${name} retitled`);
	await expect(page.locator('.pm')).toContainText('after the cover');

	// a failed PATCH after a successful upload keeps the old banner and shows the server message
	await page.route('**/api/pages/*', (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"boom","message":"Cover save failed"}}' }) // prettier-ignore
			: route.continue(),
	);
	try {
		await cover(page).hover();
		await page.getByRole('button', { name: 'Change cover' }).click();
		await upload(page, 'failed.png');
		await expect(page.locator('.toast')).toContainText('Cover save failed');
		await expect(coverImg(page)).toHaveAttribute('src', firstSrc!);
	} finally {
		await page.unroute('**/api/pages/*');
	}
});

test('C2 C10 a wrong type is refused before upload, a server refusal is shown, and offline disables the entries', async ({
	page,
}) => {
	const id = await mkPage(page, `Cover errors ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await input(page).setInputFiles({
		name: 'notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('hello'),
	});
	await expect(page.locator('.toast')).toContainText("This file type isn't allowed. Allowed:");
	await expect(cover(page)).toHaveCount(0);

	// an over-limit file is refused before uploading, with the server's own wording
	await input(page).setInputFiles({
		name: 'big.png',
		mimeType: 'image/png',
		buffer: Buffer.concat([png(), Buffer.alloc(26_214_401, 7)]),
	});
	await expect(page.locator('.toast')).toContainText('Files can be up to 25 MB.');
	await expect(cover(page)).toHaveCount(0);

	// the server's upload refusal keeps the old layout and shows its message
	await page.route('**/api/attachments?name=*', (route) =>
		route.request().method() === 'POST'
			? route.fulfill({ status: 413, contentType: 'application/json', body: '{"error":{"code":"quota","message":"This file does not fit"}}' }) // prettier-ignore
			: route.continue(),
	);
	try {
		await upload(page, 'quota.png');
		await expect(page.locator('.toast')).toContainText('This file does not fit');
		await expect(cover(page)).toHaveCount(0);
	} finally {
		await page.unroute('**/api/attachments?name=*');
	}

	await page.context().setOffline(true);
	try {
		await expect(page.getByRole('button', { name: 'Add cover' })).toBeDisabled();
		await page.getByRole('button', { name: 'Page menu' }).click();
		await expect(page.getByText("You're offline")).toBeVisible();
		await expect(input(page)).toBeDisabled();
	} finally {
		await page.context().setOffline(false);
	}
});

test('C1 C6 a view-only share sees the banner but no cover controls; their PATCH is refused', async ({
	page,
	browser,
}) => {
	const id = await mkPage(page, `Cover shared ${stamp()}`);
	const up = await uploadFile(page, 'shared.png');
	expect(up.status).toBe(201);
	const attId = up.id!;
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, coverAttachmentId: attId })).s).toBe(
		200,
	);

	const viewer = await partner(browser, page);
	try {
		expect((await api(page, 'POST', `/api/shares/page/${id}`, { username: viewer.username, permission: 'view' })).s).toBe(200); // prettier-ignore
		await viewer.p.goto(`/pages/${id}`);
		await expect(viewer.p.locator('.cover img')).toBeVisible();
		expect(
			await viewer.p.locator('.cover img').evaluate((n) => (n as HTMLImageElement).naturalWidth),
		).toBeGreaterThan(0); // readable through page access
		await expect(viewer.p.getByRole('button', { name: 'Add cover' })).toHaveCount(0);
		await expect(viewer.p.getByLabel('Cover image')).toHaveCount(0); // no focusable picker on a read-only page
		await expect(viewer.p.getByRole('button', { name: /Change cover|^Remove$/ })).toHaveCount(0);
		const refused = await viewer.p.evaluate(
			async (pid) =>
				(
					await fetch(`/api/pages/${pid}`, {
						method: 'PATCH',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ coverAttachmentId: null }),
					})
				).status,
			id,
		);
		expect(refused).toBe(403);
	} finally {
		await viewer.ctx.close();
	}
});

test('C12 the banner and its controls are tokens in both themes', async ({ page }) => {
	const id = await mkPage(page, `Cover themes ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await upload(page, 'theme.png');
	await expect(coverImg(page)).toBeVisible();
	for (const theme of ['light', 'dark']) {
		await page.locator('html').evaluate((n, t) => n.setAttribute('data-theme', t), theme);
		expect(Math.round((await cover(page).boundingBox())!.height)).toBe(180);
		const bg = await cover(page).evaluate((n) => getComputedStyle(n).backgroundColor);
		expect(bg).toBe(
			await page.evaluate(() => {
				const d = document.createElement('i');
				d.style.color = 'var(--card)';
				document.body.append(d);
				const c = getComputedStyle(d).color;
				d.remove();
				return c;
			}),
		);
		await cover(page).hover();
		await expect(page.getByRole('button', { name: 'Change cover' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
	}
	await page.locator('html').evaluate((n) => n.setAttribute('data-theme', 'light'));
});
