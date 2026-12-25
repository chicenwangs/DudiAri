// PR #891 desktop e2e tests: #678, #679, #685, #695, #705, #727, #730.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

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

async function ensureOpenSignup(owner: Page) {
	await owner.goto('/settings/users');
	const radio = owner.locator('input[name="open"][value="1"]');
	if (!(await radio.isChecked())) {
		await radio.check();
		await owner.getByRole('button', { name: 'Save' }).click();
		await expect(owner.getByText('Saved.')).toBeVisible();
	}
}

async function newUser(browser: Browser, username: string) {
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await page.goto('/signup');
	await page.fill('#nu', username);
	await page.fill('#dn', `User ${username}`);
	await page.fill('#np', `${PW} 2`);
	await page.fill('#cp', `${PW} 2`);
	await page.getByRole('button', { name: 'Create account' }).click();
	await page.waitForURL((u) => u.pathname === '/');
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, page };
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

test('#678: label and body saved inside a note show immediately on close without reload', async ({
	page,
}) => {
	await signIn(page);
	const stamp = Date.now().toString(36);
	const title = `Stale678 ${stamp}`;
	const label = `Lab678${stamp}`;
	const made = await api(page, 'POST', '/api/keep/notes', { title, body: 'initial body' });
	expect(made.s).toBe(201);
	const id = made.j.note.id as string;

	await page.goto('/keep');
	const card = page.locator(`article.note[data-id="${id}"]`);
	await expect(card).toBeVisible();
	await card.locator('button.open').click();

	const dlg = page.locator('.note.card[role=dialog]');
	await expect(dlg).toBeVisible();
	await dlg.locator('input[aria-label="New label"]').fill(label);
	await dlg.locator('input[aria-label="New label"]').press('Enter');
	await expect(
		dlg.locator(`.chips[aria-label=Labels] .chip[aria-pressed=true]`, { hasText: `#${label}` }),
	).toBeVisible();
	await dlg.locator('textarea.body').fill('updated body one');
	// Close immediately after typing/label save so history.back() races with invalidateAll()
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(dlg).toBeHidden();

	await expect(page.locator('nav.side .lab', { hasText: `#${label}` })).toBeVisible({ timeout: 5000 });
	await expect(card.locator('.tag', { hasText: `#${label}` })).toBeVisible({ timeout: 5000 });
	await expect(card).toContainText('updated body one', { timeout: 5000 });

	// Reopening must carry the fresh revision so a second edit does not hit 409
	await card.locator('button.open').click();
	await expect(dlg).toBeVisible();
	await expect(dlg.locator('textarea.body')).toHaveValue('updated body one');
	await dlg.locator('textarea.body').fill('updated body two');
	await expect(dlg.getByText('Saved', { exact: true })).toBeVisible({ timeout: 5000 });
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(dlg).toBeHidden();
	await expect(card).toContainText('updated body two', { timeout: 5000 });

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${id}`);
});

test('#679: note archived before trashing restores into active list', async ({ page }) => {
	await signIn(page);
	const title = `Restore679 ${Date.now().toString(36)}`;
	const made = await api(page, 'POST', '/api/keep/notes', { title, body: 'restore me' });
	expect(made.s).toBe(201);
	const id = made.j.note.id as string;
	const card = page.locator(`article.note[data-id="${id}"]`);

	await page.goto('/keep');
	await card.hover();
	await card.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Note archived');

	await page.goto('/keep?scope=archive');
	await card.hover();
	await card.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Moved to Trash');

	await page.goto('/keep?scope=trash');
	await card.hover();
	await card.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Restored');

	await page.goto('/keep');
	await expect(card).toBeVisible();
	await page.goto('/keep?scope=archive');
	await expect(card).toHaveCount(0);

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${id}`);
});

