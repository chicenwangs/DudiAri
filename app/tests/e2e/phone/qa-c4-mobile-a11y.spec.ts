// QA Charter 4 mobile & accessibility checks:
// - /settings/types reorder buttons visible at >=48x48 and persisting across reload on 390px, 320px, and landscape
// - ItemNotes Edit button visible (opacity: 1) and >=48x48 on touch screens
// - IconPicker phone grid inside BottomSheet has zero horizontal overflow at 320px (with safe-area padding)
// - BottomSheet backdrop hit target carries role="presentation"
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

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

test('settings/types reorder buttons are visible >=48px, persist, and do not overflow at 390px, 320px, and landscape', async ({
	browser,
}) => {
	const sizes = [
		{ width: 390, height: 844 },
		{ width: 320, height: 568 },
		{ width: 844, height: 390 },
	];
	const ctx = await browser.newContext({
		viewport: sizes[0],
		isMobile: true,
		hasTouch: true,
	});
	const page = await ctx.newPage();
	try {
		await signIn(page);
		await page.goto('/settings/types');
		await expect(page.getByRole('heading', { name: 'Item types' })).toBeVisible();

		const initialRes = await api(page, 'GET', '/api/item-types');
		expect(initialRes.s).toBe(200);
		const initialTypes = (initialRes.j as { types: { id: string; name: string }[] }).types;
		expect(initialTypes.length).toBeGreaterThanOrEqual(2);
		const originalIds = initialTypes.map((t) => t.id);

		try {
			for (const vp of sizes) {
				await page.setViewportSize(vp);
				// ensure layout settled
				await page.waitForTimeout(100);
				const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
				expect(overflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBe(false);

				const firstName = initialTypes[0]!.name;
				const secondName = initialTypes[1]!.name;
				const upBtn = page.getByRole('button', { name: `Move ${secondName} up` });
				const downBtn = page.getByRole('button', { name: `Move ${firstName} down` });
				await expect(upBtn).toBeVisible();
				await expect(downBtn).toBeVisible();

				for (const btn of [upBtn, downBtn]) {
					const box = (await btn.boundingBox())!;
					expect(box.width, `${vp.width}x${vp.height} width`).toBeGreaterThanOrEqual(48);
					expect(box.height, `${vp.width}x${vp.height} height`).toBeGreaterThanOrEqual(48);
				}
			}

			// Reorder on 320px phone and verify persistence across reload
			await page.setViewportSize({ width: 320, height: 568 });
			const secondName = initialTypes[1]!.name;
			const reqDone = page.waitForResponse(
				(r) => r.request().method() === 'POST' && r.url().includes('/api/item-types/reorder'),
			);
			await page.getByRole('button', { name: `Move ${secondName} up` }).click();
			expect((await reqDone).status()).toBe(200);

			await page.reload();
			await expect(page.getByRole('heading', { name: 'Item types' })).toBeVisible();
			const afterRes = await api(page, 'GET', '/api/item-types');
			const afterIds = (afterRes.j as { types: { id: string }[] }).types.map((t) => t.id);
			expect(afterIds[0]).toBe(originalIds[1]);
			expect(afterIds[1]).toBe(originalIds[0]);
		} finally {
			await api(page, 'POST', '/api/item-types/reorder', { ids: originalIds });
		}
	} finally {
		await ctx.close();
	}
});

test('ItemNotes Edit button is visible (opacity 1) and >=48x48 on phone', async ({ browser }) => {
	const ctx = await browser.newContext({
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
	});
	const page = await ctx.newPage();
	let itemId: string | null = null;
	try {
		await signIn(page);
		const created = await api(page, 'POST', '/api/items', {
			title: `QA C4 notes ${stamp()}`,
			notes: 'Some **markdown** notes to verify touch Edit button.',
		});
		expect(created.s).toBe(201);
		itemId = (created.j as { item: { id: string } }).item.id;

		await page.goto(`/item/${itemId}`);
		const editBtn = page.locator('[data-part="notes"] .editbtn');
		await expect(editBtn).toBeVisible();
		const style = await editBtn.evaluate((el) => {
			const cs = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			return { opacity: cs.opacity, w: r.width, h: r.height };
		});
		expect(style.opacity).toBe('1');
		expect(style.w).toBeGreaterThanOrEqual(48);
		expect(style.h).toBeGreaterThanOrEqual(48);
	} finally {
		if (itemId) await api(page, 'DELETE', `/api/items/${itemId}`);
		await ctx.close();
	}
});

test('IconPicker inside BottomSheet has no horizontal overflow at 320px and backdrop has role="presentation"', async ({
	browser,
}) => {
	const ctx = await browser.newContext({
		viewport: { width: 320, height: 568 },
		isMobile: true,
		hasTouch: true,
	});
	const page = await ctx.newPage();
	let pageId: string | null = null;
	try {
		await signIn(page);
		const created = await api(page, 'POST', '/api/pages', {
			parentId: null,
			title: `QA C4 icon ${stamp()}`,
		});
		expect(created.s).toBe(201);
		pageId = (created.j as { page: { id: string } }).page.id;

		await page.goto(`/pages/${pageId}`);
		await page.locator('.pagev .bar').getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: 'Add icon' }).click();
		const dlg = page.getByRole('dialog', { name: 'Icon' });
		await expect(dlg).toBeVisible();

		// BottomSheet backdrop hit target must carry role="presentation"
		await expect(page.locator('.scrim .hit')).toHaveAttribute('role', 'presentation');

		const checkOverflow = async () =>
			page.evaluate(() => {
				const grid = document.querySelector('.grid') as HTMLElement | null;
				return {
					doc: document.documentElement.scrollWidth > window.innerWidth,
					grid: grid ? grid.scrollWidth > grid.clientWidth + 1 : true,
				};
			});
		expect(await checkOverflow()).toEqual({ doc: false, grid: false });

		// Simulate safe-area side insets (e.g. 16px left + 16px right)
		await dlg.evaluate((el) => {
			(el as HTMLElement).style.paddingLeft = '32px';
			(el as HTMLElement).style.paddingRight = '32px';
		});
		expect(await checkOverflow()).toEqual({ doc: false, grid: false });
	} finally {
		if (pageId) await api(page, 'DELETE', `/api/pages/${pageId}`);
		await ctx.close();
	}
});
