// Hardening (#702, #717, #722, #751, #795, #799, #810).
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import {
	api,
	commandOnViewOnly,
	partner,
	sharedNote,
	sharedRecord,
	stamp,
	viewOnlyPage,
} from '../hardening-3-setup';

let owner: Page;
let other: Awaited<ReturnType<typeof partner>>;

async function signIn(browser: Browser) {
	const page = await (await browser.newContext()).newPage();
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#p', 'good pass phrase');
		await page.fill('#cp', 'good pass phrase');
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of ['good pass phrase', 'reset pass phrase 1']) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	await api(page, 'PATCH', '/api/me/prefs', { tourState: 'done' });
	return page;
}

test.beforeAll(async ({ browser }) => {
	owner = await signIn(browser);
	other = await partner(browser, owner);
});
test.afterAll(async () => {
	await other?.ctx.close();
	await owner?.context().close();
});

for (const permission of ['view', 'edit'] as const) {
	test(`record page shared ${permission}: that record only`, async () => {
		const r = await sharedRecord(owner, other.username, permission);
		const p = other.p;
		await p.goto(`/pages/${r.pageId}`);
		await expect(p.getByText('Details')).toBeVisible();
		await expect(p.getByText(r.dbName)).toHaveCount(0);
		await expect(p.getByRole('link', { name: /Back to/ })).toHaveCount(0);
		const raw = await api(p, 'GET', `/pages/${r.pageId}/__data.json`);
		expect(raw.status).toBe(200);
		expect(raw.text).toContain(`Mine${r.tag}`);
		for (const hidden of [r.dbName, r.dbId, r.dbPageId, `Neighbour${r.tag}`])
			expect(raw.text).not.toContain(hidden);
		expect(raw.text.includes(`Spare${r.tag}`)).toBe(permission === 'edit');
		expect((await api(p, 'GET', `/api/pages/${r.pageId}`)).text).not.toContain(r.dbPageId);
		for (const url of [
			`/api/databases/${r.dbId}`,
			`/api/database-records/${r.recordId}`,
			`/api/pages/${r.dbPageId}`,
		])
			expect((await api(p, 'GET', url)).status, url).toBe(404);

		const cell = `/api/database-records/${r.recordId}`;
		if (permission === 'edit') {
			const saved = p.waitForResponse((x) => x.url().endsWith(cell) && x.request().method() === 'PATCH');
			await p.getByRole('combobox', { name: 'Stage' }).selectOption('o2');
			expect((await saved).status()).toBe(200);
			expect((await api(owner, 'GET', cell)).text).toContain('"o2"');
			expect((await api(p, 'DELETE', cell)).status).toBe(404);
		} else {
			await expect(p.getByRole('combobox', { name: 'Stage' })).toHaveCount(0);
			expect((await api(p, 'PATCH', cell, { values: { [r.stage]: 'o2' } })).status).toBe(403);
		}
	});
}

test('view-only page: no toolbar, hint or block actions, and commands change nothing', async () => {
	const id = await viewOnlyPage(owner, other.username);
	const p = other.p;
	await p.goto(`/pages/${id}`);
	await expect(p.getByText('view only')).toBeVisible();
	await expect(p.locator('.pm')).toContainText('read me');
	await expect(p.getByRole('toolbar', { name: 'Formatting and block tools' })).toHaveCount(0);
	await expect(p.getByText('Type / for blocks')).toHaveCount(0);
	await p.locator('.pm p').first().hover();
	await expect(p.getByRole('button', { name: /Move or edit/ })).toHaveCount(0);
	await commandOnViewOnly(p);
});

test('Shared with me has no Select mode and drops the selection', async () => {
	const n = await sharedNote(owner, other.username);
	const p = other.p;
	await api(p, 'POST', '/api/keep/notes', { title: `Own${stamp()}` });
	await p.goto('/keep');
	await p.getByRole('button', { name: 'Select notes' }).click();
	await expect(p.getByRole('toolbar', { name: 'Selected notes' })).toBeVisible();
	await p.getByRole('link', { name: 'Shared with me' }).click();
	await expect(p.getByText(n.title)).toBeVisible();
	await expect(p.getByRole('toolbar', { name: 'Selected notes' })).toHaveCount(0);
	await expect(p.getByRole('button', { name: 'Select notes' })).toHaveCount(0);
});

test('calendar: a Keep secret item is Busy with "Hide completely"', async () => {
	const day = '2027-03-09';
	const title = `Secret${stamp()}`;
	await owner.goto('/settings/sharing');
	const made = await owner.evaluate(async () => {
		const body = new URLSearchParams([
			['types', 'Work'],
			['hiddenAs', 'none'],
			['expiry', '24h'],
		]);
		const r = await fetch('/settings/sharing?/make', {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body,
		});
		return r.text();
	});
	const code = /LT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(made)![0];
	await other.p.evaluate(async (code) => {
		await fetch('/settings/sharing?/redeem', {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body: new URLSearchParams({ code }),
		});
	}, code);
	await api(other.p, 'PATCH', '/api/me/prefs', { overlapOn: true });
	expect(
		(await api(owner, 'POST', '/api/items', { title, type: 'Work', date: day, time: '04:40', private: true }))
			.status,
	).toBe(201);
	const cal = await api<{ items: { title: string; time: string; busy?: boolean }[] }>(
		other.p,
		'GET',
		`/api/calendar?from=${day}&to=2027-03-10`,
	);
	expect(cal.json.items.filter((i) => i.busy && i.time === '04:40')).toHaveLength(1);
	expect(cal.text).not.toContain(title);
});

test('a disabled account takes no new share, answered like an unknown name', async () => {
	const gone = await partner(owner.context().browser()!, owner);
	await gone.ctx.close();
	await owner.goto('/settings/users');
	const row = owner.locator('tr', { hasText: `@${gone.username}` });
	await row.getByRole('button', { name: 'Disable' }).click();
	await owner.getByRole('alertdialog').getByRole('button', { name: 'Disable' }).click();
	await expect(row).toContainText('disabled');
	const n = (await api<{ note: { id: string } }>(owner, 'POST', '/api/keep/notes', { title: 'x' })).json.note;
	const share = (username: string) =>
		api(owner, 'POST', `/api/shares/note/${n.id}`, { username, permission: 'view' });
	const a = await share(gone.username);
	const b = await share(`nobody${stamp()}`);
	expect([a.status, a.text]).toEqual([b.status, b.text]);
	expect(a.status).toBe(400);
});
