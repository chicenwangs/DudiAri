// Hardening: two accounts, and one page / record / note shared between them (used by both hardening-3 specs).
import { expect, test, type Browser, type Page } from '@playwright/test';

export const stamp = () => `${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;

export async function api<T = Record<string, never>>(p: Page, method: string, url: string, body?: unknown) {
	return p.evaluate(
		async ({ method, url, body }) => {
			const r = await fetch(url, {
				method,
				headers: { 'content-type': 'application/json' },
				...(body ? { body: JSON.stringify(body) } : {}),
			});
			const text = await r.text();
			let json: unknown = null;
			try {
				json = JSON.parse(text);
			} catch {
				/* not JSON */
			}
			return { status: r.status, text, json };
		},
		{ method, url, body },
	) as Promise<{ status: number; text: string; json: T }>;
}

/** a second account with the invite code flow (the same as the other v4 specs) */
export async function partner(browser: Browser, admin: Page, displayName = 'Hard Partner') {
	await admin.goto('/settings/users');
	await admin.locator('input[name="open"][value="0"]').check();
	await admin.getByRole('button', { name: 'Save' }).click();
	await expect(admin.getByText('Saved.')).toBeVisible();
	await admin.getByRole('button', { name: 'Make invite code' }).click();
	const out = admin.locator('[role="status"] code').first();
	await expect(out).toBeVisible();
	const code = (await out.innerText()).trim();
	const username = `hard${stamp()}`;
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	const ctx = await browser.newContext({
		viewport,
		isMobile,
		hasTouch,
		userAgent,
		deviceScaleFactor,
		baseURL,
	});
	const p = await ctx.newPage();
	await p.goto('/signup');
	await p.fill('#code', code);
	await p.fill('#nu', username);
	await p.fill('#dn', displayName);
	await p.fill('#np', 'hard partner phrase');
	await p.fill('#cp', 'hard partner phrase');
	await p.getByRole('button', { name: 'Create account' }).click();
	await p.waitForURL((u) => u.pathname === '/');
	await api(p, 'PATCH', '/api/me/prefs', {
		tourState: 'done',
		hintsSeen: ['today', 'calendar', 'month', 'keep'],
	});
	return { ctx, p, username };
}

/** a record page of a database on a page of its own; only the record page is shared */
export async function sharedRecord(owner: Page, username: string, permission: 'view' | 'edit') {
	const tag = stamp();
	const dbName = `Ledger${tag}`;
	const d = (
		await api<{ database: { id: string; pageId: string } }>(owner, 'POST', '/api/databases', {
			title: dbName,
		})
	).json.database;
	const stage = (
		await api<{ prop: { id: string } }>(owner, 'POST', `/api/databases/${d.id}/properties`, {
			name: 'Stage',
			type: 'select',
			config: {
				options: [
					{ id: 'o1', label: 'Picked', color: 'none' },
					{ id: 'o2', label: `Spare${tag}`, color: 'none' },
				],
			},
		})
	).json;
	const title = (await api<{ database: { props: { id: string }[] } }>(owner, 'GET', `/api/databases/${d.id}`))
		.json.database.props[0]!.id;
	const rec = async (name: string) =>
		(
			await api<{ row: { id: string } }>(owner, 'POST', `/api/databases/${d.id}/records`, {
				values: { [title]: name },
			})
		).json.row.id;
	const recordId = await rec(`Mine${tag}`);
	await rec(`Neighbour${tag}`);
	await api(owner, 'PATCH', `/api/database-records/${recordId}`, { values: { [stage.prop.id]: 'o1' } });
	const pageId = (await api<{ pageId: string }>(owner, 'POST', `/api/database-records/${recordId}/page`, {}))
		.json.pageId;
	expect((await api(owner, 'POST', `/api/shares/page/${pageId}`, { username, permission })).status).toBe(200);
	return { tag, dbName, dbId: d.id, dbPageId: d.pageId, recordId, pageId, stage: stage.prop.id };
}

/** a page with a paragraph and a database block, shared view only */
export async function viewOnlyPage(owner: Page, username: string) {
	const made = (
		await api<{ page: { id: string; revision: number } }>(owner, 'POST', '/api/pages', {
			title: `Read${stamp()}`,
		})
	).json.page;
	const db = (
		await api<{ database: { id: string } }>(owner, 'POST', '/api/databases', {
			pageId: made.id,
			title: 'Inline',
		})
	).json.database;
	const rev = (await api<{ page: { revision: number } }>(owner, 'GET', `/api/pages/${made.id}`)).json.page
		.revision;
	const doc = {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text: 'read me' }] },
			{ type: 'database', attrs: { databaseId: db.id } },
		],
	};
	expect((await api(owner, 'PATCH', `/api/pages/${made.id}`, { doc, revision: rev })).status).toBe(200);
	expect(
		(await api(owner, 'POST', `/api/shares/page/${made.id}`, { username, permission: 'view' })).status,
	).toBe(200);
	return made.id;
}

/** run editor commands on the open page, and report what changed and what was sent */
export async function commandOnViewOnly(p: Page) {
	const sent: string[] = [];
	p.on('request', (r) => r.method() === 'PATCH' && r.url().includes('/api/pages/') && sent.push(r.url()));
	await p.evaluate(() => {
		type Cmds = Record<string, () => unknown>;
		const c = (document.querySelector('.pm') as unknown as { editor: { commands: Cmds } }).editor.commands;
		c.selectAll!();
		c.toggleBold!();
		c.deleteSelection!();
	});
	await p.waitForTimeout(1200); // past the 600 ms autosave
	await expect(p.locator('.pm')).toContainText('read me');
	await expect(p.locator('.pm strong')).toHaveCount(0);
	expect(sent).toEqual([]);
}

export async function sharedNote(owner: Page, username: string) {
	const title = `Note${stamp()}`;
	const n = (await api<{ note: { id: string } }>(owner, 'POST', '/api/keep/notes', { title })).json.note;
	expect(
		(await api(owner, 'POST', `/api/shares/note/${n.id}`, { username, permission: 'edit' })).status,
	).toBe(200);
	return { id: n.id, title };
}
