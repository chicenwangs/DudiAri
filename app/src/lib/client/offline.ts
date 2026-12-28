// Offline queue (#105, DESIGN §17, D-06). Keep notes + planner adds, ticks and edits wait here when offline
// and sync in order when back online. Conflict rule (owner 2026-11-17): the server wins, the latest edit wins —
// each offline edit carries its `editedAt` timestamp and base `revision`; stale edits keep both copies (D-06).
// Each queued op carries a stable `opId` sent in X-Idempotency-Key (#843, #577/#308) and optional `meta` for future fields.
import { ApiError, get, getTabUser, ownKey, patch, post } from './api';
import { offlineStore } from './native';
import { uid } from './uid';
import type { AttachmentDTO, ChecklistItem, NoteDTO } from '$lib/types';

const KEY = 'lt_keep_queue';
const ACT_KEY = 'lt_action_queue';

export type Op = {
	key: string;
	/** who made it; none = saved by 4.1.0 */
	user?: string;
	opId?: string;
	noteId: string | null;
	revision?: number;
	editedAt?: string;
	failed?: boolean;
	attempted?: boolean;
	meta?: Record<string, unknown>;
	payload: Record<string, unknown>;
};

export type ActionOp = {
	key: string;
	user?: string;
	opId?: string;
	method: 'POST' | 'PATCH';
	path: string;
	payload: Record<string, unknown>;
	editedAt: string;
	meta?: Record<string, unknown>;
	/** a queued Add the server refused: why. Not sent again; the Add sheet takes it back */
	failed?: string;
	/** sent at least once (the answer may be lost): a later edit queues behind it, never into it */
	attempted?: boolean;
	/** stays the same through merges and re-sends (entries of 4.1.1 have none) */
	eid?: string;
};

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const newOpId = () => `op_${uid().replaceAll('-', '').slice(0, 20)}`;
const notify = () => {
	if (typeof window !== 'undefined') window.dispatchEvent(new Event('lt:queue'));
};
type Owned = { key?: string; user?: string; editedAt?: string; opId?: string; eid?: string };
const isMine = (o: Owned) => o.user === undefined || o.user === (getTabUser() ?? undefined);
const sameEntry = (a: Owned, b: Owned) =>
	// planner entries can share a key: by their own id, where both have one
	a.eid && b.eid
		? a.eid === b.eid
		: (!!a.opId && a.opId === b.opId) || (a.key === b.key && (!a.user || !b.user || a.user === b.user));
const normPath = (p: string): string => {
	try {
		return decodeURIComponent(p);
	} catch {
		return p;
	}
};

