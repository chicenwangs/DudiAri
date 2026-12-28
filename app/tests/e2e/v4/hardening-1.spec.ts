// Hardening regression tests (built server).
import { expect, test, type Page } from '@playwright/test';
import { createServer, request, type Server } from 'node:http';
import { tryLogin } from '../signin';

const PORT = Number(process.env.E2E_PORT ?? 4173);
const APP = `http://localhost:${PORT}`;
const PNG = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,15,4,0,9,251,3,253,167,161,73,181,0,0,0,0,73,69,78,68,174,66,96,130]; // prettier-ignore
const PW = 'good pass phrase';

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
		for (const pw of [PW, 'reset pass phrase 1']) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

/** signed in and controlled by the service worker */
async function app(page: Page) {
	await signIn(page);
	await page.evaluate(async () => void (await navigator.serviceWorker.ready));
	await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

const cached = (page: Page) =>
	page.evaluate(async () => {
		const c = await caches.open('lt-data-v1');
		return (await c.keys()).map((k) => new URL(k.url).pathname + new URL(k.url).search);
	});

async function makePage(page: Page, title: string) {
	return page.evaluate(
		async ({ title, png }) => {
			const post = (url: string, body: BodyInit, type?: string) =>
				fetch(url, { method: 'POST', headers: type ? { 'content-type': type } : {}, body }).then((r) => r.json()); // prettier-ignore
			const id = (await post('/api/pages', JSON.stringify({ title }), 'application/json')).page.id as string;
			const attId = (await post('/api/attachments?name=dot.png', new Uint8Array(png), 'image/png')).attachment
				.id as string;
			const cur = (await (await fetch(`/api/pages/${id}`)).json()).page;
			await fetch(`/api/pages/${id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: cur.revision, coverAttachmentId: attId }),
			});
			return { id, attId };
		},
		{ title, png: PNG },
	);
}

/** page + its picture + another record are in the offline copy, then the page is gone */
async function seedThenRemove(page: Page, title: string) {
	await page.goto('/notes');
	await page.goto('/today');
	const { id, attId } = await makePage(page, title);
	const other = await makePage(page, `${title} other`);
	await page.goto(`/pages/${other.id}`);
	await page.goto(`/pages/${id}`);
	await expect(page.getByLabel('Page title')).toHaveValue(title);
	await page.evaluate(async (a) => void (await (await fetch(`/api/attachments/${a}`)).blob()), attId);
	await expect.poll(() => cached(page)).toContain(`/api/attachments/${attId}`);
	await expect.poll(() => cached(page)).toContain(`/pages/${other.id}`);
	await page.goto('/pages');
	await page.evaluate(async (p) => void (await fetch(`/api/pages/${p}`, { method: 'DELETE' })), id);
	return { id, attId, other: other.id };
}

test('hardening: a removed page leaves nothing of it offline (full load)', async ({ page }) => {
	await app(page);
	const s = await seedThenRemove(page, 'Gone full');
	const res = await page.goto(`/pages/${s.id}`);
	expect(res?.status()).toBe(404);
	await expect.poll(() => cached(page)).not.toContain(`/api/attachments/${s.attId}`);
	expect(await cached(page)).not.toContain(`/pages/${s.other}`);
	expect(await cached(page)).toEqual(expect.arrayContaining(['/today', '/notes']));
	await page.context().setOffline(true);
	const offline = await page.evaluate(async (a) => fetch(`/api/attachments/${a}`).then((r) => r.status, () => 0), s.attId); // prettier-ignore
	expect(offline).toBe(0);
	await page.context().setOffline(false);
});

test('hardening: a removed page leaves nothing of it offline (in-app)', async ({ page }) => {
	await app(page);
	const s = await seedThenRemove(page, 'Gone inapp');
	await page.evaluate((id) => {
		const a = document.createElement('a');
		a.href = `/pages/${id}`;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, s.id);
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await expect.poll(() => cached(page)).not.toContain(`/api/attachments/${s.attId}`);
});

function follow(page: Page, href: string) {
	return page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
}

/** what is stored, without query strings or the data suffix */
const paths = async (page: Page) =>
	(await cached(page)).map((u) => u.replace(/\?.*/, '').replace(/\/__data\.json$/, ''));

test('hardening: a 404 for something never stored keeps the offline copy', async ({ page }) => {
	await app(page);
	const { id } = await makePage(page, 'Stays');
	await page.goto(`/pages/${id}`);
	await page.goto('/today');
	await expect.poll(() => cached(page)).toContain('/today');
	await follow(page, '/pages/pg_nothing_here');
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await page.evaluate(async () => void (await fetch('/api/pages/pg_nothing_here')));
	await page.waitForTimeout(500);
	expect(await paths(page)).toEqual(expect.arrayContaining(['/today', `/pages/${id}`]));
});

test('hardening: deleting my own page keeps the rest of the offline copy', async ({ page }) => {
	await app(page);
	const { id } = await makePage(page, 'Mine to delete');
	const other = await makePage(page, 'Mine to keep');
	for (const url of ['/notes', '/today', `/pages/${other.id}`, '/pages', `/pages/${id}`])
		await page.goto(url);
	await expect.poll(() => paths(page)).toContain(`/pages/${id}`);
	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
	await expect(page.getByText('Moved to Trash')).toBeVisible();
	await page.waitForTimeout(500);
	const left = await paths(page);
	expect(left).toEqual(expect.arrayContaining(['/today', '/notes', `/pages/${other.id}`]));
	expect(left).not.toContain(`/pages/${id}`);
	expect(left).not.toContain(`/api/pages/${id}`);
	await page.context().setOffline(true);
	for (const url of ['/today', '/notes']) {
		await page.goto(url);
		await expect(page.locator('body')).not.toContainText("You're offline");
		expect(new URL(page.url()).pathname).toBe(url);
		await expect(page.locator('header').first()).toBeVisible();
	}
	await page.context().setOffline(false);
});

/** a database with a record page and a picture is stored, then taken away elsewhere */
async function seedDatabase(page: Page) {
	await page.goto('/notes');
	await page.goto('/today');
	const s = await page.evaluate(async () => {
		const post = (url: string, body: unknown) =>
			fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json()); // prettier-ignore
		const db = (await post('/api/databases', { title: 'Shared table' })).database;
		const row = (await post(`/api/databases/${db.id}/records`, {})).row;
		const rec = (await post(`/api/database-records/${row.id}/page`, {})).pageId as string;
		return { db: db.id as string, pageId: db.pageId as string, rec };
	});
	const pic = await makePage(page, 'With picture');
	await page.goto(`/pages/${pic.id}`);
	await page.goto(`/pages/${s.rec}`);
	await page.goto(`/pages/${s.pageId}`);
	await page.evaluate(async (a) => void (await (await fetch(`/api/attachments/${a}`)).blob()), pic.attId);
	await expect.poll(() => paths(page)).toContain(`/api/attachments/${pic.attId}`);
	await expect.poll(async () => (await paths(page)).some((p) => p === `/api/databases/${s.db}`)).toBe(true);
	await page.goto('/today');
	await page.evaluate(async (p) => void (await fetch(`/api/pages/${p}`, { method: 'DELETE' })), s.pageId);
	return { ...s, attId: pic.attId };
}

async function onlyPagesGone(page: Page, s: Awaited<ReturnType<typeof seedDatabase>>) {
	await expect.poll(() => paths(page)).not.toContain(`/pages/${s.rec}`);
	const left = await paths(page);
	expect(left.filter((p) => /^\/(pages|api\/(pages|databases|database-records|attachments))(\/|$)/.test(p))).toEqual([]); // prettier-ignore
	expect(left).toEqual(expect.arrayContaining(['/today', '/notes']));
}

test('hardening: a removed database opened in-app drops its records and files', async ({ page }) => {
	await app(page);
	const s = await seedDatabase(page);
	await follow(page, `/pages/${s.pageId}`);
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await onlyPagesGone(page, s);
});

test('hardening: hovering a link to a removed page drops it too', async ({ page }) => {
	await app(page);
	const s = await seedDatabase(page);
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		a.textContent = 'old link';
		a.style.cssText = 'position:fixed;top:50%;left:50%;z-index:9999';
		document.body.appendChild(a);
	}, `/pages/${s.pageId}`);
	await page.getByRole('link', { name: 'old link' }).hover();
	await onlyPagesGone(page, s);
});

test('hardening: what a 404 takes depends on its kind', async ({ page }) => {
	await app(page);
	await page.goto('/today');
	await expect.poll(() => paths(page)).toContain('/today');
	// stored only by its API address, and answering 404 by its page address
	await page.evaluate(async () => {
		const c = await caches.open('lt-data-v1');
		for (const k of ['/api/pages/pg_old', '/api/keep/notes/n_old', '/notes', '/api/attachments/att_old', '/api/attachments/att_two']) await c.put(k, new Response('old')); // prettier-ignore
	});
	await page.evaluate(async () => void (await fetch('/api/attachments/att_old')));
	await expect.poll(() => paths(page)).not.toContain('/api/attachments/att_old');
	expect(await paths(page)).toEqual(expect.arrayContaining(['/api/attachments/att_two', '/api/pages/pg_old', '/notes'])); // prettier-ignore
	await page.evaluate(async () => void (await fetch('/api/keep/notes/n_old')));
	await expect.poll(() => paths(page)).not.toContain('/notes');
	expect(await paths(page)).not.toContain('/api/attachments/att_two');
	expect(await paths(page)).toEqual(expect.arrayContaining(['/api/pages/pg_old', '/today']));
	await page.goto('/pages/pg_old');
	await expect.poll(() => paths(page)).not.toContain('/api/pages/pg_old');
	expect(await paths(page)).toContain('/today');
});

test('hardening: offline copy kept for a query naming the sign-in page, cleared by sign-out', async ({
	page,
}) => {
	await app(page);
	await page.goto('/today');
	await expect.poll(() => cached(page)).toContain('/today');
	await page.goto('/pages?next=/login');
	await page.evaluate(async () => void (await fetch('/api/pages/find?q=/login')));
	await expect.poll(() => cached(page)).toContain('/pages?next=/login');
	expect(await cached(page)).toContain('/today');
	// the session ends elsewhere: the next page load lands on the sign-in page
	await page.context().clearCookies();
	await page.goto('/today');
	await expect(page).toHaveURL(/\/login/);
	await expect.poll(() => cached(page)).toEqual([]);
});

test('hardening: an answer arriving after sign-out is not stored', async ({ page, browser }) => {
	await signIn(page);
	// pass-through in front of the server that can hold one answer back
	let release = () => {};
	let held = () => {};
	const isHeld = new Promise<void>((r) => (held = r));
	const proxy: Server = createServer((req, res) => {
		const up = request(`http://127.0.0.1:${PORT}${req.url}`, { method: req.method, headers: req.headers }, (a) => {
			const send = () => {
				res.writeHead(a.statusCode ?? 502, a.headers);
				a.pipe(res);
			};
			if (!req.url?.includes('held=1')) return send();
			release = send;
			held();
		}); // prettier-ignore
		req.pipe(up);
	});
	await new Promise<void>((r) => proxy.listen(PORT + 2, r));
	const ctx = await browser.newContext({ storageState: await page.context().storageState() });
	try {
		const p = await ctx.newPage();
		await p.goto(`http://localhost:${PORT + 2}/pages`);
		await p.evaluate(async () => void (await navigator.serviceWorker.ready));
		await expect.poll(() => p.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
		const late = p.evaluate(async () => void (await (await fetch('/api/pages/find?q=a&held=1')).text()));
		await isHeld;
		await p.evaluate(async () => void (await caches.delete('lt-data-v1'))); // what sign-out does
		release();
		await late;
		await p.waitForTimeout(500);
		expect(await cached(p)).not.toContain('/api/pages/find?q=a&held=1');
	} finally {
		await ctx.close();
		proxy.closeAllConnections();
		proxy.close();
	}
});

