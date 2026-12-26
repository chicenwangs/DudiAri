// In-memory idempotency cache for mutating API requests carrying X-Idempotency-Key (#843, #577/#308).
// No database migration: survives lost replies and immediate reconnect retries within the process lifetime.
// Keep 409 also has a client-side verify-before-copy fallback in offline.ts in case the server restarted.
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 10_000;
const MAX_CHARS = 32_000_000; // all kept replies together: a page save answers with the whole page
const KEY_RE = /^[A-Za-z0-9._:-]{1,80}$/;

type Entry = {
	status: number;
	headers: [string, string][];
	body: string;
	at: number;
};

const cache = new Map<string, Entry>();
let chars = 0;
function drop(id: string) {
	chars -= cache.get(id)?.body.length ?? 0;
	cache.delete(id);
}
const inflight = new Map<string, Promise<Entry | null>>();

function prune(now: number) {
	for (const [k, v] of cache) {
		if (now - v.at > TTL_MS || cache.size > MAX_ENTRIES || chars > MAX_CHARS) drop(k);
		else break; // insertion order: oldest first
	}
}

function toResponse(e: Entry): Response {
	return new Response(e.body, { status: e.status, headers: e.headers });
}

function cacheKey(
	userId: string | undefined,
	method: string,
	pathname: string,
	rawKey: string | null,
): string | null {
	if (!userId || !rawKey || !['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) return null;
	const key = rawKey.trim();
	if (!KEY_RE.test(key)) return null;
	return `${userId}:${method}:${pathname}:${key}`;
}

/** Read-only check for a committed (or in-flight) mutating request with the same X-Idempotency-Key. */
export async function lookupIdempotency(
	userId: string | undefined,
	method: string,
	pathname: string,
	rawKey: string | null,
): Promise<{ status: number; body: string } | null> {
	const id = cacheKey(userId, method, pathname, rawKey);
	if (!id) return null;
	const now = Date.now();
	const hit = cache.get(id);
	if (hit) {
		if (now - hit.at <= TTL_MS) return { status: hit.status, body: hit.body };
		drop(id);
	}
	const pending = inflight.get(id);
	if (pending) {
		const done = await pending;
		if (done) return { status: done.status, body: done.body };
	}
	return null;
}

export async function withIdempotency(
	userId: string | undefined,
	method: string,
	pathname: string,
	rawKey: string | null,
	run: () => Promise<Response>,
): Promise<Response> {
	const id = cacheKey(userId, method, pathname, rawKey);
	if (!id) return run();

	const now = Date.now();
	const hit = cache.get(id);
	if (hit) {
		if (now - hit.at <= TTL_MS) return toResponse(hit);
		drop(id);
	}
	const pending = inflight.get(id);
	if (pending) {
		const done = await pending;
		if (done) return toResponse(done);
	}

	let resolvePending!: (e: Entry | null) => void;
	const p = new Promise<Entry | null>((r) => (resolvePending = r));
	inflight.set(id, p);
	try {
		const res = await run();
		if (res.status >= 200 && res.status < 300) {
			const body = await res.clone().text();
			const entry: Entry = {
				status: res.status,
				headers: [...res.headers.entries()],
				body,
				at: Date.now(),
			};
			drop(id);
			cache.set(id, entry);
			chars += body.length;
			prune(entry.at);
			resolvePending(entry);
		} else {
			resolvePending(null);
		}
		return res;
	} catch (err) {
		resolvePending(null);
		throw err;
	} finally {
		inflight.delete(id);
	}
}
