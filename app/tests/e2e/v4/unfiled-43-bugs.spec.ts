// Unfiled 4.3 bugs (desktop): emoji title limits, DB double-load, populated toggle slash menu,
// Keep reopen-while-saving revision race + Undo after lost reply, Backspace below code block, Delete on block group.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import * as k from '../keep-editor-helpers';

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
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

const cleanupPages: string[] = [];
const cleanupItems: string[] = [];
const cleanupNotes: string[] = [];

async function mkPage(page: Page, title: string, content: unknown[] = []) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	cleanupPages.push(id);
	if (content.length) {
		const g = await api(page, 'GET', `/api/pages/${id}`);
		const rev = (g.j as { page: { revision: number } }).page.revision;
		const p = await api(page, 'PATCH', `/api/pages/${id}`, { revision: rev, doc: { type: 'doc', content } });
		expect(p.s).toBe(200);
	}
	return id;
}

const pageDoc = async (page: Page, id: string) =>
	(
		(await api(page, 'GET', `/api/pages/${id}`)).j as {
			page: { doc: { content: Record<string, unknown>[] } };
		}
	).page.doc.content;

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test.afterEach(async ({ page }) => {
	while (cleanupNotes.length) {
		const id = cleanupNotes.pop()!;
		await api(page, 'DELETE', `/api/keep/notes/${id}`).catch(() => {});
	}
	while (cleanupItems.length) {
		const id = cleanupItems.pop()!;
		await api(page, 'DELETE', `/api/items/${id}`).catch(() => {});
	}
	while (cleanupPages.length) {
		const id = cleanupPages.pop()!;
		await api(page, 'DELETE', `/api/pages/${id}`).catch(() => {});
	}
});

test('emoji title limit: 300-char emoji titles work in ItemView, KeepNote, and DatabaseView', async ({
	page,
}) => {
	const emoji151 = '😀'.repeat(151) + 'a';

	// ItemView
	const ir = await api(page, 'POST', '/api/items', { title: emoji151, type: 'Event', date: '2026-12-25' });
	expect(ir.s).toBe(201);
	const itemId = (ir.j as { item: { id: string } }).item.id;
	cleanupItems.push(itemId);
	await page.goto(`/item/${itemId}`);
	await page
		.getByRole('button', { name: /Rename|😀/ })
		.first()
		.click();
	const itemBox = page.locator('#iv-title');
	await expect(itemBox).toBeVisible();
	await itemBox.press('End');
	await itemBox.pressSequentially('b');
	await expect(itemBox).toHaveValue(emoji151 + 'b');

	// KeepNote
	const nr = await api(page, 'POST', '/api/keep/notes', { type: 'text', title: emoji151, body: 'hi' });
	expect(nr.s).toBe(201);
	const noteId = (nr.j as { note: { id: string } }).note.id;
	cleanupNotes.push(noteId);
	await page.goto('/notes');
	await page.locator('article.note', { hasText: '😀' }).first().click();
	const noteBox = page.getByRole('dialog').locator('input.title');
	await expect(noteBox).toBeVisible();
	await noteBox.press('End');
	await noteBox.pressSequentially('b');
	await expect(noteBox).toHaveValue(emoji151 + 'b');

	// DatabaseView
	const dr = await api(page, 'POST', '/api/databases', { title: emoji151 });
	expect(dr.s).toBe(201);
	const dbPageId = (dr.j as { database: { pageId: string } }).database.pageId;
	cleanupPages.push(dbPageId);
	await page.goto(`/pages/${dbPageId}`);
	const dbBox = page.getByLabel('Database name');
	await expect(dbBox).toBeVisible();
	await dbBox.press('End');
	await dbBox.pressSequentially('b');
	await expect(dbBox).toHaveValue(emoji151 + 'b');
});

test('opening a page with a database loads the database once, not twice', async ({ page }) => {
	const dr = await api(page, 'POST', '/api/databases', { title: 'Once DB' });
	expect(dr.s).toBe(201);
	const db = (dr.j as { database: { id: string; pageId: string } }).database;
	cleanupPages.push(db.pageId);

	const hits: string[] = [];
	page.on('request', (req) => {
		if (req.method() === 'GET' && req.url().includes(`/api/databases/${db.id}`)) hits.push(req.url());
	});

	await page.goto(`/pages/${db.pageId}`);
	await expect(page.locator(`[data-db="${db.id}"]`)).toBeVisible();
	await page.waitForLoadState('networkidle');
	expect(hits).toHaveLength(1);
});

