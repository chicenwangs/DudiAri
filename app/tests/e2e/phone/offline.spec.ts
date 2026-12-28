// #105: Open instantly offline — cached data and queued edits; conflict rule = server wins, latest edit wins.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;
let T = '';

test.beforeAll(async ({ browser }, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	page = await (
		await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor })
	).newPage();
	await signIn(page);
	// a retry runs on the same database: a title of its own, or it finds the item of the first try too
	T = `Airplane tick ${info.project.name} ${info.retry}`;
});
test.afterAll(() => page.context().close());

test('airplane mode: reload Today from cache, tick an item, see Waiting to sync, syncs when back online', async () => {
	await page.goto('/today');
	const itemId = await page.evaluate(async (title) => {
		const d = new Date();
		const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title, date: today, time: '23:00' }),
		});
		return ((await r.json()) as { item: { id: string } }).item.id;
	}, T);

	// Wait for service worker to be active & controlling, then load /today once so it caches Today
	await page.evaluate(async () => {
		await navigator.serviceWorker?.ready;
	});
	await page.goto('/today');
	await expect(page.locator('.ent', { hasText: T })).toBeVisible();

	// Go offline (airplane mode) and reload /today: cached Today loads instead of the error page
	await page.context().setOffline(true);
	await page.reload();
	const row = page.locator('.ent', { hasText: T });
	await expect(row).toBeVisible();
	// #568: nothing queued yet = the warning stays (page and database edits are not queued)
	await expect(page.getByText("Offline · changes aren't saved")).toBeVisible();

	// Tick the item while offline -> queued with "Waiting to sync"
	await row.locator('button.sq').click();
	await expect(row.locator('button.sq')).toHaveAttribute('aria-label', /In progress/);
	await expect(page.getByText(/Waiting to sync \(1\)/)).toBeVisible();

	// Back online -> syncs automatically
	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText('Back online: 1 change(s) synced');
	const status = await page.evaluate(async (id) => {
		const r = await fetch(`/api/items/${id}`);
		return ((await r.json()) as { item: { status: string } }).item.status;
	}, itemId);
	expect(status).toBe('doing');
});

test('conflict rule: server wins when server copy changed later; latest edit wins when offline edit is newer', async () => {
	await page.goto('/today');
	const res = await page.evaluate(async () => {
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Server version', date: '2030-05-14', time: '10:00' }),
		});
		const id = ((await r.json()) as { item: { id: string } }).item.id;

		// 1. Offline edit made in the past (before server's updatedAt) -> server wins
		await fetch(`/api/items/${id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Stale offline edit', editedAt: '2020-01-01T00:00:00Z' }),
		});
		const afterStale = ((await (await fetch(`/api/items/${id}`)).json()) as { item: { title: string } }).item
			.title;

		// 2. Offline edit made after server's updatedAt -> latest edit wins
		const future = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
		await fetch(`/api/items/${id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Fresh offline edit', editedAt: future }),
		});
		const afterFresh = ((await (await fetch(`/api/items/${id}`)).json()) as { item: { title: string } }).item
			.title;

		return { afterStale, afterFresh };
	});
	expect(res.afterStale).toBe('Server version');
	expect(res.afterFresh).toBe('Fresh offline edit');
});

test('Keep note: Offline status clears once the queued text is synced (#286)', async () => {
	const title = `Stale status ${test.info().project.name}`;
	await page.evaluate(async (t) => {
		await fetch('/api/keep/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: t, body: 'hello' }) }); // prettier-ignore
	}, title);
	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).getByText(title).click();
	const note = page.getByRole('dialog', { name: title, exact: true });
	const status = note.getByRole('status');
	await page.context().setOffline(true);
	await note.getByRole('textbox').nth(1).fill('typed offline');
	await expect(status).toContainText('Offline');
	await page.context().setOffline(false);
	await expect(status).toHaveText('Saved', { timeout: 15_000 });
});

// #613: a never-cached route offline must not show someone else's cached Today
test('offline: a never-cached route shows the offline page, not Today', async () => {
	await page.goto('/today');
	await page.evaluate(async () => {
		await navigator.serviceWorker?.ready;
	});
	await page.reload(); // the worker controls this page now
	await page.context().setOffline(true);
	await page.goto('/week');
	await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
	await expect(page.locator('.ent')).toHaveCount(0);
	await page.context().setOffline(false);
});
test('sign out while offline keeps the app and says why', async () => {
	await page.goto('/more');
	await page.context().setOffline(true);
	await page.getByRole('button', { name: 'Sign out' }).click();
	await expect(page.getByText(/You're offline\. Sign out when you're back online\./)).toBeVisible();
	await expect(page.locator('h1')).toBeVisible(); // still the app's page
	await page.context().setOffline(false);
});

