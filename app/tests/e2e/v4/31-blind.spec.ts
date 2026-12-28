// Blind tests for card 31 (page cover image) on desktop, from its Done-when lines only:
// C1 (Add cover beside the icon entry above the title, 24 px, hover Change cover · Remove bottom-right, no
// entries view-only), C2 (uploads through POST /api/attachments then PATCH; wrong type / over limit / over quota
// keep the old cover, upload only), C3 (180 px full-width banner, object-fit cover, icon overlap 28 px,
// decorative alt and the name "Page cover", icon stays put without one), C4 (change/remove, focus back, same
// layout as a page that never had one), C6 (view-only banner with no controls, edit can remove, unseen = 404),
// C7 (reload), C9 (Undo restores the cover, next editor save is not a 409), C10 (placeholder/error/offline) and
// C12 (tokens in both themes). No builder test was opened.
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const RESET_PW = 'reset pass phrase 1'; // flow.spec.ts resets jeremy's password earlier in the run
const PREFIX = 'Blind31 ';
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
);

let page: Page;
let partner: Page;
let partnerUser = '';
const made: string[] = [];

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
interface PageDTO {
	id: string;
	title: string;
	icon: string | null;
	coverAttachmentId: string | null;
	revision: number;
	access: string;
}
async function makePage(title: string, icon?: string): Promise<PageDTO> {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.status, JSON.stringify(r.json)).toBe(201);
	const created = (r.json as { page: PageDTO }).page;
	made.push(created.id);
	if (icon) {
		const set = await api(page, 'PATCH', `/api/pages/${created.id}`, { revision: 1, icon });
		expect(set.status, JSON.stringify(set.json)).toBe(200);
		return { ...created, icon };
	}
	return created;
}
const getPage = async (id: string): Promise<PageDTO> =>
	((await api(page, 'GET', `/api/pages/${id}`)).json as { page: PageDTO }).page;
const setCover = async (id: string, coverAttachmentId: string | null) => {
	const r = await api(page, 'PATCH', `/api/pages/${id}`, {
		revision: (await getPage(id)).revision,
		coverAttachmentId,
	});
	expect(r.status, JSON.stringify(r.json)).toBe(200);
};
const share = (id: string, permission: 'view' | 'edit') =>
	api(page, 'POST', `/api/shares/page/${id}`, { username: partnerUser, permission });

const addCover = (p: Page = page) => p.getByRole('button', { name: 'Add cover' });
const cover = (p: Page = page) => p.locator('.body > .cover');
const coverImg = (p: Page = page) => p.locator('.body > .cover img');
const coverGroup = (p: Page = page) => p.getByRole('group', { name: 'Page cover' });
const changeCover = (p: Page = page) => coverGroup(p).getByRole('button', { name: 'Change cover' });
const removeCover = (p: Page = page) => coverGroup(p).getByRole('button', { name: 'Remove' });
const file = (name = 'cover.png', mimeType = 'image/png', buffer = PNG) => ({ name, mimeType, buffer });

/** use an entry point that opens the platform file picker, like a person would */
async function choose(p: Page, entry: Locator, payload = file()) {
	const picker = p.waitForEvent('filechooser');
	await entry.click();
	await (await picker).setFiles(payload);
}
const box = async (l: Locator) => (await l.boundingBox())!;
const opacity = (l: Locator) => l.evaluate((n) => getComputedStyle(n).opacity);
/** a CSS token's rgb in whatever theme is active */
const token = (name: string) =>
	page.evaluate((n) => {
		const probe = document.createElement('span');
		probe.style.color = `var(${n})`;
		document.body.append(probe);
		const c = getComputedStyle(probe).color;
		probe.remove();
		return c;
	}, name);
const theme = (t: 'light' | 'dark') =>
	page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
	page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
	await signIn(page);

	// a partner for the view-only and edit cases. Invite only: the open-sign-up route is capped per IP.
	partnerUser = `b31${Date.now().toString(36).slice(-8)}`;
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
		await expect(page.locator('[role="status"] code').first()).toBeVisible();
		const code = (await page.locator('[role="status"] code').first().innerText()).trim();
		expect(code).toMatch(/^INV-/);

		await partner.goto('/signup');
		await partner.fill('#code', code);
		await partner.fill('#nu', partnerUser);
		await partner.fill('#dn', 'Blind31 partner');
		await partner.fill('#np', PW);
		await partner.fill('#cp', PW);
		await partner.getByRole('button', { name: 'Create account' }).click();
		await partner.waitForURL((u) => u.pathname === '/');
		const skip = partner.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
	} finally {
		await inviteOnly(); // leave the shared e2e DB invite-only, whatever happened
	}
});

