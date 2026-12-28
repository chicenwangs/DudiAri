// 4.1.1 page saves: title, text, icon and cover share one save line per page
// (#665 #743 #744 #777, old tab, lost reply, save marks).
import { expect, test, type Page, type Request, type Route } from '@playwright/test';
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

type Pg = {
	title: string;
	revision: number;
	icon: string | null;
	coverAttachmentId: string | null;
	doc: unknown;
};
const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);
const made: string[] = [];
async function mkPage(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	made.push(id);
	return id;
}
async function open(page: Page, title: string) {
	const id = await mkPage(page, title);
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
	return id;
}
const server = async (page: Page, id: string) =>
	((await api(page, 'GET', `/api/pages/${id}`)).j as { page: Pg }).page;
const serverText = async (page: Page, id: string) => JSON.stringify((await server(page, id)).doc);
const titleBox = (page: Page) => page.getByLabel('Page title');
const bar = (page: Page) => page.locator('.pagev .state');
async function typeTitle(page: Page, more: string) {
	await titleBox(page).click();
	await page.keyboard.press('End');
	await page.keyboard.type(more);
}
async function typeText(page: Page, t: string) {
	await page.locator('.pm').click();
	await page.keyboard.type(t);
}
async function menuClick(page: Page, name: string) {
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name }).click();
}
/** intercept this page's PATCHes that carry `field` */
const onPatch = (page: Page, id: string, field: string, h: (route: Route, n: number) => unknown) => {
	let n = 0;
	return page.route(`**/api/pages/${id}`, async (route) => {
		const req = route.request();
		if (req.method() === 'PATCH' && field in (req.postDataJSON() as object)) await h(route, ++n);
		else await route.fallback();
	});
};
const fail500 = (route: Route) =>
	route.fulfill({
		status: 500,
		contentType: 'application/json',
		body: '{"error":{"code":"boom","message":"boom"}}',
	});
const isPatch = (req: Request, field: string) =>
	req.method() === 'PATCH' && (req.postData() ?? '').includes(`"${field}"`);
const patched = (page: Page, field: string) => page.waitForResponse((r) => isPatch(r.request(), field));
const gate = () => {
	let release!: () => void;
	const done = new Promise<void>((r) => (release = r));
	return { done, release };
};

test.beforeEach(async ({ page }) => {
	made.length = 0;
	await signIn(page);
});
test.afterEach(async ({ page, context }) => {
	await context.setOffline(false);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	for (const id of made) await api(page, 'DELETE', `/api/pages/${id}`);
});

test('#665 a title reply does not mark newer typing as saved', async ({ page }) => {
	const id = await open(page, 'Held');
	const first = gate();
	const second = gate();
	const fetched = gate();
	const arrived = gate();
	await onPatch(page, id, 'title', async (route, n) => {
		if (n === 1) {
			const response = await route.fetch();
			fetched.release();
			await first.done;
			return route.fulfill({ response });
		}
		arrived.release();
		await second.done;
		await route.continue();
	});
	await typeTitle(page, ' one');
	await fetched.done;
	await page.keyboard.type(' two');
	first.release();
	await arrived.done; // the second save starts only after the first reply was handled
	expect.soft(await bar(page).innerText(), 'bar while " two" is unsaved').not.toContain('Saved');
	const asked = page.waitForEvent('dialog', { timeout: 3000 }).catch(() => null);
	await page.evaluate(() => void setTimeout(() => location.reload()));
	const dialog = await asked;
	expect(dialog?.type(), 'reload with an unsaved title must ask first').toBe('beforeunload');
	await dialog!.dismiss();
	second.release();
	await expect.poll(async () => (await server(page, id)).title).toBe('Held one two');
});

test('#743 Move to Trash right after typing keeps the new title', async ({ page }) => {
	await open(page, 'Trash me');
	const id = made[0]!;
	await typeTitle(page, ' renamed');
	const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
	await menuClick(page, 'Move to Trash');
	const { batch } = (await (await deleted).json()) as { batch: string };
	await page.waitForTimeout(1500); // past the title debounce: nothing late may rescue the restored page
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	expect((await server(page, id)).title).toBe('Trash me renamed');
});