test('#685: bulk Archive is all-or-nothing, names the missing note, drops it, and Retry finishes', async ({
	page,
}) => {
	await signIn(page);
	const s = Date.now().toString(36);
	const titles = [`Bulk1 ${s}`, `BulkGone ${s}`, `Bulk3 ${s}`];
	const ids: string[] = [];
	for (const t of titles) {
		const r = await api(page, 'POST', '/api/keep/notes', { title: t, body: 'bulk 685' });
		expect(r.s).toBe(201);
		ids.push(r.j.note.id as string);
	}

	await page.goto('/keep');
	await page.getByRole('button', { name: 'Select notes' }).click();
	for (const id of ids) {
		await page.locator(`article.note[data-id="${id}"] input[type=checkbox]`).check();
	}
	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	await expect(bar).toContainText('3 selected');

	// Trash middle note from "another device"
	expect((await api(page, 'PATCH', `/api/keep/notes/${ids[1]}`, { trashed: true })).s).toBe(200);

	await bar.getByRole('button', { name: 'Archive', exact: true }).click();
	const toast = page.locator('.toast');
	await expect(toast).toBeVisible();
	await expect(toast).toContainText(`BulkGone ${s}`);
	await expect(toast).toContainText(/nothing changed/i);
	await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
	await expect(bar).toContainText('2 selected');

	// All-or-nothing: neither first nor third changed yet
	expect((await api(page, 'GET', `/api/keep/notes/${ids[0]}`)).j.note.archived).toBe(false);
	expect((await api(page, 'GET', `/api/keep/notes/${ids[2]}`)).j.note.archived).toBe(false);

	await toast.getByRole('button', { name: 'Retry' }).click();
	await expect(page.locator('.toast')).toContainText('Archived 2');
	expect((await api(page, 'GET', `/api/keep/notes/${ids[0]}`)).j.note.archived).toBe(true);
	expect((await api(page, 'GET', `/api/keep/notes/${ids[2]}`)).j.note.archived).toBe(true);

	// Single Undo restores both
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator(`article.note[data-id="${ids[0]}"]`)).toBeVisible();
	await expect(page.locator(`article.note[data-id="${ids[2]}"]`)).toBeVisible();

	// cleanup
	for (const id of ids) {
		await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
		await api(page, 'DELETE', `/api/keep/notes/${id}`);
	}
});

