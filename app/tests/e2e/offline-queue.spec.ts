// PR 869: Offline changes are never lost, doubled or hidden (#664, #739, #758, #773, #803, #818, #843, #242, #277, #577/#308, #630).
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './phone/helpers';

let page: Page;
const createdKeep: string[] = [];
const createdItems: string[] = [];
const createdPages: string[] = [];
const createdBlocks: string[] = [];

test.beforeAll(async ({ browser }) => {
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
	page = await ctx.newPage();
	await signIn(page);
});

test.beforeEach(async () => {
	await page.unrouteAll();
	await page.context().unrouteAll();
	await page.context().setOffline(false);
	await page
		.evaluate(() => {
			localStorage.removeItem('lt_keep_queue');
			localStorage.removeItem('lt_action_queue');
		})
		.catch(() => {});
});

test.afterAll(async () => {
	// clean up test data so later specs in the same shard see a clean Trash and calendar
	await page.unrouteAll().catch(() => {});
	await page
		.context()
		.unrouteAll()
		.catch(() => {});
	await page
		.context()
		.setOffline(false)
		.catch(() => {});
	const origin = new URL(page.url()).origin;
	const headers = { Origin: origin };
	for (const id of createdKeep) {
		await page.request.patch(`/api/keep/notes/${id}`, { headers, data: { trashed: true } }).catch(() => {});
		await page.request.delete(`/api/keep/notes/${id}`, { headers }).catch(() => {});
	}
	// also remove any PR869-* notes created during tests (e.g. Save as new note, #739, #843)
	for (const scope of ['active', 'trash']) {
		const res = await page.request.get(`/api/keep/notes?scope=${scope}`).catch(() => null);
		const j = (await res?.json().catch(() => null)) as { notes?: { id: string; title: string }[] } | null;
		for (const n of j?.notes ?? []) {
			if (!n.title.startsWith('PR869-') && !n.title.startsWith('IdemNote-')) continue;
			if (scope === 'active') {
				await page.request
					.patch(`/api/keep/notes/${n.id}`, { headers, data: { trashed: true } })
					.catch(() => {});
			}
			await page.request.delete(`/api/keep/notes/${n.id}`, { headers }).catch(() => {});
		}
	}
	for (const id of createdItems) {
		await page.request.delete(`/api/items/${id}`, { headers }).catch(() => {});
	}
	for (const id of createdBlocks) {
		await page.request.delete(`/api/blocks/${id}`, { headers }).catch(() => {});
	}
	for (const id of createdPages) {
		await page.request.delete(`/api/pages/${id}`, { headers }).catch(() => {});
	}
	await page.context().close();
});

async function waitSW(p: Page) {
	await p.evaluate(async () => {
		await navigator.serviceWorker?.ready;
	});
}

test('#664: offline Keep edit of a note trashed elsewhere stays on device marked Couldnt sync and can be saved as new note', async () => {
	const title = `PR869-664-${Date.now().toString(36)}`;
	const precious = 'precious offline text 664';
	await page.goto('/notes');
	const made = await page.evaluate(async (t) => {
		const r = await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'initial body' }),
		});
		return ((await r.json()) as { note: { id: string; revision: number } }).note;
	}, title);

	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).locator('button.open').click();
	const dlg = page.getByRole('dialog');
	await expect(dlg).toBeVisible();

	await page.context().setOffline(true);
	await dlg.locator('textarea.body').fill(precious);
	await expect(dlg.locator('.state')).toContainText('Offline');

	// another client trashes the note while we are offline
	const origin = new URL(page.url()).origin;
	const trashRes = await page.request.patch(`/api/keep/notes/${made.id}`, {
		headers: { Origin: origin },
		data: { trashed: true, revision: made.revision },
	});
	expect(trashRes.status()).toBe(200);

	// reconnect -> flush gets 404, must NOT drop or say Saved
	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText("Couldn't sync", { timeout: 15_000 });
	await expect(dlg.locator('.state')).not.toHaveText('Saved');
	await expect(dlg).toContainText("Couldn't sync");

	// user can save the refused text as a new note
	const saveNewBtn = dlg.getByRole('button', { name: /save as new note/i });
	await expect(saveNewBtn).toBeVisible();
	await saveNewBtn.click();
	await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 10_000 });

	// verify the text is now safely on the server
	const notes = await page.evaluate(async () => {
		const r = await fetch('/api/keep/notes?scope=active');
		return ((await r.json()) as { notes: { body: string }[] }).notes;
	});
	expect(notes.some((n) => n.body.includes(precious))).toBe(true);
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();
});