test('#743 Archive right after typing keeps the new title', async ({ page }) => {
	const id = await open(page, 'Archive me');
	await typeTitle(page, ' renamed');
	const archived = page.waitForResponse((r) => r.url().endsWith(`/api/pages/${id}/archive`));
	await menuClick(page, 'Archive');
	expect((await archived).status()).toBe(200);
	await expect.poll(async () => (await server(page, id)).title).toBe('Archive me renamed');
	await page.reload();
	await expect(titleBox(page)).toHaveValue('Archive me renamed');
});

test('#743 a title that cannot be saved asks before Trash, not after', async ({ page }) => {
	const id = await open(page, 'Stuck');
	await onPatch(page, id, 'title', fail500);
	let deletes = 0;
	page.on('request', (r) => void (r.method() === 'DELETE' && deletes++));
	await typeTitle(page, ' typed');
	await menuClick(page, 'Move to Trash');
	const ask = page.getByRole('alertdialog');
	await expect(ask).toBeVisible();
	expect(deletes, 'DELETE sent before the question').toBe(0);
	await ask.getByRole('button', { name: /^(Stay|Cancel)$/ }).click();
	await expect(ask).toHaveCount(0);
	expect(deletes).toBe(0);
	await expect(titleBox(page)).toHaveValue('Stuck typed');
	await menuClick(page, 'Move to Trash');
	await ask.locator('button[type=submit]').click();
	await expect(page).toHaveURL(/\/pages$/);
	await expect(ask).toHaveCount(0);
	expect(deletes).toBe(1);
});

test('#777 slow title save, then typing in the text: both saved, no conflict', async ({ page }) => {
	const id = await open(page, 'Slow');
	await page.route(`**/api/pages/${id}`, async (route) => {
		if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 1500));
		await route.fallback();
	});
	const statuses: number[] = [];
	page.on('response', (r) => void (r.request().method() === 'PATCH' && statuses.push(r.status())));
	await page.evaluate(() => {
		new MutationObserver(() => {
			if (document.body.textContent?.includes('Changed elsewhere')) document.body.dataset.conflict = '1';
		}).observe(document.body, { subtree: true, childList: true, characterData: true });
	});
	await typeTitle(page, ' title');
	await page.waitForTimeout(600); // the title PATCH is now in flight
	await typeText(page, 'body words');
	await expect.poll(() => statuses.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
	expect(statuses).not.toContain(409);
	await expect(bar(page)).toHaveText('Saved');
	await expect(page.locator('body')).not.toHaveAttribute('data-conflict', '1');
	expect((await server(page, id)).title).toBe('Slow title');
	expect(await serverText(page, id)).toContain('body words');
});

const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64',
);
const upload = (page: Page) =>
	page.getByLabel('Cover image').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG });
/** a client-side navigation, as any in-app link does */
async function visit(page: Page, id: string, title: string) {
	await page.evaluate((href) => {
		const a = Object.assign(document.createElement('a'), { href });
		document.body.append(a);
		a.click();
		a.remove();
	}, `/pages/${id}`);
	await expect(titleBox(page)).toHaveValue(title);
}
async function slowUpload(page: Page) {
	const g = gate();
	await page.route('**/api/attachments?name=*', async (route) => {
		await g.done;
		await route.continue();
	});
	const started = page.waitForRequest('**/api/attachments?name=*');
	await upload(page);
	await started;
	return g;
}

test('#744 a slow cover upload stays with its page after leaving it', async ({ page }) => {
	const b = await mkPage(page, 'Cover B');
	const a = await open(page, 'Cover A');
	const g = await slowUpload(page);
	await visit(page, b, 'Cover B');
	await expect.soft(page.locator('.cover.loading'), 'B shows the busy state').toHaveCount(0);
	const sent = page.waitForRequest((r) => isPatch(r, 'coverAttachmentId'));
	g.release();
	expect((await sent).url()).toContain(a);
	await expect.poll(async () => (await server(page, a)).coverAttachmentId).toBeTruthy();
	expect((await server(page, b)).coverAttachmentId).toBeNull();
});

test('#744 leaving and coming back during the upload: cover lands, typing still saves', async ({ page }) => {
	const b = await mkPage(page, 'Back B');
	const a = await open(page, 'Back A');
	const g = await slowUpload(page);
	await visit(page, b, 'Back B');
	await visit(page, a, 'Back A');
	const sent = patched(page, 'coverAttachmentId');
	g.release();
	expect((await sent).status()).toBe(200);
	await expect(page.locator('.cover img')).toBeVisible();
	await typeText(page, 'after return');
	await expect(bar(page)).toHaveText('Saved');
	expect(await serverText(page, a)).toContain('after return');
});

