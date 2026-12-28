// 4.3 Keep lists on phone: #683, #684, #685, #727.
import { expect, test, type Page } from '@playwright/test';
import { finger, signIn } from './helpers';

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

async function longPress(page: Page, card: ReturnType<Page['locator']>) {
	await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	const open = card.locator('button.open');
	const b = (await open.boundingBox())!;
	const f = await finger(page);
	await f.send('touchStart', b.x + b.width / 2, b.y + b.height / 2);
	await page.waitForTimeout(650);
	await f.send('touchEnd');
	await f.done();
	await page.waitForTimeout(150);
}

test('#683: long-pressing a note selects only that note, never the one above', async ({ page }, info) => {
	await signIn(page);
	const P = info.project.name;
	const binder = (await api(page, 'POST', '/api/keep/binders', { name: `Hold683 ${P}` })).j.binder
		.id as string;
	const made: string[] = [];
	for (const t of ['Above', 'Middle', 'Below']) {
		const r = await api(page, 'POST', '/api/keep/notes', {
			title: `${t}683 ${P}`,
			body: 'touch hold test',
			binders: [binder],
		});
		made.push(r.j.note.id as string);
	}
	await page.goto(`/notes?binder=${binder}`);
	const cards = page.locator('article.note');
	await expect(cards).toHaveCount(3);
	const heldId = (await cards.nth(1).getAttribute('data-id'))!;
	await longPress(page, cards.nth(1));

	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	await expect(bar).toContainText('1 selected');
	await expect(page.locator('article.note.sel')).toHaveCount(1);
	await expect(page.locator('article.note.sel').first()).toHaveAttribute('data-id', heldId);

	// cleanup
	await bar.getByRole('button', { name: 'Done' }).click();
	for (const id of made) {
		await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
		await api(page, 'DELETE', `/api/keep/notes/${id}`);
	}
	await api(page, 'DELETE', `/api/keep/binders/${binder}`);
});

test('#684: phone Archive and Trash support long-press select mode and bulk Restore', async ({
	page,
}, info) => {
	await signIn(page);
	const P = info.project.name;
	const n1 = (await api(page, 'POST', '/api/keep/notes', { title: `Arch684A ${P}`, body: 'x' })).j.note
		.id as string;
	const n2 = (await api(page, 'POST', '/api/keep/notes', { title: `Arch684B ${P}`, body: 'x' })).j.note
		.id as string;
	await api(page, 'PATCH', `/api/keep/notes/${n1}`, { archived: true });
	await api(page, 'PATCH', `/api/keep/notes/${n2}`, { archived: true });

	// Archive: long-press enters select mode with Unarchive + Delete
	await page.goto('/notes?scope=archive');
	const a1 = page.locator(`article.note[data-id="${n1}"]`);
	await expect(a1).toBeVisible();
	await longPress(page, a1);
	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	await expect(bar).toBeVisible();
	await expect(bar).toContainText('1 selected');
	await expect(bar.getByRole('button', { name: 'Unarchive' })).toBeVisible();
	await bar.getByRole('button', { name: 'Done' }).click();

	// Trash: long-press enters select mode, tapping 2nd card selects it too, bulk Restore works
	await api(page, 'PATCH', `/api/keep/notes/${n1}`, { trashed: true });
	await api(page, 'PATCH', `/api/keep/notes/${n2}`, { trashed: true });
	await page.goto('/notes?scope=trash');
	const t1 = page.locator(`article.note[data-id="${n1}"]`);
	const t2 = page.locator(`article.note[data-id="${n2}"]`);
	await expect(t1).toBeVisible();
	await longPress(page, t1);
	await expect(bar).toContainText('1 selected');
	await t2.locator('button.open').click();
	await expect(bar).toContainText('2 selected');
	await bar.getByRole('button', { name: 'Restore' }).click();
	await expect(page.locator('.toast')).toContainText('Restored 2');
	await expect(t1).toHaveCount(0);
	await expect(t2).toHaveCount(0);

	// cleanup
	for (const id of [n1, n2]) {
		await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
		await api(page, 'DELETE', `/api/keep/notes/${id}`);
	}
});

test('#685: phone bulk Archive is all-or-nothing and Retry archives remaining notes', async ({
	page,
}, info) => {
	await signIn(page);
	const P = info.project.name;
	const binder = (await api(page, 'POST', '/api/keep/binders', { name: `Bulk685 ${P}` })).j.binder
		.id as string;
	const ids: string[] = [];
	for (const t of ['P1', 'PGone', 'P3']) {
		const r = await api(page, 'POST', '/api/keep/notes', {
			title: `${t} ${P}`,
			body: 'x',
			binders: [binder],
		});
		ids.push(r.j.note.id as string);
	}
	await page.goto(`/notes?binder=${binder}`);
	await longPress(page, page.locator(`article.note[data-id="${ids[0]}"]`));
	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	await expect(bar).toContainText('1 selected');
	await page.locator(`article.note[data-id="${ids[1]}"] button.open`).click();
	await page.locator(`article.note[data-id="${ids[2]}"] button.open`).click();
	await expect(bar).toContainText('3 selected');

	await api(page, 'PATCH', `/api/keep/notes/${ids[1]}`, { trashed: true });
	await bar.getByRole('button', { name: 'Archive' }).click();

	const toast = page.locator('.toast');
	await expect(toast).toContainText('Nothing changed: 1 selected note is no longer here.');
	await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
	await expect(bar).toContainText('2 selected');
	expect((await api(page, 'GET', `/api/keep/notes/${ids[0]}`)).j.note.archived).toBe(false);
	expect((await api(page, 'GET', `/api/keep/notes/${ids[2]}`)).j.note.archived).toBe(false);

	await toast.getByRole('button', { name: 'Retry' }).click();
	await expect(page.locator('.toast')).toContainText('Archived 2');
	expect((await api(page, 'GET', `/api/keep/notes/${ids[0]}`)).j.note.archived).toBe(true);
	expect((await api(page, 'GET', `/api/keep/notes/${ids[2]}`)).j.note.archived).toBe(true);

	// cleanup
	for (const id of ids) {
		await api(page, 'PATCH', `/api/keep/notes/${id}`, { trashed: true });
		await api(page, 'DELETE', `/api/keep/notes/${id}`);
	}
	await api(page, 'DELETE', `/api/keep/binders/${binder}`);
});

test('#727: phone deleting a label clears its active filter and restores list', async ({ page }, info) => {
	await signIn(page);
	const P = info.project.name;
	const lName = `PDel727${P}`;
	const label = (await api(page, 'POST', '/api/keep/labels', { name: lName })).j.label;
	const note = (
		await api(page, 'POST', '/api/keep/notes', { title: `PKeep727 ${P}`, body: 'x', labels: [label.id] })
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

	// cleanup
	await api(page, 'PATCH', `/api/keep/notes/${note.id}`, { trashed: true });
	await api(page, 'DELETE', `/api/keep/notes/${note.id}`);
});