test('#664: closing a refused Couldnt sync note keeps failed=true without retrying, and Delete discards the local card', async () => {
	const title = `PR869-664-del-${Date.now().toString(36)}`;
	await page.goto('/notes');
	const made = await page.evaluate(async (t) => {
		const r = await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'initial body' }),
		});
		return ((await r.json()) as { note: { id: string; revision: number } }).note;
	}, title);

	await page.goto('/notes');
	await page.locator('article.note', { hasText: title }).locator('button.open').click();
	const dlg = page.getByRole('dialog');
	await expect(dlg).toBeVisible();

	await page.context().setOffline(true);
	await dlg.locator('textarea.body').fill('refused text to close then delete');
	await expect(dlg.locator('.state')).toContainText('Offline');

	const origin = new URL(page.url()).origin;
	const trashRes = await page.request.patch(`/api/keep/notes/${made.id}`, {
		headers: { Origin: origin },
		data: { trashed: true, revision: made.revision },
	});
	expect(trashRes.status()).toBe(200);

	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText("Couldn't sync", { timeout: 15_000 });
	await expect(dlg).toContainText("Couldn't sync");

	// Close without saving as new note: no discard confirm prompt, stays failed:true, no Waiting to sync badge
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(dlg).toBeHidden();
	const qAfterClose = await page.evaluate(() => JSON.parse(localStorage.getItem('lt_keep_queue') ?? '[]'));
	expect(qAfterClose).toHaveLength(1);
	expect(qAfterClose[0]?.failed).toBe(true);
	await expect(page.locator('.offline')).toBeHidden();

	// Reopen the refused card from /notes: server-only buttons disabled, Delete discards the local failed entry
	await page.goto('/notes');
	const card = page.locator('article.note', { hasText: title });
	await expect(card).toContainText("Couldn't sync");
	await card.locator('button.open').click();
	await expect(dlg.getByRole('button', { name: 'Share…' })).toBeDisabled();
	await expect(dlg.getByRole('button', { name: 'Duplicate' })).toBeDisabled();
	await expect(dlg.getByRole('button', { name: 'Archive' })).toBeDisabled();
	await dlg.getByRole('button', { name: /^delete$/i }).click();
	await expect(dlg).toBeHidden();
	await expect(page.locator('.toast')).toContainText(/Deleted offline draft/i);
	const qAfterDel = await page.evaluate(() => localStorage.getItem('lt_keep_queue'));
	expect(qAfterDel).toBeNull();
});

test('#739: Delete on a queued offline Keep note that synced while open moves it to Trash', async () => {
	const title = `PR869-739-${Date.now().toString(36)}`;
	await page.goto('/notes');
	await page.context().setOffline(true);

	await page.getByRole('button', { name: /new note/i }).click();
	const dlg = page.getByRole('dialog');
	await dlg.locator('input.title').fill(title);
	await dlg.locator('textarea.body').fill('offline body 739');
	await expect(dlg.locator('.state')).toContainText('Offline');
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();

	// reopen queued note while offline
	await page.locator('article.note', { hasText: title }).locator('button.open').click();
	await expect(dlg.locator('input.title')).toHaveValue(title);

	// go back online and wait for it to sync while open
	await page.context().setOffline(false);
	await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 15_000 });

	// Delete in the still-open editor -> must trash on server
	await dlg.getByRole('button', { name: /^delete$/i }).click();
	await expect(dlg).toBeHidden();

	const trash = await page.evaluate(async () => {
		const r = await fetch('/api/keep/notes?scope=trash');
		return ((await r.json()) as { notes: { title: string }[] }).notes;
	});
	expect(trash.some((n) => n.title === title)).toBe(true);
});

test('#758: offline tick of a repeating occurrence survives reload and second tick queues done', async () => {
	const title = `PR869-758-${Date.now().toString(36)}`;
	await page.goto('/today');
	const itemId = await page.evaluate(async (t) => {
		const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
		const r = await fetch('/api/items', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, date: today, time: '09:00', rrule: 'FREQ=DAILY' }),
		});
		return ((await r.json()) as { item: { id: string } }).item.id;
	}, title);
	createdItems.push(itemId);

	await waitSW(page);
	await page.goto('/today');
	const row = page.locator('.ent', { hasText: title }).first();
	await expect(row).toBeVisible();

	await page.context().setOffline(true);
	await row.locator('button.sq').click();
	await expect(row.locator('button.sq')).toHaveAttribute('aria-label', /In progress/);

	await page.reload();
	const row2 = page.locator('.ent', { hasText: title }).first();
	await expect(row2).toBeVisible();
	await expect(row2.locator('button.sq')).toHaveAttribute('aria-label', /In progress/);

	// second tick must advance to done
	await row2.locator('button.sq').click();
	await expect(row2.locator('button.sq')).toHaveAttribute('aria-label', /Completed/);
	// the row shows the tick at once; it is queued only when the request has failed
	await expect
		.poll(() =>
			page.evaluate(() => JSON.parse(localStorage.getItem('lt_action_queue') ?? '[]')[0]?.payload?.status),
		)
		.toBe('done');

	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText(/synced/i, { timeout: 15_000 });
});