test('#695: binder and label counts match active list after archiving', async ({ page }) => {
	await signIn(page);
	const s = Date.now().toString(36);
	const bName = `Binder695 ${s}`;
	const lName = `Label695${s}`;
	const binder = (await api(page, 'POST', '/api/keep/binders', { name: bName })).j.binder;
	const label = (await api(page, 'POST', '/api/keep/labels', { name: lName })).j.label;
	const note = (
		await api(page, 'POST', '/api/keep/notes', {
			title: `Counted ${s}`,
			body: 'x',
			binders: [binder.id],
			labels: [label.id],
		})
	).j.note;

	await page.goto(`/keep?binder=${binder.id}`);
	const bChip = page.locator('nav.side a', { hasText: bName });
	const lChip = page.locator('nav.side button.lab', { hasText: lName });
	await expect(bChip.locator('.n')).toHaveText('1');
	await expect(lChip.locator('.n')).toHaveText('1');

	const card = page.locator(`article.note[data-id="${note.id}"]`);
	await card.hover();
	await card.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(card).toHaveCount(0);
	await expect(page.locator('.empty')).toContainText('This binder is empty');
	await expect(bChip.locator('.n')).toHaveText('0');
	await expect(lChip.locator('.n')).toHaveText('0');

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${note.id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${note.id}`);
	await api(page, 'DELETE', `/api/keep/binders/${binder.id}`);
	await api(page, 'DELETE', `/api/keep/labels/${label.id}`);
});

test('#705: /keep?note=<id> opens a note outside the 1000-note window', async ({ page, browser }) => {
	test.setTimeout(120_000);
	await signIn(page);
	await ensureOpenSignup(page);
	const u = await newUser(browser, `deep705${Date.now().toString(36)}`);
	try {
		const oldest = (await api(u.page, 'POST', '/api/keep/notes', { title: 'Oldest705 target', body: 'deep' }))
			.j.note;
		// Seed 1002 newer notes in parallel batches so `oldest` drops past LIMIT 1000
		await u.page.evaluate(async () => {
			const total = 1002;
			const batch = 50;
			for (let i = 0; i < total; i += batch) {
				await Promise.all(
					Array.from({ length: Math.min(batch, total - i) }, (_, j) =>
						fetch('/api/keep/notes', {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ title: `N${i + j}`, body: 'x' }),
						}),
					),
				);
			}
		});
		const list = (await api(u.page, 'GET', '/api/keep/notes?scope=active')).j.notes as { id: string }[];
		expect(list).toHaveLength(1000);
		expect(list.some((n) => n.id === oldest.id)).toBe(false);

		await u.page.goto(`/keep?note=${oldest.id}`);
		const dlg = u.page.locator('.note.card[role=dialog]');
		await expect(dlg).toBeVisible({ timeout: 15_000 });
		await expect(dlg.locator('input.title')).toHaveValue('Oldest705 target');
	} finally {
		await u.ctx.close();
	}
});

test('#727: deleting a label while its filter is active clears the filter and restores notes', async ({
	page,
}) => {
	await signIn(page);
	const s = Date.now().toString(36);
	const lName = `Del727${s}`;
	const label = (await api(page, 'POST', '/api/keep/labels', { name: lName })).j.label;
	const note = (
		await api(page, 'POST', '/api/keep/notes', {
			title: `Keep727 ${s}`,
			body: 'still here',
			labels: [label.id],
		})
	).j.note;

	await page.goto(`/keep?label=${label.id}`);
	await expect(page.locator(`article.note[data-id="${note.id}"]`)).toBeVisible();

	await page.getByRole('button', { name: `Rename or delete label ${lName}` }).click();
	const dlg = page.locator('.dlg');
	await expect(dlg).toBeVisible();
	await dlg.locator('input.in').fill('');
	await dlg.getByRole('button', { name: 'Save' }).click();
	await page.locator('.dlg').getByRole('button', { name: 'Delete' }).click();

	await expect(page).not.toHaveURL(/label=/, { timeout: 5000 });
	await expect(page.locator(`article.note[data-id="${note.id}"]`)).toBeVisible({ timeout: 5000 });
	await expect(page.locator('.filters')).toHaveCount(0);

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${note.id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${note.id}`);
});

test('#730: Shared scope never shows a fake active label filter', async ({ page, browser }) => {
	await signIn(page);
	await ensureOpenSignup(page);
	const s = Date.now().toString(36);
	const userA = await newUser(browser, `sha730${s}`);
	const userB = await newUser(browser, `shb730${s}`);
	try {
		const lab = (await api(userA.page, 'POST', '/api/keep/labels', { name: `L730${s}` })).j.label;
		const bNote = (await api(userB.page, 'POST', '/api/keep/notes', { title: `Shared730 ${s}`, body: 'hi' }))
			.j.note;
		expect(
			(
				await api(userB.page, 'POST', `/api/shares/note/${bNote.id}`, {
					username: `sha730${s}`,
					permission: 'view',
				})
			).s,
		).toBe(200);

		// Direct URL with ?scope=shared&label=... must NOT show a fake active filter
		await userA.page.goto(`/keep?scope=shared&label=${lab.id}`);
		await expect(userA.page.locator(`article.note[data-id="${bNote.id}"]`)).toBeVisible();
		await expect(userA.page.locator('nav.side button.lab[aria-pressed=true]')).toHaveCount(0);
		await expect(userA.page.locator('.filters')).toHaveCount(0);

		// Clicking a label chip from Shared scope switches out of Shared into active scope with that label
		await userA.page.goto('/keep?scope=shared');
		await expect(userA.page.locator(`article.note[data-id="${bNote.id}"]`)).toBeVisible();
		await userA.page.locator('nav.side button.lab', { hasText: `L730${s}` }).click();
		await expect(userA.page).not.toHaveURL(/scope=shared/);
		await expect(userA.page).toHaveURL(new RegExp(`label=${lab.id}`));
		await expect(userA.page.locator(`article.note[data-id="${bNote.id}"]`)).toHaveCount(0);
	} finally {
		await userA.ctx.close();
		await userB.ctx.close();
	}
});
