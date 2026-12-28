// PR #898 (milestone 4.4): #792 calendar re-redeem visible + phone #552/#558 polish (failing-first).
import { expect, test, type Browser, type Page } from '@playwright/test';
import { setHints, signIn } from './helpers';

const day = () => {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const addDay = (iso: string, n: number) => {
	const d = new Date(`${iso}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
};

async function signupPartner(browser: Browser, owner: Page, username: string, name: string) {
	await owner.goto('/settings/users');
	let code = '';
	if (
		await owner
			.getByRole('button', { name: 'Make invite code' })
			.isVisible()
			.catch(() => false)
	) {
		await owner.getByRole('button', { name: 'Make invite code' }).click();
		await expect(owner.locator('.code code')).toBeVisible();
		code = (await owner.locator('.code code').textContent())?.trim() ?? '';
	}
	const ctx = await browser.newContext({ baseURL: new URL(owner.url()).origin });
	const p = await ctx.newPage();
	await p.goto('/signup');
	if (code) await p.fill('#code', code);
	await p.fill('#nu', username);
	await p.fill('#dn', name);
	await p.fill('#np', 'partner pass phrase 792');
	await p.fill('#cp', 'partner pass phrase 792');
	await p.getByRole('button', { name: 'Create account' }).click();
	await expect(p).not.toHaveURL(/\/signup/);
	await p.evaluate(async () => {
		await fetch('/api/me/prefs', {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ tourState: 'done' }),
		});
	});
	return { ctx, p };
}

test('#792 re-redeeming a fresh calendar share code after Hide + Leave shows the calendar as Shown', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const partnerUser = `p792${Date.now().toString(36).slice(-5)}`;
	const { ctx, p: partner } = await signupPartner(browser, page, partnerUser, 'Partner 792');

	try {
		const today = day();
		const tomorrow = addDay(today, 1);

		// Partner creates an item today and two share codes
		const made = await partner.evaluate(async (d) => {
			const r = await fetch('/api/items', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'P792 Shared Exam', type: 'Exam', date: d, time: '12:00' }),
			});
			return r.status;
		}, today);
		expect(made).toBe(201);

		const makeCode = async () => {
			await partner.goto('/settings/sharing');
			const examBox = partner.locator('input[name="types"][value="Exam"]');
			if ((await examBox.count()) && !(await examBox.isChecked())) await examBox.check();
			await partner.getByRole('button', { name: 'Make a code' }).click();
			const code = (await partner.locator('.code code').textContent())?.trim() ?? '';
			expect(code).toMatch(/^LT-/);
			return code;
		};
		const code1 = await makeCode();
		const code2 = await makeCode();

		// Owner redeems code1 -> Shown
		await page.goto('/settings/sharing');
		await page.locator('form.redeem input[name=code]').fill(code1);
		await page.locator('form.redeem button[type=submit]').click();
		const row = page.locator('.person').filter({ hasText: 'Partner 792' });
		await expect(row).toBeVisible();
		await expect(row.locator('button[aria-pressed]')).toHaveText('Shown');

		// Owner hides it -> Hidden (0 partner rows)
		await row.locator('button[aria-pressed]').click();
		await expect(row.locator('button[aria-pressed]')).toHaveText('Hidden');
		await expect(row.locator('button[aria-pressed]')).toHaveAttribute('aria-pressed', 'false');

		// Owner leaves
		await row.getByRole('button', { name: 'Leave' }).click();
		await expect(row).toHaveCount(0);

		// Owner redeems fresh code2 -> MUST be Shown AND calendar API must return partner item
		await page.locator('form.redeem input[name=code]').fill(code2);
		await page.locator('form.redeem button[type=submit]').click();
		await expect(page.locator('.ok-note')).toContainText(
			"You can now see Partner 792's calendar on Home and Week.",
		);
		await expect(row).toBeVisible();
		await expect(row.locator('button[aria-pressed]')).toHaveText('Shown');
		await expect(row.locator('button[aria-pressed]')).toHaveAttribute('aria-pressed', 'true');

		const partnerItems = await page.evaluate(
			async ([from, to]) => {
				const r = await fetch(`/api/calendar?from=${from}&to=${to}`);
				const j = (await r.json()) as { items: { theirs?: boolean; title: string }[] };
				return (j.items ?? []).filter((i) => i.theirs).map((i) => i.title);
			},
			[today, tomorrow],
		);
		expect(partnerItems).toContain('P792 Shared Exam');
	} finally {
		await ctx.close();
	}
});

test('#552 SHELL-17 / SHELL-21 phone Shared with me hides archive hint and phone Search empty state guides typing', async ({
	page,
}) => {
	await signIn(page);
	await setHints(page, []); // hints enabled
	await page.goto('/notes?scope=shared');
	await expect(page.getByRole('note').filter({ hasText: 'Swipe a note' })).toHaveCount(0);

	await page.goto('/today');
	await page.getByRole('button', { name: 'Search' }).click();
	await expect(page.getByRole('dialog', { name: 'Search and go' })).toContainText(
		/Type to search planner, notes and pages/i,
	);
	await setHints(page, ['today', 'calendar', 'month', 'keep']);
});