test('hardening: the update drops stored exports and keeps the rest', async ({ page }) => {
	await app(page);
	await page.evaluate(async () => {
		const c = await caches.open('lt-data-v1');
		await c.put('/api/pages/pg_old/export', new Response('old'));
		await c.put('/api/reminders/inbox', new Response('old'));
		await c.put('/notes', new Response('kept'));
		await (await navigator.serviceWorker.getRegistration('/'))!.unregister();
	});
	await page.reload();
	await expect.poll(() => cached(page)).not.toContain('/api/pages/pg_old/export');
	expect(await cached(page)).not.toContain('/api/reminders/inbox');
	expect(await cached(page)).toContain('/notes');
});

test('hardening: only the app itself marks a reminder as seen', async ({ page, context }) => {
	await app(page);
	const title = `Seen check ${Date.now().toString(36)}`;
	await page.evaluate(async (t) => {
		const post = (url: string, body: unknown) =>
			fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json()); // prettier-ignore
		// drain what earlier tests left
		for (let i = 0; i < 30; i++) if (!(await (await fetch('/api/reminders/inbox')).json()).reminders.length) break; // prettier-ignore
		const item = await post('/api/items', { title: t, date: '2030-01-01', time: '10:00' });
		const at = new Date(Date.now() + 3000).toISOString().replace(/\.\d{3}Z$/, 'Z');
		await post('/api/reminders', { source: 'planner_item', sourceId: item.item.id, at });
	}, title);
	await page.goto('about:blank'); // the app's own poll must not take it first
	await page.waitForTimeout(8000);
	const other = createServer((_q, res) => {
		res.writeHead(200, { 'content-type': 'text/html' });
		res.end(`<a href="${APP}/api/reminders/inbox">go</a>`);
	});
	await new Promise<void>((r) => other.listen(0, '127.0.0.1', r)); // any free port
	const otherPort = (other.address() as { port: number }).port;
	try {
		// another site: 127.0.0.1 and localhost are different sites; the Lax cookie still goes with a link
		await page.goto(`http://127.0.0.1:${otherPort}/`);
		await page.getByRole('link', { name: 'go' }).click();
		await expect(page.locator('body')).toContainText(title);
		await page.goto('about:blank');
		const app2 = await context.newPage();
		await app2.goto(`${APP}/today`);
		await expect(app2.locator('.toast')).toContainText(title);
		await expect
			.poll(() => app2.evaluate(async () => (await (await fetch('/api/reminders/inbox')).json()).reminders.length))
			.toBe(0); // prettier-ignore
		await app2.close();
	} finally {
		other.closeAllConnections();
		other.close();
	}
});

// last: before the fix the first of these ends the server
test('hardening: an address the server cannot read gets 400 and the next request works', async () => {
	const raw = (method: string, path: string) =>
		new Promise<number>((ok) => {
			const q = request({ host: '127.0.0.1', port: PORT, method, path }, (r) => {
				r.resume();
				r.on('end', () => ok(r.statusCode ?? 0));
			});
			q.on('error', () => ok(0));
			q.end();
		});
	for (const [method, path] of [
		['GET', '/pages/%E0%A4%A'],
		['HEAD', '/%'],
		['OPTIONS', '/api/items/%ff'],
		['GET', '/pages/%E0%A4%A/__data.json'],
		['GET', '/login/%C0'],
		['POST', '/%'],
	]) {
		expect(await raw(method!, path!), `${method} ${path}`).toBe(400);
		expect(await raw('GET', '/healthz'), `after ${method} ${path}`).toBe(200);
	}
});
