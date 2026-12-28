// Hardening regression tests: two accounts on one browser
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];
const stamp = Date.now().toString(36);
const OTHER = 'seconduser'; // one per database: sign-up is rate limited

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
async function signInOther(page: Page) {
	await page.goto('/login');
	await page.fill('#u', OTHER);
	await page.fill('#p', `${PW} 2`);
	await page.click('button[type=submit]');
	await expect(page).not.toHaveURL(/\/login/);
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
		[m, p, b ?? null] as const,
	);
type Note = { id: string; title: string; body: string };
const notes = async (page: Page) => (await api(page, 'GET', '/api/keep/notes')).j.notes as Note[];
const count = async (page: Page, text: string) =>
	(await notes(page)).filter((n) => `${n.title} ${n.body}`.includes(text)).length;

let ctx: BrowserContext;
let page: Page;
test.beforeAll(async ({ browser }, info) => {
	const base = { baseURL: info.project.use.baseURL, serviceWorkers: 'block' as const };
	ctx = await browser.newContext(base);
	page = await ctx.newPage();
	await signIn(page);
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="1"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();
	if (await page.getByText(OTHER).count()) return; // made before this worker restarted
	const other = await browser.newContext(base);
	const p = await other.newPage();
	await p.goto('/signup');
	await p.fill('#nu', OTHER);
	await p.fill('#dn', 'Second');
	await p.fill('#np', `${PW} 2`);
	await p.fill('#cp', `${PW} 2`);
	await p.getByRole('button', { name: 'Create account' }).click();
	await p.waitForURL((u) => u.pathname === '/');
	await p.getByRole('button', { name: 'Skip tour' }).click();
	await other.close();
});
test.afterAll(() => ctx.close());
test.beforeEach(async () => {
	await ctx.clearCookies();
	await signIn(page);
	page.on('dialog', (d) => void d.accept()); // the browser's "leave this page?" prompt
});
test.afterEach(async () => {
	page.removeAllListeners('dialog');
	await ctx.unrouteAll({ behavior: 'ignoreErrors' });
	for (const p of ctx.pages()) if (p !== page) await p.close();
});

test('waiting work is sent only for its own account, once', async () => {
	const t = `waiting ${stamp}`;
	await page.goto('/notes', { waitUntil: 'networkidle' });
	await ctx.route('**/api/keep/notes', (r) =>
		r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.continue(),
	);
	await page.goto('/notes?new');
	await page.locator('.note[role="dialog"] textarea.body').fill(t);
	await expect.poll(() => page.evaluate(() => localStorage.getItem('lt_keep_queue'))).toContain(t);
	await ctx.clearCookies();
	await ctx.unrouteAll({ behavior: 'ignoreErrors' });

	await signInOther(page);
	await page.goto('/notes', { waitUntil: 'networkidle' });
	await page.waitForTimeout(1500);
	expect(await count(page, t)).toBe(0);
	await expect(page.locator('body')).not.toContainText(t);
	await expect(page.locator('.offline')).toHaveCount(0);

	await ctx.clearCookies();
	await signIn(page);
	await expect.poll(() => count(page, t)).toBe(1);
	await page.reload({ waitUntil: 'networkidle' });
	expect(await count(page, t)).toBe(1);
});

/** a tab that misses the storage event (frozen, restored): only the request and submit checks are left */
async function deafTab() {
	const p = await ctx.newPage();
	p.on('dialog', (d) => void d.accept());
	await p.addInitScript(() => addEventListener('storage', (e) => e.stopImmediatePropagation(), true));
	return p;
}

test('a tab left open sends nothing into the account signed in since', async () => {
	const t = `stale ${stamp}`;
	const tab1 = await deafTab();
	await tab1.goto('/notes?new', { waitUntil: 'networkidle' });
	const tab2 = await ctx.newPage();
	await ctx.clearCookies();
	await signInOther(tab2);
	await tab1.locator('.note[role="dialog"] textarea.body').fill(t);
	// refused, and kept for the account that typed it
	await expect.poll(() => tab2.evaluate(() => localStorage.getItem('lt_keep_queue'))).toContain(t);
	expect(await count(tab2, t)).toBe(0);
	await ctx.clearCookies();
	await signIn(page);
	await expect.poll(() => count(page, t)).toBe(1);
});

test('text typed in a note when the session ends is sent after sign-in', async () => {
	const t = `note expiry ${stamp}`;
	const made = await api(page, 'POST', '/api/keep/notes', { title: t, body: 'first' });
	await page.goto(`/notes?note=${made.j.note.id}`, { waitUntil: 'networkidle' });
	const body = page.locator('.note[role="dialog"] textarea.body');
	await expect(body).toHaveValue('first');
	await ctx.clearCookies();
	await body.fill('first then more');
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await expect.poll(async () => (await notes(page)).find((n) => n.title === t)?.body).toBe('first then more');
	expect(await count(page, t)).toBe(1);
});

