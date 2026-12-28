// PR 870: typing in a Keep note is never interrupted or lost (#740 #729 #681 #760).
import { expect, test, type Page } from '@playwright/test';
import * as k from '../keep-editor-helpers';

let noErrors: () => void;
test.beforeEach(async ({ page }) => {
	noErrors = await k.start(page);
});
test.afterAll(async ({ browser }, info) => k.cleanup(browser, info));

const box = (page: Page, i: number) => k.editor(page).locator('.items li').nth(i).getByRole('checkbox');
const del = (page: Page, text: string) =>
	k
		.editor(page)
		.getByRole('button', { name: `Delete ${text}`, exact: true })
		.click();
const toggle = (page: Page, name: 'Checklist' | 'Plain text') =>
	k.editor(page).getByRole('button', { name, exact: true }).click();
const add = (page: Page) => k.editor(page).getByRole('button', { name: '+ List item' }).click();
async function newChecklist(page: Page, t: string) {
	await page.goto('/notes?new');
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
}

/** with rows one, two, three on screen: insert, move, indent, tick, delete */
async function reshape(page: Page) {
	const r = k.rows(page);
	await r.nth(0).press('Enter');
	await page.keyboard.type('new');
	await r.nth(2).press('Alt+ArrowUp'); // one two new three
	await r.nth(2).press('Tab'); // new under two
	await box(page, 3).check();
	await r.nth(0).focus();
	await del(page, 'one');
}
/** what is left, with '!' typed into 'new' as the reply landed */
const RESHAPED = ['two', '> new!', '[x] three'];

test('#740: a row new to the server keeps focus and every letter across the save', async ({ page }) => {
	const t = k.title('740');
	await newChecklist(page, t);
	await page.keyboard.type('alpha ');
	await k.saved(page);
	await page.keyboard.type('bravo');
	await expect(k.rows(page).first()).toBeFocused();
	await expect(k.rows(page).first()).toHaveValue('alpha bravo');
	await k.both(page, await k.findId(page, t), ['alpha bravo']);
	// and on an existing note: a row added later, new to the server
	await k.rows(page).first().press('Enter');
	await page.keyboard.type('char');
	await k.saved(page);
	await page.keyboard.type('lie');
	await expect(k.rows(page).nth(1)).toBeFocused();
	await k.both(page, await k.findId(page, t), ['alpha bravo', 'charlie']);
	noErrors();
});

test('#729: rows edited while a save is held keep their text, tick and parent (two saves in a row)', async ({
	page,
}) => {
	const id = await k.checklist(page, ['one', 'two']);
	let h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(1).press('Enter');
	await page.keyboard.type('three'); // new row, in the held save
	await h.held;
	await reshape(page);
	await k.rows(page).nth(1).press('End'); // still typing in 'new' when the reply lands
	h.release();
	await k.saved(page);
	await page.keyboard.type('!');
	await k.both(page, id, RESHAPED);

	h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(2).press('Enter');
	await page.keyboard.type('four');
	await h.held;
	await k.rows(page).nth(0).press('Enter');
	await page.keyboard.type('mid');
	await box(page, 0).check();
	h.release();
	await k.both(page, id, ['[x] two', '> new!', 'mid', '[x] three', 'four']);
	noErrors();
});

test('#729: rows edited while the first save (create) is held', async ({ page }) => {
	const t = k.title('post');
	const h = await k.hold(page, 'POST');
	await newChecklist(page, t);
	await page.keyboard.type('one');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two');
	await page.keyboard.press('Enter');
	await page.keyboard.type('three');
	await h.held;
	await reshape(page);
	await k.rows(page).nth(1).press('End'); // still typing in 'new' when the reply lands
	h.release();
	await k.saved(page);
	await page.keyboard.type('!');
	await k.both(page, await k.findId(page, t), RESHAPED);
	noErrors();
});

test('#729: Undo of a row deleted during a held save brings it back', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo', 'charlie']);
	const h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(2).press('Enter');
	await page.keyboard.type('delta');
	await h.held;
	await k.rows(page).nth(1).focus();
	await del(page, 'bravo');
	h.release();
	await k.both(page, id, ['alpha', 'charlie', 'delta']);
	await k.undo(page);
	await k.both(page, id, ['alpha', 'bravo', 'charlie', 'delta']);
	noErrors();
});

