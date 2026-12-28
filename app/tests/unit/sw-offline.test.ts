import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://planner.example';
const SW_PATH = join(process.cwd(), 'static/sw.js');
const SW_SOURCE = readFileSync(SW_PATH, 'utf8');

type Listener = (event: unknown) => void;

class MockCache {
	entries = new Map<string, Response>();
	putCalls: string[] = [];
	deleteCalls: string[] = [];

	private keyOf(input: RequestInfo | URL): string {
		if (typeof input === 'string') return new URL(input, ORIGIN).href;
		if (input instanceof URL) return input.href;
		return new URL(input.url, ORIGIN).href;
	}

	async put(req: RequestInfo | URL, res: Response): Promise<void> {
		const k = this.keyOf(req);
		this.putCalls.push(k);
		// Re-insert at the end if updating an existing key, matching Map order / test expectations
		if (this.entries.has(k)) this.entries.delete(k);
		this.entries.set(k, res);
	}

	async match(req: RequestInfo | URL, opts?: CacheQueryOptions): Promise<Response | undefined> {
		const want = new URL(this.keyOf(req));
		for (const [k, res] of this.entries) {
			const have = new URL(k);
			if (have.origin !== want.origin || have.pathname !== want.pathname) continue;
			if (opts?.ignoreSearch || have.search === want.search) return res.clone();
		}
		return undefined;
	}

	async keys(): Promise<Request[]> {
		return [...this.entries.keys()].map((u) => new Request(u));
	}

	async delete(req: RequestInfo | URL): Promise<boolean> {
		const k = this.keyOf(req);
		this.deleteCalls.push(k);
		return this.entries.delete(k);
	}
}