async function newPage(title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	const id = r.j.page.id as string;
	await page.goto(`/pages/${id}`, { waitUntil: 'networkidle' });
	return id;
}
const server = async (id: string) => {
	const p = (await api(page, 'GET', `/api/pages/${id}`)).j.page;
	return { title: p.title as string, text: JSON.stringify(p.doc) };
};

test('page title and text typed when the session ends are there after sign-in', async () => {
	const id = await newPage(`page expiry ${stamp}`);
	await ctx.clearCookies();
	await page.locator('.pm').click();
	await page.keyboard.type('typed body');
	await page.getByLabel('Page title').fill(`page renamed ${stamp}`);
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.pm')).toContainText('typed body');
	await expect(page.getByLabel('Page title')).toHaveValue(`page renamed ${stamp}`);
	await expect.poll(async () => (await server(id)).text).toContain('typed body');
	await expect.poll(async () => (await server(id)).title).toBe(`page renamed ${stamp}`);
	await expect
		.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lt_page_draft'))))
		.toEqual([]);
});

test('a page changed elsewhere since is not overwritten by the kept text', async () => {
	const id = await newPage(`page newer ${stamp}`);
	await ctx.clearCookies();
	await page.locator('.pm').click();
	await page.keyboard.type('mine');
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	const rev = (await api(page, 'GET', `/api/pages/${id}`)).j.page.revision;
	const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'theirs' }] }] };
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { doc, revision: rev })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.pagev .state')).toContainText('Changed elsewhere');
	await expect(page.locator('.pm')).toContainText('mine');
	expect((await server(id)).text).toContain('theirs');
	await page.locator('.pagev .state a').click();
	await expect(page.locator('.pm')).toContainText('theirs');
});

test('desktop quick add at session end is sent after sign-in', async () => {
	const t = `qa-expiry-${stamp}`;
	await page.goto('/today?d=2031-04-02', { waitUntil: 'networkidle' });
	await page.locator('button.opener').click();
	const box = page.getByRole('dialog', { name: 'Quick add' }).getByRole('combobox');
	await box.fill(`${t} /calendar `); // the space closes the options list
	await ctx.clearCookies();
	await box.press('Enter');
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await expect
		.poll(async () => {
			const r = await api(page, 'GET', `/api/search?q=${t}`);
			return JSON.stringify(r.j).split(t).length > 1;
		})
		.toBe(true);
});

test('desktop quick add text not yet sent is still there after sign-in', async () => {
	const t = `qa-typed-${stamp}`;
	await page.goto('/today', { waitUntil: 'networkidle' });
	await page.locator('button.opener').click();
	const box = page.getByRole('dialog', { name: 'Quick add' }).getByRole('combobox');
	await ctx.clearCookies();
	await box.fill(`${t} 3pm`); // the day preview request meets the ended session
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await page.locator('button.opener').click();
	await expect(box).toHaveValue(`${t} 3pm`);
});

test('sign-out leaves nothing in another open tab', async () => {
	await page.goto('/notes', { waitUntil: 'networkidle' });
	await page.evaluate(() => sessionStorage.setItem(`lt_add_note_draft:${localStorage.getItem('lt_last_user')}`, 'left over')); // prettier-ignore
	const tab2 = await ctx.newPage();
	await tab2.goto('/more', { waitUntil: 'networkidle' });
	await tab2.getByRole('button', { name: 'Sign out' }).evaluate((b: HTMLButtonElement) => b.click());
	await expect(tab2).toHaveURL(/\/login/);
	await expect(page).toHaveURL(/\/login/);
	expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('left over');
});

