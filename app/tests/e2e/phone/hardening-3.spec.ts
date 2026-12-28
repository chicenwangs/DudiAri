// Hardening (#702, #722, #795, #799) on the phone.
import { expect, test, type Page } from '@playwright/test';
import { longPress, signIn } from './helpers';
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

test.beforeAll(async ({ browser }) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	owner = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL })
	).newPage();
	await signIn(owner);
	other = await partner(browser, owner);
});
test.afterAll(async () => {
	await other?.ctx.close();
	await owner?.context().close();
});

test('view-only page: a tap inside it brings no toolbar and no block actions', async () => {
	const id = await viewOnlyPage(owner, other.username);
	const p = other.p;
	await p.goto(`/pages/${id}`);
	await expect(p.locator('.pm')).toContainText('read me');
	await p.getByRole('button', { name: 'View settings' }).tap();
	await expect(p.getByRole('toolbar', { name: 'Formatting and block tools' })).toHaveCount(0);
	await expect(p.getByRole('button', { name: 'Block actions' })).toHaveCount(0);
	await commandOnViewOnly(p);
});

test('record page shared view only: no database name or link', async () => {
	const r = await sharedRecord(owner, other.username, 'view');
	const p = other.p;
	await p.goto(`/pages/${r.pageId}`);
	await expect(p.getByText('Details')).toBeVisible();
	await expect(p.getByText(r.dbName)).toHaveCount(0);
	await expect(p.getByRole('link', { name: /Back to/ })).toHaveCount(0);
	const raw = await api(p, 'GET', `/pages/${r.pageId}/__data.json`);
	expect(raw.text).not.toContain(r.dbName);
});

test('Shared with me has no Select mode', async () => {
	const n = await sharedNote(owner, other.username);
	const p = other.p;
	const own = `Own${stamp()}`;
	await api(p, 'POST', '/api/keep/notes', { title: own });
	await p.goto('/notes');
	await expect(async () => {
		await longPress(p, p.locator('article.note', { hasText: own }));
		await expect(p.getByRole('toolbar', { name: 'Selected notes' })).toBeVisible({ timeout: 1000 });
	}).toPass();
	await p.getByRole('link', { name: 'Shared with me' }).tap();
	await expect(p.getByText(n.title)).toBeVisible();
	await expect(p.getByRole('toolbar', { name: 'Selected notes' })).toHaveCount(0);
});
