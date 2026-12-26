// QA Charter 2: #1 (queued Keep images preserved/deleted across reopen) and #8 (close during upload clears timer / skips mutation).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './phone/helpers';

const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
);

const createdNotes: string[] = [];

async function uploadImage(page: Page, name: string): Promise<{ id: string; url: string }> {
	return page.evaluate(
		async ({ bytes, fileName }) => {
			const r = await fetch(`/api/attachments?name=${encodeURIComponent(fileName)}`, {
				method: 'POST',
				headers: { 'content-type': 'image/png' },
				body: new Uint8Array(bytes),
			});
			const j = (await r.json()) as { attachment: { id: string; url: string } };
			return j.attachment;
		},
		{ bytes: [...PNG], fileName: name },
	);
}

test.describe('QA Charter 2 Keep offline images and upload close', () => {
	test.afterAll(async ({ browser }) => {
		if (!createdNotes.length) return;
		const ctx = await browser.newContext({ serviceWorkers: 'block' });
		const p = await ctx.newPage();
		await signIn(p);
		const headers = { Origin: new URL(p.url()).origin };
		for (const id of createdNotes) {
			await p.request.patch(`/api/keep/notes/${id}`, { headers, data: { trashed: true } }).catch(() => {});
			await p.request.delete(`/api/keep/notes/${id}`, { headers }).catch(() => {});
		}
		await ctx.close();
	});

	test('#1: new offline Keep note preserves uploaded image across reopen and sync', async ({ browser }) => {
		const ctx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			serviceWorkers: 'block',
		});
		const page = await ctx.newPage();
		await signIn(page);
		await page.goto('/keep');

		const title = `QA1-new-${Date.now().toString(36)}`;
		await page.getByRole('button', { name: /new note/i }).click();
		const dlg = page.getByRole('dialog');
		await expect(dlg).toBeVisible();

		// Upload image while online (before autosave runs)
		const upPromise = page.waitForResponse(
			(r) => r.url().includes('/api/attachments?name=') && r.request().method() === 'POST',
		);
		await dlg.locator('input[type="file"]').setInputFiles({
			name: 'qa1-new.png',
			mimeType: 'image/png',
			buffer: PNG,
		});
		const upRes = await upPromise;
		expect(upRes.status()).toBe(201);
		const uploaded = ((await upRes.json()) as { attachment: { id: string } }).attachment;
		await expect(dlg.locator('figure img')).toHaveCount(1);

		// Go offline before closing so the note queues with noteId: null
		await ctx.setOffline(true);
		await dlg.locator('input.title').fill(title);
		await dlg.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(dlg).toBeHidden();

		// Card preview should show the image immediately
		const card = page.locator('article.note', { hasText: title });
		await expect(card).toBeVisible();
		await expect(card.locator('img')).toHaveCount(1);

		// Reopen while still offline -> image must still be present
		await card.locator('button.open').click();
		await expect(dlg.locator('figure img')).toHaveCount(1);

		// Edit title and reconnect -> synced server note must keep the image id
		await dlg.locator('input.title').fill(`${title}-edited`);
		await ctx.setOffline(false);
		await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 15_000 });
		await dlg.getByRole('button', { name: 'Close', exact: true }).click();

		const saved = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes?scope=active');
			const j = (await r.json()) as { notes: { id: string; title: string; images: { id: string }[] }[] };
			return j.notes.find((n) => n.title === t);
		}, `${title}-edited`);
		expect(saved).toBeTruthy();
		createdNotes.push(saved!.id);
		expect(saved!.images.map((i) => i.id)).toEqual([uploaded.id]);
		await ctx.close();
	});

	test('#1: existing Keep note with image deleted offline does not resurrect it on reopen', async ({
		browser,
	}) => {
		const ctx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			serviceWorkers: 'block',
		});
		const page = await ctx.newPage();
		await signIn(page);
		await page.goto('/keep');

		const title = `QA1-del-${Date.now().toString(36)}`;
		const img1 = await uploadImage(page, 'keep-1.png');
		const img2 = await uploadImage(page, 'keep-2.png');
		const noteId = await page.evaluate(
			async ({ t, imgs }) => {
				const r = await fetch('/api/keep/notes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t, body: 'two images', images: imgs }),
				});
				return ((await r.json()) as { note: { id: string } }).note.id;
			},
			{ t: title, imgs: [img1.id, img2.id] },
		);
		createdNotes.push(noteId);

		await page.goto('/keep');
		await page.locator('article.note', { hasText: title }).locator('button.open').click();
		const dlg = page.getByRole('dialog');
		await expect(dlg.locator('figure')).toHaveCount(2);

		// Go offline, remove second image, close
		await ctx.setOffline(true);
		await dlg
			.locator('figure')
			.nth(1)
			.getByRole('button', { name: /remove|×/i })
			.click();
		await expect(dlg.locator('figure')).toHaveCount(1);
		await dlg.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(dlg).toBeHidden();

		// Reopen while offline -> must still have only 1 image (img2 not resurrected)
		await page.locator('article.note', { hasText: title }).locator('button.open').click();
		await expect(dlg.locator('figure')).toHaveCount(1);

		// Edit body and reconnect -> server note must have only img1
		await dlg.locator('textarea.body').fill('one image left');
		await ctx.setOffline(false);
		await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 15_000 });
		await dlg.getByRole('button', { name: 'Close', exact: true }).click();

		const serverNote = await page.evaluate(async (id) => {
			const r = await fetch(`/api/keep/notes/${id}`);
			return ((await r.json()) as { note: { images: { id: string }[]; body: string } }).note;
		}, noteId);
		expect(serverNote.body).toBe('one image left');
		expect(serverNote.images.map((i) => i.id)).toEqual([img1.id]);
		await ctx.close();
	});

	test('#8: closing a Keep note during an in-flight image upload does not fire a late save', async ({
		browser,
	}) => {
		const ctx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			serviceWorkers: 'block',
		});
		const page = await ctx.newPage();
		await signIn(page);
		await page.goto('/keep');

		const title = `QA8-close-${Date.now().toString(36)}`;
		let uploadStarted!: () => void;
		let releaseUpload!: () => void;
		const started = new Promise<void>((r) => (uploadStarted = r));
		const gate = new Promise<void>((r) => (releaseUpload = r));

		await page.route('**/api/attachments?name=*', async (route) => {
			if (route.request().method() === 'POST') {
				uploadStarted();
				await gate;
			}
			await route.continue();
		});

		const existingId = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: t, body: 'clean' }),
			});
			return ((await r.json()) as { note: { id: string } }).note.id;
		}, `${title}-ex`);
		createdNotes.push(existingId);

		const latePatches: string[] = [];
		await page.route(`**/api/keep/notes/${existingId}`, async (route) => {
			if (route.request().method() === 'PATCH') latePatches.push(route.request().postData() ?? '');
			await route.continue();
		});

		await page.goto('/keep');
		await page
			.locator('article.note', { hasText: `${title}-ex` })
			.locator('button.open')
			.click();
		const dlg = page.getByRole('dialog');
		await expect(dlg).toBeVisible();

		await dlg.locator('input[type="file"]').setInputFiles({
			name: 'qa8-slow.png',
			mimeType: 'image/png',
			buffer: PNG,
		});
		await started;
		await dlg.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(dlg).toBeHidden();

		releaseUpload();
		// Wait past the 600ms autosave debounce timer
		await page.waitForTimeout(1000);
		expect(latePatches).toHaveLength(0);

		const after = await page.evaluate(async (id) => {
			const r = await fetch(`/api/keep/notes/${id}`);
			return ((await r.json()) as { note: { images: { id: string }[] } }).note;
		}, existingId);
		expect(after.images).toHaveLength(0);
		await ctx.close();
	});
});