function loadSw(options?: {
	fetch?: (req: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
	shellEntries?: Record<string, Response>;
	dataEntries?: Record<string, Response>;
	showNotification?: (title: string, opts?: NotificationOptions) => Promise<void>;
}) {
	const listeners = new Map<string, Listener[]>();
	const storeMap = new Map<string, MockCache>();
	const shell = new MockCache();
	const data = new MockCache();
	storeMap.set('lt-shell-v2', shell);
	storeMap.set('lt-data-v1', data);

	const postedMessages: unknown[] = [];
	const mockWindow = { postMessage: (msg: unknown) => postedMessages.push(msg) };
	const showNotification = options?.showNotification ?? vi.fn(async () => {});
	const fetchMock = options?.fetch ?? vi.fn(async () => new Response('network down', { status: 503 }));

	const caches = {
		open: async (name: string) => {
			let c = storeMap.get(name);
			if (!c) {
				c = new MockCache();
				storeMap.set(name, c);
			}
			return c;
		},
		match: async (req: RequestInfo | URL, opts?: CacheQueryOptions) => {
			for (const c of storeMap.values()) {
				const hit = await c.match(req, opts);
				if (hit) return hit;
			}
			return undefined;
		},
		keys: async () => [...storeMap.keys()],
		delete: async (name: string) => storeMap.delete(name),
	};

	const self = {
		location: new URL(ORIGIN),
		skipWaiting: vi.fn(),
		clients: {
			claim: vi.fn(async () => {}),
			matchAll: vi.fn(async () => [mockWindow]),
			openWindow: vi.fn(async () => {}),
		},
		registration: { showNotification },
		addEventListener: (type: string, fn: Listener) => {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
	};

	runInNewContext(SW_SOURCE, {
		self,
		caches,
		fetch: fetchMock,
		URL,
		Request,
		Response,
		Headers,
		Date,
		Math,
		JSON,
		encodeURIComponent,
		console,
	});

	// Seed caches after creating mocks
	const seed = async () => {
		for (const [k, v] of Object.entries(options?.shellEntries ?? {})) await shell.put(k, v);
		for (const [k, v] of Object.entries(options?.dataEntries ?? {})) await data.put(k, v);
	};

	const dispatchFetch = async (
		path: string,
		mode: RequestMode = 'cors',
	): Promise<{ response?: Response; error?: unknown; waitUntil: Promise<unknown>[] }> => {
		let responded: Promise<Response> | undefined;
		const waitUntil: Promise<unknown>[] = [];
		const req = new Request(new URL(path, ORIGIN).href);
		Object.defineProperty(req, 'mode', { value: mode });
		const event = {
			request: req,
			respondWith: (p: Promise<Response>) => {
				responded = p;
			},
			waitUntil: (p: Promise<unknown>) => {
				waitUntil.push(p);
			},
		};
		for (const fn of listeners.get('fetch') ?? []) fn(event);
		if (!responded) return { waitUntil };
		try {
			const response = await responded;
			return { response, waitUntil };
		} catch (error) {
			return { error, waitUntil };
		}
	};

	const dispatchNotificationClick = async (event: {
		action: string;
		notification: {
			title?: string;
			tag?: string;
			data?: Record<string, unknown>;
			close: () => void;
		};
	}) => {
		const waitUntil: Promise<unknown>[] = [];
		const full = {
			...event,
			waitUntil: (p: Promise<unknown>) => waitUntil.push(p),
		};
		for (const fn of listeners.get('notificationclick') ?? []) fn(full);
		await Promise.all(waitUntil);
	};

	return {
		data,
		shell,
		postedMessages,
		showNotification,
		fetchMock,
		seed,
		dispatchFetch,
		dispatchNotificationClick,
	};
}

const freshRes = (body: string, contentType = 'text/plain', date = new Date().toUTCString()) =>
	new Response(body, { headers: { 'content-type': contentType, date } });

describe('sw.js offline matching (#2)', () => {
	it('does not fall back to cached /notes for /notes?scope=trash navigation', async () => {
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('Failed to fetch');
			},
			shellEntries: { '/offline.html': freshRes('<h1>offline</h1>', 'text/html') },
			dataEntries: { '/notes': freshRes('<h1>active notes</h1>', 'text/html') },
		});
		await sw.seed();

		const res = await sw.dispatchFetch('/notes?scope=trash', 'navigate');
		expect(await res.response?.text()).toBe('<h1>offline</h1>');
		expect(sw.postedMessages).toContainEqual({ type: 'lt:sw-offline', offline: true, live: false });
	});

	it('does not fall back to cached /api/keep/notes for a filtered query', async () => {
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('Failed to fetch');
			},
			dataEntries: { '/api/keep/notes': freshRes('{"scope":"active"}', 'application/json') },
		});
		await sw.seed();

		const res = await sw.dispatchFetch('/api/keep/notes?scope=trash', 'cors');
		expect((res.error as Error)?.message).toBe('offline');
		expect(sw.postedMessages).toContainEqual({ type: 'lt:sw-offline', offline: true, live: false });
	});

	it('matches /__data.json when only x-sveltekit-invalidated differs and sorts remaining params', async () => {
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('Failed to fetch');
			},
			dataEntries: {
				'/notes/__data.json?a=1&b=2&x-sveltekit-invalidated=01': freshRes(
					'{"nodes":[1]}',
					'application/json',
				),
				'/day/__data.json?date=2026-01-01&x-sveltekit-invalidated=01': freshRes(
					'{"day":"jan1"}',
					'application/json',
				),
			},
		});
		await sw.seed();

		const hit = await sw.dispatchFetch('/notes/__data.json?b=2&x-sveltekit-invalidated=10&a=1');
		expect(await hit.response?.text()).toBe('{"nodes":[1]}');

		const wrongScope = await sw.dispatchFetch('/notes/__data.json?scope=trash&x-sveltekit-invalidated=10');
		expect((wrongScope.error as Error)?.message).toBe('offline');

		const wrongDate = await sw.dispatchFetch('/day/__data.json?date=2026-01-02&x-sveltekit-invalidated=01');
		expect((wrongDate.error as Error)?.message).toBe('offline');
	});

	it('keeps /__data.json binder and label params distinct and prefers newest fresh copy', async () => {
		const staleDate = new Date(Date.now() - 20 * 86_400_000).toUTCString();
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('Failed to fetch');
			},
			dataEntries: {
				'/notes/__data.json?binder=b1&x-sveltekit-invalidated=01': freshRes(
					'stale',
					'application/json',
					staleDate,
				),
				'/notes/__data.json?binder=b1&x-sveltekit-invalidated=10': freshRes('fresh-b1', 'application/json'),
				'/notes/__data.json?label=l1&x-sveltekit-invalidated=01': freshRes('fresh-l1', 'application/json'),
			},
		});
		await sw.seed();

		const b1 = await sw.dispatchFetch('/notes/__data.json?binder=b1&x-sveltekit-invalidated=11');
		expect(await b1.response?.text()).toBe('fresh-b1');

		const l1 = await sw.dispatchFetch('/notes/__data.json?label=l1&x-sveltekit-invalidated=11');
		expect(await l1.response?.text()).toBe('fresh-l1');
	});

	it('keeps the / and /today navigation fallback to cached /today', async () => {
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('Failed to fetch');
			},
			shellEntries: { '/offline.html': freshRes('<h1>offline</h1>', 'text/html') },
			dataEntries: { '/today': freshRes('<h1>today</h1>', 'text/html') },
		});
		await sw.seed();

		const home = await sw.dispatchFetch('/', 'navigate');
		expect(await home.response?.text()).toBe('<h1>today</h1>');
		const today = await sw.dispatchFetch('/today', 'navigate');
		expect(await today.response?.text()).toBe('<h1>today</h1>');
	});
});