/** tab 1 is open at an old revision: the text then changes elsewhere */
async function staleTab(page: Page) {
	const id = await open(page, 'Old tab');
	const { revision } = await server(page, id);
	const doc = {
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'newer elsewhere' }] }],
	};
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { doc, revision })).s).toBe(200);
	return id;
}
async function oldTextMustNotWin(page: Page, id: string) {
	await typeText(page, 'old tab words');
	await expect.soft(bar(page)).toContainText('Changed elsewhere');
	expect(await serverText(page, id)).toContain('newer elsewhere');
}

test('old tab: picking an icon does not let old text overwrite newer text', async ({ page }) => {
	const id = await staleTab(page);
	await page.getByRole('button', { name: 'Add icon' }).click();
	const sent = patched(page, 'icon');
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await picker.getByRole('group', { name: 'Emoji' }).getByRole('button').first().click();
	await sent;
	await oldTextMustNotWin(page, id);
});

test('old tab: adding a cover does not let old text overwrite newer text', async ({ page }) => {
	const id = await staleTab(page);
	const sent = patched(page, 'coverAttachmentId');
	await upload(page);
	await sent;
	await oldTextMustNotWin(page, id);
});

test('lost reply to a title save: Retry ends in Saved, not a conflict', async ({ page }) => {
	const id = await open(page, 'Lost');
	await onPatch(page, id, 'title', async (route, n) => {
		if (n > 1) return route.continue();
		await route.fetch();
		await route.abort();
	});
	await typeTitle(page, ' reply');
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(bar(page)).toHaveText('Saved');
	await typeText(page, 'text after');
	await expect.poll(() => serverText(page, id)).toContain('text after');
	await expect(bar(page)).toHaveText('Saved');
});

test('a failed title save stays marked after the text saves', async ({ page }) => {
	const id = await open(page, 'Mark title');
	await onPatch(page, id, 'title', fail500);
	await typeTitle(page, ' x');
	await expect(bar(page)).toContainText('Save failed');
	const sent = patched(page, 'doc');
	await typeText(page, 'fine text');
	expect((await sent).status()).toBe(200);
	await page.waitForTimeout(500); // let the reply reach the bar
	await expect(bar(page)).toContainText('Save failed · Retry');
});

test('a failed text save stays marked while the title still saves', async ({ page }) => {
	const id = await open(page, 'Mark text');
	await onPatch(page, id, 'doc', fail500);
	await typeText(page, 'stuck text');
	await expect(bar(page)).toContainText('Save failed');
	await typeTitle(page, ' x');
	await expect.poll(async () => (await server(page, id)).title).toBe('Mark text x');
	await page.waitForTimeout(500); // let the reply reach the bar
	await expect(bar(page)).toContainText('Save failed · Retry');
});

test('old tab: a failed save of an unchanged title does not let old text win', async ({ page }) => {
	const id = await open(page, 'Unchanged');
	await onPatch(page, id, 'title', (route, n) => (n === 1 ? route.abort() : route.continue()));
	await typeTitle(page, 'x');
	await page.keyboard.press('Backspace');
	await expect(bar(page)).toContainText('Save failed');
	const { revision } = await server(page, id);
	const doc = {
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'newer elsewhere' }] }],
	};
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { doc, revision })).s).toBe(200);
	await oldTextMustNotWin(page, id);
});

async function pickFirstIcon(page: Page) {
	await page.getByRole('button', { name: 'Add icon' }).click();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await picker.getByRole('group', { name: 'Emoji' }).getByRole('button').first().click();
	await expect(picker).toHaveCount(0);
}
/** hold this page's first PATCH of `field` until released */
async function holdPatch(page: Page, id: string, field: string) {
	const held = gate();
	const arrived = gate();
	await onPatch(page, id, field, async (route) => {
		arrived.release();
		await held.done;
		await route.continue();
	});
	return { arrived: arrived.done, release: held.release };
}

