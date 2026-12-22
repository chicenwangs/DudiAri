// Card 18 (D-V4-24, DESIGN §2.3, §0 lines 11 + 15) on phone: the callout emoji, the tone row and every
// TOC row are 48 dp, the picker and action sheets are the shared BottomSheet (Back closes them first),
// and a page holding all three has no desktop hint and no small target.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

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
const heading = (level: number, text: string) => ({
	type: 'heading',
	attrs: { level },
	content: [{ type: 'text', text }],
});
/** a page with a callout, a closed toggle and a TOC over three headings, built through the API */
async function mkPage(title: string, withDoc = true) {
	const id = await page.evaluate(
		async ([t, doc]) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ parentId: null, title: t }),
			});
			const { page: pg } = (await r.json()) as { page: { id: string } };
			if (doc)
				await fetch(`/api/pages/${pg.id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ revision: 1, doc }),
				});
			return pg.id;
		},
		[
			title,
			withDoc
				? {
						type: 'doc',
						content: [
							{ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [p('Callout text')] },
							{ type: 'toggle', attrs: { open: false }, content: [p('Toggle summary'), p('Toggle body')] },
							heading(1, 'Alpha'),
							heading(2, 'Beta'),
							heading(3, 'Gamma'),
							{ type: 'toc' },
						],
					}
				: null,
		] as const,
	);
	await page.goto(`/pages/${id}`);
	return id;
}
const inEditor = async () => {
	await page.getByLabel('Page content').click();
	await expect(page.getByRole('toolbar', { name: 'Formatting and block tools' })).toBeVisible();
};
const tools = () => page.getByRole('toolbar', { name: 'Formatting and block tools' });
const size = async (l: Locator) => {
	const b = (await l.boundingBox())!;
	return [Math.round(b.width), Math.round(b.height)];
};

test('C1 C5 C13 a page with all three: the chevron, emoji and every TOC row are 48 dp, targets 48, no hints', async () => {
	await mkPage(`Phone blocks ${stamp()}`);
	await expect(page.locator('.callout')).toBeVisible();
	await expect(page.locator('.tog')).toBeVisible();
	await expect(page.locator('.toc')).toBeVisible();
	const emoji = page.locator('.callout button.cal-emoji');
	await expect(emoji).toHaveText('💡');
	const chev = page.getByRole('button', { name: /^(Expand|Collapse) Toggle summary/ });
	expect(await size(emoji)).toEqual([48, 48]);
	expect(await size(chev)).toEqual([48, 48]);
	const rows = page.locator('.toc-row');
	await expect(rows).toHaveCount(3);
	for (const row of await rows.all()) {
		const b = (await row.boundingBox())!;
		expect(Math.round(b.height)).toBeGreaterThanOrEqual(48);
	}
	// the toggle still expands on a tap
	await chev.click();
	await expect(page.locator('.tog')).toHaveAttribute('data-open', 'true');
	await expect(page.locator('.tog-c > p').nth(1)).toHaveText('Toggle body');
	await expectTargets48(page);
	await noDesktopHints(page);
});

test('C3 C4 C13 the emoji opens the shared picker sheet; Back closes it before the page; Colour lives in the Block sheet', async () => {
	await mkPage(`Phone sheets ${stamp()}`);
	const emoji = page.locator('.callout button.cal-emoji');
	await emoji.click();
	const picker = page.getByRole('dialog', { name: 'Icon' });
	await expect(picker).toBeVisible();
	const geo = await picker.evaluate((n) => {
		const grid = n.querySelector('.grid')!;
		const cells = [...n.querySelectorAll<HTMLElement>('.cell')];
		const first = cells[0]!.getBoundingClientRect();
		return {
			n: cells.length,
			cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
			w: Math.round(first.width),
			h: Math.round(first.height),
		};
	});
	expect(geo).toEqual({ n: 40, cols: 6, w: 48, h: 48 });
	await expectTargets48(page);
	await noDesktopHints(page);
	// Back closes the sheet, not the page
	const url = page.url();
	await page.goBack();
	await expect(picker).toBeHidden();
	expect(page.url()).toBe(url);
	// pick an emoji from the sheet
	await emoji.click();
	await picker.getByRole('button', { name: '📄', exact: true }).click();
	await expect(emoji).toHaveText('📄');
	// the callout's Colour row is in the Block sheet; picking a tone opens the Colour sheet
	await inEditor();
	const text = page.locator('.callout .cal-c p').first();
	await text.click();
	await tools().getByRole('button', { name: 'Block actions' }).click();
	const block = page.getByRole('dialog', { name: 'Actions for Block' });
	await expect(block).toBeVisible();
	await expect(block.getByRole('button', { name: 'Colour' })).toBeVisible();
	await block.getByRole('button', { name: 'Colour' }).click();
	const colour = page.getByRole('dialog', { name: 'Actions for Colour' });
	await expect(colour).toBeVisible();
	for (const name of ['Grey', 'Blue', 'Yellow', 'Red']) {
		await expect(colour.getByRole('button', { name })).toBeVisible();
	}
	// Back closes this sheet too, before the page
	const url2 = page.url();
	await page.goBack();
	await expect(colour).toBeHidden();
	expect(page.url()).toBe(url2);
	// pick Blue
	await text.click();
	await tools().getByRole('button', { name: 'Block actions' }).click();
	await block.getByRole('button', { name: 'Colour' }).click();
	await colour.getByRole('button', { name: 'Blue' }).click();
	await expect(page.locator('.callout')).toHaveAttribute('data-tone', 'blue');
	await expect(page.locator('.pagev .state')).toContainText('Saved');
});

test('C9 C13 the phone "/" menu rows are 48 dp and the new entries insert on a tap', async () => {
	await mkPage(`Phone slash ${stamp()}`, false);
	await inEditor();
	await page.keyboard.type('/');
	const menu = page.getByRole('listbox', { name: 'Insert block' });
	await expect(menu).toBeVisible();
	await expect(menu).toContainText('Callout');
	await expect(menu).toContainText('Highlight a note');
	await expectTargets48(page);
	await noDesktopHints(page);
	await page.keyboard.type('callout');
	await page.getByRole('option').first().click();
	await expect(page.locator('.callout')).toHaveCount(1);
	// "/toc" finds "Table of contents" (the entry title does not contain "toc")
	await mkPage(`Phone slash toc ${stamp()}`, false);
	await inEditor();
	await page.keyboard.type('/toc');
	await expect(menu).toContainText('Table of contents');
	await page.keyboard.press('Enter');
	await expect(page.locator('.toc')).toBeVisible();
	await expect(page.locator('.toc')).toContainText('Add headings to fill this');
});