describe('sw.js offline: what a link opens is not what a page loads', () => {
	const down = async () => {
		throw new TypeError('Failed to fetch');
	};
	const offline = { '/offline.html': freshRes('offline', 'text/html') };
	const open = async (cached: Record<string, string>, path: string) => {
		const sw = loadSw({
			fetch: down,
			shellEntries: { '/offline.html': freshRes('offline', 'text/html') },
			dataEntries: Object.fromEntries(Object.entries(cached).map(([k, v]) => [k, freshRes(v, 'text/html')])),
		});
		await sw.seed();
		return (await sw.dispatchFetch(path, 'navigate')).response?.text();
	};
	const day = (add: number) => {
		const d = new Date();
		d.setDate(d.getDate() + add);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	};

	it.each(['new=1', 'new', 'note=kn_1', 'share=1', 'text=milk&title=Shop&url=https%3A%2F%2Fa.example'])(
		'/notes?%s opens the saved notes',
		async (q) => {
			expect(await open({ '/notes': 'notes' }, `/notes?${q}`)).toBe('notes');
			expect(await open({ '/notes?scope=trash': 'trash' }, `/notes?${q}`)).toBe('offline');
			expect(await open({ '/notes?scope=trash': 'trash' }, `/notes?scope=trash&${q}`)).toBe('trash');
		},
	);

	it('a picked day of the month opens the saved month, another month does not', async () => {
		expect(await open({ '/month': 'this month' }, '/month?d=2026-12-05')).toBe('this month');
		expect(await open({ '/month': 'this month' }, '/month?m=2027-01')).toBe('offline');
		expect(await open({ '/month?m=2027-01': 'jan' }, '/month?m=2027-01&d=2027-01-05')).toBe('jan');
	});

	it('data requests ignore the same parts', async () => {
		const sw = loadSw({
			fetch: down,
			shellEntries: offline,
			dataEntries: { '/notes/__data.json?x-sveltekit-invalidated=01': freshRes('notes', 'application/json') },
		});
		await sw.seed();
		const r = await sw.dispatchFetch('/notes/__data.json?new=1&x-sveltekit-invalidated=11');
		expect(await r.response?.text()).toBe('notes');
	});

	it.each(['/', '/today'])('%s never shows today for another day or month', async (path) => {
		const saved = { '/today': 'today' };
		expect(await open(saved, `${path}?d=${day(3)}`)).toBe('offline');
		expect(await open(saved, `${path}?m=2031-03`)).toBe('offline');
		expect(await open(saved, `${path}?d=${day(0)}`)).toBe('today'); // a reminder's link
		expect(await open(saved, `${path}?item=it_1`)).toBe('today');
		expect(await open(saved, `${path}?add=1`)).toBe('today');
	});
});

