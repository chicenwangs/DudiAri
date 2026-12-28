// PR 895: Settings and sharing buttons tell the truth.
// Covers #737, #793, #794, #797, #802, #805, #828, #854, #855, #857, #860, #861, #862,
// plus found-again #580, #601, #630 and sibling clipboard handlers (#638).
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { tryLogin } from './signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function skipTour(page: Page) {
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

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
	await skipTour(page);
}

async function makePartner(browser: Browser, ownerPage: Page, tag: string) {
	await ownerPage.goto('/settings/users');
	await ownerPage.locator('input[name="open"][value="0"]').check();
	await ownerPage.getByRole('button', { name: 'Save' }).click();
	await expect(ownerPage.getByText('Saved.')).toBeVisible();
	await ownerPage.getByRole('button', { name: 'Make invite code' }).click();
	const codeEl = ownerPage.locator('.code code').first();
	await expect(codeEl).toBeVisible();
	const invite = (await codeEl.innerText()).trim();

	const username = `hb_${tag}_${Date.now().toString(36).slice(-5)}`;
	const displayName = `Partner ${tag}`;
	const password = `partner-pass-${tag}-1234`;
	const ctx: BrowserContext = await browser.newContext({
		baseURL: new URL(ownerPage.url()).origin,
		timezoneId: 'Asia/Kuala_Lumpur',
		viewport: { width: 1440, height: 900 },
	});
	const page = await ctx.newPage();
	await page.goto('/signup');
	await page.fill('#code', invite);
	await page.fill('#nu', username);
	await page.fill('#dn', displayName);
	await page.fill('#np', password);
	await page.fill('#cp', password);
	await page.getByRole('button', { name: 'Create account' }).click();
	await page.waitForURL((u) => !/\/(signup|login|setup)/.test(u.pathname));
	await skipTour(page);
	return { ctx, page, username, displayName, password };
}

test('#737 Preferences timezone and region selects revert after failed offline save', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings/preferences');
	await page.waitForLoadState('networkidle');
	const tz = page.getByLabel('Timezone');
	const region = page.getByLabel('Region style');
	const storedTz = await tz.inputValue();
	const storedRegion = await region.inputValue();
	const otherTz = storedTz === 'America/New_York' ? 'Europe/Paris' : 'America/New_York';
	const otherRegion = storedRegion === 'us' ? 'my' : 'us';

	await page.route('**/api/me/prefs', (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({ error: { code: 'internal', message: 'Something broke' } }),
				})
			: route.continue(),
	);
	await tz.selectOption(otherTz);
	await expect(page.locator('.toast').first()).toContainText(/Something broke/i);
	await expect(tz).toHaveValue(storedTz);
	await page.unroute('**/api/me/prefs');

	await page.context().setOffline(true);
	try {
		await region.selectOption(otherRegion);
		await expect(page.locator('.toast').first()).toContainText(/offline|not saved/i);
		await expect(region).toHaveValue(storedRegion);
	} finally {
		await page.context().setOffline(false);
	}
});

test('#793 Share dialog permission select reverts after failed offline change', async ({ browser, page }) => {
	await signIn(page);
	const partner = await makePartner(browser, page, 'perm');
	try {
		const pageId = await page.evaluate(async () => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Perm revert test' }),
			});
			return ((await r.json()) as { page: { id: string } }).page.id;
		});
		await page.goto(`/pages/${pageId}`);
		await page.getByRole('button', { name: 'Share', exact: true }).click();
		const dlg = page.getByRole('dialog', { name: /^Share / });
		await dlg.getByLabel('Username').fill(partner.username);
		await dlg.getByRole('button', { name: 'Share', exact: true }).click();
		const perm = dlg.getByLabel(`Permission for ${partner.displayName}`);
		await expect(perm).toHaveValue('view');

		await page.context().setOffline(true);
		try {
			await perm.selectOption('edit');
			await expect(dlg.getByRole('alert')).toContainText(/offline|not saved/i);
			await expect(perm).toHaveValue('view');
		} finally {
			await page.context().setOffline(false);
		}
		await page.evaluate((id) => fetch(`/api/pages/${id}`, { method: 'DELETE' }), pageId);
	} finally {
		await partner.ctx.close();
	}
});