test('#773: server unreachable while device stays online shows the offline badge on cached Today', async () => {
	await page.goto('/today');
	await waitSW(page);
	await page.goto('/today');
	await expect(page.locator('.offline')).toBeHidden();

	// Abort network requests while navigator.onLine stays true (simulates server down / adb reverse removed)
	await page.context().route('**/*', (route) => {
		const url = route.request().url();
		if (url.includes('/_app/immutable/')) return route.continue();
		return route.abort('failed');
	});
	try {
		await page.reload();
		await expect(page.locator('.offline')).toBeVisible({ timeout: 10_000 });
		await expect(page.locator('.offline')).toContainText(/Offline/i);
		// #773: a spurious OS online event while the server is still unreachable must NOT hide the offline badge
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await page.waitForTimeout(400);
		await expect(page.locator('.offline')).toBeVisible();
		await expect(page.locator('.offline')).toContainText(/Offline/i);
	} finally {
		await page.context().unrouteAll();
	}
});

test('#803: failed Markdown export shows an error toast and never downloads stale cached export', async () => {
	const title = `PR869-803-${Date.now().toString(36)}`;
	await page.goto('/pages');
	const pg = await page.evaluate(async (t) => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t }),
		});
		const p = ((await r.json()) as { page: { id: string; revision: number } }).page;
		await fetch(`/api/pages/${p.id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: p.revision,
				doc: {
					type: 'doc',
					content: [{ type: 'paragraph', content: [{ type: 'text', text: 'FIRST VERSION' }] }],
				},
			}),
		});
		return p;
	}, title);
	createdPages.push(pg.id);

	await page.goto(`/pages/${pg.id}`);
	await waitSW(page);
	await page.reload();

	// export once online
	const dl1P = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Page menu' }).click();
	await page.getByRole('menuitem', { name: /Export/i }).click();
	const dl1 = await dl1P;
	expect(readFileSync(await dl1.path(), 'utf8')).toContain('FIRST VERSION');

	// update page to SECOND VERSION
	await page.evaluate(async (id) => {
		const cur = (await (await fetch(`/api/pages/${id}`)).json()) as { page: { revision: number } };
		await fetch(`/api/pages/${id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: cur.page.revision,
				doc: {
					type: 'doc',
					content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SECOND VERSION' }] }],
				},
			}),
		});
	}, pg.id);
	await page.reload();

	// abort export request -> must fail with error toast, NOT download FIRST VERSION
	const cachedExport = await page.evaluate(async (id) => {
		const c = await caches.open('lt-data-v1');
		return !!(await c.match(`/api/pages/${id}/export`));
	}, pg.id);
	expect(cachedExport).toBe(false);
	// in the page: Playwright's routes miss some requests the service worker lets through (2 of 20)
	await page.evaluate(() => {
		const real = window.fetch;
		window.fetch = (url, opts) =>
			String(url).includes('/export') ? Promise.reject(new TypeError('Failed to fetch')) : real(url, opts);
	});
	try {
		const dl2P = page.waitForEvent('download', { timeout: 3000 }).catch(() => null);
		await page.getByRole('button', { name: 'Page menu' }).click();
		await page.getByRole('menuitem', { name: /Export/i }).click();
		const dl2 = await dl2P;
		expect(dl2).toBeNull();
		await expect(page.locator('.toast[role=alert]')).toBeVisible();
		await expect(page.locator('.toast')).not.toContainText('Exported');
	} finally {
		await page.reload();
	}
});

