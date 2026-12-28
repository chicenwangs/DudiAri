// Card 18 (D-V4-24, DESIGN §2.3): callout, toggle and table of contents on desktop — slash insert, the
// four tones in both themes, the shared emoji picker, the saved `open` state, live headings and reload.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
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
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
async function mkPage(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	return (r.j as { page: { id: string } }).page.id;
}
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const bullet = (...items: string[]) => ({
	type: 'bulletList',
	content: items.map((t) => ({ type: 'listItem', content: [p(t)] })),
});
const heading = (level: number, text: string) => ({
	type: 'heading',
	attrs: { level },
	content: [{ type: 'text', text }],
});

/** the page save runs 600 ms after the edit: wait for the PATCH, then for the state line */
async function savedAfter(page: Page, id: string, act: () => Promise<unknown>) {
	const req = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/pages/${id}`));
	await act();
	await req;
	await expect(page.locator('.pagev .state')).toContainText('Saved');
}

const slash = async (page: Page, name: string) => {
	await page.locator('.pm').click();
	await page.keyboard.type(name);
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	await page.keyboard.press('Enter');
};

/** a second account, the way the e2e suite makes one: invite-only for a moment, one code, then /signup */
async function partner(browser: Browser, admin: Page) {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	await expect(admin.locator('[role="status"] code').first()).toBeVisible();
	const code = (await admin.locator('[role="status"] code').first().innerText()).trim();
	const username = `calviewer${stamp()}`;
	const ctx = await browser.newContext();
	const p2 = await ctx.newPage();
	await p2.goto('/signup');
	await p2.fill('#code', code);
	await p2.fill('#nu', username);
	await p2.fill('#dn', 'Cal Viewer');
	await p2.fill('#np', 'cal viewer phrase');
	await p2.fill('#cp', 'cal viewer phrase');
	await p2.getByRole('button', { name: 'Create account' }).click();
	await p2.waitForURL((u) => u.pathname === '/');
	const skip = p2.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
	return { ctx, p: p2, username };
}

const tone = (page: Page) =>
	page.locator('.callout').evaluate((n) => {
		const s = getComputedStyle(n);
		return {
			tone: (n as HTMLElement).dataset.tone,
			bg: s.backgroundColor,
			bar: s.borderLeftColor,
			w: s.borderLeftWidth,
			radius: s.borderTopLeftRadius,
		};
	});
const setTheme = (page: Page, theme: 'light' | 'dark') =>
	page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
/** a click inside a node view: ProseMirror takes the click's selection on the next task, so keys wait for it */
const clickWait = async (page: Page, l: Locator) => {
	await l.click();
	await page.waitForTimeout(80);
};

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('C1 /callout inserts a 10 px box with a 3 px tone bar, 💡 at the top and paragraphs + lists inside', async ({
	page,
}) => {
	const id = await mkPage(page, `Callout c1 ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/callout');
	await setTheme(page, 'light');
	const cal = page.locator('.callout');
	await expect(cal).toBeVisible();
	const t = await tone(page);
	expect({ tone: t.tone, w: t.w, radius: t.radius }).toEqual({ tone: 'yellow', w: '3px', radius: '10px' });
	expect(t.bg).toBe('rgb(250, 237, 184)');
	expect(t.bar).toBe('rgb(138, 109, 0)');
	// default emoji, at the top-left of the box
	const emoji = cal.getByRole('button', { name: 'Callout emoji' });
	await expect(emoji).toHaveText('💡');
	const eb = (await emoji.boundingBox())!;
	const cb = (await cal.boundingBox())!;
	expect(eb.x - cb.x).toBeLessThan(20);
	expect(eb.y - cb.y).toBeLessThan(20);
	// it holds paragraphs and lists
	await clickWait(page, cal.locator('.cal-c p').first());
	await page.keyboard.type('A note');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/bullet');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	await page.keyboard.press('Enter');
	await page.keyboard.type('One');
	await expect(cal.locator('ul li')).toHaveText('One');
	await expect(cal.locator('p').first()).toHaveText('A note');
});

const PAIRS = {
	grey: {
		light: ['rgb(243, 242, 250)', 'rgb(107, 107, 143)'],
		dark: ['rgb(32, 31, 72)', 'rgb(142, 139, 181)'],
	},
	blue: {
		light: ['rgb(227, 236, 247)', 'rgb(47, 94, 142)'],
		dark: ['rgb(22, 48, 74)', 'rgb(141, 180, 218)'],
	},
	yellow: {
		light: ['rgb(250, 237, 184)', 'rgb(138, 109, 0)'],
		dark: ['rgb(58, 52, 22)', 'rgb(243, 208, 83)'],
	},
	red: { light: ['rgb(251, 227, 225)', 'rgb(168, 58, 53)'], dark: ['rgb(74, 31, 29)', 'rgb(242, 161, 156)'] },
} as const;