test('#802 Share dialog double-tap Remove disables, shows busy label, and sends one DELETE', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const partner = await makePartner(browser, page, 'rem');
	try {
		const pageId = await page.evaluate(async (u) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Double remove test' }),
			});
			const id = ((await r.json()) as { page: { id: string } }).page.id;
			await fetch(`/api/shares/page/${id}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ username: u, permission: 'view' }),
			});
			return id;
		}, partner.username);

		let deletes = 0;
		await page.route(`**/api/shares/page/${pageId}`, async (route) => {
			if (route.request().method() === 'DELETE') {
				deletes++;
				await new Promise((r) => setTimeout(r, 600));
			}
			await route.continue();
		});

		await page.goto(`/pages/${pageId}`);
		await page.getByRole('button', { name: 'Share', exact: true }).click();
		const dlg = page.getByRole('dialog', { name: /^Share / });
		const rm = dlg.getByRole('button', { name: /^(Remove|Removing…)$/ });
		await expect(rm).toBeVisible();

		await rm.evaluate((b: HTMLButtonElement) => {
			b.click();
			b.click();
		});
		await expect(rm).toBeDisabled();
		await expect(rm).toHaveText('Removing…');
		await expect(rm).toBeHidden({ timeout: 5000 });
		expect(deletes).toBe(1);
		await expect(page.locator('.toast.error')).toHaveCount(0);

		await page.evaluate((id) => fetch(`/api/pages/${id}`, { method: 'DELETE' }), pageId);
	} finally {
		await partner.ctx.close();
	}
});

test('#794 Sharing Copy does not say Copied or leak rejection when clipboard fails', async ({ page }) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/settings/sharing');
	await page.getByRole('button', { name: 'Make a code' }).click();
	await expect(page.locator('.code code')).toBeVisible();
	await page.evaluate(() => {
		navigator.clipboard.writeText = () =>
			Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
	});
	const copyBtn = page.locator('.code button').first();
	await copyBtn.click();
	await expect(page.locator('.toast').first()).toContainText(/Couldn't copy/i);
	await expect(copyBtn).toHaveText('Copy');
	expect(errors).toEqual([]);
	// cleanup
	const cancel = page.locator('form[action="?/cancel"] button').first();
	if (await cancel.count()) await cancel.click();
});

test('#638 sibling copy handlers (MarkdownImport prompt) do not claim success on rejected clipboard', async ({
	page,
}) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Prompt copy test' }),
		});
		return ((await r.json()) as { page: { id: string } }).page.id;
	});
	await page.goto(`/pages/${id}`);
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: /Import Markdown/ }).click();
	await page.evaluate(() => {
		navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
	});
	const dlg = page.getByRole('dialog');
	await dlg.locator('summary', { hasText: /ChatGPT|Claude|another app/ }).click();
	const promptBtn = dlg.getByRole('button', { name: /Copy prompt/i });
	await promptBtn.click();
	await expect(page.locator('.toast').first()).toContainText(/Couldn't copy/i);
	await expect(page.locator('.toast').first()).not.toContainText(/copied/i);
	expect(errors).toEqual([]);
	await page.evaluate((id) => fetch(`/api/pages/${id}`, { method: 'DELETE' }), id);
});

test('#601 #797 Sharing Make a code and Add calendar show busy state and block double submits', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const partner = await makePartner(browser, page, 'redeem');
	try {
		await partner.page.goto('/settings/sharing');
		await partner.page.getByRole('button', { name: 'Make a code' }).click();
		await expect(partner.page.locator('.code code')).toBeVisible();
		const code = (await partner.page.locator('.code code').innerText()).trim();

		await page.goto('/settings/sharing');
		let makePosts = 0;
		await page.route('**/settings/sharing?/make', async (route) => {
			makePosts++;
			await new Promise((r) => setTimeout(r, 600));
			await route.continue();
		});
		const makeBtn = page.locator('form[action="?/make"] button[type=submit]');
		await makeBtn.evaluate((b: HTMLButtonElement) => {
			b.click();
			b.click();
		});
		await expect(makeBtn).toBeDisabled();
		await expect(makeBtn).toHaveText('Making…');
		await expect(makeBtn).toBeEnabled({ timeout: 5000 });
		expect(makePosts).toBe(1);

		let redeemPosts = 0;
		await page.route('**/settings/sharing?/redeem', async (route) => {
			redeemPosts++;
			await new Promise((r) => setTimeout(r, 600));
			await route.continue();
		});
		await page.fill('form.redeem input[name=code]', code);
		const addBtn = page.locator('form.redeem button[type=submit]');
		await addBtn.evaluate((b: HTMLButtonElement) => {
			b.click();
			b.click();
		});
		await expect(addBtn).toBeDisabled();
		await expect(addBtn).toHaveText('Adding…');
		await expect(addBtn).toBeEnabled({ timeout: 5000 });
		expect(redeemPosts).toBe(1);
		await expect(page.locator('.ok-note')).toContainText(partner.displayName);
		await expect(page.locator('form.redeem ~ .alert, .redeem .alert')).toHaveCount(0);

		// cleanup unused code
		const cancel = page.locator('form[action="?/cancel"] button').first();
		if (await cancel.count()) await cancel.click();
	} finally {
		await partner.ctx.close();
	}
});

test('#805 Sharing redeem lost reply reports uncertain reply and refreshes list', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const partner = await makePartner(browser, page, 'lost');
	try {
		await partner.page.goto('/settings/sharing');
		await partner.page.getByRole('button', { name: 'Make a code' }).click();
		await expect(partner.page.locator('.code code')).toBeVisible();
		const code = (await partner.page.locator('.code code').innerText()).trim();

		await page.goto('/settings/sharing');
		let aborted = false;
		await page.route('**/settings/sharing?/redeem', async (route) => {
			if (!aborted) {
				aborted = true;
				await route.fetch();
				await route.abort('failed');
				return;
			}
			await route.continue();
		});
		await page.fill('form.redeem input[name=code]', code);
		await page.locator('form.redeem button[type=submit]').click();

		const toast = page.locator('.toast').first();
		await expect(toast).toContainText(/No reply from the server|may have saved/i);
		await expect(toast).not.toContainText(/server had an error/i);
		const received = page.locator('section.card.panel', { hasText: 'Calendars I can see' });
		await expect(received).toContainText(partner.displayName);
	} finally {
		await partner.ctx.close();
	}
});

test('#828 Sharing 20-code cap refusal is announced with role=alert', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings/sharing');
	const cancelBtns = page.locator('form[action="?/cancel"] button');
	while ((await cancelBtns.count()) > 0) {
		await cancelBtns.first().click();
		await page.waitForTimeout(80);
	}
	for (let i = 1; i <= 20; i++) {
		await page.getByRole('button', { name: 'Make a code' }).click();
		await expect(cancelBtns).toHaveCount(i);
	}
	await page.getByRole('button', { name: 'Make a code' }).click();
	const msg = page.getByText('You have 20 open codes. Cancel some first.');
	await expect(msg).toBeVisible();
	const announced = await msg.evaluate((el) => !!el.closest('[role=alert],[role=status],[aria-live]'));
	expect(announced).toBe(true);
	// cleanup
	while ((await cancelBtns.count()) > 0) {
		await cancelBtns.first().click();
		await page.waitForTimeout(60);
	}
});

test('#854 Users double-click Make invite code creates one code and shows busy state; Copy handles denial', async ({
	page,
}) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/settings/users');
	await page.locator('input[name="open"][value="0"]').check();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Saved.')).toBeVisible();

	const rows = page.locator('.inv-row');
	const before = await rows.count();
	let posts = 0;
	await page.route('**/settings/users?/invite', async (route) => {
		posts++;
		await new Promise((r) => setTimeout(r, 600));
		await route.continue();
	});
	const btn = page.locator('form[action="?/invite"] button[type=submit]');
	await btn.evaluate((b: HTMLButtonElement) => {
		b.click();
		b.click();
	});
	await expect(btn).toBeDisabled();
	await expect(btn).toHaveText('Making…');
	await expect(btn).toBeEnabled({ timeout: 5000 });
	expect(posts).toBe(1);
	await expect(rows).toHaveCount(before + 1);
	await expect(page.locator('.code code')).toHaveCount(1);

	await page.evaluate(() => {
		navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
	});
	const copyBtn = page.locator('.code button').first();
	await copyBtn.click();
	await expect(page.locator('.toast').first()).toContainText(/Couldn't copy/i);
	await expect(copyBtn).toHaveText('Copy');
	expect(errors).toEqual([]);
});

test('#855 #862 Calendar feed Copy rejects honestly and double-click Create sends one POST with live URL', async ({
	page,
}) => {
	await signIn(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/settings/calendar-feed');
	if (await page.getByRole('button', { name: 'Turn off' }).count()) {
		await page.getByRole('button', { name: 'Turn off' }).click();
		await expect(page.getByRole('button', { name: 'Create feed link' })).toBeVisible();
	}

	let posts = 0;
	await page.route('**/settings/calendar-feed?/create', async (route) => {
		posts++;
		await new Promise((r) => setTimeout(r, 700));
		await route.continue();
	});
	const createBtn = page.locator('#feed-create button[type=submit]');
	await createBtn.evaluate((b: HTMLButtonElement) => {
		b.click();
		b.click();
	});
	await expect(createBtn).toBeDisabled();
	await expect(createBtn).toHaveText('Creating…');
	const code = page.locator('.feed code');
	await expect(code).toBeVisible({ timeout: 5000 });
	expect(posts).toBe(1);
	const url = (await code.innerText()).trim();
	expect((await page.request.get(url)).status()).toBe(200);

	await page.evaluate(() => {
		navigator.clipboard.writeText = () =>
			Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
	});
	const copyBtn = page.locator('.feed button', { hasText: 'Copy' }).first();
	await copyBtn.click();
	await expect(page.locator('.toast').first()).toContainText(/Couldn't copy/i);
	await expect(copyBtn).toHaveText('Copy');
	expect(errors).toEqual([]);
});

test('#857 Item types clearing Name and blurring shows error and restores stored name', async ({ page }) => {
	await signIn(page);
	const name = `BlankTest ${Date.now().toString(36).slice(-4)}`;
	const created = await page.evaluate(async (n) => {
		const r = await fetch('/api/item-types', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name: n, bg: '#C9DAE7' }),
		});
		return ((await r.json()) as { type: { id: string } }).type.id;
	}, name);
	await page.goto('/settings/types');
	const input = page.locator(`input[aria-label="Name of ${name}"]`);
	await input.fill('');
	await input.press('Tab');
	await expect(page.locator('.toast').first()).toContainText(/Name needed/i);
	await expect(input).toHaveValue(name);
	await page.evaluate((id) => fetch(`/api/item-types/${id}`, { method: 'DELETE' }), created);
});

test('#860 Preferences overlapping theme saves keep newer Dark choice when earlier Light fails', async ({
	page,
}) => {
	await signIn(page);
	await page.goto('/settings/preferences');
	const autoRadio = page.locator('input[name=theme][value=auto]');
	if (!(await autoRadio.isChecked())) {
		await autoRadio.check();
		await expect(page.locator('.toast').first()).toContainText('Saved: theme');
	}

	let releaseLight!: () => void;
	const lightGate = new Promise<void>((r) => (releaseLight = r));
	let lightHeld = false;
	await page.route('**/api/me/prefs', async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue();
		const body = route.request().postData() ?? '';
		if (body.includes('"themeMode":"light"')) {
			lightHeld = true;
			await lightGate;
			return route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: { code: 'internal', message: 'Something broke' } }),
			});
		}
		return route.continue();
	});

	await page.locator('input[name=theme][value=light]').check();
	await expect.poll(() => lightHeld).toBe(true);
	await page.locator('input[name=theme][value=dark]').check();
	await expect(page.locator('input[name=theme][value=dark]')).toBeChecked();
	releaseLight();
	await page.waitForTimeout(700);

	await expect(page.locator('input[name=theme][value=dark]')).toBeChecked();
	await page.unroute('**/api/me/prefs');
	await page.reload();
	await expect(page.locator('input[name=theme][value=dark]')).toBeChecked();
});

test('#861 Notifications lost reply while online refreshes state instead of blaming offline', async ({
	page,
}) => {
	await signIn(page);
	await page.goto('/settings/notifications');
	const keep = page.getByLabel('Notes', { exact: true });
	if (!(await keep.isChecked())) {
		await keep.click();
		await expect(keep).toBeChecked();
	}

	await page.route('**/api/me/prefs', async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue();
		await route.fetch();
		await route.abort('failed');
	});
	await keep.click();
	const toast = page.locator('.toast').first();
	await expect(toast).toBeVisible();
	await expect(toast).not.toContainText("You're offline. Not saved.");
	await expect(keep).not.toBeChecked();

	await page.unroute('**/api/me/prefs');
	await page.reload();
	await expect(keep).not.toBeChecked();
	// restore default
	await keep.click();
	await expect(keep).toBeChecked();
});

test('#580 #630 Account password double-click sends one POST with busy label; offline profile keeps typed name', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const member = await makePartner(browser, page, 'pw');
	try {
		await member.page.goto('/settings/account');
		await member.page.waitForLoadState('networkidle');
		// #630: offline profile save keeps typed name and stays on page
		const dn = member.page.locator('#dn');
		await dn.fill('Typed Offline Name');
		await member.page.context().setOffline(true);
		try {
			await member.page.locator('form[action="?/profile"] button[type=submit]').click();
			await expect(member.page.locator('.toast').first()).toContainText(/offline/i);
			await expect(member.page.locator('h1')).toHaveText('Account');
			await expect(dn).toHaveValue('Typed Offline Name');
		} finally {
			await member.page.context().setOffline(false);
		}

		// #580: double-click Change password sends one POST and shows busy label
		let pwPosts = 0;
		await member.page.route('**/settings/account?/password', async (route) => {
			pwPosts++;
			await new Promise((r) => setTimeout(r, 600));
			await route.continue();
		});
		const nextPw = 'brand-new-partner-pass-1';
		await member.page.fill('#cur', member.password);
		await member.page.fill('#np', nextPw);
		await member.page.fill('#cp', nextPw);
		const pwBtn = member.page.locator('form[action="?/password"] button[type=submit]');
		await pwBtn.evaluate((b: HTMLButtonElement) => {
			b.click();
			b.click();
		});
		await expect(pwBtn).toBeDisabled();
		await expect(pwBtn).toHaveText('Changing…');
		await expect(member.page.locator('form[action="?/password"] .ok-note')).toContainText(
			/Password changed/,
			{ timeout: 10_000 },
		);
		await expect(member.page.locator('form[action="?/password"] .alert')).toHaveCount(0);
		expect(pwPosts).toBe(1);
	} finally {
		await member.ctx.close();
	}
});

test('Pass 3: lost-reply sync on theme, calendar-feed create, item type switch, and focus restore on error', async ({
	browser,
	page,
}) => {
	await signIn(page);
	const member = await makePartner(browser, page, 'p3');
	try {
		// 1. saveTheme uncommitted lost reply reverts themeState from refreshed server user (#860)
		await member.page.goto('/settings/preferences');
		const lightRadio = member.page.locator('input[name=theme][value=light]');
		const darkRadio = member.page.locator('input[name=theme][value=dark]');
		if (!(await lightRadio.isChecked())) {
			await lightRadio.check();
			await expect(member.page.locator('.toast').first()).toContainText('Saved: theme');
		}
		await member.page.route('**/api/me/prefs', (route) =>
			route.request().method() === 'PATCH' ? route.abort('failed') : route.continue(),
		);
		await darkRadio.check();
		await expect(member.page.locator('.toast').first()).toContainText(/No reply from the server/i);
		await expect(lightRadio).toBeChecked();
		await expect(darkRadio).not.toBeChecked();
		await member.page.unroute('**/api/me/prefs');

		// 2. calendar-feed committed lost reply on ?/create clears alert and dead Retry button (#862)
		await member.page.goto('/settings/calendar-feed');
		let abortedCreate = false;
		await member.page.route('**/settings/calendar-feed?/create', async (route) => {
			if (!abortedCreate) {
				abortedCreate = true;
				await route.fetch();
				await route.abort('failed');
				return;
			}
			await route.continue();
		});
		await member.page.getByRole('button', { name: 'Create feed link' }).click();
		await expect(member.page.getByText(/Feed is on\./)).toBeVisible();
		await expect(member.page.locator('.alert')).toHaveCount(0);
		await expect(member.page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
		await member.page.unroute('**/settings/calendar-feed?/create');

		// 3. Item types uncommitted lost reply restores DOM checkbox state (#857)
		const typeId = await member.page.evaluate(async () => {
			const r = await fetch('/api/item-types', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'LostSwitch', slug: 'lsw', bg: '#fde68a', onCalendar: false }),
			});
			return ((await r.json()) as { type: { id: string } }).type.id;
		});
		await member.page.goto('/settings/types');
		const sw = member.page.getByRole('switch', { name: 'Month calendar for LostSwitch' });
		await expect(sw).not.toBeChecked();
		await member.page.route(`**/api/item-types/${typeId}`, (route) =>
			route.request().method() === 'PATCH' ? route.abort('failed') : route.continue(),
		);
		await sw.click();
		await expect(member.page.locator('.toast').first()).toContainText(/No reply from the server/i);
		await expect(sw).not.toBeChecked();
		await member.page.unroute(`**/api/item-types/${typeId}`);
		await member.page.evaluate((id) => fetch(`/api/item-types/${id}`, { method: 'DELETE' }), typeId);

		// 4. enhance.ts restores focus to the submit button on offline error (#630)
		await member.page.goto('/settings/account');
		await member.page.waitForLoadState('networkidle');
		const saveBtn = member.page.locator('form[action="?/profile"] button[type=submit]');
		await saveBtn.focus();
		await member.page.context().setOffline(true);
		try {
			await member.page.keyboard.press('Enter');
			await expect(member.page.locator('.toast').first()).toContainText(/offline/i);
			await expect(saveBtn).toBeFocused();
		} finally {
			await member.page.context().setOffline(false);
		}
	} finally {
		await member.ctx.close();
	}
});

test('week start goes back when the save is refused', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings/preferences');
	const week = page.getByRole('group', { name: 'Week starts on' });
	const before = await week
		.getByRole('radio', { checked: true })
		.evaluate((r) => r.parentElement?.innerText.trim());
	await page.route('**/api/me/prefs', (r) =>
		r.fulfill({ status: 500, json: { error: { code: 'x', message: 'Broken' } } }),
	);
	const other = before === 'Sunday' ? 'Monday' : 'Sunday';
	await week.getByLabel(other).click();
	await expect(page.getByText('Broken', { exact: true })).toBeVisible();
	await expect(week.getByLabel(before ?? '')).toBeChecked();
});

test('the last of two links clicked during a slow save is followed', async ({ browser }) => {
	const ctx = await browser.newContext({ serviceWorkers: 'block' });
	const page = await ctx.newPage();
	await signIn(page);
	await page.goto('/settings/preferences');
	const slow = (url: string, ms: number) =>
		page.route(url, async (r) => {
			await new Promise((ok) => setTimeout(ok, ms));
			await r.continue().catch(() => {});
		});
	await slow('**/api/me/prefs', 600);
	await slow('**/settings/sessions/__data.json**', 1500);
	await slow('**/settings/calendar-feed/__data.json**', 1500);
	const week = page.getByRole('group', { name: 'Week starts on' });
	const radio = week.getByRole('radio');
	const was = await radio.evaluateAll((rs) => rs.findIndex((r) => (r as HTMLInputElement).checked));
	const saved = page.waitForResponse('**/api/me/prefs');
	await radio.nth(was ? 0 : 1).click();
	await page.getByRole('link', { name: 'Devices', exact: true }).click();
	await saved;
	await page.waitForTimeout(300); // the refresh after the save is waiting for the first link now
	await page.getByRole('link', { name: 'Calendar feed', exact: true }).click();
	await expect(page).toHaveURL(/\/settings\/calendar-feed$/);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await page.goto('/settings/preferences');
	const back = page.waitForResponse('**/api/me/prefs');
	await radio.nth(was).click();
	await back;
	await ctx.close();
});

test('a link that never answers does not hold up the refresh of a save', async ({ browser }) => {
	const ctx = await browser.newContext({ serviceWorkers: 'block' });
	const page = await ctx.newPage();
	await signIn(page);
	await page.goto('/settings/preferences');
	await page.route('**/settings/sessions/__data.json**', () => {}); // no answer, ever
	await page.route('**/api/me/prefs', async (r) => {
		await new Promise((ok) => setTimeout(ok, 600));
		await r.continue().catch(() => {});
	});
	const radio = page.getByRole('group', { name: 'Week starts on' }).getByRole('radio');
	const was = await radio.evaluateAll((rs) => rs.findIndex((r) => (r as HTMLInputElement).checked));
	const saved = page.waitForResponse('**/api/me/prefs');
	await radio.nth(was ? 0 : 1).click();
	await page.getByRole('link', { name: 'Devices', exact: true }).click();
	await saved;
	await page.waitForTimeout(300);
	const asked: string[] = [];
	page.on('request', (r) => r.url().includes('/calendar-feed/__data.json') && asked.push(r.url()));
	await page.getByRole('link', { name: 'Calendar feed', exact: true }).click();
	await expect(page).toHaveURL(/\/settings\/calendar-feed$/);
	await expect.poll(() => asked.length).toBe(2); // the page itself, then the refresh
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await page.goto('/settings/preferences');
	const back = page.waitForResponse('**/api/me/prefs');
	await radio.nth(was).click();
	await back;
	await ctx.close();
});

test('a field that has the focus shows a solid ring, light and dark', async ({ browser }) => {
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	await signIn(page);
	await page.goto('/settings/account');
	for (const scheme of ['light', 'dark'] as const) {
		await page.evaluate((t) => fetch('/api/me/prefs', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ themeMode: t }) }), scheme); // prettier-ignore
		await page.reload();
		const field = page.locator('input.input:visible').first();
		await field.focus();
		const ring = await field.evaluate((e) => {
			const c = getComputedStyle(e);
			return `${c.outlineStyle} ${c.outlineWidth}`;
		});
		expect(ring).toBe('solid 2px');
	}
	await ctx.close();
});