test('#729: a drag goes on when a save lands in the middle of it', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo']);
	const h = await k.hold(page, 'PATCH');
	await k.rows(page).nth(1).press('Enter');
	await page.keyboard.type('new');
	await h.held;
	const lis = k.editor(page).locator('.items li');
	const grip = (await lis.nth(2).locator('.grip').boundingBox())!;
	const x = grip.x + grip.width / 2;
	await page.mouse.move(x, grip.y + grip.height / 2);
	await page.mouse.down();
	h.release();
	await k.saved(page);
	for (const i of [1, 0]) {
		const to = (await lis.nth(i).boundingBox())!;
		await page.mouse.move(x, to.y + to.height / 2, { steps: 4 });
	}
	await page.mouse.up();
	await k.both(page, id, ['new', 'alpha', 'bravo']);
	noErrors();
});

test('#681: a 1500-letter line becomes rows the server accepts', async ({ page }) => {
	const body = 'abcdefghij'.repeat(150);
	const id = await k.makeNote(page, { type: 'text', title: k.title('long'), body });
	await k.openNote(page, id);
	await toggle(page, 'Checklist');
	await k.both(page, id, [body.slice(0, 1000), body.slice(1000)]);
	noErrors();
});

test('#681: an emoji at the split stays whole', async ({ page }) => {
	const id = await k.makeNote(page, {
		type: 'text',
		title: k.title('emoji'),
		body: 'a'.repeat(999) + '😀' + 'b'.repeat(10),
	});
	await k.openNote(page, id);
	await toggle(page, 'Checklist');
	await k.both(page, id, ['a'.repeat(999), '😀' + 'b'.repeat(10)]);
	noErrors();
});

test('#681: 501 lines are refused with a message and nothing changes', async ({ page }) => {
	const body = Array.from({ length: 501 }, (_, i) => `line ${i}`).join('\n');
	const id = await k.makeNote(page, { type: 'text', title: k.title('501'), body });
	await k.openNote(page, id);
	await toggle(page, 'Checklist');
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.editor(page).locator('textarea.body')).toHaveValue(body);
	await expect(k.rows(page)).toHaveCount(0);
	await expect(k.state(page)).toHaveText('');
	noErrors();
});

test('#681: a checklist over 20,000 letters stays a checklist, with a message', async ({ page }) => {
	const texts = Array.from({ length: 21 }, () => 'x'.repeat(1000));
	await k.checklist(page, texts);
	await toggle(page, 'Plain text');
	await expect(page.locator('.toast')).toContainText('20,000');
	await expect(k.rows(page)).toHaveCount(21);
	await expect(k.editor(page).locator('textarea.body')).toHaveCount(0);
	await expect(k.state(page)).toHaveText('');
	noErrors();
});

test('#681: a 501st row is not added, with a message', async ({ page }) => {
	await k.checklist(
		page,
		Array.from({ length: 500 }, (_, i) => `r${i}`),
	);
	await add(page);
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.rows(page)).toHaveCount(500);
	noErrors();
});

test('#760: Undo in plain text that would pass 20,000 letters is refused, with a message', async ({
	page,
}) => {
	const long = [...Array.from({ length: 19 }, () => 'x'.repeat(1000)), 'y'.repeat(900)];
	const id = await k.checklist(page, [...long, 'z'.repeat(900)]);
	await k.rows(page).nth(20).focus();
	await del(page, 'z'.repeat(900));
	await toggle(page, 'Plain text');
	await k.saved(page);
	await k.undo(page);
	await expect(page.locator('.toast')).toContainText('20,000');
	await expect(k.editor(page).locator('textarea.body')).toHaveValue(long.join('\n'));
	await expect(k.state(page)).toHaveText('Saved');
	expect((await k.api(page, 'GET', `/api/keep/notes/${id}`)).note.body).toBe(long.join('\n'));
	noErrors();
});

test('#760: Undo that would pass 500 rows is refused, with a message', async ({ page }) => {
	await k.checklist(
		page,
		Array.from({ length: 500 }, (_, i) => `r${i}`),
	);
	await k.rows(page).nth(1).focus();
	await del(page, 'r1');
	await add(page);
	await k.undo(page);
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.rows(page)).toHaveCount(500);
	// the message still offers Undo: make room, then the row comes back
	await k.rows(page).last().focus();
	await page.keyboard.press('Backspace');
	await expect(k.rows(page)).toHaveCount(499);
	await k.undo(page);
	await expect(k.rows(page)).toHaveCount(500);
	await expect(k.rows(page).nth(1)).toHaveValue('r1');
	await k.saved(page);
	noErrors();
});

