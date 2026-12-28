// 4.3 Keep lists on desktop: #678, #679, #685, #695, #705, #727, #730.
import { expect, test, type Page } from '@playwright/test';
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

	await page.goto('/notes');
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

test('SHELL-7: archiving a pinned note says that the pin goes; Undo brings both back', async ({ page }) => {
	await signIn(page);
	const title = `Pin7 ${Date.now().toString(36)}`;
	const id = (await api(page, 'POST', '/api/keep/notes', { title, pinned: true })).j.note.id as string;
	const card = page.locator(`article.note[data-id="${id}"]`);
	await page.goto('/notes');
	await card.hover();
	await card.getByRole('button', { name: 'Archive', exact: true }).click();
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Note archived and unpinned');
	await toast.getByRole('button', { name: 'Undo' }).click();
	await card.hover();
	await expect(card.getByRole('button', { name: 'Unpin', exact: true })).toBeVisible();
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${id}`);
});

test('SHELL-7: inside a note the message follows the pin you just set', async ({ page }) => {
	await signIn(page);
	const title = `Pin7b ${Date.now().toString(36)}`;
	const id = (await api(page, 'POST', '/api/keep/notes', { title })).j.note.id as string;
	await page.goto(`/notes?note=${id}`);
	const dlg = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Title') });
	await dlg.getByRole('button', { name: 'Pin', exact: true }).click();
	await dlg.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Note archived and unpinned');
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

	await page.goto('/notes');
	await card.hover();
	await card.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Note archived');

	await page.goto('/notes?scope=archive');
	await card.hover();
	await card.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Moved to Trash');

	await page.goto('/notes?scope=trash');
	await card.hover();
	await card.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Restored');

	await page.goto('/notes');
	await expect(card).toBeVisible();
	await page.goto('/notes?scope=archive');
	await expect(card).toHaveCount(0);

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${id}`);
});

test('#685: bulk Archive is all-or-nothing, says so, drops the gone note, and Retry finishes', async ({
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

	await page.goto('/notes');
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
	await expect(toast).toContainText('Nothing changed: 1 selected note is no longer here.');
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

	await page.goto(`/notes?binder=${binder.id}`);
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

test('#705: /notes?note=<id> opens a note that is not in the shown list', async ({ page }) => {
	await signIn(page);
	const title = `Deep705 ${Date.now().toString(36)}`;
	const id = (await api(page, 'POST', '/api/keep/notes', { title, body: 'deep' })).j.note.id as string;
	// not in the list the page loads: the same path as a note past the 1000-note window
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { archived: true });
	await page.goto(`/notes?note=${id}`);
	const dlg = page.locator('.note.card[role=dialog]');
	await expect(dlg.locator('input.title')).toHaveValue(title);
	await expect(page).not.toHaveURL(/note=/);
	await dlg.locator('textarea.body').fill('edited from a link');
	await expect(dlg.getByText('Saved', { exact: true })).toBeVisible();
	expect((await api(page, 'GET', `/api/keep/notes/${id}`)).j.note.body).toBe('edited from a link');

	await page.goto('/notes?note=kn_nothingthere');
	await expect(page.locator('.toast')).toContainText('Not found');
	await expect(dlg).toHaveCount(0);
	await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${id}`);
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

	await page.goto(`/notes?label=${label.id}`);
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

test('#730: Shared scope never shows a label as an active filter', async ({ page }) => {
	await signIn(page);
	const name = `L730${Date.now().toString(36)}`;
	const lab = (await api(page, 'POST', '/api/keep/labels', { name })).j.label;
	await page.goto(`/notes?scope=shared&label=${lab.id}`);
	await expect(page.locator('nav.side button.lab[aria-pressed=true]')).toHaveCount(0);
	await expect(page.locator('.filters')).toHaveCount(0);

	await page.locator('nav.side button.lab', { hasText: name }).click();
	await expect(page).not.toHaveURL(/scope=shared/);
	await expect(page).toHaveURL(new RegExp(`label=${lab.id}`));
	await expect(page.locator('.filters')).toBeVisible();
	await api(page, 'DELETE', `/api/keep/labels/${lab.id}`);
});
