// Service worker. Push (DESIGN §13, ADR-006): show a reminder, open its page on click. Payload = title + route only.
// Offline (#105, G12): cache the app shell and last-seen pages/data so opening in airplane mode shows Today at once.
// Sign-out wipes `lt-data-v1` so private data never stays behind.
const CACHE = 'lt-shell-v3';
const DATA = 'lt-data-v1';
// #205: offline copies are a convenience, not an archive: capped in count and age
const MAX_ENTRIES = 300;
const MAX_AGE_MS = 14 * 86_400_000;
const INBOX = '/api/reminders/inbox';
const toSignIn = (url) => /^\/(login|signup)(\/|$)/.test(new URL(url).pathname);
// #773: tell open pages when the SW had to fall back to cache while the device stayed online
let swOffline = false;
function notifyOffline(val, live = false) {
	if (swOffline === val) return;
	swOffline = val;
	void self.clients
		.matchAll({ type: 'window', includeUncontrolled: true })
		.then((wins) => wins.forEach((w) => w.postMessage({ type: 'lt:sw-offline', offline: val, live })));
}
self.addEventListener('message', (e) => {
	if (e.data?.type === 'lt:sw-status')
		e.source?.postMessage({ type: 'lt:sw-offline', offline: swOffline, live: false });
});
const fresh = (res) => {
	const d = Date.parse(res?.headers.get('date') ?? '');
	return !!res && (Number.isNaN(d) || Date.now() - d < MAX_AGE_MS);
};
// what a 404 for something stored takes with it: only what can belong to it, by kind (else just itself)
const KINDS = [
	[
		/^\/(api\/)?(pages|databases|database-records)(\/|$)/,
		/^\/(pages|api\/(pages|databases|database-records|attachments|search|graph|page-shortcuts))(\/|$)/,
	],
	[/^\/(notes|(api\/)?keep)(\/|$)/, /^\/(notes|keep|api\/(keep|attachments|search))(\/|$)/],
];
const plain = (url) => new URL(url).pathname.replace(/\/__data\.json$/, '') || '/';
async function forget(store, url) {
	const path = plain(url);
	// stored under any address: a record may be stored by its API address and asked for by its page
	const id = path.match(/\/(?:pages|databases|database-records|notes)\/([^/]+)/)?.[1];
	const keys = await store.keys();
	if (!keys.some((k) => plain(k.url) === path || plain(k.url).split('/').includes(id))) return;
	const gone = KINDS.find(([asked]) => asked.test(path))?.[1];
	for (const k of keys) {
		const p = plain(k.url);
		if (gone ? gone.test(p) : p === path) await store.delete(k);
	}
}
// SvelteKit answers 200 and puts a failed load inside the data (first line; later lines are streamed values)
async function failedLoad(res) {
	try {
		return JSON.parse((await res.text()).split('\n')[0]).nodes?.find((n) => n?.type === 'error');
	} catch {
		return undefined;
	}
}
async function save(store, r, res) {
	if (new URL(r.url).pathname.endsWith('/__data.json')) {
		const failed = await failedLoad(res.clone());
		if (failed) {
			if (failed.status === 404) await forget(store, r.url);
			return;
		}
	}
	await store.put(r, res);
	await trim(store);
}
async function trim(c) {
	const keys = await c.keys(); // insertion order: oldest first
	for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await c.delete(k);
}
// parts of a link that only say what to open on the page: the server never reads them
const OPENS = { '/notes': ['note', 'new', 'share', 'text', 'title', 'url'], '/month': ['d'] };
// #225: the address without those and SvelteKit's invalidation param, keeping scope/filter/date params
function dataKey(url) {
	const next = new URL(url);
	for (const p of OPENS[next.pathname.replace(/\/__data\.json$/, '')] ?? []) next.searchParams.delete(p);
	next.searchParams.delete('x-sveltekit-invalidated');
	next.searchParams.sort();
	next.hash = '';
	return next.href;
}
async function matchData(c, reqUrl) {
	const want = dataKey(reqUrl);
	const keys = await c.keys();
	for (let i = keys.length - 1; i >= 0; i--) {
		const k = keys[i];
		if (dataKey(k.url) !== want) continue;
		const hit = await c.match(k);
		if (fresh(hit)) return hit;
	}
	return null;
}

/** Home or Today without a date, or with the date of today (a reminder's link) */
function isHome(u) {
	if ((u.pathname !== '/' && u.pathname !== '/today') || u.searchParams.has('m')) return false;
	const d = u.searchParams.get('d');
	const n = new Date();
	const two = (x) => String(x).padStart(2, '0');
	return !d || d === `${n.getFullYear()}-${two(n.getMonth() + 1)}-${two(n.getDate())}`;
}

