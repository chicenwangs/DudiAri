// #732 #733 #734: what another app sends to Keep arrives. The Android side is a fake ShareInbox plugin in the page
// (pending shares live in localStorage, like the app's own store they survive a reload and a sign-in).
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { PW, signIn } from './helpers';

let page: Page;
let tag = '';

async function open(browser: Browser) {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	const ctx = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL, serviceWorkers: 'block' }); // prettier-ignore
	await ctx.addInitScript(() => {
		const read = () => JSON.parse(localStorage.getItem('fake-shares') ?? '[]') as { id: string }[];
		(window as unknown as { Capacitor: unknown }).Capacitor = {
			Plugins: {
				ShareInbox: {
					pending: async () => ({ shares: read() }),
					done: async ({ id }: { id: string }) =>
						localStorage.setItem('fake-shares', JSON.stringify(read().filter((s) => s.id !== id))),
				},
			},
		};
	});
	return ctx.newPage();
}
test.beforeAll(async ({ browser }, info) => {
	tag = `S${info.project.name.replace(/\W/g, '')}${Date.now() % 100000}`;
	page = await open(browser);
	await signIn(page);
});
test.afterAll(() => page.context().close());
test.afterEach(async () => {
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await page.context().setOffline(false);
	await page.evaluate(() => localStorage.removeItem('fake-shares'));
});

/** what MainActivity does: store the share, then tell the page */
const share = (p: Page, text: string, title = '') =>
	p.evaluate(
		([text, title]) => {
			const q = JSON.parse(localStorage.getItem('fake-shares') ?? '[]');
			q.push({ id: crypto.randomUUID().replaceAll('-', '').slice(0, 26), title, text });
			localStorage.setItem('fake-shares', JSON.stringify(q));
			dispatchEvent(new Event('lt:share'));
		},
		[text, title],
	);
const left = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('fake-shares') ?? '[]').length);
const sheet = (p: Page) => p.locator('.note[role="dialog"]');
const titles = (p: Page, start: string) =>
	p.evaluate(async (start) => {
		const r = await fetch('/api/keep/notes');
		const j = (await r.json()) as { notes: { title: string }[] };
		return j.notes.map((n) => n.title).filter((t) => t.startsWith(start)).sort(); // prettier-ignore
	}, start);
async function close(p: Page) {
	await p.goBack();
	await expect(sheet(p)).toBeHidden();
}
async function keep() {
	await page.goto('/notes');
	await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible();
}

test('#733 a shared line over 200 characters keeps all its text', async () => {
	const text = `${tag}long ` + 'abcdefghi '.repeat(120).trim();
	await page.goto(`/notes?share=1&text=${encodeURIComponent(text)}`);
	await expect(sheet(page).getByPlaceholder('Note')).toHaveValue(text);
	expect((await sheet(page).getByPlaceholder('Title').inputValue()).length).toBeLessThanOrEqual(200);
	await close(page);
});

test('#734 a 20 KB shared text opens as a note and is saved; the pending share is then cleared', async () => {
	await keep();
	const body = 'x'.repeat(19_900);
	await share(page, `${tag}big\n${body}`);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}big`);
	await expect(sheet(page).getByPlaceholder('Note')).toHaveValue(body);
	expect(await left(page)).toBe(1); // not saved yet: still on the device
	await close(page);
	await expect.poll(() => titles(page, `${tag}big`)).toHaveLength(1);
	await expect.poll(() => left(page)).toBe(0);
});

test('#734 a text over the note limit is cut and says so', async () => {
	await keep();
	await share(page, `${tag}huge\n` + 'y'.repeat(25_000));
	await expect(sheet(page).getByPlaceholder('Note')).toHaveValue('y'.repeat(20_000));
	await expect(page.getByText('too long for one note')).toBeVisible();
	await close(page);
	await expect.poll(() => titles(page, `${tag}huge`)).toHaveLength(1);
});

test('#732 a share on another screen opens Keep with it', async () => {
	await page.goto('/today');
	await share(page, `${tag}elsewhere`);
	await expect(page).toHaveURL(/\/notes$/);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}elsewhere`);
	await close(page);
	await expect.poll(() => titles(page, `${tag}elsewhere`)).toHaveLength(1);
});

test('#732 a second share while a note is open, slow save: both notes exist', async () => {
	await keep();
	await page.route('**/api/keep/notes', async (r) => {
		if (r.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 1500));
		await r.continue();
	});
	await share(page, `${tag}slow first`);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}slow first`);
	await share(page, `${tag}slow second`);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}slow second`);
	await close(page);
	await expect.poll(() => titles(page, `${tag}slow`)).toHaveLength(2);
	await expect.poll(() => left(page)).toBe(0);
});

test('#732 a second share while a save is in flight and then fails: the first note is kept on the device', async () => {
	await keep();
	let fail = true;
	await page.route('**/api/keep/notes', async (r) => {
		if (r.request().method() !== 'POST' || !fail) return r.continue();
		await new Promise((ok) => setTimeout(ok, 1500));
		await r.fulfill({ status: 500, json: { message: 'boom' } });
	});
	await share(page, `${tag}fail first`);
	const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/keep/notes'));
	await sheet(page).getByPlaceholder('Note').fill('typed, autosaving');
	await posted;
	await share(page, `${tag}fail second`);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}fail second`);
	await expect(page.getByText('kept on this device').first()).toBeVisible();
	await expect.poll(() => left(page)).toBe(1); // the first is in the offline queue now, the second still open
	fail = false;
	await close(page);
	await page.reload(); // the queue is sent on load
	await expect.poll(() => titles(page, `${tag}fail`)).toEqual([`${tag}fail first`, `${tag}fail second`]);
});

test('a share while offline is kept and sent when back online', async () => {
	await keep();
	await page.context().setOffline(true);
	await share(page, `${tag}offline`);
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}offline`);
	await close(page);
	await expect.poll(() => left(page)).toBe(0);
	await page.context().setOffline(false);
	await expect.poll(() => titles(page, `${tag}offline`)).toHaveLength(1);
});

test('a share survives a reload before it is saved; the same text twice is two notes, one share never two', async () => {
	await keep();
	await share(page, `${tag}twice`);
	await expect(sheet(page)).toBeVisible();
	page.once('dialog', (d) => void d.accept()); // "Leave site?" on reload with an unsaved note
	await page.reload();
	await expect(sheet(page).getByPlaceholder('Title')).toHaveValue(`${tag}twice`);
	await close(page);
	await expect.poll(() => left(page)).toBe(0);
	await page.reload();
	await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible();
	await page.waitForTimeout(500);
	await expect(sheet(page)).toBeHidden();
	await share(page, `${tag}twice`);
	await expect(sheet(page)).toBeVisible();
	await close(page);
	await expect.poll(() => titles(page, `${tag}twice`)).toHaveLength(2);
});

test('a share while signed out waits and opens after signing in', async ({ browser }) => {
	const out = await open(browser);
	await out.goto('/login');
	await share(out, `${tag}signedout`);
	await out.waitForTimeout(500);
	expect(await left(out)).toBe(1);
	await expect(out).toHaveURL(/\/login/);
	expect(await tryLogin(out, PW)).toBeTruthy();
	await expect(sheet(out).getByPlaceholder('Title')).toHaveValue(`${tag}signedout`);
	await close(out);
	await expect.poll(() => left(out)).toBe(0);
	await out.context().close();
});
