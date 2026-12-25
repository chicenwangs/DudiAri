// QA Charter 4 desktop modal/menu accessibility checks:
// - IconPicker desktop popover closes on outside click and keeps Tab trapped inside
// - MonthCalendar & Week slotpop dialogs keep Tab trapped inside and close on Escape
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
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

test.beforeEach(async ({ page }) => {
	await signIn(page);
});

test('IconPicker desktop popover traps Tab and closes on outside click', async ({ page }) => {
	const created = await api(page, 'POST', '/api/pages', {
		parentId: null,
		title: `QA C4 desktop icon ${stamp()}`,
	});
	expect(created.s).toBe(201);
	const pageId = (created.j as { page: { id: string } }).page.id;
	try {
		await page.goto(`/pages/${pageId}`);
		await page.getByRole('button', { name: 'Add icon' }).click();
		const dlg = page.getByRole('dialog', { name: 'Icon' });
		await expect(dlg).toBeVisible();

		// Tab focuses Remove; another Tab stays trapped on Remove inside the dialog
		const remove = dlg.getByRole('button', { name: 'Remove' });
		await page.keyboard.press('Tab');
		await expect(remove).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(remove).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(remove).toBeFocused();

		// Outside click closes the popover
		await page.getByLabel('Page title').click();
		await expect(dlg).toBeHidden();
	} finally {
		await api(page, 'DELETE', `/api/pages/${pageId}`);
	}
});

test('Callout IconPicker toggles closed from trigger and closes on editor paragraph click', async ({
	page,
}) => {
	const created = await api(page, 'POST', '/api/pages', {
		parentId: null,
		title: `QA C4 callout icon ${stamp()}`,
	});
	expect(created.s).toBe(201);
	const pageId = (created.j as { page: { id: string } }).page.id;
	const doc = {
		type: 'doc',
		content: [
			{
				type: 'callout',
				attrs: { emoji: '💡', tone: 'yellow' },
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout body' }] }],
			},
			{ type: 'paragraph', content: [{ type: 'text', text: 'Other paragraph' }] },
		],
	};
	expect((await api(page, 'PATCH', `/api/pages/${pageId}`, { revision: 1, doc })).s).toBe(200);
	try {
		await page.goto(`/pages/${pageId}`);
		const emojiBtn = page.getByRole('button', { name: 'Callout emoji' });
		const dlg = page.getByRole('dialog', { name: 'Icon' });
		const title = page.getByLabel('Page title');

		// Open while focus is on Page title; clicking the trigger again toggles it closed
		await title.focus();
		await expect(title).toBeFocused();
		await emojiBtn.click();
		await expect(dlg).toBeVisible();
		await emojiBtn.click();
		await expect(dlg).toBeHidden();
		await expect(emojiBtn).toBeFocused();

		// Open while focus is inside the editor body; clicking another paragraph closes the picker
		const other = page.locator('.pm > p', { hasText: 'Other paragraph' });
		await other.click();
		await expect(page.locator('.pm')).toBeFocused();
		await emojiBtn.click();
		await expect(dlg).toBeVisible();
		await other.click();
		await expect(dlg).toBeHidden();
	} finally {
		await api(page, 'DELETE', `/api/pages/${pageId}`);
	}
});

test('MonthCalendar slotpop traps Tab, handles nested / menu Escape, and closes on Escape', async ({
	page,
}) => {
	await page.goto('/');
	const cellTop = page.locator('.fc-daygrid-day:not(.fc-day-other) .fc-daygrid-day-top').first();
	await cellTop.dblclick();
	const pop = page.getByRole('dialog', { name: 'New entry' });
	await expect(pop).toBeVisible();

	const cancel = pop.getByRole('button', { name: 'Cancel' });
	const both = pop.getByRole('button', { name: 'Both' });

	// Tab forward from last button wraps to first button inside dialog
	await both.focus();
	await page.keyboard.press('Tab');
	await expect(cancel).toBeFocused();
	// Shift+Tab from first button wraps to last button inside dialog
	await page.keyboard.press('Shift+Tab');
	await expect(both).toBeFocused();

	// Typing "/" opens option menu: first Escape hides only the menu, second Escape closes slotpop
	const input = pop.locator('input');
	await input.focus();
	await page.keyboard.type('/');
	await expect(page.getByRole('listbox')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('listbox')).toBeHidden();
	await expect(pop).toBeVisible();

	await page.keyboard.press('Escape');
	await expect(pop).toBeHidden();
});

test('Week slotpop traps Tab and closes on Escape', async ({ page }) => {
	await page.goto('/week');
	const col = (await page.locator('.fc-timegrid-col.fc-day-today').boundingBox())!;
	const rowA = (await page.locator('.fc-timegrid-slot-lane[data-time="08:00:00"]').boundingBox())!;
	const rowB = (await page.locator('.fc-timegrid-slot-lane[data-time="08:30:00"]').boundingBox())!;
	await page.mouse.move(col.x + col.width / 2, rowA.y + 3);
	await page.mouse.down();
	await page.mouse.move(col.x + col.width / 2, rowB.y + rowB.height - 3, { steps: 6 });
	await page.mouse.up();

	const pop = page.getByRole('dialog', { name: 'New entry' });
	await expect(pop).toBeVisible();

	const cancel = pop.getByRole('button', { name: 'Cancel' });
	const both = pop.getByRole('button', { name: 'Both' });

	await both.focus();
	await page.keyboard.press('Tab');
	await expect(cancel).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(both).toBeFocused();

	await page.keyboard.press('Escape');
	await expect(pop).toBeHidden();
});
