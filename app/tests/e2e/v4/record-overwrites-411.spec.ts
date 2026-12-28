// 4.1.1 record overwrites: a board move and a record rename never overwrite what changed elsewhere.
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

const api = <T>(page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			if (!r.ok) throw new Error(`${m} ${p} ${r.status} ${await r.text()}`);
			return r.json();
		},
		[m, p, b] as const,
	) as Promise<T>;

/** a database with one record "Bench" (Status = To do), a board view and the record's page */
async function mk(page: Page) {
	const { database } = await api<{ database: { id: string; pageId: string } }>(page, 'POST', '/api/databases', { title: `RO ${Date.now()}` }); // prettier-ignore
	const base = `/api/databases/${database.id}`;
	const name = (await api<{ database: { props: { id: string }[] } }>(page, 'GET', base)).database.props[0]!
		.id;
	const prop = async (b: unknown) =>
		(await api<{ prop: { id: string } }>(page, 'POST', `${base}/properties`, b)).prop.id;
	const options = ['To do', 'Doing', 'Done'].map((label, i) => ({ id: `o${i}`, label, color: 'work' }));
	const status = await prop({ name: 'Status', type: 'select', config: { options } });
	const note = await prop({ name: 'Note', type: 'text', config: {} });
	const rec = (await api<{ row: { id: string } }>(page, 'POST', `${base}/records`, { values: { [name]: 'Bench', [status]: 'o0' } })).row.id; // prettier-ignore
	const recPage = (await api<{ pageId: string }>(page, 'POST', `/api/database-records/${rec}/page`)).pageId;
	const board = async () => {
		const { view } = await api<{ view: { id: string } }>(page, 'POST', `${base}/views`, { name: 'Board', type: 'board' }); // prettier-ignore
		await api(page, 'PATCH', `/api/database-views/${view.id}`, { config: { groupBy: status } });
	};
	return { db: database.id, dbPage: database.pageId, name, status, note, rec, recPage, board };
}
type F = Awaited<ReturnType<typeof mk>>;
const values = async (page: Page, f: F) =>
	(await api<{ row: { values: Record<string, unknown> } }>(page, 'GET', `/api/database-records/${f.rec}`)).row
		.values;
const setCell = (page: Page, f: F, v: Record<string, unknown>) =>
	api(page, 'PATCH', `/api/database-records/${f.rec}`, { values: v });
const pageTitle = async (page: Page, f: F) =>
	(await api<{ page: { title: string } }>(page, 'GET', `/api/pages/${f.recPage}`)).page.title;
const renamePage = async (page: Page, f: F, title: string) => {
	const { page: pg } = await api<{ page: { revision: number } }>(page, 'GET', `/api/pages/${f.recPage}`);
	await api(page, 'PATCH', `/api/pages/${f.recPage}`, { title, revision: pg.revision });
};

const column = (page: Page, label: string) => page.locator(`.col[data-column="${label}"]`);
async function openBoard(page: Page, f: F) {
	await f.board();
	await page.goto(`/pages/${f.dbPage}`);
	await page.getByRole('tab', { name: 'Board' }).click();
	await expect(column(page, 'To do').locator('article.card')).toHaveCount(1);
}
async function moveTo(page: Page, label: string) {
	await page.getByRole('button', { name: 'Card actions for Bench' }).click();
	await page.getByRole('menuitem', { name: 'Move to ▸' }).click();
	await page.getByRole('menuitem', { name: `Move to ${label}` }).click();
}
const titleBox = (page: Page) => page.getByLabel('Page title');
const bar = (page: Page) => page.locator('.pagev .state');
const nameCell = (page: Page) => page.getByRole('textbox', { name: /^Name of / });
async function typeIn(page: Page, box: ReturnType<typeof titleBox>, text: string) {
	await box.fill(text);
	await box.press('Tab');
}
async function open(page: Page, path: string) {
	await page.goto(path);
	await page.waitForLoadState('networkidle');
}

test.beforeEach(async ({ page }) => signIn(page));

test('a board move of a card changed elsewhere is refused and the card goes back', async ({ page }) => {
	const f = await mk(page);
	await openBoard(page, f);
	const other = await page.context().newPage();
	await other.goto('/');
	await setCell(other, f, { [f.status]: 'o2' });
	await moveTo(page, 'Doing');
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Changed elsewhere');
	await expect(column(page, 'To do').locator('article.card')).toHaveCount(1);
	expect((await values(page, f))[f.status]).toBe('o2');
	await toast.getByRole('button', { name: 'Reload' }).click();
	await expect(page.getByRole('tab', { name: 'Board' })).toBeVisible();
});