test('an edit on a share taken away says so and keeps the text', async ({ browser }, info) => {
	const t = `revoked ${stamp}`;
	const made = await api(page, 'POST', '/api/keep/notes', { title: t, body: 'shared' });
	const id = made.j.note.id as string;
	expect((await api(page, 'POST', `/api/shares/note/${id}`, { username: OTHER, permission: 'edit' })).s).toBe(200); // prettier-ignore
	const other = await browser.newContext({ baseURL: info.project.use.baseURL, serviceWorkers: 'block' });
	const p = await other.newPage();
	await signInOther(p);
	await p.goto(`/notes?scope=shared`, { waitUntil: 'networkidle' });
	await p.getByRole('button', { name: new RegExp(t) }).click();
	const dlg = p.locator('.note[role="dialog"]');
	await expect(dlg.locator('textarea.body')).toHaveValue('shared');
	const [share] = (await api(page, 'GET', `/api/shares/note/${id}`)).j.shares as { id: string }[];
	expect((await api(page, 'DELETE', `/api/shares/note/${id}`, { shareId: share!.id })).s).toBe(200);
	await dlg.locator('textarea.body').fill('my unsent words');
	await expect(dlg).toContainText('Save failed');
	p.on('dialog', (d) => void d.accept());
	await p.goBack();
	await expect(p.locator('.toast')).toContainText("Couldn't sync");
	await p.goto('/notes');
	const card = p.locator('article.note', { hasText: 'my unsent words' });
	await expect(card).toContainText("Couldn't sync");
	await expect(p.locator('body')).not.toContainText('Waiting to sync');
	await other.close();
});

test('an edit refused for good says so and keeps the text', async () => {
	const t = `refused ${stamp}`;
	const made = await api(page, 'POST', '/api/keep/notes', { title: t, body: 'first' });
	const id = made.j.note.id as string;
	await page.goto(`/notes?note=${id}`, { waitUntil: 'networkidle' });
	const dlg = page.locator('.note[role="dialog"]');
	await expect(dlg.locator('textarea.body')).toHaveValue('first');
	await ctx.route(`**/api/keep/notes/${id}`, (r) =>
		r.request().method() === 'PATCH'
			? r.fulfill({ status: 413, contentType: 'application/json', body: '{"error":{"message":"Too big"}}' })
			: r.continue(),
	);
	await dlg.locator('textarea.body').fill('my unsent words');
	await expect(dlg).toContainText('Save failed');
	await page.goBack(); // closes without the close button (#209)
	await expect(page.locator('.toast')).toContainText("Couldn't sync note");
	const card = page.locator('article.note', { hasText: 'my unsent words' });
	await expect(card).toContainText("Couldn't sync");
	await expect(page.locator('body')).not.toContainText('Waiting to sync');
	await page.evaluate(() => localStorage.removeItem('lt_keep_queue'));
});

test('entries held from the old version are offered once to each account', async () => {
	const t = `held ${stamp}`;
	await ctx.clearCookies();
	await page.goto('/login', { waitUntil: 'networkidle' });
	await page.evaluate((t) => {
		const op = (n: number) => ({ key: `new_${t}_${n}`, noteId: null, payload: { title: `${t} ${n}`, body: 'x', type: 'text', items: [] } }); // prettier-ignore
		localStorage.setItem('lt_keep_queue', JSON.stringify([op(1), op(2)]));
	}, t);
	await page.reload({ waitUntil: 'networkidle' });
	const ask = page.getByRole('alertdialog');
	await expect(ask).toHaveCount(0);

	await signIn(page);
	await expect(ask).toContainText('2 changes made on this device before the update are waiting');
	await expect(ask).not.toContainText(t);
	await expect(ask.getByRole('button', { name: 'No', exact: true })).toBeFocused(); // Enter never sends
	await page.keyboard.press('Escape'); // closing is not an answer
	await expect(ask).toHaveCount(0);
	await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
	await page.waitForTimeout(1000);
	await expect(ask).toHaveCount(0); // not again in this page visit
	await page.reload();
	await ask.getByRole('button', { name: 'No', exact: true }).click();
	await page.goto('/notes', { waitUntil: 'networkidle' });
	await page.waitForTimeout(1000);
	await expect(ask).toHaveCount(0);
	await expect(page.locator('body')).not.toContainText(t);
	expect(await count(page, t)).toBe(0);

	await ctx.clearCookies();
	await signInOther(page);
	await ask.getByRole('button', { name: 'Yes, send them' }).click();
	await expect.poll(() => count(page, t)).toBe(2);
});

/** seed a kept draft for a page, as an ended session would leave it */
const seedDraft = (id: string, revision: number, text: string) =>
	page.evaluate(
		([id, revision, text]) => {
			const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
			localStorage.setItem(`lt_page_draft:${localStorage.getItem('lt_last_user')}:${id}`, JSON.stringify({ revision: Number(revision), doc })); // prettier-ignore
		},
		[id, String(revision), text] as const,
	);
const drafts = () =>
	page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lt_page_draft')).length);
const revisionOf = async (id: string) =>
	(await api(page, 'GET', `/api/pages/${id}`)).j.page.revision as number;

