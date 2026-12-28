// Card 29 (D-V4-45, DESIGN §2.8): top-level block handles — hover, the ⋮⋮ menu, drag + Alt+↑/↓ reorder,
// Shift+click multi-select, multi delete/duplicate, Turn into and callout tones. Board D-P6.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { tryLogin } from '../signin';
import { longPress } from '../phone/helpers';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(p: Page) {
	await p.goto('/');
	if (p.url().endsWith('/setup')) {
		await p.fill('#tk', 'e2e-setup-token-long-enough');
		await p.fill('#u', 'jeremy');
		await p.fill('#dn', 'Jeremy');
		await p.fill('#p', PW);
		await p.fill('#cp', PW);
		await p.click('button[type=submit]');
	} else if (p.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(p, pw)) break;
	}
	await expect(p).not.toHaveURL(/\/(setup|login)/);
	const skip = p.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (p: Page, method: string, path: string, body?: unknown) =>
	p.evaluate(
		async ([m, u, b]) => {
			const hasBody = b !== null && b !== undefined;
			const r = await fetch(u as string, {
				method: m as string,
				headers: hasBody ? { 'content-type': 'application/json' } : undefined,
				body: hasBody ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
async function mkPage(page: Page, title: string, content?: unknown[]) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (content) {
		const saved = await api(page, 'PATCH', `/api/pages/${id}`, {
			revision: 1,
			doc: { type: 'doc', content },
		});
		expect(saved.s, JSON.stringify(saved.j)).toBe(200);
	}
	return id;
}
const blocks = (page: Page) => page.locator('.pm > *');
const texts = (page: Page) => blocks(page).evaluateAll((ns) => ns.map((n) => (n.textContent ?? '').trim()));
const handleAt = (page: Page, i: number) => page.locator(`.gutter .bh[data-i="${i}"]`);
const blockMenu = (page: Page) => page.getByRole('menu', { name: 'Block actions' });

/** the computed colour of a CSS custom property, resolved in the current theme */
const cssVar = (page: Page, name: string) =>
	page.evaluate((v) => {
		const d = document.createElement('i');
		d.style.color = `var(${v})`;
		document.body.append(d);
		const out = getComputedStyle(d).color;
		d.remove();
		return out;
	}, name);

/** the page save runs 600 ms after an edit: wait for its PATCH, then the state line */
async function savedAfter(page: Page, act: () => Promise<unknown>) {
	const req = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/api/pages/'));
	await act();
	await req;
	await expect(page.locator('.pagev .state')).toContainText('Saved');
}

/** a second account, the way the e2e suite makes one: invite-only, one code, then /signup */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `bhviewer${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Handle Viewer');
	await p2.fill('#np', 'handle viewer phrase');
	await p2.fill('#cp', 'handle viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 C12 a top-level block gets a 24 px handle named for it, faint then ink on hover/focus, and no cell has one', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c1 ${stamp()}`, [
		p('Alpha block'),
		{
			type: 'table',
			content: [
				{
					type: 'tableRow',
					content: [
						{ type: 'tableCell', content: [p('Cell one')] },
						{ type: 'tableCell', content: [p('Cell two')] },
					],
				},
			],
		},
	]);
	await page.goto(`/pages/${id}`);
	const body = page.locator('.pm > p').first();
	const handle = handleAt(page, 0);
	await expect(handle).toHaveCount(1);
	await body.hover();
	await expect(handle).toHaveAttribute('aria-label', 'Move or edit Alpha block');
	const box = (await handle.boundingBox())!;
	expect([Math.round(box.width), Math.round(box.height)]).toEqual([24, 24]);
	// the handle sits in the left gutter of the block
	const bb = (await body.boundingBox())!;
	expect(box.x + box.width).toBeLessThanOrEqual(bb.x);
	// faint while its block is hovered; ink once the handle itself is hovered or focused
	for (const theme of ['light', 'dark'] as const) {
		await page.locator('html').evaluate((n, t) => n.setAttribute('data-theme', t), theme);
		await body.hover();
		expect(await handle.evaluate((n) => getComputedStyle(n).color)).toBe(await cssVar(page, '--faint'));
		await handle.focus();
		expect(await handle.evaluate((n) => getComputedStyle(n).color)).toBe(await cssVar(page, '--ink'));
		await handle.evaluate((n) => (n as HTMLElement).blur());
	}
	// only the two top-level blocks have one: nothing inside the table
	await expect(page.locator('.gutter .bh')).toHaveCount(2);
	await expect(page.locator('.pm table .bh')).toHaveCount(0);
});

