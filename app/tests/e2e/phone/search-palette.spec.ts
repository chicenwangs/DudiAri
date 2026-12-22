// PR 896 (#736): phone command palette clears old results and shows an inline error + Retry when search fails.
import { expect, test, type Page } from '@playwright/test';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

test.describe.configure({ mode: 'serial' });

let page: Page;
let staleTitle: string;
let nextTitle: string;
let createdPages: string[] = [];

const dlg = () => page.getByRole('dialog', { name: 'Search and go' });
const open = async () => {
	await page
		.getByRole('banner')
		.getByRole('button', { name: /^Search/ })
		.click();
	await expect(dlg()).toBeVisible();
};

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	const suffix = `${info.project.name.replace(/\W/g, '')}${Date.now().toString(36)}`;
	staleTitle = `PhStale${suffix}`;
	nextTitle = `PhGiraffe${suffix}`;
	createdPages = await page.evaluate(
		async ({ staleTitle, nextTitle }) => {
			const post = (u: string, b: unknown) =>
				fetch(u, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(b),
				}).then((r) => r.json());
			const a = await post('/api/pages', { parentId: null, title: staleTitle });
			const b = await post('/api/pages', { parentId: null, title: nextTitle });
			return [a.page?.id, b.page?.id].filter(Boolean) as string[];
		},
		{ staleTitle, nextTitle },
	);
	await page.goto('/today');
});

test.afterAll(async () => {
	await page
		.context()
		.unrouteAll()
		.catch(() => {});
	await page
		.evaluate(async (ids) => {
			for (const id of ids) await fetch(`/api/pages/${id}`, { method: 'DELETE' }).catch(() => {});
		}, createdPages)
		.catch(() => {});
	await page.context().close();
});

test('#736: failed search clears previous results, shows inline error + 48 dp Retry, and recovers', async () => {
	await open();
	const input = dlg().getByRole('combobox', { name: 'Search' });

	await input.fill(staleTitle);
	await expect(dlg().getByRole('option').filter({ hasText: staleTitle })).toHaveCount(1);

	let fail = true;
	await page.context().route('**/api/search**', (route) => (fail ? route.abort('failed') : route.continue()));

	await input.fill(nextTitle);
	await expect(dlg().getByRole('alert')).toBeVisible();
	await expect(dlg().getByRole('option')).toHaveCount(0);
	await expect(dlg().getByText(staleTitle)).toHaveCount(0);
	const retry = dlg().getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	await noDesktopHints(page);
	await expectTargets48(page);

	fail = false;
	await retry.click();
	await expect(dlg().getByRole('alert')).toHaveCount(0);
	await expect(dlg().getByRole('option').filter({ hasText: nextTitle })).toHaveCount(1);
});