self.addEventListener('install', (e) => {
	self.skipWaiting();
	e.waitUntil(caches.open(CACHE).then((c) => c.add('/offline.html')));
});
self.addEventListener('activate', (e) =>
	e.waitUntil(
		(async () => {
			for (const k of await caches.keys()) if (k !== CACHE && k !== DATA) await caches.delete(k);
			// copies an earlier worker stored that are not stored any more
			const data = await caches.open(DATA);
			for (const k of await data.keys()) {
				const p = new URL(k.url).pathname;
				if (p === INBOX || p.endsWith('/export')) await data.delete(k);
			}
			await self.clients.claim();
		})(),
	),
);
self.addEventListener('fetch', (e) => {
	const r = e.request;
	const u = new URL(r.url);
	if (r.method !== 'GET' || u.origin !== self.location.origin) return;
	// the calendar feed is public machine data, never cached here: after Rotate / Turn off an old URL must
	// stop working at once, and an offline copy would keep serving it (card 07 C4)
	if (u.pathname.startsWith('/cal/')) return;
	// the old address of Notes: also offline, where the server cannot send it on
	if (r.mode === 'navigate' && u.pathname === '/keep')
		return e.respondWith(Response.redirect(`${u.origin}/notes${u.search}`, 307));
	if (
		u.pathname.startsWith('/_app/immutable/') ||
		u.pathname === '/manifest.webmanifest' ||
		u.pathname === '/favicon.svg' ||
		u.pathname.startsWith('/icon-')
	) {
		e.respondWith(
			caches.match(r).then(
				(hit) =>
					hit ||
					fetch(r).then((res) => {
						if (res.ok) {
							const copy = res.clone();
							void caches.open(CACHE).then((c) => c.put(r, copy));
						}
						return res;
					}),
			),
		);
		return;
	}
	// #803: never cache or serve stale exports (export responses are private, no-store)
	const isData =
		u.pathname !== INBOX &&
		(r.mode === 'navigate' ||
			u.pathname.endsWith('/__data.json') ||
			(u.pathname.startsWith('/api/') && u.pathname !== '/healthz' && !u.pathname.endsWith('/export')));
	if (!isData) return;
	e.respondWith(
		(async () => {
			try {
				// opened before asking: if the copy is wiped meanwhile, a late answer goes into the dropped one
				const store = await caches.open(DATA);
				const res = await fetch(r);
				notifyOffline(false, true);
				// session expired / revoked: what this device kept is no longer this viewer's to see (#205)
				const signIn = toSignIn(res.url || r.url);
				if (res.status === 401 || res.status === 403 || signIn) await caches.delete(DATA);
				if (res.status === 404) await forget(store, r.url);
				const isDownload = (res.headers.get('content-disposition') ?? '')
					.toLowerCase()
					.includes('attachment');
				if (
					res.ok &&
					!isDownload &&
					!u.pathname.startsWith('/login') &&
					!u.pathname.startsWith('/setup') &&
					!signIn
				) {
					const todayCopy =
						r.mode === 'navigate' && u.pathname === '/today' && !u.search ? res.clone() : null;
					const saved = save(store, r, res.clone());
					e.waitUntil(
						(todayCopy
							? saved.then(() => store.put('/today', todayCopy)).then(() => trim(store))
							: saved
						).catch(() => {}),
					);
				}
				return res;
			} catch {
				const c = await caches.open(DATA);
				// /login offline: the sign-in page, never someone's cached Today
				if (r.mode === 'navigate' && (u.pathname.startsWith('/login') || u.pathname.startsWith('/setup')))
					return (await caches.match('/offline.html')) || Response.error();
				const pick = async (...tries) => {
					for (const t of tries) {
						const h = await t();
						if (fresh(h)) return h;
					}
					return null;
				};
				const hit = await pick(
					() => c.match(r),
					() => (r.mode === 'navigate' || u.pathname.endsWith('/__data.json') ? matchData(c, r.url) : null),
					// #613: only the home screens fall back to Today / home; any other route says it is offline
					() => (r.mode === 'navigate' && isHome(u) ? c.match('/today') : null),
					() => (r.mode === 'navigate' && isHome(u) ? c.match('/') : null),
				);
				notifyOffline(true);
				if (hit) return hit;
				if (r.mode === 'navigate') {
					const off = await caches.match('/offline.html');
					if (off) return off;
				}
				throw new Error('offline');
			}
		})(),
	);
});

self.addEventListener('push', (e) => {
	let p = { title: 'Reminder', body: '', route: '/', reminderId: '', sourceType: '', sourceId: '' };
	try {
		p = { ...p, ...e.data.json() };
	} catch {
		/* empty or non-JSON push: show the generic one */
	}
	e.waitUntil(
		self.registration.showNotification(p.title, {
			body: p.body,
			data: { route: p.route, reminderId: p.reminderId, sourceType: p.sourceType, sourceId: p.sourceId },
			tag: p.reminderId || p.route,
			renotify: true, // same page again = alert again (else Android swaps it in silently)
			icon: '/icon-192.png', // Android can't draw SVG notification icons
			actions: p.reminderId
				? [
						{ action: 'done', title: 'Done' },
						{ action: 'snooze10', title: 'Snooze 10 min' },
						{ action: 'tomorrow', title: 'Tomorrow' },
					]
				: [],
		}),
	);
});

self.addEventListener('notificationclick', (e) => {
	e.notification.close();
	const d = e.notification.data || {};
	if (d.reminderId && (e.action === 'done' || e.action === 'snooze10' || e.action === 'tomorrow')) {
		const alertFailed = () =>
			self.registration.showNotification(e.notification.title || 'Reminder', {
				body: "Couldn't update reminder — tap to open",
				icon: '/icon-192.png',
				...(e.notification.tag ? { tag: `${e.notification.tag}-err` } : {}),
				data: { route: d.route || '/' },
			});
		e.waitUntil(
			fetch(`/api/reminders/${encodeURIComponent(d.reminderId)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: e.action }),
			}).then(
				(res) => (res.ok ? undefined : alertFailed()),
				() => alertFailed(),
			),
		);
		return;
	}
	const route = d.route || '/';
	// a normal page load: the app checks sign-in + access again before showing anything
	e.waitUntil(
		(async () => {
			const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const w = wins.find((c) => new URL(c.url).origin === self.location.origin);
			if (w) {
				await w.focus();
				return w.navigate(route);
			}
			return self.clients.openWindow(route);
		})(),
	);
});