/** card 18 (D-V4-24) → card 29: a callout's tone moved from the desk toolbar select into its ⋮⋮ block menu */
async function pickTone(page: Page, name: string) {
	const callout = page.locator('.pm > .callout').first();
	await callout.hover();
	const i = await callout.evaluate((n) => Array.from(n.parentElement!.children).indexOf(n));
	await page.locator(`.gutter .bh[data-i="${i}"]`).click();
	await page.getByRole('menu', { name: 'Block actions' }).getByRole('menuitem', { name: 'Colour' }).click();
	await page.getByRole('menu', { name: 'Colour' }).getByRole('menuitem', { name, exact: true }).click();
}

test('C2 C3 the four tones use the DESIGN light/dark pairs, and a tone survives a reload (four values only)', async ({
	page,
}) => {
	const id = await mkPage(page, `Callout c2 ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/callout');
	await page.locator('.callout .cal-c p').first().click();
	for (const name of ['grey', 'blue', 'yellow', 'red'] as const) {
		await pickTone(page, name.charAt(0).toUpperCase() + name.slice(1));
		await expect(page.locator('.callout')).toHaveAttribute('data-tone', name);
		for (const theme of ['light', 'dark'] as const) {
			await setTheme(page, theme);
			const t = await tone(page);
			expect([t.bg, t.bar]).toEqual(PAIRS[name][theme]);
		}
	}
	// last pick wins on reload, and the stored attrs are that tone
	await savedAfter(page, id, () => pickTone(page, 'Blue'));
	await page.reload();
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'blue');
	const read = (await api(page, 'GET', `/api/pages/${id}`)).j as {
		page: { doc: { content: { type: string; attrs?: { tone?: string; emoji?: string } }[] } };
	};
	expect(read.page.doc.content[0]).toMatchObject({ type: 'callout', attrs: { tone: 'blue', emoji: '💡' } });
	await setTheme(page, 'light');
});

test('C4 clicking the callout emoji opens the card 16 picker and the picked emoji survives a reload', async ({
	page,
}) => {
	const id = await mkPage(page, `Callout c4 ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/callout');
	await page.getByRole('button', { name: 'Callout emoji' }).click();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await expect(picker).toBeVisible();
	await savedAfter(page, id, () => picker.getByRole('button', { name: '📄', exact: true }).click());
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toHaveText('📄');
	// the caller owns focus return (DESIGN §2.2): picking closes the picker and focuses the emoji button
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toBeFocused();
	// Esc close returns focus too
	await page.getByRole('button', { name: 'Callout emoji' }).click();
	await expect(picker).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toBeFocused();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toHaveText('📄');
	const read = (await api(page, 'GET', `/api/pages/${id}`)).j as {
		page: { doc: { content: { attrs?: { emoji?: string } }[] } };
	};
	expect(read.page.doc.content[0]?.attrs?.emoji).toBe('📄');
});

test('C5 C6 C7 the toggle starts closed, Enter toggles without splitting and the open state survives', async ({
	page,
}) => {
	const id = await mkPage(page, `Toggle c5 ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/toggle');
	const tog = page.locator('.tog');
	await expect(tog).toBeVisible();
	await expect(tog).toHaveAttribute('data-open', 'false');
	const chev = tog.getByRole('button', { name: /^(Expand|Collapse) / });
	await expect(chev).toHaveAttribute('aria-expanded', 'false');
	const box = (await chev.boundingBox())!;
	expect(Math.round(box.width)).toBeGreaterThanOrEqual(24);
	expect(Math.round(box.height)).toBeGreaterThanOrEqual(24);
	// the body is hidden while closed
	await expect(tog.locator('.tog-c > p').nth(1)).toBeHidden();
	// summary line, then Enter opens it without making a second summary paragraph
	await clickWait(page, tog.locator('.tog-c > p').first());
	await page.keyboard.type('More details');
	await expect(chev).toHaveAttribute('aria-label', 'Expand More details');
	await page.keyboard.press('Enter');
	await expect(tog).toHaveAttribute('data-open', 'true');
	await expect(chev).toHaveAttribute('aria-expanded', 'true');
	await expect(chev).toHaveAttribute('aria-label', 'Collapse More details');
	await expect(tog.locator('.tog-c > p')).toHaveCount(2);
	await expect(tog.locator('.tog-c > p').first()).toHaveText('More details');
	// an empty body shows the placeholder (real text, not a pseudo-element)
	await expect(tog.getByText('Empty toggle. Type or drop blocks inside.')).toBeVisible();
	// type in the body; the placeholder goes
	await clickWait(page, tog.locator('.tog-c > p').nth(1));
	await page.keyboard.type('Body text');
	await expect(tog.getByText('Empty toggle. Type or drop blocks inside.')).toHaveCount(0);
	// Enter on the summary closes it again (no split)
	await clickWait(page, tog.locator('.tog-c > p').first());
	await page.keyboard.press('Enter');
	await expect(tog).toHaveAttribute('data-open', 'false');
	await expect(tog.locator('.tog-c > p')).toHaveCount(2);
	// reopen from the chevron, save, reload: same state and body
	await savedAfter(page, id, () => chev.click());
	await expect(tog).toHaveAttribute('data-open', 'true');
	await page.reload();
	const after = page.locator('.tog');
	await expect(after).toHaveAttribute('data-open', 'true');
	await expect(after.getByRole('button', { name: 'Collapse More details' })).toHaveAttribute(
		'aria-expanded',
		'true',
	);
	await expect(after.locator('.tog-c > p').nth(1)).toHaveText('Body text');
	const read = (await api(page, 'GET', `/api/pages/${id}`)).j as {
		page: { doc: { content: { type: string; attrs?: { open?: boolean } }[] } };
	};
	expect(read.page.doc.content[0]).toMatchObject({ type: 'toggle', attrs: { open: true } });
});

test('C7 C9 Enter in a toggle summary keeps the "/" menu working and never flips the toggle', async ({
	page,
}) => {
	const id = await mkPage(page, `Toggle slash ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/toggle');
	const tog = page.locator('.tog');
	await expect(tog).toHaveAttribute('data-open', 'false');
	// the slash menu owns Enter while it is open: the toggle's own Enter keymap must not run
	await clickWait(page, tog.locator('.tog-c > p').first());
	await page.keyboard.type('Summary /callout');
	const menu = page.getByRole('listbox', { name: 'Insert block' });
	await expect(menu).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(menu).toBeHidden();
	await expect(page.locator('.callout')).toHaveCount(1); // inserted, not swallowed
	await expect(tog).toHaveAttribute('data-open', 'true'); // block command on title opens the toggle so the inserted block is visible
	await expect(tog.locator('.tog-c > p').first()).toHaveText('Summary');
});

test('C8 the TOC lists H1–H3 at 0/16/32 px, updates live and scrolls to the heading', async ({ page }) => {
	const id = await mkPage(page, `TOC c8 ${stamp()}`);
	const doc = {
		type: 'doc',
		content: [
			heading(1, 'Alpha'),
			heading(2, 'Beta'),
			heading(3, 'Gamma'),
			...Array.from({ length: 40 }, (_, i) => p(`filler ${i}`)),
			{ type: 'toc' },
		],
	};
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	const toc = page.locator('.toc');
	await expect(toc).toBeVisible();
	await expect(toc.locator('.toc-title')).toHaveText('On this page');
	const rows = toc.locator('.toc-row');
	await expect(rows).toHaveCount(3);
	await expect(rows.nth(0)).toHaveText('Alpha');
	await expect(rows.nth(1)).toHaveText('Beta');
	await expect(rows.nth(2)).toHaveText('Gamma');
	const pads = await rows.evaluateAll((els) => els.map((e) => getComputedStyle(e).paddingLeft));
	expect(pads).toEqual(['0px', '16px', '32px']);
	// live: typing in a heading updates its row
	await page.locator('.pm h1').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' plus');
	await expect(rows.nth(0)).toHaveText('Alpha plus');
	// scrolling down to the TOC puts the heading out of view; clicking its row brings it back
	await toc.scrollIntoViewIfNeeded();
	const before = await page.locator('.pm h1').evaluate((n) => n.getBoundingClientRect().top);
	expect(before).toBeLessThan(0);
	await rows.nth(0).click();
	await expect
		.poll(() => page.locator('.pm h1').evaluate((n) => n.getBoundingClientRect().top))
		.toBeLessThan((page.viewportSize()?.height ?? 900) - 40);
});

test('C8 an empty TOC says "Add headings to fill this"', async ({ page }) => {
	const id = await mkPage(page, `TOC empty ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await slash(page, '/toc');
	await expect(page.locator('.toc .toc-row')).toHaveCount(0);
	await expect(page.locator('.toc')).toContainText('Add headings to fill this');
});

test('C9 the slash menu carries the three new entries with their hint lines', async ({ page }) => {
	const id = await mkPage(page, `Slash c9 ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	await page.keyboard.type('/');
	const menu = page.getByRole('listbox', { name: 'Insert block' });
	await expect(menu).toBeVisible();
	await expect(menu.locator('[role=option]', { hasText: 'Callout' })).toContainText('Highlight a note');
	await expect(menu.locator('[role=option]', { hasText: 'Toggle' })).toContainText(
		'Hide details under a line',
	);
	await expect(menu.locator('[role=option]', { hasText: 'Table of contents' })).toContainText(
		"List this page's headings",
	);
	await page.keyboard.type('callout');
	await expect(menu.locator('[role=option]')).toHaveCount(1);
	await expect(menu.locator('[role=option]').first()).toContainText('Callout');
});

test('C12 all three in one page save and reload with tone, emoji and open intact', async ({ page }) => {
	const id = await mkPage(page, `Round trip ${stamp()}`);
	const doc = {
		type: 'doc',
		content: [
			{
				type: 'callout',
				attrs: { emoji: '🎯', tone: 'red' },
				content: [p('Callout text'), bullet('List item')],
			},
			{ type: 'toggle', attrs: { open: true }, content: [p('Toggle summary'), p('Toggle body')] },
			{ type: 'toc' },
		],
	};
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc })).s).toBe(200);
	await page.goto(`/pages/${id}`);
	// all three render, nothing was dropped and nothing shows an unknown-block error
	await expect(page.locator('.pm .callout')).toHaveCount(1);
	await expect(page.locator('.pm .tog')).toHaveCount(1);
	await expect(page.locator('.pm .toc')).toHaveCount(1);
	await expect(page.locator('[role=alert]')).toHaveCount(0);
	await expect(page.locator('.pm .callout')).toHaveAttribute('data-tone', 'red');
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toHaveText('🎯');
	await expect(page.locator('.callout')).toContainText('Callout text');
	await expect(page.locator('.callout ul li')).toHaveText('List item');
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.tog')).toContainText('Toggle summary');
	await expect(page.locator('.tog-c > p').nth(1)).toHaveText('Toggle body');
	await expect(page.locator('.toc')).toContainText('Add headings to fill this');
	// an edit round-trips: tone + emoji stay after the next save and reload
	await clickWait(page, page.locator('.callout .cal-c p').first());
	await savedAfter(page, id, () => pickTone(page, 'Blue'));
	await page.getByRole('button', { name: 'Callout emoji' }).click();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await savedAfter(page, id, () => picker.getByRole('button', { name: '📄', exact: true }).click());
	await page.reload();
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'blue');
	await expect(page.getByRole('button', { name: 'Callout emoji' })).toHaveText('📄');
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.toc')).toBeVisible();
});

