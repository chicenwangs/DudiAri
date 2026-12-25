// PR 892: Pictures and files open where you expect (#686, #776, #852).
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { partner } from './keep-editor-helpers';
import { signIn } from './phone/helpers';

const PNG_B64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function uploadAttachment(
	page: Page,
	name: string,
	mime: string,
	bytes: string | Buffer,
): Promise<{ id: string; url: string; name: string }> {
	const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
	return page.evaluate(
		async ({ name, mime, b64 }) => {
			const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
			const r = await fetch(`/api/attachments?name=${encodeURIComponent(name)}`, {
				method: 'POST',
				headers: { 'content-type': mime },
				body: bin,
			});
			if (!r.ok) throw new Error(`upload failed: ${r.status}`);
			const j = (await r.json()) as { attachment: { id: string; url: string; name: string } };
			return j.attachment;
		},
		{ name, mime, b64: buf.toString('base64') },
	);
}

async function createPage(page: Page, title: string, content: Record<string, unknown>[]): Promise<string> {
	return page.evaluate(
		async ({ title, content }) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title }),
			});
			if (!r.ok) throw new Error(`create page failed: ${r.status}`);
			const j = (await r.json()) as { page: { id: string; revision: number } };
			const p = await fetch(`/api/pages/${j.page.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: j.page.revision,
					doc: { type: 'doc', content },
				}),
			});
			if (!p.ok) throw new Error(`patch page failed: ${p.status}`);
			return j.page.id;
		},
		{ title, content },
	);
}

async function deletePage(page: Page, id: string) {
	await page.evaluate(async (pid) => {
		await fetch(`/api/pages/${pid}`, { method: 'DELETE' }).catch(() => {});
	}, id);
}

async function deleteNote(page: Page, id: string) {
	await page.evaluate(async (nid) => {
		await fetch(`/api/keep/notes/${nid}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ trashed: true }),
		}).catch(() => {});
		await fetch(`/api/keep/notes/${nid}`, { method: 'DELETE' }).catch(() => {});
	}, id);
}

