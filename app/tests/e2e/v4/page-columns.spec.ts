// 4.3 Page columns (max 3) on desktop: /columns slash insert (top-level only), block menu Columns ›
// (split 2/3, move left/right, remove/stack), Alt+Shift+ArrowLeft/ArrowRight, persistence, and export toast.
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
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function mkPage(page: Page, title: string, content?: unknown[]) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	if (content) {
		const pr = await api(page, 'PATCH', `/api/pages/${id}`, {
			revision: 1,
			doc: { type: 'doc', content },
		});
		expect(pr.s).toBe(200);
	}
	return id;
}

async function savedAfter(page: Page, id: string, act: () => Promise<unknown>) {
	const req = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/pages/${id}`));
	await act();
	await req;
	await expect(page.locator('.pagev .state')).toContainText('Saved');
}

async function openBlockMenu(page: Page, index: number) {
	const handle = page.locator(`.bh[data-i="${index}"]`);
	await page.locator('.pm > *').nth(index).hover();
	await expect(handle).toBeVisible();
	await handle.click();
	await expect(page.getByRole('menu', { name: 'Block actions' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('/columns inserts 2 side-by-side columns at top level and persists across reload', async ({ page }) => {
	const id = await mkPage(page, `Columns slash ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await savedAfter(page, id, async () => {
		await page.locator('.pm').click();
		await page.keyboard.type('/columns');
		const list = page.getByRole('listbox', { name: 'Insert block' });
		await expect(list).toBeVisible();
		await expect(list.getByRole('option', { name: /^Columns/ })).toBeVisible();
		await page.keyboard.press('Enter');
		await expect(page.locator('[data-columns] [data-column]')).toHaveCount(2);
		await page.keyboard.type('Left text');
	});

	// Side-by-side equal widths on desktop
	const boxes = await page.locator('[data-columns] [data-column]').evaluateAll((els) =>
		els.map((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.x, y: r.y, w: r.width };
		}),
	);
	expect(boxes).toHaveLength(2);
	expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(4);
	expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.w - 2);
	expect(Math.abs(boxes[0]!.w - boxes[1]!.w)).toBeLessThan(4);

	// Reload keeps content
	await page.reload();
	await expect(page.locator('[data-columns] [data-column]')).toHaveCount(2);
	await expect(page.locator('[data-columns] [data-column]').first()).toContainText('Left text');

	// /col inside a column is NOT offered
	await page.locator('[data-columns] [data-column]').first().click();
	await page.keyboard.type(' /col');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	await expect(page.getByRole('option', { name: /^Columns/ })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

test('/col inside a toggle is NOT offered', async ({ page }) => {
	const id = await mkPage(page, `Columns toggle ${stamp()}`, [
		{ type: 'toggle', attrs: { open: true }, content: [p('Details'), p('Inside toggle')] },
	]);
	await page.goto(`/pages/${id}`);
	await page.locator('.tog').getByText('Inside toggle').click();
	await page.keyboard.type(' /col');
	await expect(page.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
	await expect(page.getByRole('option', { name: /^Columns/ })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

test('Block menu Columns › splits into 2/3, moves left/right, and removes (stacks); Alt+Shift+←/→ works', async ({
	page,
}) => {
	const id = await mkPage(page, `Columns ops ${stamp()}`, [p('Alpha'), p('Beta')]);
	await page.goto(`/pages/${id}`);

	// Split first paragraph into 2 columns
	await savedAfter(page, id, async () => {
		await openBlockMenu(page, 0);
		await page.getByRole('menuitem', { name: /Columns/ }).click();
		await page.getByRole('menuitem', { name: 'Split into 2 columns' }).click();
		await expect(page.locator('[data-columns] [data-column]')).toHaveCount(2);
	});
	await expect(page.locator('[data-columns] [data-column]').nth(0)).toContainText('Alpha');

	// Expand to 3 columns via block menu
	await savedAfter(page, id, async () => {
		await openBlockMenu(page, 0);
		await page.getByRole('menuitem', { name: /Columns/ }).click();
		await page.getByRole('menuitem', { name: 'Split into 3 columns' }).click();
		await expect(page.locator('[data-columns] [data-column]')).toHaveCount(3);
	});

	// Alt+Shift+ArrowRight moves Alpha col 0 -> col 1 -> col 2; extra press at edge is safe no-op
	await page.locator('[data-columns] [data-column]').nth(0).getByText('Alpha').click();
	await savedAfter(page, id, async () => {
		await page.keyboard.press('Alt+Shift+ArrowRight');
	});
	await expect(page.locator('[data-columns] [data-column]').nth(1)).toContainText('Alpha');

	await savedAfter(page, id, async () => {
		await page.keyboard.press('Alt+Shift+ArrowRight');
	});
	await expect(page.locator('[data-columns] [data-column]').nth(2)).toContainText('Alpha');

	// Boundary press does not crash
	await page.keyboard.press('Alt+Shift+ArrowRight');
	await expect(page.locator('[data-columns] [data-column]').nth(2)).toContainText('Alpha');

	// Alt+Shift+ArrowLeft moves back to col 1
	await savedAfter(page, id, async () => {
		await page.keyboard.press('Alt+Shift+ArrowLeft');
	});
	await expect(page.locator('[data-columns] [data-column]').nth(1)).toContainText('Alpha');

	// Move left via block menu (col 1 -> col 0)
	await savedAfter(page, id, async () => {
		await openBlockMenu(page, 0);
		await page.getByRole('menuitem', { name: /Columns/ }).click();
		await page.getByRole('menuitem', { name: 'Move to column on the left' }).click();
	});
	await expect(page.locator('[data-columns] [data-column]').nth(0)).toContainText('Alpha');

	// Put text in col 2 and col 3, then Remove columns (stack)
	await page.locator('[data-columns] [data-column]').nth(1).click();
	await page.keyboard.type('Middle');
	await savedAfter(page, id, async () => {
		await page.locator('[data-columns] [data-column]').nth(2).click();
		await page.keyboard.type('Right');
	});

	await savedAfter(page, id, async () => {
		await openBlockMenu(page, 0);
		await page.getByRole('menuitem', { name: /Columns/ }).click();
		await page.getByRole('menuitem', { name: 'Remove columns (stack)' }).click();
		await expect(page.locator('[data-columns]')).toHaveCount(0);
	});
	const text = await page.locator('.pm').innerText();
	expect(text.indexOf('Alpha')).toBeLessThan(text.indexOf('Middle'));
	expect(text.indexOf('Middle')).toBeLessThan(text.indexOf('Right'));
	expect(text.indexOf('Right')).toBeLessThan(text.indexOf('Beta'));
});

test('Markdown export returns reading order and desktop toast mentions columns', async ({ page }) => {
	const id = await mkPage(page, `Columns export ${stamp()}`, [
		{
			type: 'columns',
			content: [
				{ type: 'column', content: [p('FirstColItem')] },
				{ type: 'column', content: [p('SecondColItem')] },
				{ type: 'column', content: [p('ThirdColItem')] },
			],
		},
	]);
	await page.goto(`/pages/${id}`);

	const exp = await page.evaluate(async (pid) => {
		const r = await fetch(`/api/pages/${pid}/export`);
		return { status: r.status, cols: r.headers.get('x-export-columns'), body: await r.text() };
	}, id);
	expect(exp.status).toBe(200);
	expect(exp.cols).toBe('1');
	expect(exp.body.indexOf('FirstColItem')).toBeLessThan(exp.body.indexOf('SecondColItem'));
	expect(exp.body.indexOf('SecondColItem')).toBeLessThan(exp.body.indexOf('ThirdColItem'));

	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: 'Export Markdown' }).click();
	await expect(page.locator('.toast')).toContainText(/reading order/i);
});

test('the PDF view keeps columns side by side', async ({ page }) => {
	const col = (text: string) => ({ type: 'column', content: [p(text)] });
	const id = await mkPage(page, `Pdf cols ${stamp()}`, [
		{ type: 'columns', content: [col('Left text'), col('Right text')] },
	]);
	await page.goto(`/pages/${id}/print`);
	const left = await page.getByText('Left text').boundingBox();
	const right = await page.getByText('Right text').boundingBox();
	expect(right?.y).toBe(left?.y);
	expect(right?.x ?? 0).toBeGreaterThan((left?.x ?? 0) + 50);
});

const cols = {
	type: 'columns',
	content: [
		{ type: 'column', content: [p('AAA'), p('A2')] },
		{ type: 'column', content: [p('BBB')] },
	],
};
async function storedText(page: Page, id: string) {
	const r = await api(page, 'GET', `/api/pages/${id}`);
	const out: string[] = [];
	const walk = (n: { text?: string; content?: unknown[] }) => {
		if (n.text) out.push(n.text);
		for (const c of n.content ?? []) walk(c as typeof n);
	};
	walk((r.j as { page: { doc: object } }).page.doc);
	return out.join('|');
}

for (const [key, line, edge] of [
	['Delete', 'before', 'End'],
	['Backspace', 'after', 'Home'],
] as const)
	test(`${key} pressed again and again next to columns never removes them`, async ({ page }) => {
		const id = await mkPage(page, `Columns ${key} ${stamp()}`, [p('before'), cols, p('after')]);
		await page.goto(`/pages/${id}`);
		await page.locator('.pm > p', { hasText: line }).click();
		await page.keyboard.press(edge);
		await page.waitForTimeout(100); // the editor hears of the new caret a moment after the key
		for (let i = 0; i < 4; i++) await page.keyboard.press(key);
		await savedAfter(page, id, () => page.keyboard.type('x'));
		expect(await storedText(page, id)).toBe(
			key === 'Delete' ? 'beforex|AAA|A2|BBB|after' : 'before|AAA|A2|BBB|xafter',
		);
	});

test('after Alt+Up on columns, typing goes into them and does not replace them', async ({ page }) => {
	const id = await mkPage(page, `Columns move ${stamp()}`, [p('before'), cols, p('after')]);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm [data-column] p', { hasText: 'BBB' }).click();
	await page.waitForTimeout(100); // the editor hears of the new caret a moment after the click
	await page.keyboard.press('Alt+ArrowUp');
	await expect(page.locator('.pm > *').first()).toHaveClass(/cols/);
	await savedAfter(page, id, () => page.keyboard.type('x'));
	expect(await storedText(page, id)).toBe('xAAA|A2|BBB|before|after');
});

test('Undo of a page made from a link, after leaving a page with columns, takes the link out', async ({
	page,
}) => {
	const id = await mkPage(page, `Columns link ${stamp()}`, [cols, p('see ')]);
	const other = await mkPage(page, `Columns other ${stamp()}`);
	await page.goto(`/pages/${other}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm > p', { hasText: 'see' }).click();
	await page.keyboard.press('End');
	const name = `zzchild${stamp()}`;
	await page.keyboard.type(`[[${name}`);
	await page.getByRole('option', { name: /Create/ }).click();
	await expect(page.locator('.pm [data-page-link], .pm a.plink')).toHaveCount(1);
	await expect(page.locator('.pagev .state')).toContainText('Saved');
	await page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
	}, `/pages/${other}`);
	await expect(page).toHaveURL(new RegExp(other));
	await page.getByRole('button', { name: 'Undo' }).last().click();
	await expect
		.poll(async () => JSON.stringify((await api(page, 'GET', `/api/pages/${id}`)).j).includes('pageLink'))
		.toBe(false);
	expect(await storedText(page, id)).toContain('AAA|A2|BBB');
});

test('#537: short words find their block in the / menu', async ({ page }) => {
	const id = await mkPage(page, `Slash words ${stamp()}`);
	await page.goto(`/pages/${id}`);
	await page.locator('.pm').click();
	const first = page.locator('[data-slash] [role="option"]').first();
	for (const [word, title] of [
		['/todo', 'To-do list'],
		['/h1', 'Heading 1'],
		['/img', 'Image'],
	] as const) {
		await page.keyboard.type(word);
		await expect(first).toContainText(title);
		for (let i = 0; i < word.length; i++) await page.keyboard.press('Backspace');
	}
});