for (const [what, field, change] of [
	['cover', 'coverAttachmentId', upload],
	['icon', 'icon', pickFirstIcon],
] as const) {
	test(`leaving and coming back during a slow ${what} save: typing still saves`, async ({ page }) => {
		const b = await mkPage(page, `Away ${what}`);
		const a = await open(page, `Home ${what}`);
		const slow = await holdPatch(page, a, field);
		await change(page);
		await slow.arrived;
		await visit(page, b, `Away ${what}`);
		await visit(page, a, `Home ${what}`);
		const sent = patched(page, field);
		slow.release();
		expect((await sent).status()).toBe(200);
		const saved = patched(page, 'doc');
		await typeText(page, 'after return');
		expect.soft((await saved).status(), 'text PATCH').toBe(200);
		await expect.soft(bar(page)).toHaveText('Saved');
		expect(await serverText(page, a)).toContain('after return');
	});
}

test('Trash asks when the text typed during a save then fails to save', async ({ page }) => {
	const id = await open(page, 'Second save');
	const held = gate();
	const arrived = gate();
	await onPatch(page, id, 'doc', async (route, n) => {
		if (n > 1) return fail500(route);
		arrived.release();
		await held.done;
		await route.continue();
	});
	let deletes = 0;
	page.on('request', (r) => void (r.method() === 'DELETE' && deletes++));
	await typeText(page, 'one');
	await arrived.done;
	await page.keyboard.type(' two');
	await page.waitForTimeout(800); // past the 600 ms text debounce: its save is now queued behind the first
	await menuClick(page, 'Move to Trash');
	held.release();
	await expect.soft(page.getByRole('alertdialog')).toBeVisible();
	expect(deletes, 'DELETE sent without asking').toBe(0);
});

test('Move to Trash during a slow icon save keeps the icon', async ({ page }) => {
	const id = await open(page, 'Icon trash');
	const slow = await holdPatch(page, id, 'icon');
	await pickFirstIcon(page);
	await slow.arrived;
	const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
	await menuClick(page, 'Move to Trash');
	// give a DELETE that does not wait for the icon the time to overtake it; a waiting one stays unsent
	await Promise.race([deleted, page.waitForTimeout(1000)]);
	const sent = patched(page, 'icon');
	slow.release();
	expect.soft((await sent).status(), 'icon PATCH').toBe(200);
	const { batch } = (await (await deleted).json()) as { batch: string };
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	expect((await server(page, id)).icon).toBeTruthy();
});

const undoToast = (page: Page) => page.locator('.toast').getByRole('button', { name: 'Undo' });
/** click the toast's Undo; the server must accept it */
async function toastUndo(page: Page) {
	const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'));
	await undoToast(page).click();
	const r = await undone;
	expect.soft(await r.text(), 'undo reply').not.toContain('safely');
	expect(r.status(), 'undo status').toBe(200);
}

for (const [what, type, typed] of [
	[
		'title',
		(page: Page) => typeTitle(page, ' typed'),
		async (page: Page, id: string) => (await server(page, id)).title,
	],
	['text', (page: Page) => typeText(page, 'typed'), serverText],
] as const) {
	test(`Undo brings back a cover removed right after typing in the ${what}`, async ({ page }) => {
		const id = await open(page, `Undo cover ${what}`);
		const added = patched(page, 'coverAttachmentId');
		await upload(page);
		await added;
		await page.reload(); // drops the "Cover added" toast
		await page.waitForLoadState('networkidle');
		const before = (await server(page, id)).coverAttachmentId;
		expect(before).toBeTruthy();
		await page.locator('.cover').hover();
		await type(page);
		await page.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(page.locator('.cover')).toHaveCount(0);
		await expect.poll(() => typed(page, id)).toContain('typed');
		await toastUndo(page);
		await expect.poll(async () => (await server(page, id)).coverAttachmentId).toBe(before);
	});
}

test('Undo brings back the icon changed right after typing in the text', async ({ page }) => {
	const id = await mkPage(page, 'Undo icon');
	const { revision } = await server(page, id);
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { icon: '🧪', revision })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
	await typeText(page, 'typed');
	await page.getByRole('button', { name: 'Page icon 🧪' }).click();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await picker.getByRole('group', { name: 'Emoji' }).getByRole('button').first().click();
	await expect.poll(async () => (await server(page, id)).icon).not.toBe('🧪');
	await expect.poll(() => serverText(page, id)).toContain('typed');
	await toastUndo(page);
	await expect.poll(async () => (await server(page, id)).icon).toBe('🧪');
});

/** the next text save is stored but its reply is lost; Retry must end in Saved */
async function lostTextThenRetry(page: Page, id: string) {
	await onPatch(page, id, 'doc', async (route, n) => {
		if (n > 1) return route.continue();
		await route.fetch();
		await route.abort();
	});
	await typeText(page, 'after undo');
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(bar(page)).toHaveText('Saved');
	expect(await serverText(page, id)).toContain('after undo');
}

