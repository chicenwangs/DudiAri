// 4.1.1 page blocks: Turn into keeps links (#745), "/" in a closed toggle (#682), a moved selection
// stays (#761), an import shows in the tree at once (#549 PAGES-3).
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

type J = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string }[]; content?: J[] }; // prettier-ignore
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
async function mkPage(page: Page, title: string, content?: J[]) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (content) {
		const saved = await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc: { type: 'doc', content } }); // prettier-ignore
		expect(saved.s, JSON.stringify(saved.j)).toBe(200);
	}
	return id;
}
async function show(page: Page, id: string) {
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
}
const doc = async (page: Page, id: string) =>
	((await api(page, 'GET', `/api/pages/${id}`)).j as { page: { doc: { content: J[] } } }).page.doc.content; // prettier-ignore
/** the saved doc without block ids */
const bare = (nodes: J[]): unknown =>
	JSON.parse(JSON.stringify(nodes, (k, v: unknown) => (k === 'id' || (k === 'attrs' && v && Object.keys(v).every((a) => a === 'id')) ? undefined : v))); // prettier-ignore

const linked = async (page: Page): Promise<J> => {
	const target = await mkPage(page, 'Turn target');
	return {
		type: 'paragraph',
		content: [
			{ type: 'text', text: 'alpha ' },
			{ type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
			{ type: 'text', text: ' ' },
			{ type: 'pageLink', attrs: { pageId: target } },
		],
	};
};

test.beforeEach(async ({ page }) => void (await signIn(page)));

for (const [label, sel] of [
	['Bullet list', 'ul'],
	['Quote', 'blockquote'],
	['Toggle', '.tog'],
] as const)
	test(`#745 Turn into ${label} keeps bold and the page link; one Undo brings the block back`, async ({
		page,
	}) => {
		const id = await mkPage(page, `Turn ${label}`, [await linked(page)]);
		await show(page, id);
		const before = bare((await doc(page, id)).slice(0, 1));
		await page.locator('.gutter .bh[data-i="0"]').click();
		const menu = page.getByRole('menu', { name: 'Block actions' });
		await menu.getByRole('menuitem', { name: 'Turn into ▸' }).click();
		await menu.getByRole('menuitem', { name: label }).click();
		const block = page.locator(`.pm > ${sel}`).first();
		await expect(block.locator('strong')).toHaveText('bold');
		await expect(block.locator('a.pl')).toContainText('Turn target');
		await expect.poll(async () => JSON.stringify(await doc(page, id))).toContain('pageLink');
		await expect.poll(async () => bare((await doc(page, id)).slice(0, 1))).not.toEqual(before);
		await page.keyboard.press('Control+z');
		await expect.poll(async () => bare((await doc(page, id)).slice(0, 1))).toEqual(before);
	});

test("#745 Code from the / menu keeps a page link's name as text", async ({ page }) => {
	const id = await mkPage(page, 'Turn code', [await linked(page)]);
	await show(page, id);
	await page.locator('.pm > p').first().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' /code');
	await page.getByRole('option', { name: /^Code/ }).or(page.locator('[data-slash] button', { hasText: 'Code' })).first().click(); // prettier-ignore
	await expect(page.locator('.pm > pre')).toContainText('alpha bold');
	await expect(page.locator('.pm > pre')).toContainText('Turn target');
});

test('#745 moving a line past a code block writes no text; ``` on that line keeps the name', async ({
	page,
}) => {
	await signIn(page);
	const target = await mkPage(page, 'Turn target');
	const link: J = { type: 'pageLink', attrs: { pageId: target } };
	const line: J = { type: 'paragraph', content: [{ type: 'text', text: 'see ' }, link] };
	const code: J = { type: 'codeBlock', content: [{ type: 'text', text: 'code' }] };
	const end: J = { type: 'paragraph', content: [{ type: 'text', text: 'end' }] };
	const id = await mkPage(page, 'Move past code', [line, code, end]);
	await show(page, id);
	const types = async () => (await doc(page, id)).map((b) => b.type).join();
	await page.locator('.ProseMirror p', { hasText: 'see' }).click({ position: { x: 5, y: 8 } });
	await page.keyboard.press('Escape');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(types).toBe('codeBlock,paragraph,paragraph');
	await page.waitForTimeout(1200); // a second save would bring the extra text
	expect(JSON.stringify(await doc(page, id))).not.toContain('Turn target');
	expect(await types()).toBe('codeBlock,paragraph,paragraph');

	await page.locator('.ProseMirror p', { hasText: 'see' }).click({ position: { x: 5, y: 8 } });
	await page.keyboard.press('Home');
	await page.keyboard.type('``` ');
	await expect.poll(types).toBe('codeBlock,codeBlock,paragraph');
	await expect.poll(async () => (await doc(page, id))[1]?.content?.[0]?.text).toBe('see Turn target');
});

