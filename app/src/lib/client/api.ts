// Browser fetch helper. Same-origin JSON. Throws ApiError with server message.
export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
	) {
		super(message);
	}
}

/** a request that never got a reply while the device says it is online (#593) */
export const isNoReply = (e: unknown): boolean =>
	e instanceof ApiError && e.status === 0 && typeof navigator !== 'undefined' && navigator.onLine;

export const NO_REPLY = 'No reply from the server. The record may be saved: check before adding another.';

export async function apiFetch<T>(
	method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
	path: string,
	body?: unknown,
	extraHeaders?: Record<string, string>,
): Promise<T> {
	let res: Response;
	const headers: Record<string, string> = {
		...(body !== undefined ? { 'content-type': 'application/json' } : {}),
		...extraHeaders,
	};
	try {
		res = await fetch(path, {
			method,
			headers: Object.keys(headers).length ? headers : undefined,
			body: body !== undefined ? JSON.stringify(body) : undefined,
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
		location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
		throw new ApiError(401, 'unauthorized', 'Log in first');
	}
	const data: unknown = await res.json().catch(() => ({}));
	if (!res.ok) {
		const err = (data as { error?: { code?: string; message?: string } }).error;
		throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `Request failed (${res.status})`);
	}
	return data as T;
}

export const get = <T>(p: string) => apiFetch<T>('GET', p);
export const post = <T>(p: string, b: unknown = {}, h?: Record<string, string>) =>
	apiFetch<T>('POST', p, b, h);
export const patch = <T>(p: string, b: unknown, h?: Record<string, string>) => apiFetch<T>('PATCH', p, b, h);
export const del = <T>(p: string, b?: unknown) => apiFetch<T>('DELETE', p, b);