test('after undoing an icon, a lost reply to a text save is not a conflict', async ({ page }) => {
	const id = await open(page, 'Undone icon');
	await pickFirstIcon(page);
	await toastUndo(page);
	await expect(page.getByRole('button', { name: 'Add icon' })).toBeVisible(); // the page was refreshed
	await lostTextThenRetry(page, id);
});

test('after undoing a rename, a lost reply to a text save is not a conflict', async ({ page }) => {
	const id = await open(page, 'Undone name');
	await typeTitle(page, ' renamed');
	await expect(bar(page)).toHaveText('Saved');
	// the editor owns Ctrl+Z on a page (D-V4-22): undo through the API, then any action that refreshes the page
	expect((await api(page, 'POST', '/api/undo', {})).s).toBe(200);
	await page.getByRole('button', { name: 'Pin', exact: true }).click();
	await expect(titleBox(page)).toHaveValue('Undone name');
	await lostTextThenRetry(page, id);
});

test('Move to Trash while an icon waits for slow text keeps both', async ({ page }) => {
	const id = await open(page, 'Icon behind text');
	const text = await holdPatch(page, id, 'doc');
	const icon = await holdPatch(page, id, 'icon');
	await typeText(page, 'typed first');
	await pickFirstIcon(page);
	await text.arrived;
	const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
	await menuClick(page, 'Move to Trash');
	const sent = patched(page, 'icon');
	text.release();
	await icon.arrived;
	// give a DELETE that does not wait for the icon the time to overtake it; a waiting one stays unsent
	await Promise.race([deleted, page.waitForTimeout(1000)]);
	icon.release();
	expect.soft((await sent).status(), 'icon PATCH').toBe(200);
	const { batch } = (await (await deleted).json()) as { batch: string };
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	expect((await server(page, id)).icon, 'icon').toBeTruthy();
	expect(await serverText(page, id)).toContain('typed first');
});

/** every dialog is recorded and dismissed: a beforeunload means the page tried to load again */
function dialogs(page: Page) {
	const seen: string[] = [];
	page.on('dialog', (d) => {
		seen.push(d.type());
		void d.dismiss();
	});
	return seen;
}

test('offline: an icon pick keeps the unsaved text, and Retry saves it', async ({ page, context }) => {
	const id = await open(page, 'Offline icon');
	const seen = dialogs(page);
	await context.setOffline(true);
	await typeText(page, 'offline words');
	await pickFirstIcon(page);
	await expect(bar(page)).toContainText('Save failed');
	await page.waitForTimeout(1000); // time for a refresh that should not happen
	expect(seen).toEqual([]);
	await expect(page.locator('.pm')).toContainText('offline words');
	await context.setOffline(false);
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(bar(page)).toHaveText('Saved');
	expect(await serverText(page, id)).toContain('offline words');
});

const removeCoverClick = async (page: Page) => {
	await page.locator('.cover').hover();
	await page.getByRole('button', { name: 'Remove', exact: true }).click();
};
for (const [what, change] of [
	['an icon pick', pickFirstIcon],
	['a cover removal', removeCoverClick],
] as const) {
	test(`${what} on a page trashed elsewhere keeps the unsaved text on screen`, async ({ page }) => {
		const id = await open(page, 'Gone');
		const added = patched(page, 'coverAttachmentId');
		await upload(page);
		await added;
		await page.reload();
		await page.waitForLoadState('networkidle');
		if (what === 'an icon pick') await expect(page.getByRole('button', { name: 'Add icon' })).toBeVisible();
		await onPatch(page, id, 'doc', (route, n) => (n === 1 ? route.abort() : route.continue()));
		await typeText(page, 'unsaved words');
		await expect(bar(page)).toContainText('Save failed');
		expect((await api(page, 'DELETE', `/api/pages/${id}`)).s).toBe(200);
		const answered = page.waitForResponse((r) => r.request().method() === 'PATCH');
		await change(page);
		expect((await answered).status()).toBe(404);
		await page.waitForTimeout(1000); // time for a refresh that should not happen
		await expect(page.locator('.pm')).toContainText('unsaved words');
	});
}