describe('sw.js push notification action failures (#4)', () => {
	it('closes notification synchronously and stays quiet on 200 OK', async () => {
		const close = vi.fn();
		let resolveFetch!: (r: Response) => void;
		const showNotification = vi.fn(async () => {});
		const sw = loadSw({
			fetch: () =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
			showNotification,
		});

		const clickPromise = sw.dispatchNotificationClick({
			action: 'done',
			notification: {
				title: 'Buy milk',
				tag: 'rem_1',
				data: { reminderId: 'rem_1', route: '/today?item=i1' },
				close,
			},
		});
		expect(close).toHaveBeenCalledTimes(1);
		resolveFetch(new Response('{}', { status: 200 }));
		await clickPromise;
		expect(showNotification).not.toHaveBeenCalled();
	});

	it('alerts on non-ok response with error tag, icon, and fallback route', async () => {
		const close = vi.fn();
		const showNotification = vi.fn(async () => {});
		const sw = loadSw({
			fetch: async () => new Response('missing', { status: 404 }),
			showNotification,
		});

		await sw.dispatchNotificationClick({
			action: 'snooze10',
			notification: {
				title: 'Dentist',
				tag: 'rem_2',
				data: { reminderId: 'rem_2', route: '/today?item=i2' },
				close,
			},
		});
		expect(close).toHaveBeenCalledTimes(1);
		expect(showNotification).toHaveBeenCalledWith('Dentist', {
			body: "Couldn't update reminder — tap to open",
			icon: '/icon-192.png',
			tag: 'rem_2-err',
			data: { route: '/today?item=i2' },
		});
	});

	it('alerts on network error and omits tag when original tag is absent', async () => {
		const showNotification = vi.fn(async () => {});
		const sw = loadSw({
			fetch: async () => {
				throw new TypeError('offline');
			},
			showNotification,
		});

		await sw.dispatchNotificationClick({
			action: 'tomorrow',
			notification: {
				title: '',
				data: { reminderId: 'rem_3' },
				close: vi.fn(),
			},
		});
		expect(showNotification).toHaveBeenCalledWith('Reminder', {
			body: "Couldn't update reminder — tap to open",
			icon: '/icon-192.png',
			data: { route: '/' },
		});
	});
});

describe('sw.js /today waitUntil, trim, and offline miss notification (#15)', () => {
	it('awaits /today put and trims cache inside e.waitUntil()', async () => {
		const prefill: Record<string, Response> = {};
		for (let i = 0; i < 300; i++) prefill[`/p/${i}`] = freshRes(`p${i}`, 'text/html');
		const sw = loadSw({
			fetch: async () => freshRes('<h1>today fresh</h1>', 'text/html'),
			dataEntries: prefill,
		});
		await sw.seed();

		const res = await sw.dispatchFetch('/today', 'navigate');
		expect(await res.response?.text()).toBe('<h1>today fresh</h1>');
		expect(res.waitUntil.length).toBe(1);
		await Promise.all(res.waitUntil);

		expect(sw.data.putCalls.filter((u) => u === `${ORIGIN}/today`)).toHaveLength(2);
		expect(sw.data.entries.size).toBe(300);
		expect(await (await sw.data.match('/today'))?.text()).toBe('<h1>today fresh</h1>');
	});
});