test.afterAll(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	await page.context().close();
	await partner.context().close();
});
test.afterEach(async () => {
	for (const id of made.splice(0)) await api(page, 'DELETE', `/api/pages/${id}`);
});

// ---- C1 ----------------------------------------------------------------------------------------------------
test('C1 desktop: Add cover sits beside the icon button above the title at 24 px; a set cover shows hover Change cover · Remove bottom-right; a view-only share gets neither entry', async () => {
	const p = await makePage(PREFIX + 'C1');
	await page.goto(`/pages/${p.id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(PREFIX + 'C1');

	const add = addCover();
	const iconEntry = page.getByRole('button', { name: 'Add icon' });
	await expect(add).toBeVisible();
	await expect(iconEntry).toBeVisible();
	const ab = await box(add);
	const ib = await box(iconEntry);
	expect(ab.width).toBeGreaterThanOrEqual(24);
	expect(ab.height).toBeGreaterThanOrEqual(24);
	// beside card 16's entry, on its line, left of the title
	expect(ab.x).toBeGreaterThanOrEqual(ib.x + ib.width - 1);
	expect(Math.abs(ab.y + ab.height / 2 - (ib.y + ib.height / 2))).toBeLessThan(12);
	const title = await box(page.getByLabel('Page title'));
	// owner review 2026-12-01: the Add icon · Add cover row sits above the title, not beside it
	expect(ab.y + ab.height).toBeLessThanOrEqual(title.y + 1);
	// the empty-state row of DESIGN §2.1: faint, 13 px
	const faint = await page.evaluate(() => {
		const probe = document.createElement('span');
		probe.style.color = 'var(--faint)';
		document.body.append(probe);
		const c = getComputedStyle(probe).color;
		probe.remove();
		return c;
	});
	expect(await add.evaluate((n) => getComputedStyle(n).color)).toBe(faint);
	expect(await add.evaluate((n) => getComputedStyle(n).fontSize)).toBe('13px');
	// empty: no banner yet
	await expect(cover()).toHaveCount(0);

	// set one: the hover controls appear only on hover, bottom-right
	await choose(page, add);
	await expect(coverImg()).toBeVisible(); // the saved cover, not the upload placeholder
	const attachmentId = (await getPage(p.id)).coverAttachmentId!;
	expect(attachmentId).toMatch(/^att_/);
	await expect(add).toHaveCount(0);
	await expect(coverGroup()).toHaveCount(1);
	// not shown until hover (the cover took focus after the save, so blur it and park the pointer away first)
	await page.getByLabel('Page title').click();
	await page.mouse.move(0, 0);
	await expect.poll(() => opacity(coverGroup())).toBe('0');
	await cover().hover();
	await expect.poll(() => opacity(coverGroup())).toBe('1');
	await expect(changeCover()).toBeVisible();
	await expect(removeCover()).toBeVisible();
	for (const b of [await box(changeCover()), await box(removeCover())])
		expect(b.height).toBeGreaterThanOrEqual(24);
	const cb = await box(cover());
	const rb = await box(removeCover());
	expect(cb.x + cb.width - (rb.x + rb.width)).toBeLessThan(40); // right
	expect(cb.y + cb.height - (rb.y + rb.height)).toBeLessThan(40); // bottom

	// view-only: banner only, no entry anywhere
	const viewed = await makePage(PREFIX + 'C1 view');
	await setCover(viewed.id, attachmentId);
	expect((await share(viewed.id, 'view')).status).toBe(200);
	await partner.goto(`/pages/${viewed.id}`);
	await expect(partner.getByText('Shared with you · view only')).toBeVisible();
	await expect(coverImg(partner)).toBeVisible();
	await expect(partner.locator('.coverctl')).toHaveCount(0);
	await expect(partner.locator('.coveradd')).toHaveCount(0);
	await expect(partner.getByRole('button', { name: /Add cover|Change cover|Remove/ })).toHaveCount(0);
});

// ---- C2 ----------------------------------------------------------------------------------------------------
test('C2 desktop: a png uploads through POST /api/attachments then PATCH {coverAttachmentId}; wrong type, over limit and over quota keep the old cover and never reach the picker', async () => {
	const p = await makePage(PREFIX + 'C2');
	await page.goto(`/pages/${p.id}`);

	// the limits the UI reads; the five inline kinds are the only covers
	const limits = (await page.evaluate(async () => (await fetch('/api/attachments')).json())) as {
		maxBytes: number;
		types: string[];
		inlineTypes: string[];
	};
	expect(limits.maxBytes).toBeGreaterThan(0);
	for (const e of ['png', 'jpg', 'jpeg', 'gif', 'webp']) {
		expect(limits.types).toContain(e);
		expect(limits.inlineTypes).toContain(e);
	}
	expect(limits.types).toContain('pdf');
	expect(limits.inlineTypes.sort()).toEqual(['gif', 'jpeg', 'jpg', 'png', 'webp']);
	// upload only: one platform picker for the cover, no library chooser
	await expect(page.getByLabel('Cover image')).toHaveCount(1);
	await expect(page.getByRole('button', { name: /library|existing attachment|choose from/i })).toHaveCount(0);

	const post = page.waitForRequest(
		(r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/attachments',
	);
	const patchReq = page.waitForRequest(
		(r) => r.method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await choose(page, addCover());
	const uploaded = await post;
	expect(new URL(uploaded.url()).searchParams.get('name')).toBe('cover.png');
	expect((await patchReq).postDataJSON()).toEqual({
		coverAttachmentId: expect.stringMatching(/^att_/),
		revision: expect.any(Number),
	});
	await expect(coverImg()).toBeVisible();
	const first = (await getPage(p.id)).coverAttachmentId!;
	expect(first).toMatch(/^att_/);
	const firstSrc = (await coverImg().getAttribute('src'))!;

	// a wrong type: refused client-side with the existing message, no upload, old cover stays
	let posts = 0;
	const count = (r: { method(): string; url(): string }) => {
		if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/attachments') posts++;
	};
	page.on('request', count);
	try {
		await choose(page, changeCover(), file('note.txt', 'text/plain', Buffer.from('not an image')));
		const toast = page.locator('.toast.error');
		await expect(toast).toContainText(/file type isn't allowed/i);
		expect(posts).toBe(0);
		expect((await getPage(p.id)).coverAttachmentId).toBe(first);
		await expect(coverImg()).toHaveAttribute('src', firstSrc);
	} finally {
		page.off('request', count);
	}

	// an over-limit file: the UI reads the same cap and refuses before uploading
	const slowLimit = async (route: Route) => {
		const url = new URL(route.request().url());
		if (route.request().method() === 'GET' && url.pathname === '/api/attachments' && !url.search)
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({ maxBytes: 1048576, types: limits.types, inlineTypes: limits.inlineTypes }),
			});
		else await route.continue();
	};
	await page.route('**/api/attachments**', slowLimit);
	posts = 0;
	page.on('request', count);
	try {
		const big = Buffer.concat([PNG, Buffer.alloc(1_100_000, 7)]);
		await choose(page, changeCover(), file('big.png', 'image/png', big));
		await expect(page.locator('.toast.error')).toContainText(/files can be up to 1 MB/i);
		expect(posts).toBe(0);
		expect((await getPage(p.id)).coverAttachmentId).toBe(first);
	} finally {
		page.off('request', count);
		await page.unroute('**/api/attachments**', slowLimit);
	}

	// over quota: the server's existing message is shown and the old cover is still there
	const quota = async (route: Route) => {
		if (route.request().method() === 'POST')
			await route.fulfill({
				status: 413,
				contentType: 'application/json',
				body: JSON.stringify({
					error: { code: 'quota', message: 'Your files use 2 of 2 MB. Delete some first.' },
				}),
			});
		else await route.continue();
	};
	await page.route('**/api/attachments**', quota);
	try {
		await choose(page, changeCover(), file('quota.png'));
		await expect(page.locator('.toast.error')).toContainText('Your files use 2 of 2 MB. Delete some first.');
		expect((await getPage(p.id)).coverAttachmentId).toBe(first);
		await expect(coverImg()).toHaveAttribute('src', firstSrc);
	} finally {
		await page.unroute('**/api/attachments**', quota);
	}

	// a reload shows the one cover that did get saved
	await page.reload();
	await expect(coverImg()).toHaveAttribute('src', firstSrc);
});

// ---- C3 ----------------------------------------------------------------------------------------------------
test('C3 desktop: 180 px full-width banner, object-fit cover, 56 px icon overlapping by 28 px, decorative alt, the name "Page cover", and the icon back in its old spot without one', async () => {
	const p = await makePage(PREFIX + 'C3', '🎓');
	await page.goto(`/pages/${p.id}`);
	const icon = page.getByRole('button', { name: 'Page icon 🎓' });
	await expect(icon).toBeVisible();
	expect(Math.round((await box(icon)).width)).toBe(56);
	const plainY = (await box(icon)).y; // card 16's place, no banner

	await choose(page, addCover());
	await expect(coverImg()).toBeVisible();

	const cb = await box(cover());
	expect(Math.round(cb.height)).toBe(180);
	// full width of the editor column
	const widths = await page.evaluate(() => {
		const b = document.querySelector('.body')!;
		const s = getComputedStyle(b);
		return {
			body: b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
			cover: document.querySelector('.body > .cover')!.getBoundingClientRect().width,
		};
	});
	expect(Math.round(widths.cover)).toBe(Math.round(widths.body));
	expect(await coverImg().evaluate((n) => getComputedStyle(n).objectFit)).toBe('cover');
	await expect(coverImg()).toHaveAttribute('alt', '');
	// decorative: hidden from the accessibility tree, so the controls carry the name
	expect(await coverImg().getAttribute('aria-label')).toBeNull();
	await expect(coverGroup()).toHaveCount(1);
	await expect(coverGroup()).toHaveAttribute('aria-label', 'Page cover');

	// the 56 px icon overlaps the banner's bottom edge by 28 px
	const ib = await box(icon);
	expect(Math.abs(ib.y - (cb.y + cb.height - 28))).toBeLessThanOrEqual(1);

	// remove: no banner and the icon returns to card 16's place
	await setCover(p.id, null);
	await page.reload();
	await expect(cover()).toHaveCount(0);
	await expect(icon).toBeVisible();
	expect(Math.abs((await box(icon)).y - plainY)).toBeLessThanOrEqual(1);
});

// ---- C4 ----------------------------------------------------------------------------------------------------
test('C4 desktop: Change cover swaps the image for a new id and Remove clears it, controls act in one step, focus returns, and the layout matches a page that never had a cover', async () => {
	const p = await makePage(PREFIX + 'C4', '📚');
	await page.goto(`/pages/${p.id}`);
	const icon = page.getByRole('button', { name: 'Page icon 📚' });
	await expect(icon).toBeVisible();
	const plainY = (await box(icon)).y;

	// set through the entry point
	const setResp = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await choose(page, addCover());
	const first = ((await (await setResp).json()) as { page: PageDTO }).page.coverAttachmentId!;
	await expect(cover()).toBeVisible();
	await expect(cover()).toBeFocused(); // focus returns to the cover area

	// change: a new id, the old image is replaced, focus is back on the cover
	await cover().hover();
	const changeResp = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await choose(page, changeCover(), file('second.png'));
	const changed = (await (await changeResp).json()) as { page: PageDTO };
	expect(changed.page.coverAttachmentId).not.toBe(first);
	expect(changed.page.coverAttachmentId).toMatch(/^att_/);
	await expect(coverImg()).toHaveAttribute('src', `/api/attachments/${changed.page.coverAttachmentId}`);
	await expect(cover()).toBeFocused();
	expect((await getPage(p.id)).coverAttachmentId).toBe(changed.page.coverAttachmentId);

	// remove: banner gone in one step, focus on Add cover, null column
	await cover().hover();
	const removeResp = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await removeCover().click();
	const removed = (await (await removeResp).json()) as { page: PageDTO };
	expect(removed.page.coverAttachmentId).toBeNull();
	await expect(cover()).toHaveCount(0);
	await expect(addCover()).toBeVisible();
	await expect(addCover()).toBeFocused();
	expect((await getPage(p.id)).coverAttachmentId).toBeNull();
	// layout matches a page that never had a cover
	expect(Math.abs((await box(icon)).y - plainY)).toBeLessThanOrEqual(1);
	await expect(page.locator('.body.has-cover')).toHaveCount(0);
});

// ---- C6 ----------------------------------------------------------------------------------------------------
test('C6 desktop: a view-only share sees the banner with no controls and loads the image; an edit share may remove it; unseen ids are 404 and a view-only PATCH is 403', async () => {
	const p = await makePage(PREFIX + 'C6');
	await page.goto(`/pages/${p.id}`);
	await choose(page, addCover());
	await expect(coverImg()).toBeVisible();
	const att = (await getPage(p.id)).coverAttachmentId!;
	expect((await share(p.id, 'view')).status).toBe(200);

	await partner.goto(`/pages/${p.id}`);
	await expect(partner.getByText('Shared with you · view only')).toBeVisible();
	await expect(coverImg(partner)).toBeVisible();
	// the shared viewer can load the file because the page_cover ref maps to page access
	await expect
		.poll(() => coverImg(partner).evaluate((n) => (n as HTMLImageElement).naturalWidth))
		.toBeGreaterThan(0);
	await expect(partner.locator('.coverctl')).toHaveCount(0);
	await expect(partner.getByRole('button', { name: /Change cover|Remove|Add cover/ })).toHaveCount(0);
	// view-only cannot write through the API either
	expect((await api(partner, 'PATCH', `/api/pages/${p.id}`, { coverAttachmentId: null })).status).toBe(403);
	expect((await getPage(p.id)).coverAttachmentId).toBe(att);

	// a page the viewer cannot see is 404, for reading and writing
	const hidden = await makePage(PREFIX + 'C6 hidden');
	expect((await api(partner, 'GET', `/api/pages/${hidden.id}`)).status).toBe(404);
	expect((await api(partner, 'PATCH', `/api/pages/${hidden.id}`, { coverAttachmentId: null })).status).toBe(
		404,
	);

	// an edit share can change/remove
	const editable = await makePage(PREFIX + 'C6 edit');
	await setCover(editable.id, att);
	expect((await share(editable.id, 'edit')).status).toBe(200);
	await partner.goto(`/pages/${editable.id}`);
	await expect(partner.getByText('Shared with you · you can edit')).toBeVisible();
	await expect(cover(partner)).toBeVisible();
	await cover(partner).hover();
	const removed = partner.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${editable.id}`),
	);
	await removeCover(partner).click();
	expect(((await (await removed).json()) as { page: PageDTO }).page.coverAttachmentId).toBeNull();
	expect((await getPage(editable.id)).coverAttachmentId).toBeNull();
});