test('#760: the 500 row limit on Undo counts the children of the deleted row', async ({ page }) => {
	const id = await k.checklist(
		page,
		Array.from({ length: 500 }, (_, i) => `r${i}`),
	);
	await k.rows(page).nth(2).press('Tab'); // r2 under r1
	await k.saved(page);
	await k.rows(page).nth(1).focus();
	await del(page, 'r1'); // takes r2 along
	await add(page); // 499 rows
	await k.undo(page);
	await expect(page.locator('.toast')).toContainText('500 rows');
	await expect(k.rows(page)).toHaveCount(499);
	await k.saved(page);
	await expect.poll(async () => (await k.stored(page, id)).length).toBe(499);
	noErrors();
});

test('#760: Undo in plain text puts the line back at its old place', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo', 'charlie']);
	await k.rows(page).nth(1).focus();
	await del(page, 'bravo');
	await toggle(page, 'Plain text');
	await k.undo(page);
	const body = k.editor(page).locator('textarea.body');
	await expect(body).toHaveValue('alpha\nbravo\ncharlie');
	await k.saved(page);
	await expect
		.poll(async () => (await k.api(page, 'GET', `/api/keep/notes/${id}`)).note.body)
		.toBe('alpha\nbravo\ncharlie');
	noErrors();
});

test('#760: Undo after switching to plain text and back', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo', 'charlie']);
	await k.rows(page).nth(1).focus();
	await del(page, 'bravo');
	await toggle(page, 'Plain text');
	await toggle(page, 'Checklist');
	await k.undo(page);
	await k.both(page, id, ['alpha', 'bravo', 'charlie']);
	noErrors();
});

test('#760: a nested row whose parent is gone comes back at the top level', async ({ page }) => {
	const id = await k.checklist(page, ['parent', 'child']);
	await k.rows(page).nth(1).press('Tab');
	await k.both(page, id, ['parent', '> child']);
	await del(page, 'child');
	await toggle(page, 'Plain text');
	await toggle(page, 'Checklist');
	await k.undo(page);
	await k.both(page, id, ['parent', 'child']);
	noErrors();
});

test('a checklist written offline, closed, opened again takes a new row and syncs', async ({ page }) => {
	const t = k.title('offline');
	await page.goto('/notes?new');
	await expect(k.editor(page)).toBeVisible();
	// let the page finish loading first: a chunk or the app shell still on its way would fail offline
	await page.evaluate(() => navigator.serviceWorker?.ready.then(() => null));
	await page.waitForLoadState('networkidle');
	await page.context().setOffline(true);
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
	await page.keyboard.type('one');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two');
	await expect(k.state(page)).toContainText('Offline');
	await k.editor(page).getByRole('button', { name: 'Close', exact: true }).click();
	await page.locator('article.note', { hasText: t }).locator('button.open').click();
	await expect(k.rows(page)).toHaveCount(2);
	await add(page);
	await page.keyboard.type('three');
	await expect.poll(() => k.onScreen(page)).toEqual(['one', 'two', 'three']);
	await expect(k.state(page)).toContainText('Offline');
	await page.context().setOffline(false);
	await k.saved(page);
	await expect
		.poll(async () => await k.stored(page, await k.findId(page, t)))
		.toEqual(['one', 'two', 'three']);
	await k.rows(page).nth(2).press('End');
	await page.keyboard.type('!');
	await k.both(page, await k.findId(page, t), ['one', 'two', 'three!']);
	noErrors();
});

test('a row moved out of its group takes the rows shown under it along, and the note saves', async ({
	page,
}) => {
	const id = await k.checklist(page, ['p', 'c1', 'c2']);
	const r = k.rows(page);
	await r.nth(1).press('Tab');
	await r.nth(2).press('Tab');
	await k.both(page, id, ['p', '> c1', '> c2']);
	await r.nth(1).press('Shift+Tab');
	await k.both(page, id, ['p', 'c1', '> c2']);
	await r.nth(1).press('Alt+ArrowUp');
	await k.both(page, id, ['c1', '> c2', 'p']);
	noErrors();
});

