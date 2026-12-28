// Browser fetch helper. Same-origin JSON. Throws ApiError with server message.
import { requestLimit, tooBigMessage } from '$lib/page-rules';
/** for an answer without its own message */
export const failedText = (status: number) =>
	status >= 500 ? 'The server had a problem. Try again.' : `That did not work (${status}). Try again.`;

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		/** optional extra id from the server error body (e.g. a refused undo entry's id) */
		public id?: string,
	) {
		super(message);
	}
}

/** a request that never got a reply while the device says it is online (#593) */
export const isNoReply = (e: unknown): boolean =>
	e instanceof ApiError && e.status === 0 && typeof navigator !== 'undefined' && navigator.onLine;

/** the server may have done it all the same: a second try must carry the same key (#593) */
export const mayHaveLanded = (e: unknown): boolean =>
	e instanceof ApiError && (e.status === 0 || e.status >= 500);

export const NO_REPLY = 'No reply from the server. The record may be saved: check before adding another.';

/** whose page this is, set once per page load (#704): the server refuses it once the cookie is another account's */
let tabUser: string | null = null;
export const setTabUser = (id: string | null) => {
	const changed = id !== tabUser;
	tabUser = id;
	stale = false;
	if (changed) {
		dbSteps.clear();
		database.changed = false;
		loadDbSteps();
	}
};
export const getTabUser = () => tabUser;
/** where `user`'s own copy of a sessionStorage draft lives: a tab can outlive its account */
export const ownKey = (key: string, user = tabUser) => (user ? `${key}:${user}` : key);

/** run before the page leaves for /login; false = something typed could not be stored */
export const onSignedOut = new Set<() => unknown>();
function keepTyped(): boolean {
	let ok = true;
	for (const keep of onSignedOut) {
		try {
			if (keep() === false) ok = false;
		} catch {
			ok = false;
		}
	}
	return ok;
}

const CANT_STORE = "Signed out, and this device can't store your text. Copy it, then sign in again.";
let stale = false;
/** another account signed in while this tab was open: it sends nothing more. false = text could not be stored */
export function leaveForOtherAccount(): boolean {
	stale = true;
	return keepTyped();
}
const refuseIfStale = () => {
	if (stale) throw new ApiError(401, 'unauthorized', CANT_STORE);
};

/** fetch for what apiFetch cannot send (files, keepalive): every /api request says whose page it is */
export async function apiRaw(path: string, init: RequestInit = {}): Promise<Response> {
	refuseIfStale();
	const headers = { ...(init.headers as Record<string, string> | undefined), ...(tabUser ? { 'x-lt-user': tabUser } : {}) }; // prettier-ignore
	return fetch(path, { ...init, headers });
}

/** the page is going away: this change outlives it */
export const sendLast = (path: string, body: unknown) =>
	void apiRaw(path, {
		method: 'PATCH',
		keepalive: true,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	}).catch(() => {});

/** changes on their way: Undo waits for them, they are newer than what it would take back */
export const sending = new Set<Promise<unknown>>();
/** database changes since the page text last changed: entry ids, or the request while it is on its way */
export const dbSteps = new Set<unknown>();
/** a database was changed since the page's editor opened */
export const database = { changed: false };
const DB_STEPS_KEY = 'lt_db_undo';
function saveDbSteps() {
	if (typeof sessionStorage === 'undefined' || !tabUser) return;
	const ids = [...dbSteps].filter((x): x is string => typeof x === 'string');
	try {
		if (ids.length) sessionStorage.setItem(ownKey(DB_STEPS_KEY), JSON.stringify(ids));
		else sessionStorage.removeItem(ownKey(DB_STEPS_KEY));
	} catch {
		// storage unavailable or full: in-memory tracking still works for SPA navigation
	}
}
function loadDbSteps() {
	if (typeof sessionStorage === 'undefined' || !tabUser) return;
	try {
		const raw = sessionStorage.getItem(ownKey(DB_STEPS_KEY));
		if (!raw) return;
		const ids = JSON.parse(raw) as unknown;
		if (!Array.isArray(ids)) return;
		let added = false;
		for (const x of ids)
			if (typeof x === 'string') {
				dbSteps.add(x);
				added = true;
			}
		if (added) database.changed = true;
	} catch {
		// ignore corrupt storage
	}
}
export function dropDbStep(step: unknown) {
	if (dbSteps.delete(step)) saveDbSteps();
}
export function clearDbSteps() {
	dbSteps.clear();
	saveDbSteps();
}
const NO_UNDO_STEP = /^\/api\/(undo|push|me)\b/;
const DATABASE = /^\/api\/database(s|-records|-properties|-views)\b/;