test('C2 the ⋮⋮ menu has exactly Move down · Duplicate · Turn into · Delete; Colour only on a callout; Esc returns focus; arrows + Enter work', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c2 ${stamp()}`, [
		p('Plain block'),
		{ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [p('Callout block')] },
	]);
	await page.goto(`/pages/${id}`);

	await handleAt(page, 0).click();
	const menu = blockMenu(page);
	await expect(menu).toBeVisible();
	expect(
		(await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim().replace(/\s+/g, ' ')),
	).toEqual(['Move down Alt+↓', 'Duplicate', 'Turn into ▸', 'Columns ▸', 'Delete']);
	for (const item of await menu.getByRole('menuitem').all()) {
		const box = (await item.boundingBox())!;
		expect(box.height).toBeGreaterThanOrEqual(24);
	}
	await expect(page.getByRole('menuitem', { name: 'Move to page' })).toHaveCount(0);

	// a focused row is readable in both themes: --pill-card fill, --pill-ink text and the global ring
	for (const theme of ['light', 'dark'] as const) {
		await page.locator('html').evaluate((n, t) => n.setAttribute('data-theme', t), theme);
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowUp');
		const first = menu.getByRole('menuitem').first();
		await expect(first).toBeFocused();
		expect(await first.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(
			await cssVar(page, '--pill-card'),
		);
		expect(await first.evaluate((n) => getComputedStyle(n).color)).toBe(await cssVar(page, '--pill-ink'));
		expect(parseFloat(await first.evaluate((n) => getComputedStyle(n).outlineWidth))).toBeGreaterThanOrEqual(
			2,
		);
	}
	await page.locator('html').evaluate((n) => n.setAttribute('data-theme', 'light'));

	// Esc closes and returns focus to the handle
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(handleAt(page, 0)).toBeFocused();

	// keyboard: Enter opens, arrows move, Enter picks
	await page.keyboard.press('Enter');
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('menuitem').first()).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(menu.getByRole('menuitem').first()).toBeFocused();
	await page.keyboard.press('ArrowUp'); // wraps to the last row, Delete
	await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.locator('.pm > .callout')).toHaveCount(1);
	await expect(page.locator('.pm > p', { hasText: 'Plain block' })).toHaveCount(0);
	await page.keyboard.press('Control+z');
	await expect(page.locator('.pm > p', { hasText: 'Plain block' })).toHaveCount(1);
	await expect(page.locator('.pm > .callout')).toHaveCount(1);

	// a callout adds Colour, and its four tones are exactly Grey/Blue/Yellow/Red
	await handleAt(page, 1).click();
	expect(
		(await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim().replace(/\s+/g, ' ')),
	).toEqual(['Move up Alt+↑', 'Move down Alt+↓', 'Duplicate', 'Turn into ▸', 'Columns ▸', 'Colour ▸', 'Delete']); // prettier-ignore
	await menu.getByRole('menuitem', { name: 'Colour' }).click();
	const tones = page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem');
	expect((await tones.allInnerTexts()).map((t) => t.trim())).toEqual(['Grey', 'Blue', 'Yellow', 'Red']);
	await tones.nth(1).click();
	await expect(page.locator('.pm > .callout')).toHaveAttribute('data-tone', 'blue');
});

test('C2 Back closes the ⋮⋮ menu before it leaves the page', async ({ page }) => {
	const id = await mkPage(page, `Handles c2 back ${stamp()}`, [p('Alpha')]);
	await page.goto('/pages');
	await page.goto(`/pages/${id}`);
	await handleAt(page, 0).click();
	const menu = blockMenu(page);
	await expect(menu).toBeVisible();
	await page.waitForTimeout(200); // the layer pushes its history entry in a microtask
	await page.goBack();
	await expect(menu).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/pages/${id}`);
	await expect(page.getByLabel('Page content')).toBeVisible();
});