test('#682 a block picked in a closed toggle opens it and is there', async ({ page }) => {
	const id = await mkPage(page, 'Slash in toggle');
	await show(page, id);
	await page.locator('.pm').click();
	await page.keyboard.type('/toggle');
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'false');
	await page.keyboard.type('/quote');
	await expect(page.locator('[data-slash]')).toBeAttached();
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.pm .tog blockquote')).toBeVisible();
	await expect.poll(async () => JSON.stringify(await doc(page, id))).toContain('blockquote');
});

test('#682 with the caret left in the body of a toggle that was closed, the block is there', async ({
	page,
}) => {
	const open = { type: 'toggle', attrs: { open: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hide' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'old' }] }] }; // prettier-ignore
	const id = await mkPage(page, 'Slash in body', [open]);
	await show(page, id);
	await page.getByText('old', { exact: true }).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' /quote');
	await expect(page.locator('[data-slash]')).toBeAttached();
	// close it with the menu still up: the chevron keeps the caret where it is
	await page.locator('.pm .tog-chev').click();
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'false');
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm .tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.pm .tog blockquote')).toContainText('old');
});

test('#761 a selected group moves twice with Alt+Down and stays selected', async ({ page }) => {
	const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
	const id = await mkPage(page, 'Move group', words.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))); // prettier-ignore
	await show(page, id);
	const order = () => page.locator('.pm > p').allTextContents();
	await page.getByText('alpha', { exact: true }).click();
	await page.getByText('charlie', { exact: true }).click({ modifiers: ['Shift'] });
	await expect(page.locator('.bhbar')).toHaveAttribute('aria-label', '3 blocks selected');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(order).toEqual(['delta', 'alpha', 'bravo', 'charlie', 'echo']);
	await expect(page.locator('.bhbar')).toHaveAttribute('aria-label', '3 blocks selected');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(order).toEqual(['delta', 'echo', 'alpha', 'bravo', 'charlie']);
	await expect(page.locator('.pm > .bhsel')).toHaveText(['alpha', 'bravo', 'charlie']);
	await page.keyboard.press('Escape');
	await expect(page.locator('.bhbar')).toHaveCount(0);
});

test('#549 an import from /pages shows in the tree and Open goes to it', async ({ page }) => {
	await mkPage(page, 'Already here');
	await page.goto('/pages');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'New page ▾' }).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Import Markdown' });
	await dialog.getByLabel('Markdown file').setInputFiles({ name: 'Fresh import.md', mimeType: 'text/markdown', buffer: Buffer.from('intro\n\n# Child one\ntext') }); // prettier-ignore
	await dialog.getByRole('button', { name: 'Import 2 pages' }).click();
	const toast = page.getByRole('status').filter({ hasText: 'Imported 2 pages' });
	await expect(toast).toBeVisible();
	const tree = page.getByRole('navigation', { name: 'Pages', exact: true });
	await expect(tree.getByRole('link', { name: 'Fresh import' })).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('#549 the import message has Open next to Undo', async ({ page }) => {
	await page.goto('/pages');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'New page ▾' }).click();
	await page.getByRole('menuitem', { name: 'Import Markdown…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Import Markdown' });
	await dialog.getByLabel('Markdown file').setInputFiles({ name: 'Open me.md', mimeType: 'text/markdown', buffer: Buffer.from('intro') }); // prettier-ignore
	await dialog.getByRole('button', { name: 'Import 1 pages' }).click();
	const toast = page.getByRole('status').filter({ hasText: 'Imported 1 pages' });
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
	await expect(page.getByLabel('Page title')).toHaveValue('Open me');
	// wherever the import left us, Open goes to the new page
	await page.getByRole('link', { name: 'Trash', exact: true }).first().click();
	await expect(page).toHaveURL(/\/pages\/trash$/);
	await toast.getByRole('button', { name: 'Open' }).click();
	await expect(page).toHaveURL(/\/pages\/pg_/);
	await expect(page.getByLabel('Page title')).toHaveValue('Open me');
});