test('two quick moves of one card are both saved, and Undo takes the last one back', async ({ page }) => {
	const f = await mk(page);
	await openBoard(page, f);
	await page.route(`**/api/database-records/${f.rec}`, async (route) => {
		await new Promise((r) => setTimeout(r, 800));
		await route.continue();
	});
	await moveTo(page, 'Doing');
	await moveTo(page, 'Done');
	await expect.poll(async () => (await values(page, f))[f.status]).toBe('o2');
	await expect(column(page, 'Done').locator('article.card')).toHaveCount(1);
	await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
	await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await values(page, f))[f.status]).toBe('o1');
});

test('a record page rename after the table renamed it is refused and the typed text stays', async ({
	page,
}) => {
	const f = await mk(page);
	await open(page, `/pages/${f.recPage}`);
	const other = await page.context().newPage();
	await other.goto('/');
	await setCell(other, f, { [f.name]: 'Theirs' });
	await titleBox(page).fill('Mine');
	await expect(bar(page)).toContainText('Changed elsewhere');
	await expect(titleBox(page)).toHaveValue('Mine');
	expect([(await values(page, f))[f.name], await pageTitle(page, f)]).toEqual(['Theirs', 'Theirs']);
});

test('a record page rename after other cells and text changed is saved, twice, and after a lost reply', async ({
	page,
}) => {
	const f = await mk(page);
	await open(page, `/pages/${f.recPage}`);
	const other = await page.context().newPage();
	await other.goto('/');
	await setCell(other, f, { [f.note]: 'elsewhere' });
	const { page: pg } = await api<{ page: { revision: number } }>(other, 'GET', `/api/pages/${f.recPage}`);
	await api(other, 'PATCH', `/api/pages/${f.recPage}`, { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'theirs' }] }] }, revision: pg.revision }); // prettier-ignore
	await titleBox(page).fill('Squat');
	await expect.poll(() => pageTitle(other, f)).toBe('Squat');
	await expect(bar(page)).toContainText('Saved');
	let lose = true;
	await page.route(`**/api/pages/${f.recPage}`, async (route) => {
		if (!lose || route.request().method() !== 'PATCH') return route.continue();
		lose = false;
		await route.fetch();
		await route.abort();
	});
	await titleBox(page).fill('Row');
	await page.getByRole('button', { name: 'Save failed · Retry' }).click();
	await expect(bar(page)).toContainText('Saved');
	expect([(await values(other, f))[f.name], await pageTitle(other, f)]).toEqual(['Row', 'Row']);
	// Ctrl+Z on a page belongs to the text editor: the rename is taken back from the journal
	await api(other, 'POST', '/api/undo', {});
	const back = await pageTitle(other, f);
	expect(back).not.toBe('Row');
	expect((await values(other, f))[f.name]).toBe(back);
	await open(page, `/pages/${f.recPage}`);
	await titleBox(page).fill('Again');
	await expect.poll(() => pageTitle(other, f)).toBe('Again');
});

test('a table rename after another cell changed is saved; after a page rename it is refused', async ({
	page,
}) => {
	const f = await mk(page);
	await open(page, `/pages/${f.dbPage}`);
	const other = await page.context().newPage();
	await other.goto('/');
	await setCell(other, f, { [f.note]: 'elsewhere' });
	await typeIn(page, nameCell(page), 'Squat');
	await expect.poll(() => pageTitle(other, f)).toBe('Squat');
	await typeIn(page, nameCell(page), 'Row');
	await expect.poll(() => pageTitle(other, f)).toBe('Row');
	await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
	await renamePage(other, f, 'Theirs');
	await typeIn(page, nameCell(page), 'Mine');
	await expect(page.getByText('Changed elsewhere')).toBeVisible();
	await expect(nameCell(page)).toHaveValue('Mine');
	expect([(await values(other, f))[f.name], await pageTitle(other, f)]).toEqual(['Theirs', 'Theirs']);
});

test('a table rename whose reply is lost ends in saved on Retry', async ({ page }) => {
	const f = await mk(page);
	await open(page, `/pages/${f.dbPage}`);
	let lose = true;
	await page.route(`**/api/database-records/${f.rec}`, async (route) => {
		if (!lose) return route.continue();
		lose = false;
		await route.fetch();
		await route.abort();
	});
	await typeIn(page, nameCell(page), 'Squat');
	await page.getByRole('button', { name: 'Retry' }).click();
	await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
	await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
	expect([(await values(page, f))[f.name], await pageTitle(page, f)]).toEqual(['Squat', 'Squat']);
});