test('text typed while "Save as new note" runs is saved', async ({ page }) => {
	const id = await k.checklist(page, ['alpha', 'bravo']);
	await page.context().setOffline(true);
	await k.rows(page).nth(0).fill('alpha 2');
	await expect(k.state(page)).toContainText('Offline');
	// before going online: a quick sync must not get through first
	await page.route(`**/api/keep/notes/${id}`, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not found"}' })
			: route.fallback(),
	);
	await page.context().setOffline(false);
	await page.evaluate(() => dispatchEvent(new Event('online')));
	const again = k.editor(page).getByRole('button', { name: 'Save as new note' });
	await expect(again).toBeVisible();
	const h = await k.hold(page, 'POST');
	const made = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith('/api/keep/notes'),
	);
	await again.click();
	await h.held;
	await k.rows(page).nth(0).press('End');
	await page.keyboard.type(' late');
	await page.waitForTimeout(800); // the autosave timer has fired
	h.release();
	const fresh = ((await (await made).json()) as { note: { id: string } }).note.id;
	expect(fresh).not.toBe(id);
	await k.both(page, fresh, ['alpha 2 late', 'bravo']);
	noErrors();
});

test('Undo after closing and opening the note again: the open note shows the row and still saves', async ({
	page,
}) => {
	const id = await k.checklist(page, ['a', 'b', 'c']);
	await k.rows(page).nth(1).focus();
	await del(page, 'b');
	await k.saved(page);
	await k.editor(page).getByRole('button', { name: 'Close', exact: true }).click();
	await expect(k.editor(page)).toBeHidden();
	const { title } = (await k.api(page, 'GET', `/api/keep/notes/${id}`)).note;
	await page.getByRole('button', { name: `Open note ${title}` }).click();
	await expect(k.rows(page)).toHaveCount(2);
	await k.undo(page);
	await expect.poll(() => k.onScreen(page)).toEqual(['a', 'b', 'c']);
	await k.rows(page).nth(2).press('End');
	await page.keyboard.type(' later');
	await k.both(page, id, ['a', 'b', 'c later']);
	noErrors();
});

test('Undo puts the row under the row it followed, also with new rows above', async ({ page }) => {
	const id = await k.checklist(page, ['a', 'b', 'c']);
	await k.rows(page).nth(2).focus();
	await del(page, 'c');
	await k.rows(page).nth(0).press('Enter');
	await page.keyboard.type('new');
	await k.undo(page);
	await k.both(page, id, ['a', 'new', 'b', 'c']);
	noErrors();
});

// ---------- Undo from an editor that was closed since ----------
const close = async (page: Page) => {
	await k.editor(page).getByRole('button', { name: 'Close', exact: true }).click();
	await expect(k.editor(page)).toBeHidden();
};
const reopen = async (page: Page, t: string) => {
	await page.locator('article.note', { hasText: t }).locator('button.open').click();
	await expect(k.editor(page)).toBeVisible();
};
const append = async (page: Page, i: number, text: string) => {
	await k.rows(page).nth(i).press('End');
	await page.keyboard.type(text);
};
/** a,b,c made, loaded far enough to go offline; returns its id and title */
async function abc(page: Page) {
	const id = await k.checklist(page, ['a', 'b', 'c']);
	const t = (await k.api(page, 'GET', `/api/keep/notes/${id}`)).note.title;
	await page.evaluate(() => navigator.serviceWorker?.ready.then(() => null));
	await page.waitForLoadState('networkidle');
	return { id, t };
}
async function delB(page: Page) {
	await k.rows(page).nth(1).focus();
	await del(page, 'b');
}
/** delete b, close, open again */
async function deletedAndReopened(page: Page, offline = false) {
	const note = await abc(page);
	await page.context().setOffline(offline);
	await delB(page);
	if (offline) await expect(k.state(page)).toContainText('Offline');
	else await k.saved(page);
	await close(page);
	await reopen(page, note.t);
	await expect(k.rows(page)).toHaveCount(2);
	return note;
}

test('closed editor Undo while the reopened one has unsaved typing: both kept', async ({ page }) => {
	const { id } = await deletedAndReopened(page);
	await append(page, 1, ' N');
	await k.undo(page);
	await k.both(page, id, ['a', 'b', 'c N']);
	noErrors();
});

test('closed editor Undo offline: the reopened editor keeps its new text', async ({ page }) => {
	const { id } = await deletedAndReopened(page, true);
	await append(page, 1, ' NEWTEXT');
	await page.waitForTimeout(1000); // queued
	await k.undo(page);
	await expect.poll(() => k.onScreen(page)).toEqual(['a', 'b', 'c NEWTEXT']);
	await page.waitForTimeout(1000);
	await page.context().setOffline(false);
	await k.both(page, id, ['a', 'b', 'c NEWTEXT']);
	noErrors();
});

