// Card 27 (D-V4-43, D-V4-49, O-1 item 7, DESIGN §2.11, board D-P9): Import Markdown on desktop — the Page ⋯
// row, the 1 MB refusal, the preview (tree, Put under, link note), the mapped content on the created pages, the
// tree appearing under the Put under page, Undo and the empty/error/offline states.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
// flow.spec.ts ends by resetting jeremy's password; a lone run has the setup password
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
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[m, p, b] as const,
	);
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
async function mkPage(page: Page, title: string, text?: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (text)
		await api(page, 'PATCH', `/api/pages/${id}`, {
			revision: 1,
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
		});
	return id;
}
const tree = async (page: Page) =>
	(
		(await api(page, 'GET', '/api/pages')).j as {
			tree: { id: string; title: string; parentId: string | null }[];
		}
	).tree;
const menu = (page: Page) => page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Import Markdown' });
const file = (page: Page, name: string, text: string | Buffer) =>
	dialog(page)
		.getByLabel('Markdown file')
		.setInputFiles({
			name,
			mimeType: 'text/markdown',
			buffer: typeof text === 'string' ? Buffer.from(text) : text,
		});
async function openImport(page: Page, id: string) {
	await page.goto(`/pages/${id}`);
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	await expect(dialog(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 Page ⋯ gets Import Markdown… in the last group before Archive/Delete; a file over 1 MB is refused before upload', async ({
	page,
}) => {
	const host = await mkPage(page, `Md host ${stamp()}`, 'Host body');
	await page.goto(`/pages/${host}`);
	await menu(page).click();
	const rows = await page.getByRole('menuitem').allInnerTexts();
	expect(rows.slice(-3)).toEqual(['Import Markdown…', 'Archive', 'Move to Trash']);
	expect(rows.indexOf('Import Markdown…')).toBeGreaterThan(rows.indexOf('Copy link'));
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	await expect(dialog(page)).toBeVisible();
	// the client refuses an over-limit file before any request reaches the server
	let calls = 0;
	page.on('request', (r) => {
		if (new URL(r.url()).pathname === '/api/pages/import') calls++;
	});
	await file(page, 'big.md', Buffer.alloc(1_000_001, 'a'));
	await expect(dialog(page).getByRole('alert')).toContainText('The file is over 1 MB.');
	expect(calls).toBe(0);
	await page.keyboard.press('Escape'); // the desktop dialog is a modal: Escape closes it
	await expect(dialog(page)).toHaveCount(0);
});

test('C2/C3/C4/C5/C8/C10 an outline imports under the current page with its mapped content and resolved links', async ({
	page,
}) => {
	const linkedTitle = `Linked page ${stamp()}`;
	const existing = await mkPage(page, linkedTitle, 'the linked page');
	const host = await mkPage(page, `Import host ${stamp()}`, 'Host body untouched');
	const name = `md${stamp()}`;
	const markdown = [
		'Intro under the root.',
		'',
		'# Week 1 - Basics',
		'## Plan',
		'- one',
		'- two',
		'- [ ] todo open',
		'- [x] todo done',
		'',
		'> [!note]',
		'> grey note',
		'',
		'<details>',
		'<summary>More</summary>',
		'',
		'hidden text',
		'</details>',
		'',
		'```ts',
		'const x = 1;',
		'```',
		'',
		'| a | b |',
		'| - | - |',
		'| 1 | 2 |',
		'',
		`See [[${linkedTitle}]] and [[Missing page]].`,
		'',
		'# Week 2',
		'Body two.',
	].join('\n');
	await openImport(page, host);
	await file(page, `${name}.md`, markdown);
	await expect(dialog(page).getByText('Will create 3 pages')).toBeVisible();
	const lines = await dialog(page).locator('.tline').allInnerTexts();
	expect(lines.map((l) => l.replace('📄 ', '').trim())).toEqual([name, 'Week 1 - Basics', 'Week 2']);
	// indented one level for the # children
	const pads = await dialog(page)
		.locator('.tline')
		.evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).paddingLeft)));
	expect(pads[1]).toBeGreaterThan(pads[0] ?? 0);
	await expect(dialog(page).getByLabel('Put under')).toHaveValue(host);
	await expect(dialog(page).getByText(/links will connect to existing pages/)).toContainText(
		'1 links will connect to existing pages · 1 stay as text',
	);
	await dialog(page).getByRole('button', { name: 'Import 3 pages' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Imported 3 pages' })).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/pages/${host}$`));
	// C10: the Put under page is still on screen with its own body untouched and the new tree under it
	await expect(page.getByLabel('Page content')).toContainText('Host body untouched');
	const all = await tree(page);
	const root = all.find((t) => t.title === name && t.parentId === host)!;
	expect(root).toBeTruthy();
	const kids = all.filter((t) => t.parentId === root.id).map((t) => t.title);
	expect(kids).toEqual(['Week 1 - Basics', 'Week 2']);
	await expect(page.getByRole('tree').locator(`a[href="/pages/${root.id}"]`)).toHaveCount(1);
	// the created child shows the mapped content on first open (C10)
	const week1 = all.find((t) => t.parentId === root.id && t.title === 'Week 1 - Basics')!;
	await page.goto(`/pages/${week1.id}`);
	const body = page.getByLabel('Page content');
	await expect(body).toContainText('Plan');
	await expect(page.locator('h2')).toContainText('Plan');
	await expect(page.locator('ul[data-type="taskList"] li[data-checked="true"]')).toHaveCount(1);
	await expect(page.locator('ul[data-type="taskList"] li[data-checked="false"]')).toHaveCount(1);
	await expect(page.locator('.callout[data-tone="grey"]')).toContainText('grey note');
	await expect(page.locator('.tog[data-open="false"]')).toHaveCount(1);
	await expect(page.locator('.tog .tog-chev')).toHaveAttribute('aria-label', 'Expand More');
	await expect(page.locator('pre')).toContainText('const x = 1;');
	await expect(page.locator('table')).toHaveCount(1);
	await expect(page.locator(`a.pl[href="/pages/${existing}"]`)).toHaveCount(1);
	await expect(body).toContainText('[[Missing page]]');
	await expect(page.getByText('Unavailable page')).toHaveCount(0);
	// the root's body is the text before the first #
	await page.goto(`/pages/${root.id}`);
	await expect(page.getByLabel('Page content')).toContainText('Intro under the root.');
});

