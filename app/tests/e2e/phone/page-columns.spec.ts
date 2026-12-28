// 4.3 Page columns (max 3) on phone (< 700 px): stacked in reading order, no horizontal overflow,
// and phone Block ActionSheet supports Split / Move / Remove columns.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
});
test.afterAll(() => page.context().close());

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function mkPage(title: string, content: unknown[]) {
	const id = await page.evaluate(
		async ([t, c]) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ parentId: null, title: t }),
			});
			const { page: pg } = (await r.json()) as { page: { id: string } };
			await fetch(`/api/pages/${pg.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: 1, doc: { type: 'doc', content: c } }),
			});
			return pg.id;
		},
		[title, content] as const,
	);
	await page.goto(`/pages/${id}`);
	return id;
}

test('stacks 3 columns vertically on phone with zero horizontal overflow (including long word)', async () => {
	const longWord = 'supercalifragilisticexpialidocious'.repeat(4);
	await mkPage(`Phone cols ${stamp()}`, [
		{
			type: 'columns',
			content: [
				{ type: 'column', content: [p(`ColOne ${longWord}`)] },
				{ type: 'column', content: [p('ColTwo')] },
				{ type: 'column', content: [p('ColThree')] },
			],
		},
	]);

	await expect(page.locator('[data-columns] [data-column]')).toHaveCount(3);
	const metrics = await page.evaluate(() => {
		const cols = [...document.querySelectorAll('[data-columns] [data-column]')].map((el) => {
			const r = el.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
		});
		return {
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
			cols,
		};
	});

	// Zero horizontal overflow on phone
	expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
	// Stacked in reading order on < 700 px
	if (metrics.innerWidth < 700) {
		expect(metrics.cols[1]!.top).toBeGreaterThanOrEqual(metrics.cols[0]!.bottom - 1);
		expect(metrics.cols[2]!.top).toBeGreaterThanOrEqual(metrics.cols[1]!.bottom - 1);
	}
});

test('phone Block sheet splits a block into 2 columns and removes columns (stack)', async () => {
	await mkPage(`Phone sheet cols ${stamp()}`, [p('SplitMe')]);
	await page.getByLabel('Page content').getByText('SplitMe').click();
	await page.getByRole('button', { name: 'Block actions' }).click();
	await page.getByRole('button', { name: 'Split into 2 columns' }).click();
	await expect(page.locator('[data-columns] [data-column]')).toHaveCount(2);

	await page.locator('[data-columns] [data-column]').first().click();
	await page.getByRole('button', { name: 'Block actions' }).click();
	await page.getByRole('button', { name: 'Remove columns (stack)' }).click();
	await expect(page.locator('[data-columns]')).toHaveCount(0);
	await expect(page.locator('.pm')).toContainText('SplitMe');
});

test('phone: Backspace of an on-screen keyboard after columns keeps them', async () => {
	const cols = {
		type: 'columns',
		content: [
			{ type: 'column', content: [p('AAA')] },
			{ type: 'column', content: [p('BBB')] },
		],
	};
	const cdp = await page.context().newCDPSession(page);
	// Android keyboards name no key (229); the browser just deletes
	const softBackspace = async (command = 'deleteBackward') => {
		const key = { windowsVirtualKeyCode: 229, key: 'Unidentified' };
		await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, commands: [command] });
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
		await page.waitForTimeout(120);
	};
	await mkPage(`Phone soft key ${stamp()}`, [cols, p('after')]);
	const line = page.locator('.pm > p').first();
	await line.click();
	await page.keyboard.press('Home');
	for (let i = 0; i < 4; i++) await softBackspace();
	await expect(page.locator('.pm [data-column]')).toHaveText(['AAA', 'BBB']);
	await expect(line).toHaveText('after');
	// ordinary letters go, and so does a line that is empty
	await page.keyboard.press('End');
	const kept = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().includes('/api/pages/'),
	);
	await softBackspace();
	await expect(line).toHaveText('afte');
	await kept;

	await mkPage(`Phone soft key empty ${stamp()}`, [cols, { type: 'paragraph' }, p('last')]);
	await expect(page.locator('.pm > p')).toHaveCount(2);
	await page.locator('.pm > p').first().click();
	await softBackspace();
	await expect(page.locator('.pm > p')).toHaveText(['last']);
	await expect(page.locator('.pm [data-column]')).toHaveText(['AAA', 'BBB']);

	// inside the columns nothing moves over an edge either
	for (const [text, key, command] of [
		['AAA', 'Home', 'deleteBackward'],
		['BBB', 'Home', 'deleteBackward'],
		['AAA', 'End', 'deleteForward'],
		['BBB', 'End', 'deleteForward'],
	] as const) {
		await page.locator('[data-column] p', { hasText: text }).click();
		await page.keyboard.press(key);
		await softBackspace(command);
		await expect(page.locator('.pm [data-column]')).toHaveText(['AAA', 'BBB']);
	}
	await expect(page.locator('.pm > p')).toHaveText(['last']);
});

test('phone: Backspace at the start of the line after columns keeps them; the sheet says it acts on the columns', async () => {
	const id = await mkPage(`Phone keep cols ${stamp()}`, [
		{
			type: 'columns',
			content: [
				{ type: 'column', content: [p('AAA')] },
				{ type: 'column', content: [p('BBB')] },
			],
		},
		p('after'),
	]);
	await page.locator('.pm > p', { hasText: 'after' }).click();
	await page.keyboard.press('Home');
	for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
	const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(id));
	await page.keyboard.type('x');
	await saved;
	await page.reload();
	await expect(page.locator('.pm [data-column]')).toHaveText(['AAA', 'BBB']);
	await expect(page.locator('.pm > p').first()).toHaveText('xafter');

	await page.locator('[data-column]').first().click();
	await page.getByRole('button', { name: 'Block actions' }).click();
	await expect(page.getByRole('button', { name: 'Delete columns' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Duplicate columns' })).toBeVisible();
});