test('C3 dragging a handle shows a 2 px accent drop line, moves the block, and the order survives save + reload', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c3 ${stamp()}`, [p('Alpha'), p('Beta'), p('Gamma')]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(3);

	// a cancelled drag shows the line and changes nothing: first a plain dragend, then Esc mid-drag
	const dt = await page.evaluateHandle(() => new DataTransfer());
	const source = handleAt(page, 0);
	const last = blocks(page).nth(2);
	await source.dispatchEvent('dragstart', { dataTransfer: dt });
	const lb = (await last.boundingBox())!;
	await last.dispatchEvent('dragover', { dataTransfer: dt, clientY: lb.y + lb.height / 2 });
	const line = page.locator('.bhdrop');
	await expect(line).toBeVisible();
	expect(await line.evaluate((n) => getComputedStyle(n).height)).toBe('2px');
	expect(await line.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(
		await cssVar(page, '--accent'),
	);
	await source.dispatchEvent('dragend', { dataTransfer: dt });
	await expect(line).toHaveCount(0);
	expect(await texts(page)).toEqual(['Alpha', 'Beta', 'Gamma']);

	const dt2 = await page.evaluateHandle(() => new DataTransfer());
	await source.dispatchEvent('dragstart', { dataTransfer: dt2 });
	await last.dispatchEvent('dragover', { dataTransfer: dt2, clientY: lb.y + lb.height / 2 });
	await expect(line).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(line).toHaveCount(0);
	await source.dispatchEvent('dragend', { dataTransfer: dt2 });
	expect(await texts(page)).toEqual(['Alpha', 'Beta', 'Gamma']);

	// a real drop at the end moves Alpha after Gamma
	await savedAfter(page, () => source.dragTo(last, { targetPosition: { x: 10, y: lb.height - 1 } }));
	await expect.poll(() => texts(page)).toEqual(['Beta', 'Gamma', 'Alpha']);
	await page.reload();
	await expect(page.locator('.pm > *')).toHaveCount(3);
	expect(await texts(page)).toEqual(['Beta', 'Gamma', 'Alpha']);
});

test('C4 C10 Alt+↑/↓ moves the focused block; edges are no-ops; typing and moving undo separately', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c4 ${stamp()}`, [p('Alpha'), p('Beta'), p('Gamma')]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(3);

	await blocks(page).first().click();
	await page.keyboard.press('End');
	await page.keyboard.press('Alt+ArrowUp'); // first block: no-op
	expect(await texts(page)).toEqual(['Alpha', 'Beta', 'Gamma']);

	await page.keyboard.type('!');
	await page.keyboard.press('Alt+ArrowDown');
	await expect.poll(() => texts(page)).toEqual(['Beta', 'Alpha!', 'Gamma']);
	await page.keyboard.press('Control+z'); // the move alone
	await expect.poll(() => texts(page)).toEqual(['Alpha!', 'Beta', 'Gamma']);
	await page.keyboard.press('Control+z'); // then the typing, in its own step
	await expect.poll(() => texts(page)).toEqual(['Alpha', 'Beta', 'Gamma']);
});