test.describe('PR 892 · desktop', () => {
	let ctx: BrowserContext;
	let page: Page;
	const createdPages: string[] = [];
	const createdNotes: string[] = [];

	test.beforeAll(async ({ browser }) => {
		ctx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			acceptDownloads: true,
			permissions: ['clipboard-read', 'clipboard-write'],
		});
		page = await ctx.newPage();
		await signIn(page);
	});

	test.beforeEach(async () => {
		await page.unrouteAll();
		await ctx.unrouteAll();
		await ctx.setOffline(false);
	});

	test.afterAll(async () => {
		for (const id of createdPages) await deletePage(page, id);
		for (const id of createdNotes) await deleteNote(page, id);
		await ctx.close();
	});

	test('#776 Keep image thumbnail opens in a lightbox without leaving Keep', async () => {
		const att = await uploadAttachment(page, 'lb-desk.png', 'image/png', Buffer.from(PNG_B64, 'base64'));
		const title = `Lightbox desk ${Date.now().toString(36)}`;
		const noteId = await page.evaluate(
			async ({ t, a }) => {
				const r = await fetch('/api/keep/notes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t, body: 'preview', images: [a] }),
				});
				const j = (await r.json()) as { note: { id: string } };
				return j.note.id;
			},
			{ t: title, a: att.id },
		);
		createdNotes.push(noteId);

		await page.goto('/keep');
		await page.locator('article.note', { hasText: title }).getByText(title).click();
		const note = page.getByRole('dialog', { name: title, exact: true });
		await expect(note).toBeVisible();
		const urlBefore = page.url();

		const img = note.locator('figure img');
		await expect(img).toBeVisible();
		await img.click();

		const lb = page.getByRole('dialog', { name: 'lb-desk.png', exact: true });
		await expect(lb).toBeVisible();
		await expect(lb.locator('img')).toHaveAttribute('src', att.url);
		expect(page.url()).toBe(urlBefore);

		// Escape closes only the lightbox; the note remains open
		await page.keyboard.press('Escape');
		await expect(lb).toBeHidden();
		await expect(note).toBeVisible();

		// Re-open and close with the Close button
		await img.click();
		await expect(lb).toBeVisible();
		await lb.getByRole('button', { name: 'Close image' }).click();
		await expect(lb).toBeHidden();
		await expect(note).toBeVisible();

		// Re-open and close by clicking the backdrop scrim
		await img.click();
		await expect(lb).toBeVisible();
		await lb.locator('.backdrop').click({ position: { x: 10, y: 10 } });
		await expect(lb).toBeHidden();
		await expect(note).toBeVisible();
	});

	test('#686 clicking a file link on an editable page downloads it and stays on the page', async () => {
		const att = await uploadAttachment(page, 'notes-892.txt', 'text/plain', 'hello from 892\n');
		const pid = await createPage(page, `File link desk ${Date.now().toString(36)}`, [
			{
				type: 'paragraph',
				content: [
					{
						type: 'text',
						text: `📎 ${att.name}`,
						marks: [{ type: 'link', attrs: { href: att.url, target: '_blank' } }],
					},
				],
			},
		]);
		createdPages.push(pid);

		await page.goto(`/pages/${pid}`);
		const link = page.locator(`.ProseMirror a[href="${att.url}"]`);
		await expect(link).toBeVisible();

		const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), link.click()]);
		expect(download.suggestedFilename()).toContain('notes-892.txt');
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
	});

	test('#686 clicking an inline image attachment link opens the lightbox instead of leaving the page', async () => {
		const att = await uploadAttachment(page, 'linked-img.png', 'image/png', Buffer.from(PNG_B64, 'base64'));
		const pid = await createPage(page, `Img link desk ${Date.now().toString(36)}`, [
			{
				type: 'paragraph',
				content: [
					{
						type: 'text',
						text: 'linked-img.png',
						marks: [{ type: 'link', attrs: { href: att.url, target: '_blank' } }],
					},
				],
			},
		]);
		createdPages.push(pid);

		await page.goto(`/pages/${pid}`);
		const link = page.locator(`.ProseMirror a[href="${att.url}"]`);
		await expect(link).toBeVisible();
		await link.click();

		const lb = page.getByRole('dialog', { name: 'linked-img.png', exact: true });
		await expect(lb).toBeVisible();
		await expect(lb.locator('img')).toHaveAttribute('src', att.url);
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
		await page.keyboard.press('Escape');
		await expect(lb).toBeHidden();
	});

	test('#686 missing attachment link shows an error toast and offline click reports no connection', async () => {
		const missingUrl = '/api/attachments/att_0000000000000000';
		const pid = await createPage(page, `Missing link desk ${Date.now().toString(36)}`, [
			{
				type: 'paragraph',
				content: [
					{
						type: 'text',
						text: '📎 missing.txt',
						marks: [{ type: 'link', attrs: { href: missingUrl, target: '_blank' } }],
					},
				],
			},
		]);
		createdPages.push(pid);

		await page.goto(`/pages/${pid}`);
		const link = page.locator(`.ProseMirror a[href="${missingUrl}"]`);
		await expect(link).toBeVisible();
		await link.click();
		await expect(page.getByText(/Couldn't open file/i)).toBeVisible();
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);

		await ctx.setOffline(true);
		await link.click();
		await expect(page.getByText(/no connection/i)).toBeVisible();
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
	});

	test('#852 pasting a PNG into a Keep note uploads, previews and saves it; text paste still works', async () => {
		let uploads = 0;
		page.on('request', (r) => {
			if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/attachments') uploads++;
		});

		const title = `Paste desk ${Date.now().toString(36)}`;
		await page.goto('/keep');
		await page.getByRole('button', { name: 'New note' }).click();
		await page.getByPlaceholder('Title').fill(title);
		const ta = page.locator('textarea.body');
		await ta.click();

		// Control: plain text paste still works untouched
		await page.evaluate(async () => navigator.clipboard.writeText('paste-control'));
		await page.keyboard.press('Control+V');
		await expect(ta).toHaveValue('paste-control');

		// Image paste via real clipboard Ctrl+V
		await ta.fill('');
		await ta.focus();
		const wrote = await page.evaluate(async (b64) => {
			const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
			await navigator.clipboard.write([
				new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
			]);
			return 'ok';
		}, PNG_B64);
		expect(wrote).toBe('ok');

		await page.keyboard.press('Control+V');
		await expect(page.locator('figure img')).toHaveCount(1, { timeout: 8000 });
		expect(uploads).toBeGreaterThanOrEqual(1);
		await expect(page.getByText('Saved').first()).toBeVisible({ timeout: 8000 });

		const saved = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes');
			const j = (await r.json()) as { notes: { id: string; title: string; images: { id: string }[] }[] };
			return j.notes.find((n) => n.title === t) ?? null;
		}, title);
		if (saved) createdNotes.push(saved.id);
		expect(saved).not.toBeNull();
		expect(saved!.images.length).toBe(1);
	});

	test('#852 pasted image without extension uploads; unsupported image type shows readable error', async () => {
		const title = `Paste edge ${Date.now().toString(36)}`;
		await page.goto('/keep');
		await page.getByRole('button', { name: 'New note' }).click();
		await page.getByPlaceholder('Title').fill(title);
		const ta = page.locator('textarea.body');
		await ta.click();

		// Dispatch paste event with an extensionless blob named "blob"
		await ta.evaluate((el, b64) => {
			const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], 'blob', { type: 'image/png' }));
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		}, PNG_B64);
		await expect(page.locator('figure img')).toHaveCount(1, { timeout: 8000 });
		await expect(page.getByText('Saved').first()).toBeVisible({ timeout: 8000 });

		// Unsupported image MIME type shows readable error and does not add a thumbnail
		await ta.evaluate((el) => {
			const dt = new DataTransfer();
			dt.items.add(new File(['<svg></svg>'], 'pic.svg', { type: 'image/svg+xml' }));
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		});
		await expect(page.getByText(/pick a png, jpg, gif or webp image/i)).toBeVisible();
		await expect(page.locator('figure img')).toHaveCount(1);

		const saved = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes');
			const j = (await r.json()) as { notes: { id: string; title: string; images: { id: string }[] }[] };
			return j.notes.find((n) => n.title === t) ?? null;
		}, title);
		if (saved) createdNotes.push(saved.id);
		expect(saved).not.toBeNull();
		expect(saved!.images.length).toBe(1);
	});

	test('#686 view-only shared page file link downloads without leaving the page', async ({
		browser,
	}, info) => {
		const other = await partner(page, browser, info);
		let pid = '';
		try {
			const att = await uploadAttachment(other.page, 'shared-892.txt', 'text/plain', 'shared file\n');
			pid = await createPage(other.page, `Shared view ${Date.now().toString(36)}`, [
				{
					type: 'paragraph',
					content: [
						{
							type: 'text',
							text: `📎 ${att.name}`,
							marks: [{ type: 'link', attrs: { href: att.url, target: '_blank' } }],
						},
					],
				},
			]);
			const shared = await other.page.evaluate(
				async ({ id }) => {
					const r = await fetch(`/api/shares/page/${id}`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ username: 'jeremy', permission: 'view' }),
					});
					return r.status;
				},
				{ id: pid },
			);
			expect(shared).toBe(200);

			await page.goto(`/pages/${pid}`);
			const link = page.locator(`.ProseMirror a[href="${att.url}"]`);
			await expect(link).toBeVisible();
			const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), link.click()]);
			expect(download.suggestedFilename()).toContain('shared-892.txt');
			expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
		} finally {
			if (pid) await deletePage(other.page, pid);
			await other.page.context().close();
		}
	});

	test('#852 shared note ignores pasted image without uploading', async ({ browser }, info) => {
		const other = await partner(page, browser, info);
		let noteId = '';
		let uploads = 0;
		const onReq = (r: { method: () => string; url: () => string }) => {
			if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/attachments') uploads++;
		};
		page.on('request', onReq);
		try {
			const title = `Shared paste ${Date.now().toString(36)}`;
			noteId = await other.page.evaluate(async (t) => {
				const r = await fetch('/api/keep/notes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t, body: 'shared body' }),
				});
				const j = (await r.json()) as { note: { id: string } };
				return j.note.id;
			}, title);
			const shared = await other.page.evaluate(async (id) => {
				const r = await fetch(`/api/shares/note/${id}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ username: 'jeremy', permission: 'edit' }),
				});
				return r.status;
			}, noteId);
			expect(shared).toBe(200);

			await page.goto(`/keep?scope=shared&note=${noteId}`);
			const note = page.getByRole('dialog', { name: title, exact: true });
			await expect(note).toBeVisible();
			const ta = note.locator('textarea.body');
			await ta.focus();
			await ta.evaluate((el, b64) => {
				const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
				const dt = new DataTransfer();
				dt.items.add(new File([bytes], 'shared.png', { type: 'image/png' }));
				el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
			}, PNG_B64);
			await page.waitForTimeout(400);
			expect(uploads).toBe(0);
			await expect(note.locator('figure img')).toHaveCount(0);
		} finally {
			page.off('request', onReq);
			if (noteId) await deleteNote(other.page, noteId);
			await other.page.context().close();
		}
	});
});