// ---- C7 ----------------------------------------------------------------------------------------------------
test('C7 desktop: the PATCH response is the updated page, a reload renders the same banner, and an editor save keeps it', async () => {
	const p = await makePage(PREFIX + 'C7');
	await page.goto(`/pages/${p.id}`);
	const resp = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await choose(page, addCover());
	const body = (await (await resp).json()) as { page: PageDTO; undo: { id: string; label: string } };
	expect(body.page.id).toBe(p.id);
	expect(body.page.coverAttachmentId).toMatch(/^att_/);
	expect(body.undo.id).toMatch(/^und_/);
	const att = body.page.coverAttachmentId!;
	const src = `/api/attachments/${att}`;

	await expect(coverImg()).toHaveAttribute('src', src);
	await page.reload();
	await expect(coverImg()).toHaveAttribute('src', src);
	expect((await getPage(p.id)).coverAttachmentId).toBe(att);
	await expect(coverGroup()).toHaveCount(1);

	// a normal body save must not drop it
	await page.getByLabel('Page content').click();
	await page.keyboard.type('Blind31 body after the cover');
	await expect(page.locator('.state')).toHaveText('Saved', { timeout: 15_000 });
	await expect(coverImg()).toHaveAttribute('src', src);
	expect((await getPage(p.id)).coverAttachmentId).toBe(att);
});

