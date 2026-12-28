// 4.4 Settings › Features (desktop): defaults, Hide Pages confirmation, nav/search hiding, direct links, last-feature guard.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

test.describe.configure({ mode: 'serial' });
let page: Page;

async function api(method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([m, u, b]) => {
			const has = b !== undefined && b !== null;
			const r = await fetch(u as string, {
				method: m as string,
				headers: has ? { 'content-type': 'application/json' } : undefined,
				body: has ? JSON.stringify(b) : undefined,
			});
			return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, unknown> | null };
		},
		[method, path, body ?? null] as const,
	);
}

test.beforeAll(async ({ browser }) => {
	page = await (await browser.newContext()).newPage();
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
	await skip.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
});

test.afterAll(async () => {
	// restore clean default (all on except graph)
	await api('PATCH', '/api/me/prefs', {
		features: { calendar: true, notes: true, pages: true, graph: false },
	}).catch(() => {});
	await page.context().close();
});

const sw = (label: string) => page.getByRole('switch', { name: label });

test('new account starts with Graph OFF and Calendar, Notes, Pages ON', async () => {
	await page.goto('/settings/features');
	await expect(page.getByRole('heading', { name: 'Features' })).toBeVisible();
	await expect(
		page.getByText('Switching one off hides it. Nothing is deleted. Only changes your account.'),
	).toBeVisible();
	await expect(sw('Calendar and Today')).toHaveAttribute('aria-checked', 'true');
	await expect(sw('Notes')).toHaveAttribute('aria-checked', 'true');
	await expect(sw('Pages')).toHaveAttribute('aria-checked', 'true');
	await expect(sw('Graph')).toHaveAttribute('aria-checked', 'false');
	await expect(sw('Graph')).toBeEnabled();

	// no horizontal overflow
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > document.documentElement.clientWidth,
	);
	expect(overflow).toBe(false);
});

test('toggling Graph ON/OFF shows and hides Knowledge graph link and local graph menu item', async () => {
	const created = await api('POST', '/api/pages', { title: 'Features44 Graph Test' });
	expect(created.status).toBe(201);
	const id = (created.json?.page as { id: string }).id;

	// graph starts OFF -> absent from sidebar and page menu
	await page.goto(`/pages/${id}`);
	await expect(page.locator('nav.tree').getByRole('link', { name: /Knowledge graph/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await expect(page.getByRole('menuitem', { name: 'Show links around this page' })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// direct /pages/graph link still works and offers "Switch Graph on"
	await page.goto('/pages/graph');
	await expect(page.getByRole('heading', { name: 'Knowledge graph' })).toBeVisible();
	await page.getByRole('button', { name: 'Switch Graph on' }).click();
	await expect(page.getByRole('button', { name: 'Switch Graph on' })).toHaveCount(0);
	await expect(page.locator('nav.tree').getByRole('link', { name: /Knowledge graph/ })).toBeVisible();

	// local graph menu item appears when Graph is ON
	await page.goto(`/pages/${id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await expect(page.getByRole('menuitem', { name: 'Show links around this page' })).toBeVisible();
});

test('switching Pages OFF confirms with count, hides Pages & Graph from nav/search, and direct link recovers', async () => {
	await page.goto('/settings/features');
	await sw('Pages').click();

	const dlg = page.getByRole('alertdialog', { name: 'Hide Pages?' });
	await expect(dlg).toBeVisible();
	await expect(dlg).toContainText(/Your \d+ pages? stays? safe/);
	await expect(dlg).toContainText('Pages and Graph leave the menu, search and + Add');

	// Cancel leaves Pages ON
	await dlg.getByRole('button', { name: 'Cancel' }).click();
	await expect(dlg).toHaveCount(0);
	await expect(sw('Pages')).toHaveAttribute('aria-checked', 'true');

	// Confirm Hide Pages turns both Pages and Graph off
	await sw('Pages').click();
	await page
		.getByRole('alertdialog', { name: 'Hide Pages?' })
		.getByRole('button', { name: 'Hide Pages' })
		.click();
	await expect(sw('Pages')).toHaveAttribute('aria-checked', 'false');
	await expect(sw('Graph')).toHaveAttribute('aria-checked', 'false');
	await expect(sw('Graph')).toBeDisabled();

	// Header nav hides Pages
	const mainNav = page.getByRole('navigation', { name: 'Main' });
	await expect(mainNav.getByRole('link', { name: 'Pages' })).toHaveCount(0);

	// Search palette hides New page / Go to Pages / Knowledge graph
	await page.keyboard.press('Control+k');
	const cmdk = page.getByRole('dialog', { name: 'Search and go' });
	await expect(cmdk).toBeVisible();
	await expect(cmdk.getByRole('option', { name: /New page/ })).toHaveCount(0);
	await expect(cmdk.getByRole('option', { name: /Knowledge graph/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// Direct /pages link still loads safely and offers "Switch Pages on"
	await page.goto('/pages');
	await expect(page.getByRole('button', { name: 'Switch Pages on' })).toBeVisible();
	await expect(page.locator('nav.tree')).toContainText('Features44 Graph Test');
	await page.getByRole('button', { name: 'Switch Pages on' }).click();
	await expect(page.getByRole('button', { name: 'Switch Pages on' })).toHaveCount(0);
	await expect(mainNav.getByRole('link', { name: 'Pages' })).toBeVisible();
});

test('turning Calendar OFF hides desktop + Add and disables N shortcut', async () => {
	// restore Notes and Pages first so Calendar can be turned off
	await api('PATCH', '/api/me/prefs', {
		features: { calendar: true, notes: true, pages: true, graph: false },
	});
	await page.goto('/settings/features');
	await expect(page.locator('header button.opener')).toBeVisible();

	await sw('Calendar and Today').click();
	await expect(sw('Calendar and Today')).toHaveAttribute('aria-checked', 'false');
	await expect(page.locator('header button.opener')).toHaveCount(0);

	// pressing global N shortcut must not open Quick add
	await page.keyboard.press('n');
	await expect(page.getByRole('dialog', { name: 'Quick add' })).toHaveCount(0);

	// the app opens on the first part that is on; a link to a day still opens and offers the switch
	await page.goto('/');
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.getByRole('link', { name: 'DudiAri home' })).toHaveAttribute('href', '/notes');
	await page.goto('/?d=2031-01-05');
	await expect(page.getByRole('button', { name: 'Switch Calendar on' })).toBeVisible();
	await page.goto('/settings/features');

	// restore Calendar ON
	await sw('Calendar and Today').click();
	await expect(sw('Calendar and Today')).toHaveAttribute('aria-checked', 'true');
	await expect(page.locator('header button.opener')).toBeVisible();
});

test('last remaining primary feature switch is disabled with explanation', async () => {
	await page.goto('/settings/features');
	await sw('Notes').click();
	await expect(sw('Notes')).toHaveAttribute('aria-checked', 'false');
	await sw('Pages').click();
	await page
		.getByRole('alertdialog', { name: 'Hide Pages?' })
		.getByRole('button', { name: 'Hide Pages' })
		.click();
	await expect(sw('Pages')).toHaveAttribute('aria-checked', 'false');

	await expect(sw('Calendar and Today')).toHaveAttribute('aria-checked', 'true');
	await expect(sw('Calendar and Today')).toBeDisabled();
	await expect(
		page.getByText(/At least one of Calendar and Today, Notes, or Pages must stay on/i),
	).toBeVisible();
});