// #630: a Settings form submitted offline keeps its page and the typed value
test('a settings form submitted offline stays on the page with the typed value', async () => {
	await page.goto('/settings/sharing');
	const form = page.locator('form[action="?/redeem"]');
	const input = form.locator('input[name=code]');
	await input.fill('LT-TEST-0000-0000');
	await page.context().setOffline(true);
	await form.locator('button[type=submit]').click();
	await expect(page.getByText(/Couldn't save: you're offline/)).toBeVisible();
	await expect(page.locator('h1')).toBeVisible(); // not the 500 error page
	await expect(input).toHaveValue('LT-TEST-0000-0000');
	await page.context().setOffline(false);
});

// #547: an offline-created Keep note appears immediately with a Waiting to sync tag, can be edited offline, and syncs on reconnect
test('offline-created Keep note shows Waiting to sync, can be edited offline, and syncs (#547)', async () => {
	const title = `OfflineNote547 ${test.info().project.name}`;
	await page.goto('/notes');
	await page.context().setOffline(true);
	await page.getByRole('button', { name: 'New note' }).click();
	const dlg = page.getByRole('dialog');
	await dlg.getByPlaceholder('Title').fill(title);
	await dlg.locator('textarea').fill('Draft 1');
	await dlg.getByRole('button', { name: 'Back', exact: true }).click();
	const card = page.locator('article.note', { hasText: title });
	await expect(card).toBeVisible();
	await expect(card.getByText('Waiting to sync')).toBeVisible();
	// reopen and edit while still offline
	await card.getByRole('button', { name: /Open note/ }).click();
	await page.getByRole('dialog').locator('textarea').fill('Draft 2');
	await page.getByRole('dialog').getByRole('button', { name: 'Back', exact: true }).click();
	await expect(card.getByText('Draft 2')).toBeVisible();
	// reconnect -> syncs with "1 note sent"
	await page.context().setOffline(false);
	await expect(page.getByText(/Back online: 1 note sent/)).toBeVisible();
	await expect(card.getByText('Waiting to sync')).toBeHidden();
});

// #547: waiting-to-sync note disables Share/Duplicate/Archive with hint, and Delete closes the editor cleanly
test('waiting-to-sync note disables Archive/Duplicate/Share and Delete closes the editor (#547)', async () => {
	const title = `WaitingDel ${test.info().project.name}`;
	await page.goto('/notes');
	await page.context().setOffline(true);
	await page.getByRole('button', { name: 'New note' }).click();
	const dlg = page.getByRole('dialog');
	await dlg.getByPlaceholder('Title').fill(title);
	await dlg.locator('textarea').fill('Offline body');
	await dlg.getByRole('button', { name: 'Back', exact: true }).click();
	const card = page.locator('article.note', { hasText: title });
	await expect(card).toBeVisible();

	await card.getByRole('button', { name: /Open note/ }).click();
	const openDlg = page.getByRole('dialog', { name: title, exact: true });
	await expect(openDlg).toBeVisible();
	await openDlg.getByRole('button', { name: 'Note menu' }).click();
	const menu = page.getByRole('dialog', { name: `Actions for ${title}` });
	await expect(menu).toBeVisible();
	for (const label of ['Share…', 'Duplicate', 'Archive']) {
		const btn = menu.getByRole('button', { name: new RegExp(label) });
		await expect(btn).toBeDisabled();
		await expect(btn).toContainText('Waiting to sync');
	}
	await menu.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page.locator('.toast')).toContainText('Deleted offline draft');
	await expect(openDlg).toBeHidden();
	await expect(card).toBeHidden();
	// going online must not resurrect the deleted draft
	await page.context().setOffline(false);
	await page.reload();
	await expect(page.locator('article.note', { hasText: title })).toHaveCount(0);
});