test('C15 a view-only shared page renders all three read-only; the toggle still expands, no picker or tone', async ({
	page,
	browser,
}) => {
	const id = await mkPage(page, `Shared blocks ${stamp()}`);
	const doc = {
		type: 'doc',
		content: [
			{ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [p('Shared note')] },
			{ type: 'toggle', attrs: { open: false }, content: [p('Shared summary'), p('Shared body')] },
			{ type: 'toc' },
		],
	};
	expect((await api(page, 'PATCH', `/api/pages/${id}`, { revision: 1, doc })).s).toBe(200);
	const owner = await partner(browser, page);
	try {
		expect(
			(await api(page, 'POST', `/api/shares/page/${id}`, { username: owner.username, permission: 'view' })).s,
		).toBe(200);
		await owner.p.goto(`/pages/${id}`);
		await expect(owner.p.locator('.pm .callout')).toHaveCount(1);
		await expect(owner.p.locator('.pm .tog')).toHaveCount(1);
		await expect(owner.p.locator('.pm .toc')).toHaveCount(1);
		// no emoji picker trigger, no tone control and no block handle on a view-only page
		await expect(owner.p.locator('.callout button')).toBeHidden();
		await expect(owner.p.locator('.gutter .bh')).toHaveCount(0);
		await expect(owner.p.getByRole('img', { name: 'Callout emoji' })).toHaveText('💡');
		// the toggle still expands, without writing the page
		const tog = owner.p.locator('.tog');
		await expect(tog).toHaveAttribute('data-open', 'false');
		await expect(tog.locator('.tog-c > p').nth(1)).toBeHidden();
		await tog.getByRole('button', { name: /^Expand / }).click();
		await expect(tog).toHaveAttribute('data-open', 'true');
		await expect(tog.locator('.tog-c > p').nth(1)).toBeVisible();
		await expect(tog.locator('.tog-c > p').nth(1)).toHaveText('Shared body');
		const read = (await api(owner.p, 'GET', `/api/pages/${id}`)).j as {
			page: { doc: { content: { attrs?: { open?: boolean } }[] } };
		};
		expect(read.page.doc.content[1]?.attrs?.open).toBe(false); // the viewer's expand never saved
	} finally {
		await owner.ctx.close();
	}
});
