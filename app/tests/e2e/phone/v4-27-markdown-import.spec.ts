// Card 27 (D-V4-43, DESIGN §2.11, §0, board M-P9): Import Markdown on the phone — the Page ⋯ row, the full-screen
// BottomSheet preview at 48 dp, Back closing the sheet before the page, and the offline state.
import { expect, test, type Page } from '@playwright/test';
import { bottomBar, expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let host = '';
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title: `Phone md ${stamp()}` });
	host = (r.j as { page: { id: string } }).page.id;
});

test.afterAll(() => page.context().close());

const dialog = () => page.getByRole('dialog', { name: 'Import Markdown' });
async function openImport() {
	await page.goto(`/pages/${host}`);
	await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
	const row = page.getByRole('menuitem', { name: 'Import Markdown…' });
	await expect(row).toBeVisible();
	const box = (await row.boundingBox())!;
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(48);
	await row.click();
	await expect(dialog()).toBeVisible();
}
const choose = (name: string, text: string) =>
	dialog()
		.getByLabel('Markdown file')
		.setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });

test('C11 the preview is the full-screen sheet: 48 dp rows, Put under, Cancel and Import', async () => {
	await openImport();
	// the shared BottomSheet is opened full, not half
	await expect(dialog()).toHaveClass(/full/);
	await choose('phone.md', '# A\n\ntext\n');
	await expect(dialog().getByText('Will create 2 pages')).toBeVisible();
	await expect(dialog().getByLabel('Put under')).toHaveValue(host);
	const rows = dialog().locator('.tline');
	await expect(rows).toHaveCount(2);
	for (const r of await rows.all())
		expect(Math.round((await r.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(48);
	const cancel = dialog().getByRole('button', { name: 'Cancel' });
	const importBtn = dialog().getByRole('button', { name: 'Import 2 pages' });
	for (const b of [cancel, importBtn])
		expect(Math.round((await b.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(48);
	await expect(dialog().getByText(/links will connect to existing pages/)).toBeVisible();
	await expectTargets48(page);
	await noDesktopHints(page);
});

test('C11 Back closes the sheet before the page', async () => {
	await openImport();
	await page.goBack();
	await expect(dialog()).toBeHidden();
	expect(new URL(page.url()).pathname).toBe(`/pages/${host}`);
});

test('C10 the created pages are on All pages (the phone page screen draws no tree)', async () => {
	const name = `phoneall${stamp()}`;
	await openImport();
	await choose(`${name}.md`, '# A\n');
	await dialog().getByRole('button', { name: 'Import 2 pages' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Imported 2 pages' })).toBeVisible();
	await bottomBar(page).getByRole('link', { name: 'Pages' }).click();
	await expect(page.getByRole('tree').getByRole('link', { name: new RegExp(name) })).toBeVisible();
});

test('C12 offline disables the file input and Import with the helper, nothing is queued', async () => {
	await openImport();
	await choose('offline.md', '# A\n');
	await expect(dialog().getByRole('button', { name: 'Import 2 pages' })).toBeEnabled();
	await page.context().setOffline(true);
	await expect(dialog().getByText("You're offline")).toBeVisible();
	await expect(dialog().getByLabel('Markdown file')).toBeDisabled();
	await expect(dialog().getByRole('button', { name: 'Import 2 pages' })).toBeDisabled();
	await page.context().setOffline(false);
	await expect(dialog().getByRole('button', { name: 'Import 2 pages' })).toBeEnabled();
});

test('#801 phone lost reply while online verifies committed import and shows Undo without offline message', async () => {
	const childTitle = `Phone lost ${stamp()}`;
	await openImport();
	await dialog()
		.getByLabel('Markdown text')
		.fill(`Phone lost root body\n\n# ${childTitle}\nchild body`);
	await dialog().getByRole('button', { name: 'Preview pasted text' }).click();
	await expect(dialog().getByText('Will create 2 pages')).toBeVisible();

	await page.evaluate(() => {
		const real = window.fetch.bind(window);
		let dropped = false;
		window.fetch = async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!dropped && init?.method === 'POST' && url.includes('/api/pages/import')) {
				const fd = init.body as FormData | undefined;
				if (fd?.get && fd.get('mode') === 'import') {
					dropped = true;
					await real(input, init);
					throw new TypeError('Failed to fetch');
				}
			}
			return real(input, init);
		};
	});

	await dialog().getByRole('button', { name: 'Import 2 pages' }).click();
	await expect(page.getByText("You're offline. Not saved.")).toHaveCount(0);
	const toast = page.getByRole('status').filter({ hasText: 'Imported 2 pages' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	const all = ((await api(page, 'GET', '/api/pages')).j as { tree: { title: string }[] }).tree;
	expect(all.filter((t) => t.title === childTitle)).toHaveLength(1);
});
