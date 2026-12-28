// PR 870: shared by v4/keep-editor-411.spec.ts (desktop) and phone/keep-editor.spec.ts.
import { expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { PW, signIn } from './phone/helpers';

export type Row = { text: string; checked?: boolean; parentId?: string | null; id?: string };
type Note = { id: string; type: string; title: string; body: string; items: Required<Row>[] };

export const api = <T = { note: Note }>(page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: b ? { 'content-type': 'application/json' } : undefined,
				body: b ? JSON.stringify(b) : undefined,
			});
			if (!r.ok) throw new Error(`${m} ${p} ${r.status} ${await r.text()}`);
			return r.json();
		},
		[m, p, b] as const,
	) as Promise<T>;

let n = 0;
export const title = (what: string) => `K870-${what}-${Date.now().toString(36)}-${++n}`;
export const editor = (page: Page) => page.locator('div.note[role="dialog"]');
export const rows = (page: Page) => editor(page).locator('.items input.it');
export const state = (page: Page) => editor(page).locator('.state');
export const saved = (page: Page) => expect(state(page)).toHaveText('Saved', { timeout: 10_000 });
export const undo = (page: Page) => page.locator('.toast').getByRole('button', { name: 'Undo' }).click();

/** a row as one string: "> " per level of nesting, "[x] " when ticked */
const line = (depth: number, checked: boolean, text: string) =>
	'> '.repeat(depth - 1) + (checked ? '[x] ' : '') + text;
export const onScreen = (page: Page) =>
	editor(page)
		.locator('.items li')
		.evaluateAll((lis) =>
			lis.map((li) => {
				const depth = Math.round(parseFloat((li as HTMLElement).style.paddingLeft || '0') / 22);
				const tick = li.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked;
				const text = li.querySelector<HTMLInputElement>('input.it')?.value;
				return '> '.repeat(depth) + (tick ? '[x] ' : '') + text;
			}),
		);
export async function stored(page: Page, id: string): Promise<string[]> {
	const { items } = (await api(page, 'GET', `/api/keep/notes/${id}`)).note;
	const depth = (p: string | null): number =>
		p ? 1 + depth(items.find((x) => x.id === p)?.parentId ?? null) : 1;
	return items.map((i) => line(depth(i.parentId), !!i.checked, i.text));
}
/** screen and server both show exactly these rows */
export async function both(page: Page, id: string, want: string[]) {
	await saved(page);
	await expect.poll(() => onScreen(page)).toEqual(want);
	await expect.poll(() => stored(page, id)).toEqual(want);
}

export async function findId(page: Page, t: string): Promise<string> {
	const { notes } = await api<{ notes: Note[] }>(page, 'GET', '/api/keep/notes');
	const found = notes.find((x) => x.title === t);
	expect(found, `note ${t} on the server`).toBeTruthy();
	return (found as Note).id;
}
export async function openNote(page: Page, id: string) {
	await page.goto(`/notes?note=${id}`);
	await expect(editor(page)).toBeVisible();
}
export async function makeNote(page: Page, data: Record<string, unknown>): Promise<string> {
	return (await api(page, 'POST', '/api/keep/notes', data)).note.id;
}
/** a checklist note made through the API, opened in the editor */
export async function checklist(page: Page, texts: string[]) {
	const id = await makeNote(page, {
		type: 'checklist',
		title: title('list'),
		items: texts.map((text) => ({ text, checked: false, parentId: null })),
	});
	await openNote(page, id);
	return id;
}

/** hold the next POST (create) or PATCH (save) until release() */
export async function hold(page: Page, method: 'POST' | 'PATCH') {
	let release = () => {};
	let seen = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const held = new Promise<void>((r) => (seen = r));
	let first = true;
	await page.route(method === 'POST' ? '**/api/keep/notes' : '**/api/keep/notes/*', async (route) => {
		if (!first || route.request().method() !== method) return route.fallback();
		first = false;
		seen();
		await gate;
		await route.continue();
	});
	return { held, release };
}

/** signed in, page errors collected; call the returned function at the end of a test */
export async function start(page: Page) {
	const errors: string[] = [];
	// offline, a lazy chunk's stylesheet cannot be preloaded: not the editor's doing
	page.on('pageerror', (e) => e.message.startsWith('Unable to preload') || errors.push(e.message));
	await signIn(page);
	await page.goto('/notes');
	return () => expect(errors).toEqual([]);
}

export async function cleanup(browser: Browser, info: TestInfo) {
	const page = await (await browser.newContext(info.project.use)).newPage();
	await signIn(page);
	for (const scope of ['active', 'trash']) {
		const { notes } = await api<{ notes: Note[] }>(page, 'GET', `/api/keep/notes?scope=${scope}`);
		for (const x of notes.filter((x) => x.title.startsWith('K870-'))) {
			if (scope === 'active') await api(page, 'PATCH', `/api/keep/notes/${x.id}`, { trashed: true });
			await api(page, 'DELETE', `/api/keep/notes/${x.id}`);
		}
	}
	await page.context().close();
}

/** a second account (invite only: the open signup route is capped per IP) */
export async function partner(page: Page, browser: Browser, info: TestInfo) {
	const user = `k870${Date.now().toString(36).slice(-8)}`;
	const other = await (await browser.newContext(info.project.use)).newPage();
	const inviteOnly = async () => {
		await page.goto('/settings/users');
		await page.locator('input[name="open"][value="0"]').check();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
	};
	try {
		await inviteOnly();
		await page.getByRole('button', { name: 'Make invite code' }).click();
		const code = (await page.locator('[role="status"] code').first().innerText()).trim();
		await other.goto('/signup');
		await other.fill('#code', code);
		await other.fill('#nu', user);
		await other.fill('#dn', 'Keep partner');
		await other.fill('#np', PW);
		await other.fill('#cp', PW);
		await other.getByRole('button', { name: 'Create account' }).click();
		await other.waitForURL((u) => u.pathname === '/');
		const skip = other.getByRole('button', { name: 'Skip tour' });
		await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
		if (await skip.isVisible().catch(() => false)) await skip.click();
	} finally {
		await inviteOnly().catch(() => {});
	}
	return { user, page: other };
}