// #629: refused 4xx conflict copy always shows error toast even when another note synced
test('refused 4xx conflict copy shows error toast even when another note syncs (#629)', async () => {
	await page.goto('/notes');
	const existingId = await page.evaluate(async () => {
		const r = await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'Base629', body: 'v1' }),
		});
		return ((await r.json()) as { note: { id: string } }).note.id;
	});
	// the fake answers first: a flush may start as soon as the queue holds something
	await page.route(`**/api/keep/notes/${existingId}`, (route) => {
		if (route.request().method() === 'PATCH') {
			return route.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"conflict"}' });
		}
		return route.continue();
	});
	let copyPosts = 0;
	let simulateOffline = false;
	await page.route('**/api/keep/notes', (route) => {
		if (route.request().method() === 'POST' && route.request().postData()?.includes('(offline copy)')) {
			if (simulateOffline) return route.abort('internetdisconnected');
			copyPosts++;
			return route.fulfill({ status: 400, contentType: 'application/json', body: '{"message":"bad"}' });
		}
		return route.continue();
	});

	// seed localStorage queue with one valid new note and one stale edit whose conflict copy POST returns 400
	await page.evaluate((id) => {
		localStorage.setItem(
			'lt_keep_queue',
			JSON.stringify([
				{
					key: 'new_ok_629',
					noteId: null,
					payload: { title: `SyncedOK ${Date.now()}`, body: 'ok', type: 'text', items: [] },
					editedAt: new Date().toISOString(),
				},
				{
					key: id,
					noteId: id,
					revision: 0,
					payload: { title: 'Conflicted629', body: 'bad', type: 'text', items: [] },
					editedAt: new Date().toISOString(),
				},
			]),
		);
		window.dispatchEvent(new Event('lt:queue'));
	}, existingId);

	await page.context().setOffline(true);
	await page.context().setOffline(false);
	await expect(page.getByRole('alert')).toContainText("Couldn't sync 1 offline note");
	// refused conflict copy stays reachable on /notes as a local "Couldn't sync" card and is not auto-retried
	const failedCard = page.locator('article.note', { hasText: 'Conflicted629 (offline copy)' });
	await expect(failedCard).toBeVisible();
	await expect(failedCard.getByText("Couldn't sync")).toBeVisible();
	await expect(failedCard.getByText('bad')).toBeVisible();
	expect(copyPosts).toBe(1);
	// another online flush must not retry the refused entry
	await page.context().setOffline(true);
	await page.context().setOffline(false);
	await page.waitForTimeout(300);
	expect(copyPosts).toBe(1);
	// user can open it to read/copy its text, sees "Couldn't sync" on disabled actions, and can delete it
	await failedCard.getByRole('button', { name: /Open note/ }).click();
	const dlg = page.getByRole('dialog', { name: 'Conflicted629 (offline copy)', exact: true });
	await expect(dlg.locator('textarea')).toHaveValue('bad');
	for (const label of ['Share…', 'Duplicate', 'Archive']) {
		await expect(dlg.locator('.bar button', { hasText: label })).toHaveAttribute('title', "Couldn't sync");
	}
	// editing a failed card offline and flushing against another 400 keeps the edited text on the device (#629)
	simulateOffline = true;
	await page.context().setOffline(true);
	await dlg.locator('textarea').fill('edited bad draft');
	await dlg.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(dlg).toBeHidden();
	await expect(failedCard.getByText('Waiting to sync')).toBeVisible();
	await expect(failedCard.getByText('edited bad draft')).toBeVisible();
	simulateOffline = false;
	await page.context().setOffline(false);
	await expect(failedCard.getByText("Couldn't sync")).toBeVisible();
	await expect(failedCard.getByText('edited bad draft')).toBeVisible();
	expect(copyPosts).toBe(2);

	await failedCard.getByRole('button', { name: /Open note/ }).click();
	const dlg2 = page.getByRole('dialog', { name: 'Conflicted629 (offline copy)', exact: true });
	await expect(dlg2.locator('textarea')).toHaveValue('edited bad draft');
	await dlg2.getByRole('button', { name: 'Note menu' }).click();
	const failedMenu = page.getByRole('dialog', { name: 'Actions for Conflicted629 (offline copy)' });
	for (const label of ['Share…', 'Duplicate', 'Archive']) {
		const btn = failedMenu.getByRole('button', { name: new RegExp(label) });
		await expect(btn).toBeDisabled();
		await expect(btn).toContainText("Couldn't sync");
	}
	await failedMenu.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(failedCard).toBeHidden();
	await page.unroute(`**/api/keep/notes/${existingId}`);
	await page.unroute('**/api/keep/notes');
});