test('#818: queued edit on existing Keep note is shown after offline reload and further edits keep it', async () => {
	const title = `PR869-818-${Date.now().toString(36)}`;
	await page.goto('/notes');
	const made = await page.evaluate(async (t) => {
		const r = await fetch('/api/keep/notes', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: t, body: 'ORIGINAL BODY 818' }),
		});
		return ((await r.json()) as { note: { id: string } }).note;
	}, title);

	await waitSW(page);
	await page.goto('/notes');
	const card = page.locator('article.note', { hasText: title });
	await expect(card).toBeVisible();
	await card.locator('button.open').click();
	const dlg = page.getByRole('dialog');

	await page.context().setOffline(true);
	await dlg.locator('textarea.body').fill('FIRST OFFLINE EDIT 818');
	await expect(dlg.locator('.state')).toContainText('Offline');
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();

	// reload /notes while offline -> card must show FIRST OFFLINE EDIT 818 and Waiting to sync
	await page.reload();
	const card2 = page.locator('article.note', { hasText: title });
	await expect(card2).toContainText('FIRST OFFLINE EDIT 818');
	await expect(card2).toContainText('Waiting to sync');

	// reopen offline -> editor must show FIRST OFFLINE EDIT 818 and offline state
	await card2.locator('button.open').click();
	await expect(dlg.locator('textarea.body')).toHaveValue('FIRST OFFLINE EDIT 818');
	await expect(dlg.locator('.state')).toContainText('Offline');

	// append second edit and reconnect -> both edits synced
	await dlg.locator('textarea.body').fill('FIRST OFFLINE EDIT 818 + SECOND');
	await expect(dlg.locator('.state')).toContainText('Offline');
	await page.context().setOffline(false);
	await expect(dlg.locator('.state')).toHaveText('Saved', { timeout: 15_000 });

	const finalNote = await page.evaluate(async (id) => {
		const r = await fetch(`/api/keep/notes/${id}`);
		return ((await r.json()) as { note: { body: string } }).note;
	}, made.id);
	expect(finalNote.body).toBe('FIRST OFFLINE EDIT 818 + SECOND');
	await dlg.getByRole('button', { name: 'Close', exact: true }).click();
});

test('#843 & #577/#308: replaying a queued Keep PATCH and quickadd POST with the same X-Idempotency-Key never duplicates', async () => {
	await page.goto('/notes');
	const suf = Date.now().toString(36);
	const res = await page.evaluate(async (s) => {
		const created = await (
			await fetch('/api/keep/notes', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: `IdemNote-${s}`, body: 'v1' }),
			})
		).json();
		const id = created.note.id;
		const rev = created.note.revision;
		const editedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
		const headers = { 'content-type': 'application/json', 'x-idempotency-key': `op-keep-${s}` };
		const p1 = await fetch(`/api/keep/notes/${id}`, {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ body: 'v2-idem', revision: rev, editedAt }),
		});
		const p2 = await fetch(`/api/keep/notes/${id}`, {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ body: 'v2-idem', revision: rev, editedAt }),
		});

		const qaHeaders = { 'content-type': 'application/json', 'x-idempotency-key': `op-qa-${s}` };
		const q1 = await fetch('/api/quickadd', {
			method: 'POST',
			headers: qaHeaders,
			body: JSON.stringify({ text: `IdemBlock-${s} 10am to 11am` }),
		});
		const q2 = await fetch('/api/quickadd', {
			method: 'POST',
			headers: qaHeaders,
			body: JSON.stringify({ text: `IdemBlock-${s} 10am to 11am` }),
		});
		return {
			p1: p1.status,
			p2: p2.status,
			q1: q1.status,
			q2: q2.status,
			b1: (await q1.json()).block?.id,
			b2: (await q2.json()).block?.id,
		};
	}, suf);
	expect(res.p1).toBe(200);
	expect(res.p2).toBe(200);
	expect(res.q1).toBe(201);
	expect(res.q2).toBe(201);
	expect(res.b1).toBeTruthy();
	expect(res.b1).toBe(res.b2);
	if (res.b1) createdBlocks.push(res.b1);
});