/** the first save of the record lands at once; its reply waits for release() */
async function holdFirstReply(page: Page, f: F) {
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	let landed = () => {};
	const saved = new Promise<void>((r) => (landed = r));
	let first = true;
	await page.route(`**/api/database-records/${f.rec}`, async (route) => {
		if (!first || route.request().method() !== 'PATCH') return route.continue();
		first = false;
		const response = await route.fetch();
		landed();
		await held;
		await route.fulfill({ response });
	});
	return { release, saved };
}
const noteCell = (page: Page) => page.getByRole('textbox', { name: /^Note of / });

test('text typed in a cell while its last save is answered stays and is saved', async ({ page }) => {
	const f = await mk(page);
	await open(page, `/pages/${f.dbPage}`);
	const { release, saved } = await holdFirstReply(page, f);
	await typeIn(page, noteCell(page), 'one');
	await saved;
	await noteCell(page).click();
	await noteCell(page).press('End');
	await page.keyboard.type(' two');
	const answered = page.waitForResponse((r) => r.url().includes(f.rec));
	release();
	await answered;
	await page.waitForTimeout(300);
	await expect(noteCell(page)).toHaveValue('one two');
	await page.keyboard.type(' three');
	await noteCell(page).press('Tab');
	await expect.poll(async () => (await values(page, f))[f.note]).toBe('one two three');
	await expect(noteCell(page)).toHaveValue('one two three');
	await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
});

test('a rename waiting behind another save never passes over a rename loaded meanwhile', async ({ page }) => {
	const f = await mk(page);
	await f.board();
	await open(page, `/pages/${f.dbPage}`);
	const other = await page.context().newPage();
	await other.goto('/');
	const { release, saved } = await holdFirstReply(page, f);
	await typeIn(page, noteCell(page), 'note');
	await saved;
	await typeIn(page, nameCell(page), 'Mine');
	await renamePage(other, f, 'Theirs');
	await page.getByRole('tab', { name: 'Board' }).click();
	await expect(column(page, 'To do').locator('article.card')).toContainText('Theirs');
	const second = page.waitForResponse((r) => r.url().includes(f.rec) && r.status() === 409);
	release();
	await second;
	expect([(await values(other, f))[f.name], await pageTitle(other, f)]).toEqual(['Theirs', 'Theirs']);
});

test('a rename being typed while the table loads a newer name is refused, not saved over it', async ({
	page,
}) => {
	const f = await mk(page);
	const { database } = await api<{ database: { views: { id: string }[] } }>(page, 'GET', `/api/databases/${f.db}`); // prettier-ignore
	await api(page, 'PATCH', `/api/database-views/${database.views[0]!.id}`, { config: { sort: { prop: f.note, dir: 'asc' } } }); // prettier-ignore
	await open(page, `/pages/${f.dbPage}`);
	const other = await page.context().newPage();
	await other.goto('/');
	const { release, saved } = await holdFirstReply(page, f);
	await typeIn(page, noteCell(page), 'note');
	await saved;
	await nameCell(page).click();
	await page.keyboard.press('Control+a');
	await page.keyboard.type('Mi');
	await renamePage(other, f, 'Theirs');
	const loaded = page.waitForResponse((r) => r.url().includes(`/api/databases/${f.db}?`));
	release();
	await loaded;
	await page.waitForTimeout(300);
	await page.keyboard.type('ne');
	await nameCell(page).press('Tab');
	await expect(page.getByText('Changed elsewhere')).toBeVisible();
	await expect(nameCell(page)).toHaveValue('Mine');
	await typeIn(page, nameCell(page), 'Mine 2');
	await page.waitForTimeout(500);
	expect([(await values(other, f))[f.name], await pageTitle(other, f)]).toEqual(['Theirs', 'Theirs']);
});