test('closed editor Undo after the reopened one saved: no conflict', async ({ page }) => {
	const { id } = await deletedAndReopened(page);
	await append(page, 1, ' N');
	await k.saved(page);
	await k.undo(page);
	await k.both(page, id, ['a', 'b', 'c N']);
	await expect(page.getByText('changed somewhere else')).toHaveCount(0);
	noErrors();
});

for (const offline of [false, true])
	test(`Undo after closed, opened, edited and closed again${offline ? ', offline' : ''}`, async ({
		page,
	}) => {
		const { id, t } = await deletedAndReopened(page, offline);
		await append(page, 1, ' N');
		if (offline) await page.waitForTimeout(1000);
		else await k.saved(page);
		await close(page);
		await k.undo(page);
		await expect(page.locator('article.note', { hasText: t })).toContainText('b');
		await page.context().setOffline(false);
		// a refresh that fails just as the connection returns makes SvelteKit load the page again
		await expect(async () => expect(await k.stored(page, id)).toEqual(['a', 'b', 'c N'])).toPass({
			timeout: 10_000,
		});
		noErrors();
	});

test('closed editor Undo when the reopened note is plain text now', async ({ page }) => {
	const { id } = await deletedAndReopened(page);
	await toggle(page, 'Plain text');
	const body = k.editor(page).locator('textarea.body');
	await body.press('Control+End');
	await page.keyboard.type(' N');
	await k.undo(page);
	await expect(body).toHaveValue('a\nb\nc N');
	await k.saved(page);
	await expect
		.poll(async () => (await k.api(page, 'GET', `/api/keep/notes/${id}`)).note.body)
		.toBe('a\nb\nc N');
	noErrors();
});

test('closed editor Undo on a note only made offline', async ({ page }) => {
	const t = k.title('local');
	await page.goto('/notes?new');
	await expect(k.editor(page)).toBeVisible();
	await page.evaluate(() => navigator.serviceWorker?.ready.then(() => null));
	await page.waitForLoadState('networkidle');
	await page.context().setOffline(true);
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
	for (const x of ['a', 'b', 'c']) {
		if (x !== 'a') await page.keyboard.press('Enter');
		await page.keyboard.type(x);
	}
	await delB(page);
	await expect(k.state(page)).toContainText('Offline');
	await close(page);
	await reopen(page, t);
	await append(page, 1, ' N');
	await page.waitForTimeout(1000);
	await k.undo(page);
	await expect.poll(() => k.onScreen(page)).toEqual(['a', 'b', 'c N']);
	await page.waitForTimeout(1000);
	await page.context().setOffline(false);
	await k.saved(page);
	await k.both(page, await k.findId(page, t), ['a', 'b', 'c N']);
	noErrors();
});

test('closed editor Undo on a note shared with edit rights', async ({ page, browser }, info) => {
	const other = await k.partner(page, browser, info);
	const id = await k.makeNote(page, {
		type: 'checklist',
		title: k.title('shared'),
		items: ['a', 'b', 'c'].map((text) => ({ text, checked: false, parentId: null })),
	});
	await k.api(page, 'POST', `/api/shares/note/${id}`, { username: other.user, permission: 'edit' });
	const p = other.page;
	await p.goto('/notes?scope=shared');
	await p.locator('article.note button.open').click();
	await delB(p);
	await k.saved(p);
	await close(p);
	await k.undo(p);
	await expect.poll(() => k.stored(page, id)).toEqual(['a', 'b', 'c']);
	await p.context().close();
});

test('Ctrl+Z on a tick box in a note shared with me undoes that tick, not an older change', async ({
	page,
	browser,
}, info) => {
	const other = await k.partner(page, browser, info);
	const id = await k.makeNote(page, {
		type: 'checklist',
		title: k.title('sharedtick'),
		items: [{ text: 'row', checked: false, parentId: null }],
	});
	await k.api(page, 'POST', `/api/shares/note/${id}`, { username: other.user, permission: 'edit' });
	const p = other.page;
	const mine = await k.api<{ item: { id: string } }>(p, 'POST', '/api/items', {
		title: k.title('mine'),
		date: '2027-03-04',
	});
	const undos: string[] = [];
	p.on('request', (r) => r.url().endsWith('/api/undo') && undos.push(r.url()));

	await p.goto('/notes?scope=shared');
	await p.locator('article.note button.open').click();
	const box = p.getByRole('checkbox', { name: 'Done: row' });
	await box.check();
	await k.saved(p);
	await box.press('Control+z');
	await expect(box).not.toBeChecked();
	expect((await p.request.get(`/api/items/${mine.item.id}/view`)).status(), 'my older item').toBe(200);
	expect(undos).toHaveLength(1);
	await p.context().close();
});