test('an icon save with no answer does not refresh the page', async ({ page }) => {
	const id = await open(page, 'No answer');
	await onPatch(page, id, 'icon', (route) => route.abort());
	let loads = 0;
	page.on('request', (r) => void (r.url().includes('__data.json') && loads++));
	const failed = page.waitForEvent('requestfailed');
	await pickFirstIcon(page);
	await failed;
	await page.waitForTimeout(1000); // time for a refresh that should not happen
	expect(loads).toBe(0);
});

test('an icon save that fails after text was typed does not refresh it away', async ({ page }) => {
	const id = await open(page, 'Late failure');
	const slow = await holdPatch(page, id, 'icon');
	await pickFirstIcon(page);
	await slow.arrived;
	expect((await api(page, 'DELETE', `/api/pages/${id}`)).s).toBe(200);
	await typeText(page, 'typed meanwhile');
	const answered = patched(page, 'icon');
	slow.release();
	expect((await answered).status()).toBe(404);
	await page.waitForTimeout(1000); // time for a refresh that should not happen
	await expect(page.locator('.pm')).toContainText('typed meanwhile');
});

for (const [action, isIt] of [
	['Move to Trash', (r: Request) => r.method() === 'DELETE'],
	['Archive', (r: Request) => r.url().endsWith('/archive')],
] as const) {
	for (const clicks of [1, 2]) {
		test(`${action} clicked ${clicks}x during slow saves: one request, and what was typed meanwhile is saved`, async ({
			page,
		}) => {
			const id = await open(page, 'Twice');
			const gates = [gate(), gate()];
			const arrived = [gate(), gate()];
			await onPatch(page, id, 'doc', async (route, n) => {
				arrived[n - 1]?.release();
				await gates[n - 1]?.done;
				await route.continue();
			});
			let sent = 0;
			page.on('request', (r) => void (isIt(r) && sent++));
			await typeText(page, 'one');
			await arrived[0]!.done;
			const answered = page.waitForResponse((r) => isIt(r.request()));
			for (let i = 0; i < clicks; i++) await menuClick(page, action);
			await typeText(page, ' two');
			gates[0]!.release();
			await arrived[1]!.done;
			await page.keyboard.type(' three');
			gates[1]!.release();
			const reply = (await (await answered).json()) as { batch?: string };
			await page.waitForTimeout(1500); // past the text debounce: a second request or a late save has happened
			expect.soft(sent, 'requests').toBe(1);
			if (reply.batch)
				expect((await api(page, 'POST', `/api/pages/trash/${reply.batch}/restore`)).s).toBe(200);
			expect(await serverText(page, id)).toContain('one two three');
		});
	}
}

test('Move to Trash saves a title typed while the first title save ran', async ({ page }) => {
	const id = await open(page, 'Late title');
	const slow = await holdPatch(page, id, 'title');
	const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
	await typeTitle(page, ' one');
	await menuClick(page, 'Move to Trash');
	await slow.arrived;
	await typeTitle(page, ' two');
	slow.release();
	const { batch } = (await (await deleted).json()) as { batch: string };
	expect((await api(page, 'POST', `/api/pages/trash/${batch}/restore`)).s).toBe(200);
	expect((await server(page, id)).title).toBe('Late title one two');
});

test('#665 typing back to a title that is still being saved is not Saved yet, and a reload asks', async ({
	page,
}) => {
	const id = await open(page, 'Back');
	const gates = [gate(), gate(), gate()];
	const arrived = [gate(), gate(), gate()];
	await onPatch(page, id, 'title', async (route, n) => {
		arrived[n - 1]?.release();
		await gates[n - 1]?.done;
		await route.continue();
	});
	await typeTitle(page, 'a');
	await arrived[0]!.done;
	await page.keyboard.type('b');
	await page.waitForTimeout(700); // past the title debounce: the second save is queued
	await page.keyboard.press('Backspace');
	gates[0]!.release();
	await arrived[1]!.done; // so the first save has landed
	await expect.soft(bar(page)).toHaveText('Saving…');
	const asked = page.waitForEvent('dialog', { timeout: 3000 }).then(
		async (d) => (await d.dismiss(), d.type()),
		() => 'none',
	);
	await page.evaluate(() => location.reload()).catch(() => {});
	expect.soft(await asked, 'question before the reload').toBe('beforeunload');
	gates[1]!.release();
	gates[2]!.release();
	await expect(bar(page)).toHaveText('Saved');
	expect((await server(page, id)).title).toBe('Backa');
});