test('C5 Shift+click selects the anchor-to-target range, Shift+↑/↓ extends, and Esc / a click outside clear it', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c5 ${stamp()}`, [p('Alpha'), p('Beta'), p('Gamma'), p('Delta')]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(4);

	// the caret's block anchors the first Shift+click
	await blocks(page).nth(1).click();
	await blocks(page)
		.nth(2)
		.click({ modifiers: ['Shift'] });
	await expect(page.locator('.bhsel')).toHaveCount(2);
	const bar = page.getByRole('toolbar', { name: '2 blocks selected' });
	await expect(bar).toContainText('2 blocks');
	// at the editor's bottom in the page column (sticky), not floating over a short page
	expect(await bar.evaluate((n) => getComputedStyle(n).position)).toBe('sticky');
	const lastBox = (await blocks(page).last().boundingBox())!;
	const barBox = (await bar.boundingBox())!;
	expect(barBox.y).toBeGreaterThanOrEqual(lastBox.y + lastBox.height);
	const wrapBox = (await page.locator('.docwrap').boundingBox())!;
	expect(barBox.x).toBeGreaterThanOrEqual(wrapBox.x);
	expect(barBox.x + barBox.width).toBeLessThanOrEqual(wrapBox.x + wrapBox.width + 1);
	expect(
		await page
			.locator('.pm > .bhsel')
			.first()
			.evaluate((n) => getComputedStyle(n).backgroundColor),
	).toBe(await cssVar(page, '--pill-card'));

	// Shift+↓ extends once, then stops at the last block
	await page.keyboard.press('Shift+ArrowDown');
	await expect(page.locator('.bhsel')).toHaveCount(3);
	await page.keyboard.press('Shift+ArrowDown');
	await expect(page.locator('.bhsel')).toHaveCount(3);

	await page.keyboard.press('Escape');
	await expect(page.locator('.bhsel')).toHaveCount(0);
	await expect(bar).toHaveCount(0);

	// a later Shift+click keeps the same anchor; a click outside clears
	await blocks(page).nth(1).click();
	await blocks(page)
		.nth(3)
		.click({ modifiers: ['Shift'] });
	await expect(page.locator('.bhsel')).toHaveCount(3);
	await page.getByRole('textbox', { name: 'Page title' }).click();
	await expect(page.locator('.bhsel')).toHaveCount(0);

	// with a selection, Alt+↑ moves the whole group as one block
	await blocks(page).nth(1).click();
	await blocks(page)
		.nth(2)
		.click({ modifiers: ['Shift'] });
	await page.keyboard.press('Alt+ArrowUp');
	await expect.poll(() => texts(page)).toEqual(['Beta', 'Gamma', 'Alpha', 'Delta']);
});

test('C6 selection Delete removes every selected block in one step (Ctrl+Z restores) and Duplicate keeps document order; never an empty doc', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c6 ${stamp()}`, [
		p('Alpha'),
		p('Beta'),
		p('Gamma'),
		p('Delta'),
		p('Epsilon'),
	]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(5);

	// Delete B..D, undo in one step, then duplicate B..C
	await blocks(page).nth(1).click();
	await blocks(page)
		.nth(3)
		.click({ modifiers: ['Shift'] });
	await page
		.getByRole('toolbar', { name: '3 blocks selected' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect.poll(() => texts(page)).toEqual(['Alpha', 'Epsilon']);
	await page.keyboard.press('Control+z');
	await expect.poll(() => texts(page)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']);

	await blocks(page).nth(1).click();
	await blocks(page)
		.nth(2)
		.click({ modifiers: ['Shift'] });
	await savedAfter(page, () =>
		page
			.getByRole('toolbar', { name: '2 blocks selected' })
			.getByRole('button', { name: 'Duplicate' })
			.click(),
	);
	await expect
		.poll(() => texts(page))
		.toEqual(['Alpha', 'Beta', 'Gamma', 'Beta', 'Gamma', 'Delta', 'Epsilon']);
	await expect(page.locator('.bhsel')).toHaveCount(0);
	await expect(page.locator('.bhbar')).toHaveCount(0);
	await page.reload();
	// the reloaded editor mounts after the SSR shell: wait for its blocks, not a bare DOM read
	await expect
		.poll(() => texts(page))
		.toEqual(['Alpha', 'Beta', 'Gamma', 'Beta', 'Gamma', 'Delta', 'Epsilon']);

	// deleting every block leaves one empty paragraph, not an empty editor
	await blocks(page).first().click();
	await blocks(page)
		.last()
		.click({ modifiers: ['Shift'] });
	await page
		.getByRole('toolbar', { name: '7 blocks selected' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(page.locator('.pm > *')).toHaveCount(1);
	await expect(page.locator('.pm > p')).toHaveText('');
	await expect(page.locator('.gutter .bh')).toHaveCount(0);
	await page.keyboard.press('Control+z');
	await expect(page.locator('.pm > *')).toHaveCount(7);
});

test('C7 C12 Turn into converts in place keeping the text, and a callout tone survives save + reload', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c7 ${stamp()}`, [p('Alpha text'), p('Beta text')]);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(2);

	await handleAt(page, 0).click();
	await blockMenu(page).getByRole('menuitem', { name: 'Turn into' }).click();
	const kinds = page.getByRole('menu', { name: 'Turn into' }).getByRole('menuitem');
	expect((await kinds.allInnerTexts()).map((t) => t.trim())).toEqual([
		'Text',
		'H1',
		'H2',
		'H3',
		'Bullet list',
		'Numbered list',
		'To-do list',
		'Quote',
		'Callout',
		'Toggle',
	]);
	await kinds.filter({ hasText: /^H2$/ }).click();
	await expect(page.locator('.pm > h2')).toHaveText('Alpha text');

	await handleAt(page, 0).click();
	await blockMenu(page).getByRole('menuitem', { name: 'Turn into' }).click();
	await page.getByRole('menu', { name: 'Turn into' }).getByRole('menuitem', { name: 'Callout' }).click();
	const callout = page.locator('.pm > .callout');
	await expect(callout).toContainText('Alpha text');
	await expect(callout).toHaveAttribute('data-tone', 'yellow');

	await savedAfter(page, async () => {
		await handleAt(page, 0).click();
		await blockMenu(page).getByRole('menuitem', { name: 'Colour' }).click();
		await page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem', { name: 'Red' }).click();
	});
	await expect(callout).toHaveAttribute('data-tone', 'red');
	await page.reload();
	await expect(page.locator('.pm > .callout')).toHaveAttribute('data-tone', 'red');
	await expect(page.locator('.pm > .callout')).toContainText('Alpha text');
});

test('C8 a database block is atomic: one handle for the block, none inside it, and it moves and deletes like a block', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles c8 ${stamp()}`);
	const madeDb = await api(page, 'POST', '/api/databases', { pageId: id, title: `C8 db ${stamp()}` });
	expect(madeDb.s).toBe(201);
	const databaseId = (madeDb.j as { database: { id: string } }).database.id;
	const para = (text: string, nid: string) => ({
		type: 'paragraph',
		attrs: { id: nid },
		content: [{ type: 'text', text }],
	});
	const seeded = await api(page, 'PATCH', `/api/pages/${id}`, {
		revision: 1,
		doc: {
			type: 'doc',
			content: [
				para('Before db', 'p0000001'),
				{ type: 'database', attrs: { id: 'dbblock1', databaseId } },
				para('After db', 'p0000002'),
			],
		},
	});
	expect(seeded.s, JSON.stringify(seeded.j)).toBe(200);
	await page.goto(`/pages/${id}`);
	const db = page.locator('.pm section[data-db]');
	await expect(db).toBeVisible();
	const tags = () => blocks(page).evaluateAll((ns) => ns.map((n) => n.tagName));
	expect(await tags()).toEqual(['P', 'DIV', 'P']);
	// one handle for the whole atomic block, and none inside it
	await expect(page.locator('.gutter .bh')).toHaveCount(3);
	await expect(page.locator('.pm section[data-db] .bh')).toHaveCount(0);

	// a database block keeps Move · Duplicate · Delete only: Turn into would throw the records link away
	await handleAt(page, 1).click();
	expect(
		(await blockMenu(page).getByRole('menuitem').allInnerTexts()).map((t) => t.trim().replace(/\s+/g, ' ')),
	).toEqual(['Move up Alt+↑', 'Move down Alt+↓', 'Duplicate', 'Delete']);
	await page.keyboard.press('Escape');

	// the atomic database moves like any block (drag its handle to the top)
	await handleAt(page, 1).dragTo(blocks(page).first(), { targetPosition: { x: 10, y: 1 } });
	await expect.poll(tags).toEqual(['DIV', 'P', 'P']);

	// and its menu deletes it; the editor's own history brings it back
	await handleAt(page, 0).click();
	await blockMenu(page).getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('button', { name: 'Remove' }).click(); // owner review: asks first
	await expect(db).toHaveCount(0);
	await page.keyboard.press('Control+z');
	await expect(page.locator('.pm section[data-db]')).toHaveCount(1);
});

test('C1 C8 the blank paragraph TrailingNode appends after a last non-paragraph block gets no handle', async ({
	page,
}) => {
	const id = await mkPage(page, `Handles trailing ${stamp()}`);
	const made = await api(page, 'POST', '/api/databases', { pageId: id, title: `Trailing db ${stamp()}` });
	expect(made.s).toBe(201);
	const databaseId = (made.j as { database: { id: string } }).database.id;
	const seeded = await api(page, 'PATCH', `/api/pages/${id}`, {
		revision: 1,
		doc: {
			type: 'doc',
			content: [
				{ type: 'paragraph', attrs: { id: 'p0000001' }, content: [{ type: 'text', text: 'Before' }] },
				{ type: 'database', attrs: { id: 'dbblock1', databaseId } },
			],
		},
	});
	expect(seeded.s).toBe(200);
	await page.goto(`/pages/${id}`);
	await expect(page.locator('.gutter .bh')).toHaveCount(2);

	// a doc change makes StarterKit's TrailingNode append its synthetic paragraph after the database
	await page.locator('.pm > p', { hasText: 'Before' }).click();
	await page.keyboard.press('End');
	await page.keyboard.type('x');
	await page.keyboard.press('Backspace');
	await expect(blocks(page)).toHaveCount(3);
	const tags = await blocks(page).evaluateAll((ns) => ns.map((n) => n.tagName));
	expect(tags).toEqual(['P', 'DIV', 'P']);
	await expect(page.locator('.pm > p').last()).toHaveText('');
	// still two handles: the trailing blank paragraph is not a block target
	await expect(page.locator('.gutter .bh')).toHaveCount(2);
	await expect(handleAt(page, 2)).toHaveCount(0);
});

test('C11 an empty page shows its prompt and no handle; a view-only page renders no handle, menu or selection', async ({
	page,
	browser,
}) => {
	const empty = await mkPage(page, `Handles empty ${stamp()}`);
	await page.goto(`/pages/${empty}`);
	await expect(page.locator('.pm > p')).toHaveCount(1);
	expect(await page.locator('.pm > p').evaluate((n) => getComputedStyle(n, '::before').content)).toContain(
		'Write something, or type / for blocks',
	);
	await expect(page.locator('.gutter .bh')).toHaveCount(0);

	const id = await mkPage(page, `Handles view ${stamp()}`, [p('Shared alpha'), p('Shared beta')]);
	const owner = await partner(browser, page);
	try {
		expect((await api(page, 'POST', `/api/shares/page/${id}`, { username: owner.username, permission: 'view' })).s).toBe(200); // prettier-ignore
		await owner.p.goto(`/pages/${id}`);
		await expect(owner.p.getByText('Shared with you \u00b7 view only')).toBeVisible();
		await expect(owner.p.locator('.gutter .bh')).toHaveCount(0);
		await owner.p
			.locator('.pm > p')
			.first()
			.click({ modifiers: ['Shift'] });
		await expect(owner.p.locator('.bhsel')).toHaveCount(0);
		await owner.p.keyboard.press('Alt+ArrowDown');
		expect(await texts(owner.p)).toEqual(['Shared alpha', 'Shared beta']);
		await expect(owner.p.locator('.bhbar, .bhmenu')).toHaveCount(0);
	} finally {
		await owner.ctx.close();
	}
});

test('C1 C5 C9 a coarse-pointer tablet at desktop width keeps its handles and touch selection', async ({
	browser,
}) => {
	const ctx = await browser.newContext({
		viewport: { width: 1024, height: 768 },
		isMobile: true,
		hasTouch: true,
	});
	const t = await ctx.newPage();
	try {
		await signIn(t);
		const id = await mkPage(t, `Handles tablet ${stamp()}`, [p('Alpha'), p('Beta')]);
		await t.goto(`/pages/${id}`);
		await expect(t.locator('.gutter .bh')).toHaveCount(2);
		await longPress(t, t.locator('.pm > p').first());
		const bar = t.locator('.bhbar');
		await expect(bar).toHaveAttribute('aria-label', '1 block selected');
		await t.locator('.pm > p').nth(1).tap();
		await expect(bar).toHaveAttribute('aria-label', '2 blocks selected');
		await expect(bar.getByRole('button', { name: 'Done' })).toBeVisible();
	} finally {
		await ctx.close();
	}
});