for (const cmd of [
	{ slash: '/quote', selector: '.pm .tog blockquote', label: 'quote' },
	{ slash: '/heading', selector: '.pm .tog h1', label: 'heading' },
	{ slash: '/callout', selector: '.pm .tog .callout', label: 'callout' },
]) {
	test(`/${cmd.label} on a populated toggle title opens the toggle and puts the block inside`, async ({
		page,
	}) => {
		const tog = {
			type: 'toggle',
			attrs: { open: false },
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: 'Summary' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] },
			],
		};
		const id = await mkPage(page, `Toggle ${cmd.label}`, [tog]);
		await page.goto(`/pages/${id}`);
		await page.waitForLoadState('networkidle');

		await page.locator('.pm .tog').getByText('Summary', { exact: true }).click();
		await page.keyboard.press('End');
		await page.keyboard.type(` ${cmd.slash}`);
		await expect(page.locator('[data-slash]')).toBeAttached();
		await page.keyboard.press('Enter');

		await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'true');
		await expect(page.locator('.pm .tog')).toContainText('Summary');
		await expect(page.locator(cmd.selector)).toBeVisible();
		await expect(page.locator('.pm .tog')).toContainText('body');
	});
}

test('Keep: reopening a note while its last save is still in flight does not say Save failed when typing', async ({
	page,
}) => {
	const t = k.title('reopen-race');
	const nr = await api(page, 'POST', '/api/keep/notes', { type: 'text', title: t, body: 'first' });
	expect(nr.s).toBe(201);
	const noteId = (nr.j as { note: { id: string } }).note.id;
	cleanupNotes.push(noteId);

	await page.goto('/notes');
	await page.locator('article.note', { hasText: t }).click();
	await expect(k.editor(page)).toBeVisible();

	let release = () => {};
	let seen = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const held = new Promise<void>((r) => (seen = r));
	let heldOnce = false;
	await page.route(`**/api/keep/notes/${noteId}`, async (route) => {
		if (!heldOnce && route.request().method() === 'PATCH') {
			heldOnce = true;
			seen();
			await gate;
		}
		await route.fallback();
	});

	await k.editor(page).locator('textarea.body').fill('first edited');
	await page
		.getByRole('button', { name: 'Close' })
		.first()
		.click()
		.catch(() => {});
	// Wait until the first save PATCH is in flight; close with Back if still open
	if (
		await k
			.editor(page)
			.isVisible()
			.catch(() => false)
	)
		await page.goBack();
	await held;

	// Reopen immediately while the old save PATCH is still in flight
	await page.locator('article.note', { hasText: t }).click();
	await expect(k.editor(page)).toBeVisible();
	const body = k.editor(page).locator('textarea.body');
	await expect(body).toHaveValue('first edited'); // the text on its way, not the one before it
	await body.press('End');
	await body.pressSequentially(' and more');
	release();
	await expect(k.state(page)).toHaveText('Saved', { timeout: 10_000 });
	const stored = await api(page, 'GET', `/api/keep/notes/${noteId}`);
	expect((stored.j as { note: { body: string } }).note.body).toBe('first edited and more');
});