test('two pages with kept text, one opened from the other: both come back', async () => {
	const a = await newPage(`draft a ${stamp}`);
	const b = await newPage(`draft b ${stamp}`);
	await seedDraft(a, await revisionOf(a), 'kept a');
	await seedDraft(b, await revisionOf(b), 'kept b');
	await page.goto(`/pages/${a}`, { waitUntil: 'networkidle' });
	await expect.poll(async () => (await server(a)).text).toContain('kept a');
	await expect.poll(drafts).toBe(1);
	await page.evaluate((id) => {
		const link = document.createElement('a');
		link.href = `/pages/${id}`;
		document.body.appendChild(link);
		link.click();
		link.remove();
	}, b);
	await expect(page.locator('.pm')).toContainText('kept b');
	await expect.poll(async () => (await server(b)).text).toContain('kept b');
	await expect.poll(drafts).toBe(0);
});

test('kept text newer than the copy on screen waits for the fresh page', async () => {
	const id = await newPage(`draft early ${stamp}`);
	const rev = await revisionOf(id);
	await seedDraft(id, rev + 1, 'from the newer copy');
	await page.goto(`/pages/${id}`, { waitUntil: 'networkidle' });
	await page.waitForTimeout(1500);
	await expect(page.locator('.pm')).not.toContainText('from the newer copy');
	await expect(page.locator('.pagev .state')).not.toContainText('Changed elsewhere');
	expect(await drafts()).toBe(1);
	const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'server' }] }] };
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { doc, revision: rev })).s).toBe(200);
	await page.reload({ waitUntil: 'networkidle' });
	await expect.poll(async () => (await server(id)).text).toContain('from the newer copy');
	await expect.poll(drafts).toBe(0);
});

test('a tab of the account before leaves, keeping what was typed', async () => {
	const t = `left ${stamp}`;
	await page.goto('/notes?new', { waitUntil: 'networkidle' });
	await ctx.route('**/api/keep/notes', (r) => (r.request().method() === 'POST' ? new Promise(() => {}) : r.continue())); // prettier-ignore
	await page.locator('.note[role="dialog"] textarea.body').fill(t);
	const tab2 = await ctx.newPage();
	await ctx.clearCookies();
	await signInOther(tab2);
	await expect.poll(() => new URL(page.url()).pathname).toBe('/');
	await expect(page.locator('body')).not.toContainText(t);
	expect(await page.evaluate(() => localStorage.getItem('lt_keep_queue'))).toContain(t);
	expect(await count(tab2, t)).toBe(0);
	await page.evaluate(() => localStorage.removeItem('lt_keep_queue'));
});

test('a form left open is not sent as the account signed in since', async () => {
	const name = `Typed before ${stamp}`;
	const tab1 = await deafTab();
	await tab1.goto('/settings/account', { waitUntil: 'networkidle' });
	await tab1.getByLabel('Display name').fill(name);
	const last = (p: Page) => p.evaluate(() => localStorage.getItem('lt_last_user'));
	const before = await last(tab1);
	const tab2 = await ctx.newPage();
	await ctx.clearCookies();
	await signInOther(tab2);
	// written once the new page runs, and it reaches another tab a moment later
	await expect.poll(() => last(tab2)).not.toBe(before);
	const now = await last(tab2);
	await expect.poll(() => last(tab1)).toBe(now);
	await tab1.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => new URL(tab1.url()).pathname).toBe('/');
	await tab2.goto('/settings/account');
	await expect(tab2.getByLabel('Display name')).not.toHaveValue(name);
});

const newItem = async (title: string, more: object = {}) => {
	const r = await api(page, 'POST', '/api/items', { title, ...more });
	return r.j.item.id as string;
};
const itemNow = async (id: string) =>
	(await api(page, 'GET', `/api/items/${id}/view`)).j.item as { title: string; notes: string | null };
async function writeNotes(id: string, text: string) {
	await page.goto(`/item/${id}`, { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: /to write/ }).click();
	await page.getByLabel('Details (Markdown)').fill(text);
}
/** another tab signs the other account in; what it sends to `id` is collected */
async function otherSignsIn(id: string) {
	const tab2 = await ctx.newPage();
	const sent: string[] = [];
	tab2.on('request', (r) => r.method() === 'PATCH' && r.url().includes(id) && sent.push(r.url()));
	await ctx.clearCookies();
	await signInOther(tab2);
	return { tab2, sent };
}

