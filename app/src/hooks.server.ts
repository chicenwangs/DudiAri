// init (env + db + migrate + purge) · proxy check · origin check · session · guard · security headers.
import { isIP } from 'node:net';
import { redirect, type Handle, type HandleServerError, type ServerInit } from '@sveltejs/kit';
import { env as privateEnv } from '$env/dynamic/private';
import { env, initEnv } from '$lib/server/env';
import { migrateDb, openDb, setHandle } from '$lib/server/db';
import { loadSession } from '$lib/server/auth';
import { setupOpen } from '$lib/server/setup';
import { purgeAll } from '$lib/server/purge';
import * as jobs from '$lib/server/jobs';
import { requestLimit, tooBigMessage } from '$lib/page-rules';

export const init: ServerInit = async () => {
	const e = initEnv(privateEnv); // throws -> boot fails (fail fast)
	const h = openDb(e.DATABASE_PATH);
	migrateDb(h);
	setHandle(h);
	purgeAll();
	const purgeTimer = setInterval(() => {
		try {
			purgeAll();
		} catch (err) {
			console.error('[purge]', err instanceof Error ? err.message : String(err));
		}
	}, 3_600_000);
	purgeTimer.unref();
	jobs.start(); // reminders (DESIGN §13)
	// adapter-node emits this after SIGTERM/SIGINT once in-flight requests finish: close SQLite cleanly (WAL checkpoint)
	process.once('sveltekit:shutdown' as NodeJS.Signals, async () => {
		clearInterval(purgeTimer);
		try {
			await jobs.stop(); // wait for in-flight tick before the DB closes
		} catch (err) {
			console.error('[shutdown] jobs stop failed:', err instanceof Error ? err.message : String(err));
		}
		try {
			h.sqlite.pragma('wal_checkpoint(PASSIVE)');
		} catch (err) {
			console.error('[shutdown] wal checkpoint failed:', err instanceof Error ? err.message : String(err));
		}
		try {
			h.sqlite.close();
			console.log('[shutdown] db closed');
		} catch (err) {
			console.error('[shutdown] db close failed:', err instanceof Error ? err.message : String(err));
		}
	});
	console.log(
		`[boot] v${process.env.APP_VERSION ?? 'dev'} db ready, origin=${e.ORIGIN}, secureCookies=${e.secureCookies}, proxyHeader=${e.ADDRESS_HEADER ?? 'none'}, jobs=${e.JOBS_ENABLED}, push=${e.VAPID_PUBLIC_KEY ? 'on' : 'off'}`,
	);
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// /cal/<token>.ics = the public calendar feed (card 07): fetched by calendar apps, not the browser session
const PUBLIC = [/^\/login\/?$/, /^\/signup\/?$/, /^\/setup\/?$/, /^\/healthz\/?$/, /^\/cal\//];
const isPublic = (p: string) => PUBLIC.some((r) => r.test(p));

export const handle: Handle = async ({ event, resolve }) => {
	const path = event.url.pathname;
	// SvelteKit does not catch anything thrown here for an address it cannot decode, so answer at once
	try {
		path.split('%25').map(decodeURI);
	} catch {
		return new Response('Bad request', { status: 400 });
	}
	const e = env();
	const api = path.startsWith('/api/');

	// 1 proxy: behind tunnel, header must exist (fail closed). /healthz exempt: the container's own
	// HEALTHCHECK calls 127.0.0.1 without the tunnel header, and it returns nothing private.
	// value must be one IP literal (a forged list or junk would become a rate-limit key)
	if (
		e.ADDRESS_HEADER &&
		path !== '/healthz' &&
		path !== '/healthz/' &&
		!isIP(event.request.headers.get(e.ADDRESS_HEADER) ?? '')
	) {
		return new Response('Bad request', { status: 400 });
	}

	// 2 origin: every non-GET must come from ORIGIN. Missing Origin = 403.
	if (!SAFE_METHODS.has(event.request.method)) {
		if (event.request.headers.get('origin') !== e.ORIGIN) return jsonOr(api, 403, 'bad_origin', 'Bad origin');
	}

	// 2b body size: uploads may be large (adapter BODY_SIZE_LIMIT is raised for them), a page save somewhat,
	// every other route stays small
	const len = Number(event.request.headers.get('content-length') ?? 0);
	const upload = path === '/api/attachments' && event.request.method === 'POST';
	const method = event.request.method;
	if (len > requestLimit(method, path) && !upload)
		return jsonOr(api, 413, 'too_large', tooBigMessage(method, path));
	// a chunked body has no Content-Length, so the check above can't see it: it would reach the 26 MB adapter limit
	if (
		!upload &&
		!event.request.headers.has('content-length') &&
		event.request.headers.has('transfer-encoding')
	)
		return jsonOr(api, 411, 'length_required', 'Length required');

	// 3 session (+ sliding)
	const s = path === '/healthz' || path === '/healthz/' ? null : loadSession(event.cookies);
	event.locals.user = s?.user ?? null;
	event.locals.session = s?.session ?? null;

	// a tab still showing another account must not read or write through this session
	const as = event.request.headers.get('x-lt-user');
	if (api && as && event.locals.user && as !== event.locals.user.id)
		return jsonOr(true, 401, 'unauthorized', 'Log in first');

	// 4 guard
	if (!event.locals.user && !isPublic(path)) {
		if (api) return jsonOr(true, 401, 'unauthorized', 'Log in first');
		if (setupOpen()) redirect(303, '/setup');
		const next = path + event.url.search;
		redirect(303, next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
	}

	// theme: user pref, else cookie (login page), else dark. Set on <html> and theme-color server side = no flash (#114).
	const ck = event.cookies.get('lt_theme');
	const theme = event.locals.user?.theme ?? (ck === 'light' ? 'light' : 'dark');
	// #265 look per device (cookie lt_look, default classic): set server side too, so Duck Pond never flashes
	const look = event.cookies.get('lt_look') === 'duck' ? 'duck' : 'classic';
	const themeColor =
		look === 'duck' ? (theme === 'light' ? '#FFD21F' : '#221E18') : theme === 'light' ? '#e8d9e6' : '#0e0d2a';
	const res = await resolve(event, {
		transformPageChunk: ({ html }) =>
			html.replace('%lt.theme%', theme).replace('%lt.look%', look).replace('%lt.theme_color%', themeColor),
	});

	// 5 headers (CSP comes from kit.csp)
	res.headers.set('Referrer-Policy', 'same-origin');
	res.headers.set('X-Content-Type-Options', 'nosniff');
	res.headers.set('X-Frame-Options', 'DENY');
	res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
	// the feed is public and fetched by a calendar app: no same-origin resource block, keep its own cache header
	const feed = path.startsWith('/cal/');
	if (!feed) res.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
	if (e.ORIGIN.startsWith('https://')) res.headers.set('Strict-Transport-Security', 'max-age=31536000'); // browsers ignore it over http
	if (event.locals.user && !feed) res.headers.set('Cache-Control', 'private, no-store');
	return res;
};

function jsonOr(api: boolean, status: number, code: string, message: string): Response {
	return api
		? new Response(JSON.stringify({ error: { code, message } }), {
				status,
				headers: { 'content-type': 'application/json' },
			})
		: new Response(message, { status });
}

export const handleError: HandleServerError = ({ error, event, status }) => {
	// log path + status only. never body, cookies, tokens.
	if (status === 404) return { code: 'not_found', message: 'Not found' };
	const msg = error instanceof Error ? error.message : 'unknown';
	console.error(`[error] ${status} ${event.request.method} ${event.url.pathname}: ${msg}`);
	return { code: 'internal', message: 'Something broke' };
};