test('C9 the toast Imported N pages · Undo trashes every created page in one batch', async ({ page }) => {
	const host = await mkPage(page, `Undo host ${stamp()}`);
	const name = `undo${stamp()}`;
	await openImport(page, host);
	await file(page, `${name}.md`, '# A\n\n# B\n');
	await dialog(page).getByRole('button', { name: 'Import 3 pages' }).click();
	const toast = page.getByRole('status').filter({ hasText: 'Imported 3 pages' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	const all = await tree(page);
	const created = all.filter((t) => t.title === name || t.parentId === all.find((x) => x.title === name)?.id);
	expect(created).toHaveLength(3);
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page).toHaveURL(new RegExp(`/pages/${host}$`));
	for (const p of created) expect((await api(page, 'GET', `/api/pages/${p.id}`)).s).toBe(404);
	await expect(page.getByRole('tree').locator(`a[href="/pages/${created[0]!.id}"]`)).toHaveCount(0);
	expect((await api(page, 'GET', `/api/pages/${host}`)).s).toBe(200);
});

test('D-V4-43 a second import of the same root title says it makes a second tree', async ({ page }) => {
	const host = await mkPage(page, `Again host ${stamp()}`);
	const name = `again${stamp()}`;
	await openImport(page, host);
	await file(page, `${name}.md`, 'first tree');
	await expect(dialog(page).getByText('Will create 1 pages')).toBeVisible();
	await expect(dialog(page).getByText('makes a second tree', { exact: false })).toHaveCount(0);
	await dialog(page).getByRole('button', { name: 'Import 1 pages' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Imported 1 pages' })).toBeVisible();
	// wait for the refreshed sidebar tree, so the second dialog sees the page that now exists
	await expect(page.getByRole('tree').getByRole('link', { name: new RegExp(name) })).toBeVisible();
	// the page exists now: the next preview of the same file name says so
	await menu(page).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	await file(page, `${name}.md`, 'second tree');
	await expect(dialog(page).getByText('makes a second tree', { exact: false })).toBeVisible();
});

test.describe('states', () => {
	test.use({ serviceWorkers: 'block' });

	test('C12 zero content says No pages found and disables Import; a server failure is inline with Choose another file', async ({
		page,
	}) => {
		const host = await mkPage(page, `States host ${stamp()}`);
		await openImport(page, host);
		await file(page, 'empty.md', '   \n\n  \n');
		await expect(dialog(page).getByText('No pages found — nothing to import')).toBeVisible();
		await expect(dialog(page).getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
		await expect(dialog(page).getByRole('button', { name: 'Choose another file' })).toBeVisible();
		// a server refusal: inline alert + Choose another file, never a toast
		await page.route('**/api/pages/import', (route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: '{"error":{"code":"boom","message":"Disk full"}}',
			}),
		);
		await file(page, 'broken.md', '# A\n');
		await expect(dialog(page).getByRole('alert')).toContainText('Disk full');
		await expect(dialog(page).getByRole('button', { name: 'Choose another file' })).toBeVisible();
		await expect(page.getByRole('status').filter({ hasText: 'Disk full' })).toHaveCount(0);
		// Choose another file clears the input so the same-named file can be picked again
		await dialog(page).getByRole('button', { name: 'Choose another file' }).click();
		await expect(dialog(page).getByLabel('Markdown file')).toHaveValue('');
		await page.unroute('**/api/pages/import');
		await file(page, 'broken.md', '# A\n');
		await expect(dialog(page).getByText('Will create 2 pages')).toBeVisible();
	});

	test('C12 offline disables the file input, Put under and Import with the helper', async ({ page }) => {
		const host = await mkPage(page, `Offline host ${stamp()}`);
		await openImport(page, host);
		await file(page, 'ready.md', '# A\n');
		await expect(dialog(page).getByRole('button', { name: 'Import 2 pages' })).toBeEnabled();
		await page.context().setOffline(true);
		await expect(dialog(page).getByText("You're offline")).toBeVisible();
		await expect(dialog(page).getByLabel('Markdown file')).toBeDisabled();
		await expect(dialog(page).getByLabel('Put under')).toBeDisabled();
		await expect(dialog(page).getByRole('button', { name: 'Import 2 pages' })).toBeDisabled();
		await page.context().setOffline(false);
		await expect(dialog(page).getByRole('button', { name: 'Import 2 pages' })).toBeEnabled();
	});

	test('#796 Import button changes label to Importing… and disables Cancel while importing', async ({
		page,
	}) => {
		const host = await mkPage(page, `Busy host ${stamp()}`);
		const name = `busy${stamp()}`;
		await openImport(page, host);
		await file(page, `${name}.md`, '# A\n\n# B\n');
		await expect(dialog(page).getByText('Will create 3 pages')).toBeVisible();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const pending: Promise<void>[] = [];
		await page.route('**/api/pages/import', async (route) => {
			if (route.request().method() === 'POST') {
				const p = (async () => {
					const resp = await route.fetch();
					await gate;
					await route.fulfill({ response: resp });
				})();
				pending.push(p);
				await p;
				return;
			}
			await route.continue();
		});
		try {
			await dialog(page).getByRole('button', { name: 'Import 3 pages' }).click();
			const busyBtn = dialog(page).getByRole('button', { name: 'Importing…' });
			await expect(busyBtn).toBeVisible();
			await expect(busyBtn).toBeDisabled();
			await expect(busyBtn).toHaveAttribute('aria-busy', 'true');
			await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeDisabled();
		} finally {
			release();
			await Promise.allSettled(pending);
			await page.unroute('**/api/pages/import');
		}
		await expect(page.getByRole('status').filter({ hasText: 'Imported 3 pages' })).toBeVisible();
	});

	test('#804 preview always matches the last file picked (stale response and stale error ignored)', async ({
		page,
	}) => {
		const host = await mkPage(page, `Race host ${stamp()}`);
		const s = stamp();
		const slowName = `a-slow-${s}`;
		const fastName = `b-fast-${s}`;
		let releaseSlow!: () => void;
		const slowGate = new Promise<void>((r) => (releaseSlow = r));
		let slowSaw = false;
		await page.route('**/api/pages/import', async (route) => {
			const body = route.request().postData() ?? '';
			if (body.includes(`${slowName}.md`)) {
				slowSaw = true;
				const resp = await route.fetch();
				await slowGate;
				await route.fulfill({ response: resp });
				return;
			}
			await route.continue();
		});
		await openImport(page, host);
		await file(page, `${slowName}.md`, '# Alpha Title\n');
		await expect.poll(() => slowSaw).toBe(true);
		await file(page, `${fastName}.md`, '# Beta One\n\n# Beta Two\n');
		await expect(dialog(page).getByText('Will create 3 pages')).toBeVisible();
		releaseSlow();
		// give the stale response time to arrive if unguarded
		await page.waitForTimeout(300);
		await expect(dialog(page).getByText('Will create 3 pages')).toBeVisible();
		const lines = await dialog(page).locator('.tline').allInnerTexts();
		expect(lines.map((l) => l.replace('📄 ', '').trim())).toEqual([fastName, 'Beta One', 'Beta Two']);

		// stale error after a valid newer preview must not wipe or mask the valid preview
		let releaseErr!: () => void;
		const errGate = new Promise<void>((r) => (releaseErr = r));
		let errSaw = false;
		await page.unroute('**/api/pages/import');
		await page.route('**/api/pages/import', async (route) => {
			const body = route.request().postData() ?? '';
			if (body.includes('bad-slow.md')) {
				errSaw = true;
				await errGate;
				await route.fulfill({
					status: 400,
					contentType: 'application/json',
					body: '{"error":{"code":"too_many_pages","message":"Too many pages"}}',
				});
				return;
			}
			await route.continue();
		});
		await file(page, 'bad-slow.md', '# Bad\n');
		await expect.poll(() => errSaw).toBe(true);
		await file(page, `good-fast-${s}.md`, '# Good One\n');
		await expect(dialog(page).getByText('Will create 2 pages')).toBeVisible();
		releaseErr();
		await page.waitForTimeout(300);
		await expect(dialog(page).getByRole('alert')).toHaveCount(0);
		await expect(dialog(page).getByText('Will create 2 pages')).toBeVisible();
		await page.unroute('**/api/pages/import');
	});

	test('#808 second-tree note appears for archived and template pages, not trashed pages', async ({
		page,
	}) => {
		const s = stamp();
		const archTitle = `Arch root ${s}`;
		const tplTitle = `Tpl root ${s}`;
		const liveTitle = `Live root ${s}`;
		const trashTitle = `Trash root ${s}`;
		const archId = await mkPage(page, archTitle);
		await api(page, 'POST', `/api/pages/${archId}/archive`, {});
		const tplId = await mkPage(page, tplTitle);
		await api(page, 'POST', `/api/pages/${tplId}/template`, { on: true });
		await mkPage(page, liveTitle);
		const trashId = await mkPage(page, trashTitle);
		await api(page, 'DELETE', `/api/pages/${trashId}`);
		const host = await mkPage(page, `Note host ${s}`);

		await openImport(page, host);
		for (const title of [archTitle, tplTitle, liveTitle]) {
			await file(page, `${title}.md`, 'hello\n');
			await expect(dialog(page).getByText('Will create 1 pages')).toBeVisible();
			await expect(dialog(page).getByText('exists already — this import makes a second tree.')).toBeVisible();
		}
		await file(page, `${trashTitle}.md`, 'hello\n');
		await expect(dialog(page).getByText('Will create 1 pages')).toBeVisible();
		await expect(dialog(page).getByText('makes a second tree', { exact: false })).toHaveCount(0);
	});

	test('#801 lost reply while online verifies the committed import (no offline message, no duplicate, Undo shown)', async ({
		page,
	}) => {
		const host = await mkPage(page, `Lost host ${stamp()}`);
		const name = `lost${stamp()}`;
		await openImport(page, host);
		await file(page, `${name}.md`, '# Lost Child\n\nchild body\n');
		await expect(dialog(page).getByText('Will create 2 pages')).toBeVisible();

		// drop ONLY the import POST reply after it commits on the server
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

		await dialog(page).getByRole('button', { name: 'Import 2 pages' }).click();
		await expect(page.getByText("You're offline. Not saved.")).toHaveCount(0);
		const toast = page.getByRole('status').filter({ hasText: 'Imported 2 pages' });
		await expect(toast).toBeVisible();
		await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
		const all = await tree(page);
		expect(all.filter((t) => t.title === name)).toHaveLength(1);
	});

	test('#801 when the reply is lost twice the same button imports once, and the pages are not doubled', async ({
		page,
	}) => {
		const host = await mkPage(page, `Retry host ${stamp()}`);
		const name = `retry${stamp()}`;
		await openImport(page, host);
		await file(page, `${name}.md`, '# Retry Child\n\nchild body\n');
		await expect(dialog(page).getByText('Will create 2 pages')).toBeVisible();
		await page.evaluate(() => {
			const real = window.fetch.bind(window);
			let drops = 2;
			window.fetch = async (input, init) => {
				const mode = (init?.body as FormData | undefined)?.get?.('mode');
				if (mode === 'import' && drops) {
					drops--;
					await real(input, init);
					throw new TypeError('Failed to fetch');
				}
				return real(input, init);
			};
		});
		await dialog(page).getByRole('button', { name: 'Import 2 pages' }).click();
		await expect(dialog(page).getByRole('alert')).toContainText('No reply from the server');
		await expect(dialog(page).getByRole('alert')).not.toContainText('offline');
		await dialog(page).getByRole('button', { name: 'Import 2 pages' }).click();
		await expect(page.getByRole('status').filter({ hasText: 'Imported 2 pages' })).toBeVisible();
		expect((await tree(page)).filter((t) => t.title === name)).toHaveLength(1);
	});

	test('#796 while importing, Escape, Back and the backdrop leave the window open', async ({ page }) => {
		const host = await mkPage(page, `Stay host ${stamp()}`);
		await openImport(page, host);
		await file(page, `stay${stamp()}.md`, 'hello\n');
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		await page.route('**/api/pages/import', async (route) => {
			await gate;
			await route.continue();
		});
		await dialog(page).getByRole('button', { name: 'Import 1 pages' }).click();
		await expect(dialog(page).getByRole('button', { name: 'Importing…' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await page.mouse.click(5, 5);
		await page.goBack();
		await expect(dialog(page)).toBeVisible();
		expect(page.url()).toContain(host);
		release();
		await expect(page.getByRole('status').filter({ hasText: 'Imported 1 pages' })).toBeVisible();
	});
});