test('item notes whose save failed wait for their account', async () => {
	const t = `notes ${stamp}`;
	const id = await newItem(`held ${t}`);
	await ctx.route(`**/api/items/${id}`, (r) =>
		r.request().method() === 'PATCH' ? r.fulfill({ status: 500, body: '{}' }) : r.continue(),
	);
	const failed = page.waitForResponse((r) => r.status() === 500);
	await writeNotes(id, t);
	await failed;
	const { tab2, sent } = await otherSignsIn(id);
	await expect.poll(() => new URL(page.url()).pathname).toBe('/');
	await ctx.unrouteAll({ behavior: 'ignoreErrors' });
	await tab2.reload({ waitUntil: 'networkidle' });
	await expect(tab2.locator('body')).not.toContainText(t);
	expect(sent).toEqual([]);
	await ctx.clearCookies();
	await signIn(page);
	await expect.poll(async () => (await itemNow(id)).notes).toBe(t);
});

test('item notes typed as the session ends are sent after sign-in', async () => {
	const t = `ended ${stamp}`;
	const id = await newItem(`ended ${t}`);
	await page.goto(`/item/${id}`, { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: /to write/ }).click();
	await ctx.clearCookies();
	await page.getByLabel('Details (Markdown)').fill(t);
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await expect.poll(async () => (await itemNow(id)).notes).toBe(t);
});

test('an item title still being typed waits for its account', async () => {
	const t = `renamed ${stamp}`;
	const id = await newItem(`before ${t}`);
	await page.goto(`/item/${id}`, { waitUntil: 'networkidle' });
	await page.locator('button.title-btn').click();
	await page.getByLabel('Title', { exact: true }).fill(t);
	await otherSignsIn(id);
	await expect.poll(() => new URL(page.url()).pathname).toBe('/');
	await ctx.clearCookies();
	await signIn(page);
	await expect.poll(async () => (await itemNow(id)).title).toBe(t);
});

test('an item title typed, then the sheet closed as the session ends, is sent after sign-in', async () => {
	const t = `closed ${stamp}`;
	const id = await newItem(`before ${t}`);
	await page.goto(`/today?item=${id}`, { waitUntil: 'networkidle' });
	await page.locator('button.title-btn').click();
	await page.getByLabel('Title', { exact: true }).fill(t);
	await ctx.clearCookies();
	await page.getByRole('dialog').locator('button.close').click(); // the X, not the foot's "Close"
	await expect(page).toHaveURL(/\/login/);
	await signIn(page);
	await expect.poll(async () => (await itemNow(id)).title).toBe(t);
});

test('Back while an item title is typed saves it once, and its Undo works', async () => {
	const t = `back ${stamp}`;
	const id = await newItem(`before ${t}`);
	await page.goto(`/today?item=${id}`, { waitUntil: 'networkidle' });
	let saves = 0;
	page.on('request', (r) => r.method() === 'PATCH' && r.url().endsWith(id) && saves++);
	await page.locator('button.title-btn').click();
	await page.getByLabel('Title', { exact: true }).fill(t);
	await page.evaluate(() => history.back());
	await expect.poll(async () => (await itemNow(id)).title).toBe(t);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await itemNow(id)).title).toBe(`before ${t}`);
	expect(saves).toBe(1);
});

test('the tab stays on text it cannot keep: a repeating item title', async () => {
	const t = `series ${stamp}`;
	const id = await newItem(`weekly ${t}`, { date: '2031-07-01', rrule: 'FREQ=WEEKLY;COUNT=3' });
	await page.goto(`/item/${id}`, { waitUntil: 'networkidle' });
	await page.locator('button.title-btn').click();
	await page.getByLabel('Title', { exact: true }).fill(t);
	await otherSignsIn(id);
	await expect(page.locator('.toast')).toContainText("can't store your text");
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue(t);
});

test('the tab stays on text it cannot keep: the add box of a day', async () => {
	const t = `day ${stamp}`;
	await page.goto('/', { waitUntil: 'networkidle' });
	await page.locator('.fc-daygrid-day:not(.fc-day-other) .fc-daygrid-day-top').first().dblclick();
	const box = page.locator('.slotpop .lt-slotcmd input');
	await box.fill(t);
	await otherSignsIn('none');
	await expect(page.locator('.toast')).toContainText("can't store your text");
	await expect(box).toHaveValue(t);
});

test('the tab stays on text it cannot keep: a database cell', async () => {
	const t = `cell ${stamp}`;
	const made = await api(page, 'POST', '/api/databases', { title: `db ${t}` });
	const { id, pageId } = made.j.database as { id: string; pageId: string };
	await api(page, 'POST', `/api/databases/${id}/records`, { values: {} });
	await page.goto(`/pages/${pageId}`, { waitUntil: 'networkidle' });
	const cell = page.getByRole('table').locator('.cell input[type="text"]').first();
	await cell.fill(t);
	await otherSignsIn('none');
	await expect(page.locator('.toast')).toContainText("can't store your text");
	await expect(cell).toHaveValue(t);
});