export function apiFetch<T>(
	method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
	path: string,
	body?: unknown,
	extraHeaders?: Record<string, string>,
): Promise<T> {
	const p = request<T>(method, path, body, extraHeaders);
	if (method === 'GET' || NO_UNDO_STEP.test(path)) return p;
	const db = DATABASE.test(path);
	const older = db ? [] : [...dbSteps];
	sending.add(p);
	if (db) {
		dbSteps.add(p);
		database.changed = true;
	}
	p.then(
		(r) => {
			sending.delete(p);
			const undo = (r as { undo?: { id: string } }).undo;
			// a newer change of another kind: Ctrl+Z is about that one now, not an earlier database step
			if (undo && older.length) {
				for (const step of older) dbSteps.delete(step);
				saveDbSteps();
			}
			// gone = the text changed while this was on its way, so the text is newer
			if (dbSteps.delete(p) && undo) {
				dbSteps.add(undo.id);
				saveDbSteps();
			}
		},
		() => {
			sending.delete(p);
			dbSteps.delete(p);
		},
	);
	return p;
}

async function request<T>(
	method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
	path: string,
	body?: unknown,
	extraHeaders?: Record<string, string>,
): Promise<T> {
	refuseIfStale();
	let res: Response;
	const headers: Record<string, string> = {
		...(body !== undefined ? { 'content-type': 'application/json' } : {}),
		...(tabUser ? { 'x-lt-user': tabUser } : {}),
		...extraHeaders,
	};
	const json = body !== undefined ? JSON.stringify(body) : undefined;
	// the server refuses a big body without reading it, which looks like a dropped connection: say why here
	const route = path.replace(/\?.*/, '');
	const limit = requestLimit(method, route);
	if (json && json.length * 3 > limit && new TextEncoder().encode(json).length > limit)
		throw new ApiError(413, 'too_large', tooBigMessage(method, route));
	try {
		res = await fetch(path, {
			method,
			headers: Object.keys(headers).length ? headers : undefined,
			body: json,
			credentials: 'same-origin',
		});
		if (typeof window !== 'undefined')
			window.dispatchEvent(new CustomEvent('lt:net', { detail: { ok: res.status < 500 } }));
	} catch {
		if (typeof window !== 'undefined')
			window.dispatchEvent(new CustomEvent('lt:net', { detail: { ok: false } }));
		const online = typeof navigator !== 'undefined' && navigator.onLine;
		// keep code 'offline' so queueing callers still queue; report honestly when the device is online
		throw new ApiError(
			0,
			'offline',
			online
				? 'No reply from the server. It may have saved — check before trying again.'
				: "You're offline. Not saved.",
		);
	}
	if (res.status === 401) {
		// #205: signed out on the server: this device's offline copies go too (the offline queue stays for after sign-in)
		if (typeof caches !== 'undefined') await caches.delete('lt-data-v1').catch(() => {});
		if (!keepTyped()) throw new ApiError(401, 'unauthorized', CANT_STORE);
		// another account is the one signed in: its home, not this page's address
		const other = tabUser && (localStorage.getItem('lt_last_user') ?? tabUser) !== tabUser;
		location.href = other ? '/' : `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
		throw new ApiError(401, 'unauthorized', 'Log in first');
	}
	const data: unknown = await res.json().catch(() => ({}));
	if (!res.ok) {
		const err = (data as { error?: { code?: string; message?: string; id?: string } }).error;
		throw new ApiError(
			res.status,
			err?.code ?? 'error',
			err?.message ?? failedText(res.status),
			typeof err?.id === 'string' ? err.id : undefined,
		);
	}
	return data as T;
}

export const get = <T>(p: string) => apiFetch<T>('GET', p);
export const post = <T>(p: string, b: unknown = {}, h?: Record<string, string>) =>
	apiFetch<T>('POST', p, b, h);
export const patch = <T>(p: string, b: unknown, h?: Record<string, string>) => apiFetch<T>('PATCH', p, b, h);
export const del = <T>(p: string, b?: unknown) => apiFetch<T>('DELETE', p, b);
/** for a message's own Undo of a new page or copy: DELETE without a Ctrl+Z step (D-V4-23) */
export const NO_UNDO = { 'x-no-undo': '1' };