// ---------- #671 durable mirror (Android SharedPreferences.commit() + IndexedDB durability:'strict') ----------
const IDB_NAME = 'lt_offline_db';
const IDB_STORE = 'kv';
function openIdb(): Promise<IDBDatabase | null> {
	if (typeof indexedDB === 'undefined') return Promise.resolve(null);
	return new Promise((resolve) => {
		try {
			const req = indexedDB.open(IDB_NAME, 1);
			req.onupgradeneeded = () => {
				if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}
function idbSet(k: string, v: string | null): void {
	void openIdb().then((db) => {
		if (!db) return;
		try {
			const tx = db.transaction(IDB_STORE, 'readwrite', { durability: 'strict' } as IDBTransactionOptions);
			const st = tx.objectStore(IDB_STORE);
			if (v === null) st.delete(k);
			else st.put(v, k);
			tx.oncomplete = () => db.close();
			tx.onerror = () => db.close();
		} catch {
			db.close();
		}
	});
}
function idbGet(k: string): Promise<string | null> {
	return openIdb().then(
		(db) =>
			new Promise((resolve) => {
				if (!db) return resolve(null);
				try {
					const tx = db.transaction(IDB_STORE, 'readonly');
					const req = tx.objectStore(IDB_STORE).get(k);
					req.onsuccess = () => {
						db.close();
						resolve(typeof req.result === 'string' ? req.result : null);
					};
					req.onerror = () => {
						db.close();
						resolve(null);
					};
				} catch {
					db.close();
					resolve(null);
				}
			}),
	);
}
function mirrorWrite(k: string, json: string | null): void {
	const native = offlineStore();
	if (native) {
		void (json === null ? native.remove({ key: k }) : native.set({ key: k, value: json })).catch(() => {});
	}
	idbSet(k, json);
}
/** #671: merge queued ops from durable storage into localStorage (restores missing keys and newer editedAt after force-stop) */
export async function hydrateOfflineQueue(): Promise<boolean> {
	let restored = false;
	const native = offlineStore();
	for (const k of [KEY, ACT_KEY]) {
		let localRaw: string | null;
		try {
			localRaw = localStorage.getItem(k);
		} catch {
			continue;
		}
		let raw: string | null = null;
		if (native) {
			try {
				raw = (await native.get({ key: k }))?.value ?? null;
			} catch {
				raw = null;
			}
		}
		if (!raw) raw = await idbGet(k);
		if (!raw) continue;
		try {
			const mirror = JSON.parse(raw) as Owned[];
			if (!Array.isArray(mirror) || !mirror.length) continue;
			const local = localRaw ? (JSON.parse(localRaw) as Owned[]) : [];
			if (!Array.isArray(local) || !local.length) {
				localStorage.setItem(k, raw);
				restored = true;
				continue;
			}
			const merged = [...local];
			let changed = false;
			for (const m of mirror) {
				if (!m?.key) continue;
				const at = merged.findIndex((o) => sameEntry(o, m));
				const cur = merged[at];
				if (cur && (m.editedAt ?? '') <= (cur.editedAt ?? '')) continue;
				if (cur) merged[at] = { ...m, user: m.user ?? cur.user };
				else merged.push(m);
				changed = true;
			}
			if (changed) {
				localStorage.setItem(k, JSON.stringify(merged));
				restored = true;
			}
		} catch {
			/* ignore corrupt mirror */
		}
	}
	if (restored) notify();
	return restored;
}

const read = (): Op[] => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Op[];
	} catch {
		return [];
	}
};
const write = (q: Op[]): boolean => {
	const json = q.length ? JSON.stringify(q) : null;
	let ok = true;
	try {
		if (json) localStorage.setItem(KEY, json);
		else localStorage.removeItem(KEY);
	} catch {
		ok = false; // private mode / full
	}
	mirrorWrite(KEY, json);
	notify();
	return ok;
};

const readActions = (): ActionOp[] => {
	try {
		return JSON.parse(localStorage.getItem(ACT_KEY) ?? '[]') as ActionOp[];
	} catch {
		return [];
	}
};
const writeActions = (q: ActionOp[]): boolean => {
	const json = q.length ? JSON.stringify(q) : null;
	let ok = true;
	try {
		if (json) localStorage.setItem(ACT_KEY, json);
		else localStorage.removeItem(ACT_KEY);
	} catch {
		ok = false; // private mode / full
	}
	mirrorWrite(ACT_KEY, json);
	notify();
	return ok;
};

// #739: remember the server id + revision when a queued new note syncs while its editor is still open
const syncedNotes = new Map<string, { id: string; revision: number }>();
export const syncedNote = (key: string) => syncedNotes.get(key);

const notes = () => read().filter(isMine);
const actions = () => readActions().filter(isMine);
const waitingActions = () => actions().filter((o) => !o.failed);

export const queued = () => notes().filter((o) => !o.failed).length + waitingActions().length;
/** all queued Keep ops (both new drafts and pending edits on existing notes, #818) */
export const queuedNotes = (): Op[] => notes();
/** queued new notes waiting to sync (#547) */
export const queuedNewNotes = (): Op[] => notes().filter((o) => o.noteId === null);
/** look up a queued Keep op by its key or noteId */
export const queuedOp = (key: string): Op | undefined =>
	notes().find((o) => o.key === key || o.noteId === key);
/** remove a queued note edit after a direct online save supersedes it (#547) */
export function dropQueued(key: string): void {
	const q = read();
	const next = q.filter((o) => !isMine(o) || (o.key !== key && o.noteId !== key));
	if (next.length !== q.length) write(next);
}
/** is this note's edit still waiting to sync (not failed) (#286) */
export const noteQueued = (key: string) =>
	notes().some((o) => (o.key === key || o.noteId === key) && !o.failed);
export const isOffline = (e: unknown) => e instanceof ApiError && e.code === 'offline';
/** worth retrying later: no network, session expired, or the server failed (only a clear 4xx drops/marks an op) */
const keepForLater = (e: unknown) =>
	isOffline(e) ||
	(e instanceof ApiError && (e.status === 401 || e.status === 408 || e.status === 429 || e.status >= 500));

/** one entry per note: a later edit merges payload, updates editedAt + opId, and keeps first base revision (ADR-009) */
export function enqueue(op: Op): boolean {
	if (closed) return false;
	const q = read();
	const editedAt = op.editedAt ?? nowIso();
	const opId = op.opId ?? newOpId();
	const cur = q.find((o) => isMine(o) && o.key === op.key);
	if (cur) {
		cur.user ??= getTabUser() ?? undefined;
		cur.payload = { ...cur.payload, ...op.payload };
		cur.editedAt = editedAt;
		cur.opId = newOpId();
		cur.failed = op.failed;
		cur.attempted = !!op.attempted;
		if (cur.revision === undefined && op.revision !== undefined) cur.revision = op.revision;
		if (op.meta) cur.meta = { ...cur.meta, ...op.meta };
	} else q.push({ ...op, user: getTabUser() ?? undefined, opId, editedAt });
	return write(q);
}

/** a path without the `@date` of one date of a series */
const seriesPath = (p: string) => normPath(p).split('@')[0];

/** which dates the server takes this edit for (repo/blocks.ts, repo/items.ts `patch`) */
function scopeOf(path: string, p: Record<string, unknown>): string {
	if (p.scope) return p.scope as string;
	const date = path.includes('@');
	if (p.rrule !== undefined) return 'all';
	if (path.startsWith('/api/blocks/')) return date ? 'this' : 'all';
	const keys = Object.keys(p).filter((k) => k !== 'editedAt' && k !== 'seenDate');
	return (keys.length === 1 && keys[0] === 'status') || (date && p.date !== undefined) ? 'this' : 'all';
}

/** queue a planner add, tick or field edit made while offline (#105) */
export function enqueueAction(op: Omit<ActionOp, 'editedAt'> & { editedAt?: string }): boolean {
	if (closed) return false;
	const q = readActions();
	const editedAt = op.editedAt ?? nowIso();
	const opId = op.opId ?? newOpId();
	const target = normPath(op.path);
	// joins only the last edit of its series, and only one for the same dates: anything else keeps the order
	const last =
		op.method === 'PATCH'
			? q.findLast((o) => isMine(o) && o.method === 'PATCH' && seriesPath(o.path) === seriesPath(target))
			: undefined;
	const cur =
		last && !last.attempted && normPath(last.path) === target && scopeOf(target, last.payload) === scopeOf(target, op.payload) // prettier-ignore
			? last
			: undefined;
	if (cur) {
		cur.user ??= getTabUser() ?? undefined;
		cur.payload = { ...cur.payload, ...op.payload };
		cur.editedAt = editedAt;
		cur.opId = newOpId();
		if (op.meta) cur.meta = { ...cur.meta, ...op.meta };
	} else q.push({ ...op, user: getTabUser() ?? undefined, opId, editedAt, eid: newOpId() });
	return writeActions(q);
}

/** why a queued Add was refused; null = none waits to be opened again */
export const refusedAdd = () => actions().find((o) => o.failed)?.failed ?? null;
/** a refused queued Add with everything that was typed, once: the sheet's draft from here on */
export function takeRefusedAdd(): { draft: unknown; error: string } | null {
	const op = actions().find((o) => o.failed);
	if (!op) return null;
	writeActions(readActions().filter((o) => o.opId !== op.opId));
	return { draft: op.meta?.draft, error: op.failed as string };
}

/** pending offline PATCH fields for an item or block path (survives reloads while offline; #758 normalizes %40 vs @) */
export function pendingPatch(path: string): Record<string, unknown> | undefined {
	const target = normPath(path);
	const all = actions().filter((o) => o.method === 'PATCH' && normPath(o.path) === target);
	return all.length ? Object.assign({}, ...all.map((o) => o.payload)) : undefined;
}

/** resolve image IDs in a queued Keep op against meta.images and/or base server images */
export function resolveQueuedImages(op: Op, base: AttachmentDTO[] = []): AttachmentDTO[] {
	const p = op.payload as { images?: unknown };
	const metaImgs = Array.isArray(op.meta?.images) ? (op.meta.images as AttachmentDTO[]) : [];
	if (!Array.isArray(p.images)) return base;
	const byId = new Map<string, AttachmentDTO>();
	for (const img of base) if (img?.id) byId.set(img.id, img);
	for (const img of metaImgs) if (img?.id) byId.set(img.id, img);
	return p.images
		.filter((id): id is string => typeof id === 'string' && id.length > 0)
		.map(
			(id) =>
				byId.get(id) ?? {
					id,
					name: 'Image',
					mime: '',
					size: 0,
					url: `/api/attachments/${id}`,
				},
		);
}

const sameIdSet = (a: unknown[], b: string[]): boolean => {
	const sa = [...new Set(a.filter((x): x is string => typeof x === 'string'))].sort();
	const sb = [...new Set(b)].sort();
	return sa.length === sb.length && sa.every((x, i) => x === sb[i]);
};

/** #843 fallback when server restarted after commit: does the server note already match this queued edit? */
function sameNoteContent(server: NoteDTO, payload: Record<string, unknown>): boolean {
	if (typeof payload.title === 'string' && server.title !== payload.title) return false;
	if (typeof payload.body === 'string' && server.body !== payload.body) return false;
	if (typeof payload.type === 'string' && server.type !== payload.type) return false;
	if ('color' in payload && payload.color !== undefined && (server.color ?? null) !== (payload.color ?? null))
		return false;
	if (typeof payload.pinned === 'boolean' && !!server.pinned !== payload.pinned) return false;
	if (typeof payload.archived === 'boolean' && !!server.archived !== payload.archived) return false;
	if (typeof payload.trashed === 'boolean' && !!server.trashed !== payload.trashed) return false;
	if (Array.isArray(payload.labels) && !sameIdSet(payload.labels, server.labels ?? [])) return false;
	if (Array.isArray(payload.binders) && !sameIdSet(payload.binders, server.binders ?? [])) return false;
	if (
		Array.isArray(payload.images) &&
		!sameIdSet(
			payload.images,
			(server.images ?? []).map((img) => img.id),
		)
	)
		return false;
	if (Array.isArray(payload.items)) {
		const a = payload.items as ChecklistItem[];
		const b = server.items ?? [];
		if (a.length !== b.length) return false;
		const idxA = new Map<string, number>();
		const idxB = new Map<string, number>();
		for (let i = 0; i < a.length; i++) {
			const ai = a[i];
			const bi = b[i];
			if (ai?.id) idxA.set(ai.id, i);
			if (bi?.id) idxB.set(bi.id, i);
		}
		for (let i = 0; i < a.length; i++) {
			if (a[i]?.text !== b[i]?.text || !!a[i]?.checked !== !!b[i]?.checked) return false;
			const pa = a[i]?.parentId ?? null;
			const pb = b[i]?.parentId ?? null;
			if ((pa === null) !== (pb === null)) return false;
			if (pa !== null && pb !== null) {
				const pia = idxA.get(pa);
				const pib = idxB.get(pb);
				if (pia === undefined || pib === undefined || pia !== pib) return false;
			}
		}
	}
	return true;
}

/** replaces the entry that was sent (no `as` = removes it); one edited meanwhile (new opId) stays and goes next */
function settle<T extends { key: string; user?: string; opId?: string }>(
	q: T[],
	sent: T,
	as?: T,
	rebase?: (o: T) => T,
): T[] {
	return q.flatMap((o) => {
		if (o.key !== sent.key || o.user !== sent.user) return [o];
		if (o.opId === sent.opId) return as ? [as] : [];
		again = true;
		return [rebase ? rebase(o) : o];
	});
}
/** a newer edit goes on top of what was just saved: an update of that note, at its revision */
const onTop =
	(n: { id: string; revision: number }) =>
	(o: Op): Op => {
		// no create id (a copy made from it would land on the note) and no edit time (older than the save: refused)
		const next = { ...o, key: n.id, noteId: n.id, revision: n.revision, attempted: false };
		next.payload = { ...o.payload };
		delete next.payload.id;
		delete next.editedAt;
		return next;
	};

type Flushed = { sent: number; copies: number; copyFailed: number; planner: number; plannerFailed: number };
let running: Promise<Flushed> | null = null;
let again = false;
export function flushQueue(): Promise<Flushed> {
	// asked while a flush runs (back online while the last requests still fail): go over what is left once more,
	// only once: the answers of the flush itself ask too (lt:net)
	if (running) again = true;
	running ??= flushAll().finally(() => (running = null));
	return running;
}
async function flushAll(): Promise<Flushed> {
	// #577: two tabs share one localStorage queue; the lock lets one flush at a time (the body re-reads the
	// queue once it runs). No locks (http origin, old browser) = today's per-tab guard only.
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	const total: Flushed = { sent: 0, copies: 0, copyFailed: 0, planner: 0, plannerFailed: 0 };
	again = false;
	for (let round = 0; round < 2 && (!round || again); round++) {
		const r = await (locks ? locks.request('lt-flush', flushOnce) : flushOnce());
		for (const k of Object.keys(total) as (keyof Flushed)[]) total[k] += r[k];
	}
	return total;
}
async function flushOnce(): Promise<Flushed> {
	let sent = 0;
	let copies = 0;
	let copyFailed = 0;
	let planner = 0;
	let plannerFailed = 0;
	for (const op of notes().filter((o) => !o.failed)) {
		const idem = op.opId ? { 'x-idempotency-key': op.opId } : undefined;
		const wasAttempted = !!op.attempted;
		let saved: { id: string; revision: number } | undefined;
		if (!wasAttempted && op.noteId) write(settle(read(), op, { ...op, attempted: true }));
		try {
			if (op.noteId) {
				const r = await patch<{ note?: { id: string; revision: number } }>(
					`/api/keep/notes/${op.noteId}`,
					{
						...op.payload,
						revision: op.revision,
						...(op.editedAt ? { editedAt: op.editedAt } : {}),
					},
					idem,
				);
				if (r?.note?.id) saved = { id: r.note.id, revision: r.note.revision };
			} else {
				const r = await post<{ note?: { id: string; revision: number } }>(
					'/api/keep/notes',
					{
						...op.payload,
						...(op.editedAt ? { editedAt: op.editedAt } : {}),
					},
					idem,
				);
				if (r?.note?.id) saved = { id: r.note.id, revision: r.note.revision ?? 1 };
			}
			if (saved) syncedNotes.set(op.key, saved);
			sent++;
		} catch (e) {
			if (keepForLater(e)) break; // offline / signed out / server down: keep the rest for next time (#181)
			if (e instanceof ApiError && e.status === 409 && !op.noteId && typeof op.payload.id === 'string') {
				try {
					const latest = await get<{ note?: NoteDTO }>(`/api/keep/notes/${op.payload.id}`);
					if (latest?.note && sameNoteContent(latest.note, op.payload)) {
						syncedNotes.set(op.key, { id: latest.note.id, revision: latest.note.revision });
						sent++;
						write(settle(read(), op, undefined, onTop(latest.note)));
						continue;
					}
				} catch {
					/* fall through to failed local copy */
				}
			}
			// a refused create too: queued under its id it would hide behind the server's note and be seen nowhere
			if (e instanceof ApiError && e.status === 409 && (op.noteId || typeof op.payload.id === 'string')) {
				// #843: on a replayed op (reply was lost / app force-stopped mid-flush), verify before creating a copy
				if (wasAttempted && op.noteId) {
					try {
						const latest = await get<{ note?: NoteDTO }>(`/api/keep/notes/${op.noteId}`);
						if (latest?.note && sameNoteContent(latest.note, op.payload)) {
							sent++;
							write(settle(read(), op, undefined, onTop(latest.note)));
							continue;
						}
					} catch {
						/* fall through to conflict copy */
					}
				}
				const p: Record<string, unknown> & { title?: string } = { ...op.payload };
				delete p.id;
				// #629: cap base title at 285 chars so appending " (offline copy)" never exceeds the 300-char schema limit
				const base = (p.title ?? '').slice(0, 285).trimEnd();
				const copyTitle = `${base} (offline copy)`.trim();
				const copyIdem = op.opId ? { 'x-idempotency-key': `${op.opId}:copy` } : undefined;
				try {
					await post('/api/keep/notes', { ...p, title: copyTitle }, copyIdem);
					copies++;
				} catch (copyErr) {
					// #629: do not drop the op or claim a copy was saved if the copy POST failed transiently
					if (keepForLater(copyErr)) break;
					copyFailed++;
					// #629: keep refused text locally (not auto-retried) so the user can open, copy/edit, or delete it on /notes
					const failedOp: Op = {
						key: `failed_${Date.now()}_${Math.random().toString(36).slice(2)}`,
						user: op.user,
						opId: newOpId(),
						noteId: null,
						editedAt: op.editedAt,
						failed: true,
						meta: op.meta,
						payload: { ...p, title: copyTitle },
					};
					if (!closed && read().some((o) => sameEntry(o, op))) {
						write([...settle(read(), op), failedOp]);
					}
					continue;
				}
			} else {
				// #664 / #629: any refused Keep op (new note OR existing note 404/403/400) stays on the device marked failed
				copyFailed++;
				write(settle(read(), op, { ...op, failed: true }));
				continue;
			}
		}
		write(settle(read(), op, undefined, saved && onTop(saved)));
	}
	// entries of 4.1.1 may have no opId: each needs one to be told apart
	const all = readActions();
	if (all.some((o) => !o.opId)) writeActions(all.map((o) => ({ ...o, opId: o.opId ?? newOpId() })));
	const tried = new Set<string | undefined>();
	const drop = (op: ActionOp) => readActions().filter((o) => o.opId !== op.opId);
	for (;;) {
		// read again each time: the answer before may have changed the entries behind it
		const op = waitingActions().find((o) => !tried.has(o.opId));
		if (!op) break;
		tried.add(op.opId);
		const idem = op.opId ? { 'x-idempotency-key': op.opId } : undefined;
		let queuedBy: QueuedInfo | undefined;
		// without a network nothing can arrive: the entry may still take later edits
		if (!op.attempted && globalThis.navigator?.onLine !== false)
			writeActions(readActions().map((o) => (o.opId === op.opId ? { ...o, attempted: true } : o)));
		try {
			if (op.method === 'PATCH') {
				const result = await patch<{ queued?: QueuedInfo }>(
					op.path,
					{ ...op.payload, editedAt: op.editedAt },
					idem,
				);
				queuedBy = result?.queued;
				// before the entry goes: an open view loads what was saved first
				if (typeof window !== 'undefined') {
					const detail = { path: op.path, payload: op.payload, result };
					window.dispatchEvent(new CustomEvent('lt:synced', { detail }));
				}
			} else await post(op.path, op.payload, idem);
			planner++;
		} catch (e) {
			if (keepForLater(e)) break;
			if (op.meta?.draft) {
				writeActions(
					readActions().map((o) => (o.opId === op.opId ? { ...o, failed: (e as Error).message } : o)),
				);
				continue;
			}
			// 400/403/404/409: item was deleted, conflicted, or invalid; drop from queue and surface count
			plannerFailed++;
		}
		writeActions(queuedBy ? follow(op, queuedBy, drop(op)) : drop(op));
	}
	return { sent, copies, copyFailed, planner, plannerFailed };
}

type QueuedInfo = { before: string; after: string; now?: string; own?: boolean };
/** the entries of the same series behind a saved one: their date goes where it went, and those made after the
 *  row we have just written over are stamped after our own write. Only with the server's times: a stored answer
 *  that comes again carries the old ones, so a newer change of someone else still wins */
function follow(sent: ActionOp, info: QueuedInfo, rest: ActionOp[]): ActionOp[] {
	const from = normPath(sent.path);
	const to = info.now && from.slice(0, from.lastIndexOf('/') + 1) + info.now;
	return rest.map((o) => {
		if (!isMine(o) || o.method !== 'PATCH' || seriesPath(o.path) !== seriesPath(from)) return o;
		const next = { ...o };
		// no scope (the sheet asks none for Repeat) = the row on screen: online that is the date's own row by now
		const own = !o.payload.scope || o.payload.scope === 'this';
		if (to && normPath(o.path) === from && (!info.own || own)) {
			next.path = next.key = to;
			// a row of its own has no dates to choose from
			if (info.own) next.payload = { ...o.payload, scope: undefined };
		}
		if (o.editedAt >= info.before && o.editedAt < info.after) next.editedAt = info.after;
		return next;
	});
}

/** #619: retry the queue every 30 s (and when the tab becomes visible) while online. Returns the stop function. */
export function startQueueRetry(retry: () => void, everyMs = 30_000): () => void {
	const run = () => {
		if (navigator.onLine && queued()) retry();
	};
	const t = setInterval(run, everyMs);
	document.addEventListener('visibilitychange', run);
	return () => {
		clearInterval(t);
		document.removeEventListener('visibilitychange', run);
	};
}

/** my own delete: drop just that page's offline copies */
export async function forgetStoredPage(id: string) {
	if (typeof caches === 'undefined') return;
	try {
		const c = await caches.open('lt-data-v1');
		for (const k of await c.keys())
			if (new URL(k.url).pathname.split('/').slice(-3).includes(id)) await c.delete(k);
	} catch {
		/* storage unavailable */
	}
}

// ---------- page text typed when the session ended: one draft per account and page ----------
const PAGE_DRAFT = 'lt_page_draft:';
export type PageDraft = {
	revision: number;
	title?: string;
	titleWas?: string;
	doc?: { type: 'doc'; content: unknown[] };
};
const draftKey = (id: string) => `${PAGE_DRAFT}${getTabUser() ?? ''}:${id}`;
export function pageDraft(id: string): PageDraft | null {
	try {
		return JSON.parse(localStorage.getItem(draftKey(id)) ?? 'null') as PageDraft | null;
	} catch {
		return null;
	}
}
/** `revision` = what the text is based on; a field still kept from an older one keeps that (never overwrite) */
export function keepPageDraft(id: string, revision: number, fields: Omit<PageDraft, 'revision'>): boolean {
	if (closed) return false;
	const old = pageDraft(id);
	// a newer draft is still waiting for its page: text from an older copy must not replace it
	if (old && old.revision > revision) return false;
	const older = old && Object.keys(old).some((k) => k !== 'revision' && !(k in fields));
	const next = { ...old, ...fields, revision: older ? old.revision : revision };
	try {
		localStorage.setItem(draftKey(id), JSON.stringify(next));
		return true;
	} catch {
		return false;
	}
}
export function dropPageDraft(id: string): void {
	try {
		localStorage.removeItem(draftKey(id));
	} catch {
		/* private mode */
	}
}

// ---------- sign-out ----------
/** the account of the latest signed-in page load: tabs of another account leave when it changes */
export const LAST_USER_KEY = 'lt_last_user';
const DRAFT_KEYS = [
	'lt_add_plan_draft',
	'lt_add_plan_fields',
	'lt_add_note_draft',
	'lt_qa_draft',
	'lt_db_undo',
];
/** that account's unsent add drafts in this tab, nobody else's */
export function dropDrafts(user: string | undefined): void {
	try {
		for (const k of DRAFT_KEYS) sessionStorage.removeItem(ownKey(k, user ?? ''));
	} catch {
		/* private mode */
	}
}
/** other tabs listen for this key and clear themselves (#701) */
export const SIGNED_OUT_KEY = 'lt_signed_out';
let closed = false;
/** this tab's account signed out in another tab: store nothing more */
export const closeQueue = (on = true) => void (closed = on);

/** owner of 4.1.0 entries whose first page load was signed out: an account gets them only by saying they are its own */
const HELD = '?';
const saidNo = () => `lt_held_no:${getTabUser()}`;
/** how many held entries to ask this account about */
export function heldToAsk(): number {
	try {
		if (!getTabUser() || closed || localStorage.getItem(saidNo())) return 0;
	} catch {
		return 0;
	}
	return [...read(), ...readActions()].filter((o) => o.user === HELD).length;
}
export function declineHeld(): void {
	try {
		localStorage.setItem(saidNo(), '1');
	} catch {
		/* private mode */
	}
}
export function takeHeld(): void {
	const user = getTabUser();
	if (!user || closed) return;
	// after this account's own entries, and never merged into one: the newer text wins, the older is kept beside it
	const take = <T extends { key: string; user?: string }>(q: T[]) => {
		const own = new Set(q.filter((o) => o.user === user).map((o) => o.key));
		const held = q
			.filter((o) => o.user === HELD)
			.map((o) => ({ ...o, user, key: own.has(o.key) ? `${o.key}~held` : o.key }));
		return [...q.filter((o) => o.user !== HELD), ...held];
	};
	write(take(read()));
	writeActions(take(readActions()));
}

/** 4.1.0 entries carry no account: a page load gives them to who is signed in on it, else holds them.
 *  true = another account than last time */
export function claimQueue(): boolean {
	const user = getTabUser() ?? HELD;
	const claim = <T extends { user?: string }>(q: T[]) => q.map((o) => ({ ...o, user: o.user ?? user }));
	if (read().some((o) => !o.user)) write(claim(read()));
	if (readActions().some((o) => !o.user)) writeActions(claim(readActions()));
	if (user === HELD) return false; // 4.1.0 drafts keep the bare key until someone is signed in
	try {
		// they name nobody: the account last signed in here, else this one
		const last = localStorage.getItem(LAST_USER_KEY) ?? user;
		for (const k of DRAFT_KEYS) {
			const old = sessionStorage.getItem(k);
			if (old === null) continue;
			if (sessionStorage.getItem(ownKey(k, last)) === null) sessionStorage.setItem(ownKey(k, last), old);
			sessionStorage.removeItem(k);
		}
		// recent searches show titles: not across accounts
		if (last !== user) localStorage.removeItem('lt-search-recent');
		localStorage.setItem(LAST_USER_KEY, user);
		if (last === user) return false;
		// nor the pages the account before kept for offline
		if (typeof caches !== 'undefined') void caches.delete('lt-data-v1').catch(() => {});
		return true;
	} catch {
		/* private mode */
		return false;
	}
}

/** removes what `user` left on this device; other accounts' waiting work stays, hidden */
export const wipe = (user: string | undefined = getTabUser() ?? undefined) => {
	const others = (o: { user?: string }) => o.user !== undefined && o.user !== user;
	const keep = read().filter(others);
	const keepActions = readActions().filter(others);
	write(keep);
	writeActions(keepActions);
	syncedNotes.clear();
	const native = offlineStore();
	if (native && !keep.length && !keepActions.length) void native.clear().catch(() => {});
	try {
		localStorage.removeItem('lt-search-recent');
		dropDrafts(user);
		for (let i = localStorage.length - 1; i >= 0; i--) {
			const k = localStorage.key(i);
			if (k?.startsWith(`${PAGE_DRAFT}${user ?? ''}:`)) localStorage.removeItem(k);
		}
		if (user) localStorage.setItem(SIGNED_OUT_KEY, `${user} ${Date.now()}`);
	} catch {
		/* private mode */
	}
	if (typeof caches !== 'undefined') void caches.delete('lt-data-v1').catch(() => {});
};

// #313: the wipe waits for a *successful* sign-out. The submit only marks it; the next page that loads signed out
// (after /logout redirected) wipes. A failed sign-out (offline) leaves the user signed in: the mark goes, the queue stays.
const OUT_KEY = 'lt_signing_out';
export const markSignOut = () => {
	try {
		localStorage.setItem(OUT_KEY, getTabUser() ?? '1');
	} catch {
		/* private mode */
	}
};
export const settleSignOut = (signedIn: boolean): boolean => {
	let mark: string | null;
	try {
		mark = localStorage.getItem(OUT_KEY);
		if (mark === null) return false;
		localStorage.removeItem(OUT_KEY);
	} catch {
		return false;
	}
	const user = mark === '1' ? undefined : mark;
	// signed in as somebody else = that sign-out went through
	if (signedIn && (!user || user === getTabUser())) return false;
	wipe(user);
	return true;
};