// ---- C9 ----------------------------------------------------------------------------------------------------
test('C9 desktop: Undo restores the previous cover after set/change/remove, and the editor next save after the undo is not a 409', async () => {
	const p = await makePage(PREFIX + 'C9');
	await page.goto(`/pages/${p.id}`);
	const editor = page.getByLabel('Page content');
	const toast = page.locator('.toast');
	await editor.click();
	await page.keyboard.type('before the cover');
	await expect(page.locator('.state')).toHaveText('Saved', { timeout: 15_000 });

	// set → Undo → none; the revision is not rolled back
	const setResp = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/pages/${p.id}`),
	);
	await choose(page, addCover());
	const setJson = (await (await setResp).json()) as { page: PageDTO };
	const revAfterSet = setJson.page.revision;
	await expect(toast).toContainText('Cover set');
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(cover()).toHaveCount(0);
	await expect.poll(async () => (await getPage(p.id)).coverAttachmentId).toBeNull();
	expect((await getPage(p.id)).revision).toBe(revAfterSet); // D-V4-22: revision stays
	// the open editor's next save uses that revision and succeeds
	await editor.click();
	await page.keyboard.type(' and after the cover undo');
	await expect(page.locator('.state')).toHaveText('Saved', { timeout: 15_000 });
	await expect(page.getByText(/Changed elsewhere/)).toHaveCount(0);

	// set A, change to B, Undo → A is back
	await choose(page, addCover());
	await expect(toast).toContainText('Cover set');
	const a = (await getPage(p.id)).coverAttachmentId!;
	expect(a).toMatch(/^att_/);
	await cover().hover();
	await choose(page, changeCover(), file('b.png'));
	await expect(toast).toContainText('Cover changed');
	const b = (await getPage(p.id)).coverAttachmentId!;
	expect(b).not.toBe(a);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(coverImg()).toHaveAttribute('src', `/api/attachments/${a}`);
	expect((await getPage(p.id)).coverAttachmentId).toBe(a);

	// remove, Undo → A is back
	await cover().hover();
	await removeCover().click();
	await expect(toast).toContainText('Cover removed');
	await expect(cover()).toHaveCount(0);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(coverImg()).toHaveAttribute('src', `/api/attachments/${a}`);
	expect((await getPage(p.id)).coverAttachmentId).toBe(a);

	// the next editor save after the last undo still saves
	await editor.click();
	await page.keyboard.type(' and after the remove undo');
	await expect(page.locator('.state')).toHaveText('Saved', { timeout: 15_000 });
	await expect(page.getByText(/Changed elsewhere/)).toHaveCount(0);
});

// ---- C10 ---------------------------------------------------------------------------------------------------
test('C10 desktop: the loading placeholder is --ground with no spinner, a failed upload/PATCH keeps the old cover with the server message, and offline disables the entries with the helper', async () => {
	const p = await makePage(PREFIX + 'C10');
	await page.goto(`/pages/${p.id}`);

	// loading: the placeholder shows while the upload runs, no spinner
	const slow = async (route: Route) => {
		const url = new URL(route.request().url());
		if (route.request().method() === 'GET' && url.pathname === '/api/attachments' && !url.search)
			await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	};
	await page.route('**/api/attachments**', slow);
	try {
		await choose(page, addCover());
		const ph = page.locator('.coverph');
		await expect(ph).toBeVisible();
		await expect(ph).toContainText('Uploading…');
		expect(await ph.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await token('--ground'));
		await expect(page.locator('[role="progressbar"], .spinner')).toHaveCount(0);
		await expect(coverImg()).toBeVisible({ timeout: 15_000 });
	} finally {
		await page.unroute('**/api/attachments**', slow);
	}
	const att = (await getPage(p.id)).coverAttachmentId!;

	// a failed upload keeps the old cover and shows the server message
	const failUpload = async (route: Route) => {
		if (route.request().method() === 'POST')
			await route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: { code: 'boom', message: 'Blind31 upload failed.' } }),
			});
		else await route.continue();
	};
	await page.route('**/api/attachments**', failUpload);
	try {
		await choose(page, changeCover(), file('fail.png'));
		const alert = page.locator('.toast.error');
		await expect(alert).toHaveAttribute('role', 'alert');
		await expect(alert).toContainText('Blind31 upload failed.');
		expect((await getPage(p.id)).coverAttachmentId).toBe(att);
		await expect(coverImg()).toHaveAttribute('src', `/api/attachments/${att}`);
	} finally {
		await page.unroute('**/api/attachments**', failUpload);
	}

	// a failed PATCH keeps it too
	const failPatch = (route: Route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'boom', message: 'Blind31 save failed.' } }),
				})
			: route.continue();
	await page.route(`**/api/pages/${p.id}`, failPatch);
	try {
		await cover().hover();
		await removeCover().click();
		await expect(page.locator('.toast.error')).toContainText('Blind31 save failed.');
		expect((await getPage(p.id)).coverAttachmentId).toBe(att);
		await expect(cover()).toBeVisible();
	} finally {
		await page.unroute(`**/api/pages/${p.id}`, failPatch);
	}

	// offline: the entries are disabled and carry the helper
	await setCover(p.id, null);
	await page.reload();
	await expect(addCover()).toBeVisible();
	await page.context().setOffline(true);
	try {
		await expect(addCover()).toBeDisabled();
		await expect(addCover()).toHaveAttribute('title', "You're offline");
	} finally {
		await page.context().setOffline(false);
	}
	await expect(addCover()).toBeEnabled();
	// with a cover, the hover controls are disabled too
	await setCover(p.id, att);
	await page.reload();
	await page.context().setOffline(true);
	try {
		await cover().hover();
		await expect(changeCover()).toBeDisabled();
		await expect(removeCover()).toBeDisabled();
		await expect(changeCover()).toHaveAttribute('title', "You're offline");
	} finally {
		await page.context().setOffline(false);
	}
});

// ---- C12 ---------------------------------------------------------------------------------------------------
test('C12 desktop: the banner sits on --card, its placeholder on --ground and the control borders on --rule, in light and dark', async () => {
	const p = await makePage(PREFIX + 'C12', '🎓');
	// the account's stored theme is what hydration applies: set the pref before the load, never by DOM first
	const pref = await api(page, 'PATCH', '/api/me/prefs', { themeMode: 'light' });
	expect(pref.status, JSON.stringify(pref.json)).toBe(200);
	await page.goto(`/pages/${p.id}`);
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	const seen: Record<string, string> = {};

	const readMode = async (mode: 'light' | 'dark') => {
		const card = await token('--card');
		const ground = await token('--ground');
		const rule = await token('--rule');
		seen[mode] = card;

		// the placeholder first (no cover yet): --ground
		const slow = async (route: Route) => {
			const url = new URL(route.request().url());
			if (route.request().method() === 'GET' && url.pathname === '/api/attachments' && !url.search)
				await new Promise((r) => setTimeout(r, 1200));
			await route.continue();
		};
		await page.route('**/api/attachments**', slow);
		try {
			await choose(page, addCover());
			const ph = page.locator('.coverph');
			await expect(ph).toBeVisible();
			await expect.poll(() => ph.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(ground);
			await expect(coverImg()).toBeVisible({ timeout: 15_000 });
		} finally {
			await page.unroute('**/api/attachments**', slow);
		}

		// the banner itself: --card; its controls: --card on --rule; the geometry is unchanged
		await expect(cover()).toBeVisible();
		await expect.poll(() => cover().evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(card);
		await cover().hover();
		await expect(coverGroup()).toBeVisible();
		for (const b of [changeCover(), removeCover()]) {
			await expect.poll(() => b.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(card);
			await expect.poll(() => b.evaluate((n) => getComputedStyle(n).borderTopColor)).toBe(rule);
		}
		const cb = await box(cover());
		expect(Math.round(cb.height)).toBe(180);
		if (mode === 'light') {
			const icon = page.getByRole('button', { name: 'Page icon 🎓' });
			expect(Math.abs((await box(icon)).y - (cb.y + cb.height - 28))).toBeLessThanOrEqual(1);
		}
	};

	await readMode('light');

	// back to no cover for the dark pass; the stored pref is still light, so this reload cannot race
	await setCover(p.id, null);
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expect(addCover()).toBeVisible();

	// hydration is done and the stored mode is a fixed light: a DOM flip to dark cannot be overwritten
	await theme('dark');
	await page.waitForTimeout(600); // tokens cross-fade into the dark card
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	expect(await token('--card')).not.toBe(seen.light); // the tokens really flipped
	await readMode('dark');

	expect(seen.light).not.toBe(seen.dark); // the card really follows the theme
	await theme('light');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