for (const [end, pause] of [
	['saved', 0],
	['refused', 0],
	['cut off', 0],
	['saved', 900], // the autosave timer of the second editor fires while it waits
	['next refused', 900],
] as const)
	test(`Keep: text typed after the save went out is there when the note is opened again (${end}${pause ? ', after a pause' : ''})`, async ({
		page,
	}) => {
		const t = k.title('reopen-late');
		const nr = await api(page, 'POST', '/api/keep/notes', {
			type: 'checklist',
			title: t,
			items: [{ id: `r${Date.now()}`, text: 'milk', checked: false, parentId: null }],
		});
		expect(nr.s, JSON.stringify(nr.j)).toBe(201);
		const noteId = (nr.j as { note: { id: string } }).note.id;
		cleanupNotes.push(noteId);
		await page.goto('/notes');
		const card = page.locator('article.note', { hasText: t });
		await card.click();

		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		let sent = 0;
		await page.route(`**/api/keep/notes/${noteId}`, async (route) => {
			if (route.request().method() !== 'PATCH' || sent++) {
				if (end === 'next refused' && sent === 2)
					return route.fulfill({ status: 500, json: { error: { message: 'no' } } });
				return route.fallback();
			}
			await gate;
			if (end === 'saved' || end === 'next refused') return route.fallback();
			if (end === 'refused') return route.fulfill({ status: 500, json: { error: { message: 'no' } } });
			return route.abort();
		});
		const last = k.rows(page).last();
		await last.press('End');
		await last.press('Enter');
		await k.rows(page).last().pressSequentially('eggs');
		await expect.poll(() => sent).toBe(1);
		// closed and opened twice, with more typed each time, while that first save still runs
		await k.rows(page).last().press('Enter');
		await k.rows(page).last().pressSequentially('bread');
		await page.goBack();
		await card.click();
		expect(await k.onScreen(page)).toEqual(['milk', 'eggs', 'bread']);
		await k.rows(page).last().press('End');
		await k.rows(page).last().press('Enter');
		await k.rows(page).last().pressSequentially('jam');
		await page.waitForTimeout(pause);
		await page.goBack();
		await card.click();
		expect(await k.onScreen(page)).toEqual(['milk', 'eggs', 'bread', 'jam']);
		release();
		await k.rows(page).last().press('End');
		await k.rows(page).last().press('Enter');
		await k.rows(page).last().pressSequentially('tea');
		await expect(k.state(page)).toHaveText('Saved', { timeout: 15_000 });
		await k.both(page, noteId, ['milk', 'eggs', 'bread', 'jam', 'tea']);
		// nothing left waiting, no second copy
		await page.reload();
		await expect(page.locator('article.note', { hasText: t })).toHaveCount(1);
		expect(await k.stored(page, noteId)).toEqual(['milk', 'eggs', 'bread', 'jam', 'tea']);
	});

test('Backspace at the start of a line below a code block keeps a page link title text', async ({ page }) => {
	const targetId = await mkPage(page, 'Linked Target');
	const id = await mkPage(page, 'Code and Link', [
		{ type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1;' }] },
		{
			type: 'paragraph',
			content: [
				{ type: 'text', text: 'see ' },
				{ type: 'pageLink', attrs: { pageId: targetId } },
			],
		},
	]);

	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');

	await expect(page.locator('.pm > pre')).toHaveCount(1);
	await page.locator('.pm > p', { hasText: 'see' }).click({ position: { x: 4, y: 8 } });
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				const p = document.querySelector('.pm > p');
				if (!p?.firstChild) throw new Error('missing paragraph');
				const range = document.createRange();
				range.setStart(p.firstChild, 0);
				range.collapse(true);
				const sel = getSelection();
				sel?.removeAllRanges();
				sel?.addRange(range);
				document.dispatchEvent(new Event('selectionchange'));
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);
	await page.keyboard.press('Backspace');

	await expect(page.locator('.pm > pre')).toHaveCount(1);
	await expect(page.locator('.pm > pre')).toContainText('see ');
	await expect(page.locator('.pm > pre')).toContainText('Linked Target');
	await expect.poll(async () => JSON.stringify(await pageDoc(page, id))).toContain('Linked Target');
});

test('Delete key deletes a selected group of blocks', async ({ page }) => {
	const id = await mkPage(page, 'Delete group', [
		{ type: 'paragraph', content: [{ type: 'text', text: 'alpha' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: 'bravo' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: 'charlie' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: 'delta' }] },
	]);

	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');

	await page.getByText('alpha', { exact: true }).click();
	await page.getByText('charlie', { exact: true }).click({ modifiers: ['Shift'] });
	await expect(page.locator('.bhbar')).toHaveAttribute('aria-label', '3 blocks selected');

	await page.keyboard.press('Delete');
	await expect(page.locator('.bhbar')).toHaveCount(0);
	await expect(page.locator('.pm > p')).toHaveText(['delta']);
});
