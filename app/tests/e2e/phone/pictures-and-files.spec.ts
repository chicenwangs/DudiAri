// 4.3: pictures and files open where you expect on phone (#686, #776, #852).
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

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

test.describe('pictures and files · phone', () => {
	let ctx: BrowserContext;
	let page: Page;
	const createdPages: string[] = [];
	const createdNotes: string[] = [];

	test.beforeAll(async ({ browser }, info) => {
		const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
		ctx = await browser.newContext({
			viewport,
			isMobile,
			hasTouch,
			userAgent,
			deviceScaleFactor,
			acceptDownloads: true,
		});
		page = await ctx.newPage();
		await signIn(page);
	});

	test.afterAll(async () => {
		for (const pid of createdPages) {
			await page.evaluate(async (id) => {
				await fetch(`/api/pages/${id}`, { method: 'DELETE' }).catch(() => {});
			}, pid);
		}
		for (const nid of createdNotes) {
			await page.evaluate(async (id) => {
				await fetch(`/api/keep/notes/${id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ trashed: true }),
				}).catch(() => {});
				await fetch(`/api/keep/notes/${id}`, { method: 'DELETE' }).catch(() => {});
			}, nid);
		}
		await ctx.close();
	});

	test('#776 tapping a Keep image opens a lightbox over Keep; Back closes only the lightbox; 48 dp targets', async () => {
		const info = test.info();
		const att = await uploadAttachment(
			page,
			`lb-${info.project.name}.png`,
			'image/png',
			Buffer.from(PNG_B64, 'base64'),
		);
		const title = `Lightbox ${info.project.name}`;
		const noteId = await page.evaluate(
			async ({ t, a }) => {
				const r = await fetch('/api/keep/notes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t, body: 'tap me', images: [a] }),
				});
				return ((await r.json()) as { note: { id: string } }).note.id;
			},
			{ t: title, a: att.id },
		);
		createdNotes.push(noteId);

		await page.goto('/notes');
		await page.locator('article.note', { hasText: title }).getByText(title).click();
		const note = page.getByRole('dialog', { name: title, exact: true });
		await expect(note).toBeVisible();
		const urlBefore = page.url();

		const thumb = note.getByRole('button', { name: `View ${att.name}` });
		await expect(thumb).toBeVisible();
		const tb = (await thumb.boundingBox())!;
		expect(Math.min(tb.width, tb.height)).toBeGreaterThanOrEqual(48);

		await thumb.click();
		const lb = page.getByRole('dialog', { name: att.name, exact: true });
		await expect(lb).toBeVisible();
		await expect(lb.locator('img')).toHaveAttribute('src', att.url);
		expect(page.url()).toBe(urlBefore);

		const closeBtn = lb.getByRole('button', { name: 'Close image' });
		const cb = (await closeBtn.boundingBox())!;
		expect(Math.min(cb.width, cb.height)).toBeGreaterThanOrEqual(48);
		await expectTargets48(page);
		await noDesktopHints(page);

		// Back closes only the lightbox; the note stays open
		await page.goBack();
		await expect(lb).toBeHidden();
		await expect(note).toBeVisible();
	});

	test('#686 tapping a file link on a page downloads it and keeps the user on the page', async () => {
		const info = test.info();
		const att = await uploadAttachment(page, `phone-${info.project.name}.txt`, 'text/plain', 'hello phone\n');
		const pid = await page.evaluate(
			async ({ t, name, url }) => {
				const r = await fetch('/api/pages', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t }),
				});
				const j = (await r.json()) as { page: { id: string; revision: number } };
				await fetch(`/api/pages/${j.page.id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						revision: j.page.revision,
						doc: {
							type: 'doc',
							content: [
								{
									type: 'paragraph',
									content: [
										{
											type: 'text',
											text: `📎 ${name}`,
											marks: [{ type: 'link', attrs: { href: url, target: '_blank' } }],
										},
									],
								},
							],
						},
					}),
				});
				return j.page.id;
			},
			{ t: `Phone file ${info.project.name}`, name: att.name, url: att.url },
		);
		createdPages.push(pid);

		await page.goto(`/pages/${pid}`);
		const link = page.locator(`.ProseMirror a[href="${att.url}"]`);
		await expect(link).toBeVisible();

		const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), link.click()]);
		expect(download.suggestedFilename()).toContain(att.name);
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
	});

	test('#686 tapping an inline image attachment link on a page opens the lightbox', async () => {
		const info = test.info();
		const att = await uploadAttachment(
			page,
			`phone-link-${info.project.name}.png`,
			'image/png',
			Buffer.from(PNG_B64, 'base64'),
		);
		const pid = await page.evaluate(
			async ({ t, name, url }) => {
				const r = await fetch('/api/pages', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: t }),
				});
				const j = (await r.json()) as { page: { id: string; revision: number } };
				await fetch(`/api/pages/${j.page.id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						revision: j.page.revision,
						doc: {
							type: 'doc',
							content: [
								{
									type: 'paragraph',
									content: [
										{
											type: 'text',
											text: name,
											marks: [{ type: 'link', attrs: { href: url, target: '_blank' } }],
										},
									],
								},
							],
						},
					}),
				});
				return j.page.id;
			},
			{ t: `Phone img link ${info.project.name}`, name: att.name, url: att.url },
		);
		createdPages.push(pid);

		await page.goto(`/pages/${pid}`);
		const link = page.locator(`.ProseMirror a[href="${att.url}"]`);
		await expect(link).toBeVisible();
		await link.click();

		const lb = page.getByRole('dialog', { name: att.name, exact: true });
		await expect(lb).toBeVisible();
		await expect(lb.locator('img')).toHaveAttribute('src', att.url);
		expect(new URL(page.url()).pathname).toBe(`/pages/${pid}`);
		await page.goBack();
		await expect(lb).toBeHidden();
	});

	test('#852 pasting an image into a Keep note on phone attaches and saves it', async () => {
		const info = test.info();
		const title = `Phone paste ${info.project.name} ${Date.now().toString(36)}`;
		await page.goto('/notes');
		await page.getByRole('button', { name: /New note/ }).click();
		await page.getByPlaceholder('Title').fill(title);
		const ta = page.locator('textarea.body');
		await ta.focus();
		await ta.evaluate((el, b64) => {
			const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], 'clip.png', { type: 'image/png' }));
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		}, PNG_B64);
		await expect(page.locator('figure img')).toHaveCount(1, { timeout: 8000 });
		await expect(page.locator('.state', { hasText: 'Saved' })).toBeVisible({ timeout: 8000 });

		const saved = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes');
			const j = (await r.json()) as { notes: { id: string; title: string; images: { id: string }[] }[] };
			return j.notes.find((n) => n.title === t) ?? null;
		}, title);
		if (saved) createdNotes.push(saved.id);
		expect(saved).not.toBeNull();
		expect(saved!.images.length).toBe(1);
	});
});