test('#277: dragging a planner block offline queues the move, keeps it on reload, and syncs on reconnect', async () => {
	const label = `PR869-277-${Date.now().toString(36)}`;
	await page.goto('/');
	const today = await page.evaluate(() =>
		new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()),
	);
	const block = await page.evaluate(
		async ({ l, d }) => {
			const r = await fetch('/api/blocks', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					label: l,
					startAt: `${d}T02:00:00Z`, // 10:00 KL
					endAt: `${d}T03:00:00Z`, // 11:00 KL
				}),
			});
			return ((await r.json()) as { block: { id: string; startAt: string } }).block;
		},
		{ l: label, d: today },
	);
	createdBlocks.push(block.id);

	await waitSW(page);
	await page.goto('/');
	const blk = page.locator('.blk', { hasText: label }).first();
	await expect(blk).toBeVisible();
	const beforeBox = await blk.boundingBox();
	expect(beforeBox).not.toBeNull();

	await page.context().setOffline(true);
	// drag down by ~48px (1 hour)
	await page.mouse.move(beforeBox!.x + beforeBox!.width / 2, beforeBox!.y + beforeBox!.height / 2);
	await page.mouse.down();
	await page.mouse.move(beforeBox!.x + beforeBox!.width / 2, beforeBox!.y + beforeBox!.height / 2 + 48, {
		steps: 6,
	});
	await page.mouse.up();

	await expect(page.locator('.toast')).toContainText(/Waiting to sync/i);
	const q = await page.evaluate(() => JSON.parse(localStorage.getItem('lt_action_queue') ?? '[]'));
	expect(q.some((o: { path: string }) => o.path.includes(block.id))).toBe(true);

	// reload while still offline -> block stays at the moved position
	const movedBox = await blk.boundingBox();
	expect(movedBox!.y).toBeGreaterThan(beforeBox!.y + 20);
	await page.reload();
	const reloadedBlk = page.locator('.blk', { hasText: label }).first();
	await expect(reloadedBlk).toBeVisible();
	const reloadedBox = await reloadedBlk.boundingBox();
	expect(Math.abs(reloadedBox!.y - movedBox!.y)).toBeLessThanOrEqual(4);

	// reconnect -> syncs new time to server
	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText(/synced/i, { timeout: 15_000 });
	const afterStart = await page.evaluate(
		async ({ id, d }) => {
			const next = new Date(`${d}T12:00:00Z`);
			next.setUTCDate(next.getUTCDate() + 1);
			const to = next.toISOString().slice(0, 10);
			const r = await fetch(`/api/calendar?from=${d}&to=${to}`);
			const cal = (await r.json()) as { blocks?: { id: string; startAt: string }[] };
			return cal.blocks?.find((b) => b.id === id)?.startAt;
		},
		{ id: block.id, d: today },
	);
	expect(afterStart).toBeTruthy();
	expect(afterStart).not.toBe(block.startAt);
});

test('#277: dragging a block offline on /week keeps the moved time across an offline reload', async () => {
	const label = `PR869-277-wk-${Date.now().toString(36)}`;
	await page.goto('/week');
	const today = await page.evaluate(() =>
		new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()),
	);
	const block = await page.evaluate(
		async ({ l, d }) => {
			const r = await fetch('/api/blocks', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					label: l,
					// an hour the tests above leave empty: beside their blocks this one is a third as wide,
					// and the point that is dragged from falls on its delete ×
					startAt: `${d}T06:00:00Z`, // 14:00 KL
					endAt: `${d}T07:00:00Z`, // 15:00 KL
				}),
			});
			return ((await r.json()) as { block: { id: string; startAt: string } }).block;
		},
		{ l: label, d: today },
	);
	createdBlocks.push(block.id);

	await waitSW(page);
	await page.goto('/week');
	const ev = page.locator('.fc-event', { hasText: label }).first();
	await expect(ev).toBeVisible();
	await ev.scrollIntoViewIfNeeded();
	await page.evaluate(() =>
		document.fonts.ready.then(
			() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
		),
	);
	const beforeBox = await ev.boundingBox();
	expect(beforeBox).not.toBeNull();

	const dragX = beforeBox!.x + beforeBox!.width * 0.6;
	const dragY = beforeBox!.y + beforeBox!.height * 0.7; // under the × at the top

	await page.context().setOffline(true);
	await page.mouse.move(dragX, dragY);
	await page.mouse.down();
	await page.mouse.move(dragX, dragY + 60, {
		steps: 8,
	});
	await page.mouse.up();

	await expect(page.locator('.toast')).toContainText(/Waiting to sync/i);
	const movedBox = await ev.boundingBox();
	expect(movedBox!.y).toBeGreaterThan(beforeBox!.y + 20);

	// reload /week while still offline -> block must stay at the queued time
	await page.reload();
	const reloadedEv = page.locator('.fc-event', { hasText: label }).first();
	await expect(reloadedEv).toBeVisible();
	const reloadedBox = await reloadedEv.boundingBox();
	expect(Math.abs(reloadedBox!.y - movedBox!.y)).toBeLessThanOrEqual(6);

	await page.context().setOffline(false);
	await expect(page.locator('.toast')).toContainText(/synced/i, { timeout: 15_000 });
});

test('#630: submitting Settings > Users offline shows an error toast and stays in the app', async () => {
	await page.goto('/settings/users');
	await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();

	await page.context().setOffline(true);
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.locator('.toast')).toContainText(/offline/i);
	await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
	await page.context().setOffline(false);
});