test('Delete pressed while initial note create is in flight keeps text typed during create (#547)', async () => {
	const title = `InFlightDel ${test.info().project.name} ${Date.now()}`;
	await page.goto('/notes');
	let createStarted: () => void = () => {};
	const started = new Promise<void>((r) => (createStarted = r));
	let releaseCreate: () => void = () => {};
	const gate = new Promise<void>((r) => (releaseCreate = r));

	await page.route('**/api/keep/notes', async (route) => {
		if (route.request().method() === 'POST' && route.request().postData()?.includes(title)) {
			createStarted();
			await gate;
		}
		return route.continue();
	});

	try {
		// Seed a local unsynced note card so Delete is available while id is still null
		await page.evaluate((t) => {
			localStorage.setItem(
				'lt_keep_queue',
				JSON.stringify([
					{
						key: `new_inflight_${Date.now()}`,
						noteId: null,
						failed: true,
						payload: {
							id: `kn_inflight${Date.now().toString(36)}`,
							title: t,
							body: 'v1',
							type: 'text',
							items: [],
						},
						editedAt: new Date().toISOString(),
					},
				]),
			);
			window.dispatchEvent(new Event('lt:queue'));
		}, title);

		const card = page.locator('article.note', { hasText: title });
		await expect(card).toBeVisible();
		await card.getByRole('button', { name: /Open note/ }).click();
		const dlg = page.getByRole('dialog', { name: title, exact: true });
		await expect(dlg).toBeVisible();

		// Trigger initial POST /api/keep/notes via autosave and hold it in flight
		await dlg.locator('textarea').fill('v2-initial-post');
		await started;

		// Type additional text while the first create POST is still in flight, then tap Delete
		await dlg.locator('textarea').fill('v3-typed-during-create');
		await dlg.getByRole('button', { name: 'Note menu' }).click();
		const menu = page.getByRole('dialog', { name: `Actions for ${title}` });
		await menu.getByRole('button', { name: 'Delete', exact: true }).click();
		await page.waitForTimeout(50);
		releaseCreate();

		await expect(dlg).toBeHidden({ timeout: 10_000 });
		await expect(page.locator('.toast')).toContainText(/Trash/i);

		const trashedBody = await page.evaluate(async (t) => {
			const r = await fetch('/api/keep/notes?scope=trash');
			const j = (await r.json()) as { notes: { title: string; body: string }[] };
			return j.notes.find((n) => n.title === t)?.body ?? null;
		}, title);
		expect(trashedBody).toBe('v3-typed-during-create');
	} finally {
		releaseCreate();
		await page.unroute('**/api/keep/notes');
	}
});

test('an offline tick or edit in the item sheet stays on screen when an older reload answers late', async ({
	browser,
}, info) => {
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
	// no service worker: its own requests never reach page.route
	const ctx = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, serviceWorkers: 'block' }); // prettier-ignore
	const p = await ctx.newPage();
	await signIn(p);
	const id = await p.evaluate(async (title) => {
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title, date: '2031-05-07' }),
		});
		return ((await r.json()) as { item: { id: string } }).item.id;
	}, `Late answer ${info.project.name} ${info.retry}`);
	const square = p.locator('button.sq').first();
	const secret = p.getByLabel('Keep secret');

	for (const what of ['tick', 'edit'] as const) {
		await p.goto(`/item/${id}`);
		await expect(square).toHaveAttribute('aria-label', /Not started/);
		await p.locator('summary', { hasText: 'More' }).click(); // Keep secret lives there
		let release = () => {};
		const held = new Promise<void>((r) => (release = r));
		let asked = 0;
		await p.route('**/api/items/*/view', async (route) => {
			const answer = await route.fetch();
			asked++;
			await held;
			await route.fulfill({ response: answer });
		});
		// an edit saves; the reload behind it is slow
		await secret.setChecked(what === 'tick');
		await expect.poll(() => asked).toBeGreaterThan(0);
		// the connection drops
		await p.route(/\/api\/items\/[^/]+(\/cycle)?$/, (route) => route.abort('internetdisconnected'));
		if (what === 'tick') await square.click();
		else await secret.check();
		await expect(p.locator('.toast')).toContainText('Waiting to sync');
		const late = p.waitForResponse('**/api/items/*/view');
		release();
		await late;
		await p.waitForTimeout(300);
		if (what === 'tick') await expect(square).toHaveAttribute('aria-label', /In progress/);
		else await expect(secret).toBeChecked();
		await p.unrouteAll({ behavior: 'wait' });
		await p.evaluate(() => localStorage.removeItem('lt_action_queue'));
	}
	await ctx.close();
});