/** a,b,c opened from the list; the save that deletes b is held, then Back and the note opened again */
async function backWhileSaving(page: Page, status?: number) {
	const note = await abc(page);
	await close(page);
	await reopen(page, note.t);
	let release = () => {};
	let seen = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const held = new Promise<void>((r) => (seen = r));
	let first = true;
	await page.route(`**/api/keep/notes/${note.id}`, async (route) => {
		if (!first || route.request().method() !== 'PATCH') return route.fallback();
		first = false;
		seen();
		await gate;
		if (status) await route.fulfill({ status, contentType: 'application/json', body: '{"message":"Broke"}' });
		else await route.continue();
	});
	await delB(page);
	await held;
	await page.goBack();
	await expect(k.editor(page)).toBeHidden();
	await reopen(page, note.t);
	await expect(k.rows(page), 'the note as it is being saved').toHaveCount(2);
	await k.undo(page);
	release();
	return note;
}

for (const status of [undefined, 500])
	test(`closed editor Undo while its save is in flight${status ? ' and fails' : ''}: every row once`, async ({
		page,
	}) => {
		const { id } = await backWhileSaving(page, status);
		await k.both(page, id, ['a', 'b', 'c']);
		await append(page, 2, ' later');
		await k.both(page, id, ['a', 'b', 'c later']);
		noErrors();
	});

test('closed editor Undo while the queued deletion is being sent: the row is sent next', async ({ page }) => {
	const { id, t } = await abc(page);
	await page.context().setOffline(true);
	await delB(page);
	await expect(k.state(page)).toContainText('Offline');
	await close(page);
	const h = await k.hold(page, 'PATCH');
	await page.context().setOffline(false);
	await page.evaluate(() => dispatchEvent(new Event('online')));
	await h.held;
	await k.undo(page);
	await expect(page.locator('article.note', { hasText: t })).toContainText('b');
	h.release();
	await expect.poll(() => k.stored(page, id)).toEqual(['a', 'b', 'c']);
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('lt_keep_queue')), { timeout: 10_000 })
		.toBeNull();
	await expect(page.locator('article.note', { hasText: `${t} (offline copy)` })).toHaveCount(0);
	noErrors();
});

test('closed editor Undo offline, the draft already sent by another tab: nothing queued, newer text kept', async ({
	page,
}) => {
	const t = k.title('othertab');
	await page.goto('/notes?new');
	await expect(k.editor(page)).toBeVisible();
	await page.evaluate(() => navigator.serviceWorker?.ready.then(() => null));
	await page.waitForLoadState('networkidle');
	await page.context().setOffline(true);
	await k.editor(page).locator('input.title').fill(t);
	await toggle(page, 'Checklist');
	await add(page);
	for (const x of ['a', 'b', 'c']) {
		if (x !== 'a') await page.keyboard.press('Enter');
		await page.keyboard.type(x);
	}
	await delB(page);
	await expect(k.state(page)).toContainText('Offline');
	await close(page);
	// "another tab": sends the waiting entry, then changes the note
	const [op] = await page.evaluate(() => {
		const q = JSON.parse(localStorage.getItem('lt_keep_queue') ?? '[]');
		localStorage.removeItem('lt_keep_queue');
		return q as { payload: { id: string; items: unknown[] } }[];
	});
	const headers = { origin: new URL(page.url()).origin };
	const id = op!.payload.id;
	expect((await page.request.post('/api/keep/notes', { headers, data: op!.payload })).ok()).toBe(true);
	const newer = `${t} newer`;
	expect((await page.request.patch(`/api/keep/notes/${id}`, { headers, data: { title: newer } })).ok()).toBe(
		true,
	);
	await k.undo(page);
	await expect(page.locator('.toast')).toContainText("Undo again when you're back online.");
	expect(await page.evaluate(() => localStorage.getItem('lt_keep_queue'))).toBeNull();
	await page.context().setOffline(false);
	await k.undo(page);
	await expect.poll(() => k.stored(page, id)).toEqual(['a', 'b', 'c']);
	expect((await k.api(page, 'GET', `/api/keep/notes/${id}`)).note.title).toBe(newer);
	noErrors();
});