// 'One': their value can also be one saved from here earlier
for (const theirs of ['Theirs', 'One'])
	test(`on the record page a value being typed is refused when a newer one was loaded meanwhile (${theirs})`, async ({
		page,
	}) => {
		const f = await mk(page);
		const extra = (await api<{ prop: { id: string } }>(page, 'POST', `/api/databases/${f.db}/properties`, { name: 'Extra', type: 'text', config: {} })).prop.id; // prettier-ignore
		await open(page, `/pages/${f.recPage}`);
		const cell = (name: string) => page.locator('.rec').getByRole('textbox', { name, exact: true });
		for (const mine of ['One', 'Two']) {
			await typeIn(page, cell('Note'), mine);
			await expect.poll(async () => (await values(page, f))[f.note]).toBe(mine);
		}
		const other = await page.context().newPage();
		await other.goto('/');
		const { release, saved } = await holdFirstReply(page, f);
		await typeIn(page, cell('Extra'), 'x');
		await saved;
		await cell('Note').click();
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.type('Mi');
		await setCell(other, f, { [f.note]: theirs });
		const loaded = page.waitForResponse((r) => r.url().includes('__data.json'));
		release();
		await loaded;
		await page.waitForTimeout(300);
		await page.keyboard.type('ne');
		await cell('Note').press('Tab');
		await expect(page.locator('.rec').getByText('Changed elsewhere')).toBeVisible();
		await expect(cell('Note')).toHaveValue('Mine');
		// typing on does not get past it: the newer value is still hidden under the text
		await typeIn(page, cell('Note'), 'Mine 2');
		await expect(cell('Note')).toHaveValue('Mine 2');
		await expect(page.locator('.rec').getByText('Changed elsewhere')).toBeVisible();
		await page.waitForTimeout(500);
		const v = await values(other, f);
		expect([v[f.note], v[extra]]).toEqual([theirs, 'x']);
	});

test('typing goes on while a sorted table waits to put its rows in order', async ({ page }) => {
	const f = await mk(page);
	const base = `/api/databases/${f.db}`;
	const extra = (await api<{ prop: { id: string } }>(page, 'POST', `${base}/properties`, { name: 'Extra', type: 'text', config: {} })).prop.id; // prettier-ignore
	await setCell(page, f, { [f.note]: 'a' });
	for (const n of ['b', 'c'])
		await api(page, 'POST', `${base}/records`, { values: { [f.name]: `Row ${n}`, [f.note]: n } });
	const { database } = await api<{ database: { views: { id: string }[] } }>(page, 'GET', base);
	await api(page, 'PATCH', `/api/database-views/${database.views[0]!.id}`, { config: { sort: { prop: f.note, dir: 'asc' } } }); // prettier-ignore
	await open(page, `/pages/${f.dbPage}`);
	const { release, saved } = await holdFirstReply(page, f);
	await typeIn(page, page.getByLabel('Note of Bench'), 'z');
	await saved;
	const next = page.getByLabel('Extra of Bench');
	await next.click();
	await page.keyboard.type('hello');
	const loaded = page.waitForResponse((r) => r.url().includes(`${base}?`));
	release();
	await loaded;
	await page.waitForTimeout(300);
	await page.keyboard.type(' world');
	await next.press('Tab');
	await expect.poll(async () => (await values(page, f))[extra]).toBe('hello world');
	// left: the rows go to their places
	await expect
		.poll(() =>
			page
				.getByRole('textbox', { name: /^Note of / })
				.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)),
		) // prettier-ignore
		.toEqual(['b', 'c', 'z']);
});

test('the next cell keeps the focus when its row moves before anything is typed', async ({ page }) => {
	const f = await mk(page);
	const base = `/api/databases/${f.db}`;
	const extra = (await api<{ prop: { id: string } }>(page, 'POST', `${base}/properties`, { name: 'Extra', type: 'text', config: {} })).prop.id; // prettier-ignore
	await setCell(page, f, { [f.note]: 'a' });
	for (const n of ['b', 'c'])
		await api(page, 'POST', `${base}/records`, { values: { [f.name]: `Row ${n}`, [f.note]: n } });
	const { database } = await api<{ database: { views: { id: string }[] } }>(page, 'GET', base);
	await api(page, 'PATCH', `/api/database-views/${database.views[0]!.id}`, { config: { sort: { prop: f.note, dir: 'asc' } } }); // prettier-ignore
	await open(page, `/pages/${f.dbPage}`);
	await typeIn(page, page.getByLabel('Note of Bench'), 'z');
	const notes = page.getByRole('textbox', { name: /^Note of / });
	await expect.poll(() => notes.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['b', 'c', 'z']); // prettier-ignore
	await expect(page.getByLabel('Extra of Bench')).toBeFocused();
	await page.keyboard.type('hello');
	await page.keyboard.press('Tab');
	await expect.poll(async () => (await values(page, f))[extra]).toBe('hello');
});

