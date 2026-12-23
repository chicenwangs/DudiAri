// Notes on blocks on the phone's Today (docs/v4.2/ITEM-SHEET.md step 4).
/* eslint-disable @typescript-eslint/no-explicit-any -- test answers are read loosely */
import { expect, test, type Page } from '@playwright/test';
import { api as call, stamp } from '../hardening-3-setup';
import { expectTargets48, noDesktopHints, signIn } from './helpers';

const api = <T = any>(p: Page, m: string, url: string, body?: unknown) =>
	call<T>(p, m, url, body).then((r) => {
		expect(r.status, `${m} ${url}: ${r.text}`).toBeLessThan(300);
		return r.json;
	});
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const z = (t: string) => new Date(`${today()}T${t}:00+08:00`).toISOString().replace('.000', '');

test('Today rows: short = one line, longer = whole lines; the chip is 48 dp and opens the page', async ({
	page,
}) => {
	await signIn(page);
	const s = stamp();
	const pg = (await api(page, 'POST', '/api/pages', { title: `Plan ${s}`, parentId: null })).page
		.id as string;
	const made: string[] = [];
	const plan = async (title: string, from: string, to: string, more: Record<string, unknown>) => {
		const id = (await api(page, 'POST', '/api/items', { title, ...more })).item.id as string;
		await api(page, 'POST', '/api/blocks', { itemId: id, startAt: z(from), endAt: z(to) });
		made.push(id);
	};
	await plan(`Quick ${s}`, '07:30', '08:00', { notes: '- lemon garlic\n- zest first', pageId: pg });
	await plan(`Deep ${s}`, '10:00', '15:00', { notes: '- **one**\n- [ ] two\n<img src=x>three', pageId: pg });
	await page.goto('/today');
	const row = (name: string) => page.locator('.ent').filter({ hasText: name });
	await expect(row(`Quick ${s}`)).toContainText(`Quick ${s} · • lemon garlic`);
	await expect(row(`Quick ${s}`)).not.toContainText('zest');
	const notes = row(`Deep ${s}`).locator('.bn');
	await expect(notes).toContainText('• one');
	await expect(notes).toContainText('☐ two');
	await expect(page.locator('.ent img, .ent .bn b')).toHaveCount(0);
	const rows = await notes.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)); // prettier-ignore
	expect(Math.abs(rows - Math.round(rows))).toBeLessThan(0.1);
	for (const name of [`Quick ${s}`, `Deep ${s}`]) {
		const box = (await row(name)
			.getByRole('link', { name: `Open page Plan ${s}` })
			.boundingBox())!;
		expect(box.width).toBeGreaterThanOrEqual(47.5);
		expect(box.height).toBeGreaterThanOrEqual(47.5);
	}
	await expect(row(`Deep ${s}`).locator('.pagechip')).toContainText(`Plan ${s}`);
	await expectTargets48(page);
	await noDesktopHints(page);
	const dir = process.env.SHOTS ?? 'test-results/notes';
	await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
	await page.screenshot({ path: `${dir}/today-${test.info().project.name}-light.png`, fullPage: true });
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
	await page.screenshot({ path: `${dir}/today-${test.info().project.name}-dark.png`, fullPage: true });
	// a tick keeps the notes
	await row(`Deep ${s}`).locator('button.sq').tap();
	await expect(row(`Deep ${s}`).locator('button.sq')).toHaveAttribute('aria-label', /In progress/);
	await expect(notes).toContainText('• one');
	await page.waitForTimeout(800); // a tap straight after the tick's own is swallowed by the emulated screen
	// the title and its lines open the item, the chip opens the page
	await page.getByRole('button', { name: new RegExp(`^Deep ${s}`) }).tap();
	await expect(page.getByRole('dialog', { name: 'Item' })).toBeVisible();
	await page.goBack();
	await row(`Deep ${s}`)
		.getByRole('link', { name: `Open page Plan ${s}` })
		.tap();
	await expect(page).toHaveURL(new RegExp(`/pages/${pg}$`));
	for (const id of made) await api(page, 'DELETE', `/api/items/${id}`);
	await api(page, 'DELETE', `/api/pages/${pg}`);
});
