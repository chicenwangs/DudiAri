// Calls the real route handlers against a fresh in-memory DB, and dumps the app tables.
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import { fakeCookies } from './helpers';

const modules = import.meta.glob<Record<string, unknown>>('/src/routes/**/+{server,page.server}.ts', {
	eager: true,
});
const METHODS = ['POST', 'PATCH', 'PUT', 'DELETE', 'fallback'];
type Handler = (event: unknown) => unknown;

/** "METHOD /path" or "ACTION /path?name" for every handler that can change data */
export const routes = new Map<string, Handler>();
for (const [file, mod] of Object.entries(modules)) {
	const path = file.replace('/src/routes', '').replace(/\/\+(server|page\.server)\.ts$/, '') || '/';
	if (file.endsWith('+server.ts')) {
		for (const m of METHODS) if (mod[m]) routes.set(`${m} ${path}`, mod[m] as Handler);
	} else {
		for (const [name, fn] of Object.entries((mod.actions ?? {}) as Record<string, Handler>))
			routes.set(`ACTION ${path}?${name}`, fn);
	}
}

export function newUser(username: string): App.SafeUser {
	return usersRepo.safe(
		usersRepo.createWithCalendar({ username, displayName: username, passwordHash: 'x', role: 'admin' }),
	);
}

export interface Reply {
	status: number;
	undo?: { id: string; label: string };
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	body: any;
}

export async function call(
	user: App.SafeUser,
	key: string,
	o: {
		params?: Record<string, string>;
		body?: unknown;
		query?: string;
		headers?: Record<string, string>;
		form?: Record<string, string | Blob>;
	} = {},
): Promise<Reply> {
	const fn = routes.get(key);
	if (!fn) throw new Error(`no such route: ${key}`);
	const [method, path] = key.split(' ') as [string, string];
	const url = new URL(`http://localhost:5173${path}${o.query ?? ''}`);
	const init: RequestInit = { method: method === 'ACTION' ? 'POST' : method };
	if (o.form) {
		const fd = new FormData();
		for (const [k, v] of Object.entries(o.form)) fd.append(k, v);
		init.body = fd;
	} else if (o.body !== undefined) {
		init.body = JSON.stringify(o.body);
		init.headers = { 'content-type': 'application/json' };
	}
	if (o.headers) init.headers = { ...(init.headers as Record<string, string>), ...o.headers };
	const res = await fn({
		locals: { user },
		params: o.params ?? {},
		url,
		request: new Request(url, init),
		cookies: fakeCookies(),
		getClientAddress: () => '127.0.0.1',
	});
	if (!(res instanceof Response)) return { status: 200, body: res };
	const body = await res.json().catch(() => null);
	return { status: res.status, undo: body?.undo, body };
}

export const entries = (userId: string) =>
	(
		handle().sqlite.prepare(`SELECT count(*) AS n FROM undo_actions WHERE user_id = ?`).get(userId) as {
			n: number;
		}
	).n;

/** every app table as sorted rows, without the journal, the search index and the columns an undo leaves */
export function dump(): Record<string, string[]> {
	const db = handle().sqlite;
	const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
		name: string;
	}[];
	const out: Record<string, string[]> = {};
	for (const { name } of tables) {
		if (/^(sqlite_|__|undo_actions|content_search|search|rate_limits)/.test(name)) continue;
		out[name] = (db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[])
			.map((row) => {
				delete row.revision;
				delete row.updated_at;
				delete row.last_opened_at;
				return JSON.stringify(row);
			})
			.sort();
	}
	return out;
}