test.describe('slow reloads', () => {
	test.use({ serviceWorkers: 'block' }); // it would load the page data past page.route
	test('on the record page own quick edits with slow reloads are all saved', async ({ page }) => {
		const f = await mk(page);
		await open(page, `/pages/${f.recPage}`);
		const cell = page.locator('.rec').getByRole('textbox', { name: 'Note', exact: true });
		const waits = [1500, 5000];
		let asked = 0;
		await page.route('**/__data.json*', async (route) => {
			const response = await route.fetch();
			await new Promise((r) => setTimeout(r, waits[asked++] ?? 0));
			await route.fulfill({ response }).catch(() => {});
		});
		await typeIn(page, cell, 'a');
		await expect.poll(() => asked).toBe(1);
		await typeIn(page, cell, 'b');
		await cell.click();
		await cell.press('End');
		await page.keyboard.type('c');
		await expect.poll(async () => (await values(page, f))[f.note]).toBe('b');
		await page.waitForTimeout(1200); // the first reload shows "a", the second still runs
		await cell.press('Tab');
		await expect.poll(async () => (await values(page, f))[f.note], { timeout: 15_000 }).toBe('bc');
		await expect(page.getByText('Changed elsewhere')).toHaveCount(0);
	});
});

test('keep checklist: delete a parent after outdenting its child, the note keeps saving', async ({
	page,
}) => {
	const title = `RO keep ${Date.now()}`;
	const { note } = await api<{ note: { id: string } }>(page, 'POST', '/api/keep/notes', {
		type: 'checklist',
		title,
		items: ['parent', 'child', 'other'].map((text) => ({ text, checked: false, parentId: null })),
	});
	await page.goto(`/notes?note=${note.id}`);
	const editor = page.locator('div.note[role="dialog"]');
	const rows = editor.locator('.items input.it');
	const stored = async () =>
		(await api<{ note: { items: { text: string; parentId: string | null }[] } }>(page, 'GET', `/api/keep/notes/${note.id}`)).note.items.map((i) => `${i.parentId ? '> ' : ''}${i.text}`); // prettier-ignore
	await rows.nth(1).press('Tab');
	await rows.nth(2).press('Tab');
	await expect.poll(stored).toEqual(['parent', '> child', '> other']);
	await rows.nth(1).press('Shift+Tab');
	await expect.poll(stored).toEqual(['parent', 'child', '> other']);
	await rows.nth(0).focus();
	await editor.getByRole('button', { name: 'Delete parent', exact: true }).click();
	await expect.poll(stored).toEqual(['child', '> other']);
	await rows.nth(1).fill('other edited');
	await expect(editor.locator('.state')).toHaveText('Saved');
	await expect.poll(stored).toEqual(['child', '> other edited']);
});

test('title and text typed while signed out never save over text written meanwhile', async ({
	page,
	browser,
}, info) => {
	const f = await mk(page);
	const doc = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] }); // prettier-ignore
	const read = async (p: Page) =>
		(await api<{ page: { revision: number; title: string; doc: unknown } }>(p, 'GET', `/api/pages/${f.recPage}`)).page; // prettier-ignore
	const write = async (p: Page, t: string) =>
		api(p, 'PATCH', `/api/pages/${f.recPage}`, { doc: doc(t), revision: (await read(p)).revision });
	await write(page, 'base');
	await open(page, `/pages/${f.recPage}`);
	const ctx = await browser.newContext({ baseURL: info.project.use.baseURL });
	const other = await ctx.newPage();
	await signIn(other);
	page.on('dialog', (d) => void d.accept());
	const draft = () => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('lt_page_draft:'))?.[1] ?? ''); // prettier-ignore

	await page.context().clearCookies();
	await titleBox(page).fill('My title');
	await page.locator('.ProseMirror').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' MINE');
	await expect(page).toHaveURL(/\/login/);
	await expect.poll(draft).toContain('My title');
	expect(await draft()).toContain('MINE');
	await write(other, 'THEIRS important');

	await signIn(page);
	await open(page, `/pages/${f.recPage}`);
	await expect(page.locator('.ProseMirror')).toContainText('MINE');
	await expect(bar(page)).toContainText('Changed elsewhere');
	expect(JSON.stringify((await read(other)).doc)).toContain('THEIRS important');
	await ctx.close();
});
