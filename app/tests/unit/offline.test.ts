// #181: a queued offline op is kept when the server fails or the session expired; only a clear 4xx drops it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	closeQueue,
	dropQueued,
	enqueue,
	enqueueAction,
	flushQueue,
	hydrateOfflineQueue,
	markSignOut,
	pendingPatch,
	queued,
	queuedNewNotes,
	queuedNotes,
	queuedOp,
	resolveQueuedImages,
	settleSignOut,
	startQueueRetry,
	syncedNote,
	wipe,
} from '../../src/lib/client/offline';

const store = new Map<string, string>();
beforeEach(() => {
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
	});
	vi.stubGlobal('location', { href: '', pathname: '/today', search: '' });
});
const reply = (status: number) =>
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{}', { status })),
	);

describe('offline queue flush', () => {
	it('keeps ops on 500 and 401, drops them on 404, sends them on 200', async () => {
		enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title: 'x' } });
		for (const s of [500, 401]) {
			reply(s);
			await flushQueue();
			expect(queued()).toBe(1);
		}
		reply(404);
		await flushQueue();
		expect(queued()).toBe(0);
		enqueueAction({ key: 'b', method: 'PATCH', path: '/api/items/b', payload: { title: 'y' } });
		reply(200);
		expect((await flushQueue()).planner).toBe(1);
		expect(queued()).toBe(0);
	});

	// back online while the flush of a moment ago is still failing: the signal must not get lost for 30 s
	it('asked again while a flush runs: goes over what is left once more', async () => {
		enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title: 'x' } });
		let drop!: (e: Error) => void;
		const fetched = vi
			.fn(async () => new Response('{}', { status: 200 }))
			.mockImplementationOnce(() => new Promise((_, no) => (drop = no)));
		vi.stubGlobal('fetch', fetched);
		const first = flushQueue();
		await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
		const second = flushQueue();
		drop(new TypeError('Failed to fetch'));
		expect((await second).planner).toBe(1);
		expect(await first).toEqual(await second);
		expect(queued()).toBe(0);
		expect(fetched).toHaveBeenCalledTimes(2);
	});

	// every answer of the server can ask for a flush again (lt:net): at most one more round, never a loop
	it('asked again by its own requests: one more round, then it waits for the next retry', async () => {
		enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title: 'x' } });
		const fetched = vi.fn(async () => {
			await Promise.resolve();
			if (fetched.mock.calls.length < 20) void flushQueue();
			return new Response('{}', { status: 500 });
		});
		vi.stubGlobal('fetch', fetched);
		await flushQueue();
		expect(fetched).toHaveBeenCalledTimes(2);
		expect(queued()).toBe(1);
	});

	// #577: two tabs share one queue; the flush runs under a web lock so they never send the same op twice
	it('runs under the lt-flush lock when the browser has one', async () => {
		const names: string[] = [];
		vi.stubGlobal('navigator', {
			locks: {
				request: (name: string, fn: () => Promise<unknown>) => {
					names.push(name);
					return fn();
				},
			},
		});
		try {
			enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title: 'x' } });
			reply(200);
			await flushQueue();
			expect(names).toEqual(['lt-flush']);
			expect(queued()).toBe(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

// #304: a queued note edit the server refused as stale is kept as an offline copy, never reported as plainly sent
describe('stale note edit', () => {
	it('409 on the queued PATCH posts an (offline copy) and counts it as a copy, not as sent', async () => {
		enqueue({ key: 'n1', noteId: 'kn_1', revision: 1, payload: { title: 'T', body: 'OFFLINE-B' } });
		const calls: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: string, init: { method: string; body: string }) => {
				calls.push(`${init.method} ${u} ${init.body}`);
				return new Response('{}', { status: init.method === 'PATCH' ? 409 : 201 });
			}),
		);
		const r = await flushQueue();
		expect(r).toMatchObject({ sent: 0, copies: 1 });
		expect(calls[1]).toContain('(offline copy)');
		expect(queued()).toBe(0);
	});

	it('does not count or drop a conflict copy when the copy POST fails with 500 (#629)', async () => {
		enqueue({ key: 'k1', noteId: 'k1', revision: 1, payload: { title: 'Mine' } });
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.endsWith('/k1'))
					return new Response(JSON.stringify({ message: 'conflict' }), { status: 409 });
				return new Response(JSON.stringify({ code: 'internal', message: 'Something broke' }), {
					status: 500,
				});
			}),
		);
		const r = await flushQueue();
		expect(r).toMatchObject({ sent: 0, copies: 0 });
		expect(queued()).toBe(1);
	});

	it('caps long title at 300 chars on 409 offline copy and dropQueued removes superseded draft (#629 #547)', async () => {
		const longTitle = 'A'.repeat(295);
		enqueue({ key: 'k2', noteId: 'k2', revision: 1, payload: { title: longTitle } });
		let postedTitle = '';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url.endsWith('/k2'))
					return new Response(JSON.stringify({ message: 'conflict' }), { status: 409 });
				postedTitle = (JSON.parse(String(init?.body)) as { title: string }).title;
				return new Response(JSON.stringify({ note: { id: 'kn_copy' } }), { status: 201 });
			}),
		);
		const r = await flushQueue();
		expect(r).toMatchObject({ sent: 0, copies: 1, copyFailed: 0 });
		expect(postedTitle.length).toBeLessThanOrEqual(300);
		expect(postedTitle.endsWith('(offline copy)')).toBe(true);

		enqueue({ key: 'new_1', noteId: null, payload: { title: 'Draft' } });
		expect(queued()).toBe(1);
		dropQueued('new_1');
		expect(queued()).toBe(0);
	});

	it('keeps a 4xx refused conflict copy as a local failed note without auto-retrying it (#629)', async () => {
		enqueue({
			key: 'k3',
			noteId: 'k3',
			revision: 1,
			payload: { title: 'LostText', body: 'important offline text' },
		});
		let copyPosts = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.endsWith('/k3')) return new Response('{"message":"conflict"}', { status: 409 });
				copyPosts++;
				return new Response('{"message":"bad"}', { status: 400 });
			}),
		);
		const r1 = await flushQueue();
		expect(r1).toMatchObject({ sent: 0, copies: 0, copyFailed: 1 });
		expect(queued()).toBe(0); // not counted as pending retry
		const local = queuedNewNotes();
		expect(local).toHaveLength(1);
		expect(local[0]).toMatchObject({
			noteId: null,
			failed: true,
			payload: { title: 'LostText (offline copy)', body: 'important offline text' },
		});
		// a subsequent flush does not retry the failed copy
		const r2 = await flushQueue();
		expect(r2).toMatchObject({ sent: 0, copies: 0, copyFailed: 0 });
		expect(copyPosts).toBe(1);
	});

	it('keeps a re-edited failed new note on the device when a 4xx flush refuses it again (#629)', async () => {
		enqueue({
			key: 'failed_new_1',
			noteId: null,
			failed: true,
			payload: { title: 'Kept', body: 'first draft' },
		});
		// reopening the failed note offline and editing re-enqueues the same key without failed
		enqueue({
			key: 'failed_new_1',
			noteId: null,
			payload: { title: 'Kept', body: 'edited offline draft' },
		});
		expect(queued()).toBe(1);
		let posts = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				posts++;
				return new Response('{"message":"bad"}', { status: 400 });
			}),
		);
		const r1 = await flushQueue();
		expect(r1).toMatchObject({ sent: 0, copies: 0, copyFailed: 1 });
		expect(queued()).toBe(0);
		const local = queuedNewNotes();
		expect(local).toHaveLength(1);
		expect(local[0]).toMatchObject({
			key: 'failed_new_1',
			noteId: null,
			failed: true,
			payload: { title: 'Kept', body: 'edited offline draft' },
		});
		// a subsequent flush does not retry it
		const r2 = await flushQueue();
		expect(r2).toMatchObject({ sent: 0, copies: 0, copyFailed: 0 });
		expect(posts).toBe(1);
	});
});

// #313: a sign-out that never reached the server must not wipe the queue
describe('sign-out wipe', () => {
	const add = () => enqueueAction({ key: 'a', method: 'POST', path: '/api/items', payload: { title: 'x' } });
	it('keeps the queue when still signed in after the sign-out attempt', () => {
		add();
		markSignOut();
		settleSignOut(true);
		expect(queued()).toBe(1);
		settleSignOut(false); // mark is gone: a later signed-out load (session expiry) does not wipe either
		expect(queued()).toBe(1);
	});
	it('wipes once the next page loads signed out', () => {
		add();
		localStorage.setItem('lt-search-recent', '["secret"]');
		markSignOut();
		settleSignOut(false);
		expect(queued()).toBe(0);
		expect(localStorage.getItem('lt-search-recent')).toBeNull();
	});
});

// #619: a queued op is retried every 30 s while online (the server can come back without an online event)
describe('queue retry', () => {
	it('startQueueRetry retries every 30 s while online and stops cleanly', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('navigator', { onLine: true });
		vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
		try {
			enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title: 'x' } });
			let calls = 0;
			const stop = startQueueRetry(() => calls++);
			await vi.advanceTimersByTimeAsync(90_000);
			expect(calls).toBe(3);
			stop();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(calls).toBe(3);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});
});

// PR 869: #664, #671, #739, #758, #818, #843, #577/#308
describe('PR 869 offline queue reliability', () => {
	it('keeps a 404 or 403 refused edit on an existing note marked failed instead of dropping it (#664)', async () => {
		for (const status of [404, 403]) {
			store.clear();
			enqueue({
				key: 'kn_gone',
				noteId: 'kn_gone',
				revision: 1,
				payload: { title: 'Trashed elsewhere', body: 'precious offline text' },
			});
			let calls = 0;
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => {
					calls++;
					return new Response('{"error":{"code":"not_found","message":"Not found"}}', { status });
				}),
			);
			const r1 = await flushQueue();
			expect(r1).toMatchObject({ sent: 0, copies: 0, copyFailed: 1 });
			expect(queued()).toBe(0);
			const op = queuedOp('kn_gone');
			expect(op).toBeDefined();
			expect(op?.failed).toBe(true);
			expect(op?.payload.body).toBe('precious offline text');
			// next flush does not auto-retry the refused edit
			const r2 = await flushQueue();
			expect(r2).toMatchObject({ sent: 0, copies: 0, copyFailed: 0 });
			expect(calls).toBe(1);
		}
	});

	it('mirrors writes to native OfflineStore and hydrates lost localStorage on relaunch (#671)', async () => {
		const nativeMap = new Map<string, string>();
		vi.stubGlobal('Capacitor', {
			isNativePlatform: () => true,
			Plugins: {
				OfflineStore: {
					set: async ({ key, value }: { key: string; value: string }) => {
						nativeMap.set(key, value);
					},
					get: async ({ key }: { key: string }) => ({ value: nativeMap.get(key) ?? null }),
					remove: async ({ key }: { key: string }) => {
						nativeMap.delete(key);
					},
					clear: async () => {
						nativeMap.clear();
					},
				},
			},
		});
		try {
			enqueue({
				key: 'kn_dur',
				noteId: 'kn_dur',
				revision: 1,
				payload: { title: 'Durable', body: 'survives force-stop' },
			});
			enqueueAction({
				key: 'qa_1',
				method: 'POST',
				path: '/api/quickadd',
				payload: { text: 'Milk tomorrow 9am' },
			});
			expect(nativeMap.get('lt_keep_queue')).toContain('survives force-stop');
			expect(nativeMap.get('lt_action_queue')).toContain('Milk tomorrow 9am');

			// simulate Android force-stop wiping uncommitted localStorage
			store.clear();
			expect(queued()).toBe(0);

			const restored = await hydrateOfflineQueue();
			expect(restored).toBe(true);
			expect(queued()).toBe(2);
			expect(queuedOp('kn_dur')?.payload.body).toBe('survives force-stop');

			// wipe clears native store too
			wipe();
			expect(nativeMap.size).toBe(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('normalizes encoded %40 and raw @ paths in pendingPatch and enqueueAction (#758)', () => {
		enqueueAction({
			key: '/api/items/it_1%402026-12-21',
			method: 'PATCH',
			path: '/api/items/it_1%402026-12-21',
			payload: { status: 'doing' },
		});
		expect(pendingPatch('/api/items/it_1@2026-12-21')).toEqual({ status: 'doing' });
		// second update with raw @ merges into the same entry instead of duplicating
		enqueueAction({
			key: '/api/items/it_1@2026-12-21',
			method: 'PATCH',
			path: '/api/items/it_1@2026-12-21',
			payload: { status: 'done' },
		});
		expect(queued()).toBe(1);
		expect(pendingPatch('/api/items/it_1@2026-12-21')).toEqual({ status: 'done' });
		expect(pendingPatch('/api/items/it_1%402026-12-21')).toEqual({ status: 'done' });
	});

	it('lists both new and existing queued notes and preserves base revision on re-edit (#818)', () => {
		enqueue({
			key: 'kn_existing',
			noteId: 'kn_existing',
			revision: 3,
			payload: { title: 'Shared', body: 'FIRST OFFLINE EDIT' },
		});
		enqueue({
			key: 'new_1',
			noteId: null,
			payload: { title: 'New offline', body: 'draft' },
		});
		expect(queuedNotes()).toHaveLength(2);
		expect(queuedOp('kn_existing')?.payload.body).toBe('FIRST OFFLINE EDIT');
		const firstOpId = queuedOp('kn_existing')?.opId;
		expect(firstOpId).toBeTruthy();

		// second offline edit updates body & generates a new opId while keeping base revision 3
		enqueue({
			key: 'kn_existing',
			noteId: 'kn_existing',
			payload: { body: 'FIRST OFFLINE EDIT + SECOND' },
		});
		const updated = queuedOp('kn_existing');
		expect(updated?.revision).toBe(3);
		expect(updated?.payload.body).toBe('FIRST OFFLINE EDIT + SECOND');
		expect(updated?.opId).toBeTruthy();
		expect(updated?.opId).not.toBe(firstOpId);
	});

	it('sends X-Idempotency-Key on queued requests and verifies before creating an offline copy on 409 (#843 #577)', async () => {
		enqueue({
			key: 'kn_same',
			noteId: 'kn_same',
			revision: 1,
			attempted: true, // simulates a reply lost / force-stop after server committed (#843)
			payload: { type: 'text', title: 'Same', body: 'ALREADY COMMITTED', items: [] },
		});
		enqueueAction({
			key: 'qa_idem',
			method: 'POST',
			path: '/api/quickadd',
			payload: { text: 'Test 9am' },
		});
		const seenHeaders: Array<{ method: string; url: string; key: string | null }> = [];
		let postCopies = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				const h = (init?.headers ?? {}) as Record<string, string>;
				seenHeaders.push({ method, url, key: h['x-idempotency-key'] ?? null });
				if (method === 'PATCH' && url.endsWith('/kn_same')) {
					// simulate server restart after commit: idempotency cache missed, returns 409
					return new Response('{"error":{"code":"conflict","message":"conflict"}}', { status: 409 });
				}
				if (method === 'GET' && url.endsWith('/kn_same')) {
					// server already has the exact edit!
					return new Response(
						JSON.stringify({
							note: {
								id: 'kn_same',
								type: 'text',
								title: 'Same',
								body: 'ALREADY COMMITTED',
								items: [],
								revision: 2,
							},
						}),
						{ status: 200 },
					);
				}
				if (method === 'POST' && url === '/api/keep/notes') {
					postCopies++;
					return new Response('{}', { status: 201 });
				}
				return new Response('{}', { status: 201 });
			}),
		);
		const r = await flushQueue();
		expect(r).toMatchObject({ sent: 1, copies: 0, copyFailed: 0, planner: 1 });
		expect(postCopies).toBe(0);
		expect(seenHeaders.find((x) => x.method === 'PATCH')?.key).toBeTruthy();
		expect(seenHeaders.find((x) => x.method === 'POST' && x.url === '/api/quickadd')?.key).toBeTruthy();
	});

	it('records synced server id and revision for a queued new note so an open editor adopts it (#739)', async () => {
		enqueue({
			key: 'new_open',
			noteId: null,
			payload: { id: 'kn_clientid1234', title: 'Offline Note', body: 'hi' },
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ note: { id: 'kn_clientid1234', revision: 1 } }), {
						status: 201,
					}),
			),
		);
		await flushQueue();
		expect(syncedNote('new_open')).toEqual({ id: 'kn_clientid1234', revision: 1 });
	});

	it('merges newer and missing ops from durable mirror even when localStorage is non-empty (#671)', async () => {
		const nativeMap = new Map<string, string>();
		nativeMap.set(
			'lt_keep_queue',
			JSON.stringify([
				{
					key: 'kn_1',
					opId: 'op_v2',
					noteId: 'kn_1',
					revision: 1,
					editedAt: '2026-12-21T10:05:00Z',
					payload: { title: 'A', body: 'v2-newer' },
				},
				{
					key: 'kn_2',
					opId: 'op_n2',
					noteId: 'kn_2',
					revision: 1,
					editedAt: '2026-12-21T10:06:00Z',
					payload: { title: 'B', body: 'second-edit' },
				},
			]),
		);
		// localStorage only flushed the older v1 edit before force-stop
		store.set(
			'lt_keep_queue',
			JSON.stringify([
				{
					key: 'kn_1',
					opId: 'op_v1',
					noteId: 'kn_1',
					revision: 1,
					editedAt: '2026-12-21T10:00:00Z',
					payload: { title: 'A', body: 'v1-older' },
				},
			]),
		);
		vi.stubGlobal('Capacitor', {
			isNativePlatform: () => true,
			Plugins: {
				OfflineStore: {
					set: async ({ key, value }: { key: string; value: string }) => {
						nativeMap.set(key, value);
					},
					get: async ({ key }: { key: string }) => ({ value: nativeMap.get(key) ?? null }),
					remove: async ({ key }: { key: string }) => {
						nativeMap.delete(key);
					},
					clear: async () => {
						nativeMap.clear();
					},
				},
			},
		});
		try {
			const restored = await hydrateOfflineQueue();
			expect(restored).toBe(true);
			expect(queued()).toBe(2);
			expect(queuedOp('kn_1')?.payload.body).toBe('v2-newer');
			expect(queuedOp('kn_2')?.payload.body).toBe('second-edit');
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

// #760: Undo (or any edit) while the entry is on its way must not be removed with the one that was sent
describe('entry changed while it was being sent', () => {
	type Call = { method: string; url: string; body: Record<string, unknown> };
	/** the first request runs `edit` before it is answered with `status`; returns every request */
	const during = (edit: () => void, status = 200) => {
		const calls: Call[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				calls.push({ method: init?.method ?? 'GET', url, body: JSON.parse(String(init?.body ?? '{}')) });
				const first = calls.length === 1;
				if (first) edit();
				return new Response(JSON.stringify({ note: { id: 'kn_1', revision: first ? 2 : 3 } }), {
					status: first ? status : 200,
				});
			}),
		);
		return calls;
	};
	const note = (body: string) => enqueue({ key: 'kn_1', noteId: 'kn_1', revision: 1, payload: { body } });

	it('stays queued and goes next, on the revision the first send returned', async () => {
		note('a');
		const calls = during(() => note('ab'));
		expect(await flushQueue()).toMatchObject({ sent: 2, copies: 0 });
		expect(calls.map((c) => c.method)).toEqual(['PATCH', 'PATCH']);
		expect(calls[1]!.body).toEqual({ body: 'ab', revision: 2 });
		expect(queued()).toBe(0);
	});

	it('a note made offline: the later entry updates it, no second create', async () => {
		const made = (body: string) => enqueue({ key: 'new_1', noteId: null, payload: { id: 'kn_1', body } });
		made('a');
		const calls = during(() => made('ab'), 201);
		expect(await flushQueue()).toMatchObject({ sent: 2, copies: 0 });
		expect(calls[1]).toMatchObject({ method: 'PATCH', url: '/api/keep/notes/kn_1' });
		expect(calls[1]!.body).toEqual({ body: 'ab', revision: 2 });
		expect(queued()).toBe(0);
	});

	it('stays pending when the first send is refused', async () => {
		note('a');
		const calls = during(() => note('ab'), 400);
		await flushQueue();
		expect(calls[1]!.body).toMatchObject({ body: 'ab' });
		expect(queued()).toBe(0);
		expect(queuedNotes().filter((o) => o.failed)).toHaveLength(0);
	});

	it('planner action: the later fields are sent too, stamped after the first', async () => {
		const act = (payload: Record<string, unknown>, editedAt?: string) =>
			enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload, editedAt });
		act({ title: 'x' }, '2026-01-01T00:00:00Z');
		const calls = during(() => act({ done: true }, '2026-01-01T00:00:01Z'));
		expect((await flushQueue()).planner).toBe(2);
		expect(calls[1]!.body).toMatchObject({ title: 'x', done: true });
		expect(String(calls[1]!.body.editedAt) > '2026-01-02').toBe(true);
		expect(queued()).toBe(0);
	});
});

// QA Charter 2: #1, #2, #3, #4, #5, #6
describe('QA Charter 2 offline data-loss fixes', () => {
	const att = (id: string, name = `${id}.png`) => ({
		id,
		name,
		mime: 'image/png',
		size: 123,
		url: `/api/attachments/${id}`,
	});

	it('#1: resolveQueuedImages preserves new-note images, respects deletions, and handles omitted/legacy refs', () => {
		const a1 = att('att_1', 'cat.png');
		const a2 = att('att_2', 'dog.png');
		// New offline note with meta.images
		expect(
			resolveQueuedImages({
				key: 'new_1',
				noteId: null,
				payload: { images: ['att_1'] },
				meta: { images: [a1] },
			}),
		).toEqual([a1]);
		// Existing note where att_2 was deleted offline -> must not resurrect att_2
		expect(
			resolveQueuedImages(
				{
					key: 'kn_1',
					noteId: 'kn_1',
					payload: { images: ['att_1'] },
					meta: { images: [a1] },
				},
				[a1, a2],
			),
		).toEqual([a1]);
		// Existing note where all images were deleted offline
		expect(
			resolveQueuedImages(
				{
					key: 'kn_1',
					noteId: 'kn_1',
					payload: { images: [] },
					meta: { images: [] },
				},
				[a1, a2],
			),
		).toEqual([]);
		// Partial op without payload.images keeps base server images
		expect(
			resolveQueuedImages(
				{
					key: 'kn_1',
					noteId: 'kn_1',
					payload: { title: 'Only title' },
				},
				[a1, a2],
			),
		).toEqual([a1, a2]);
		// Legacy op without meta.images keeps attachment id usable
		expect(
			resolveQueuedImages({
				key: 'new_legacy',
				noteId: null,
				payload: { images: ['att_old'] },
			}),
		).toEqual([{ id: 'att_old', name: 'Image', mime: '', size: 0, url: '/api/attachments/att_old' }]);
	});

	it('#2: POST /api/keep/notes includes op.editedAt and handles 409 safely without dropping conflict data', async () => {
		// Case A: 409 with conflicting server body -> kept locally as failed
		enqueue({
			key: 'new_conflict',
			noteId: null,
			editedAt: '2026-12-25T10:00:00Z',
			payload: { id: 'kn_conflict1', type: 'text', title: 'Mine', body: 'v1' },
		});
		let sentBody: Record<string, unknown> | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if ((init?.method ?? 'GET') === 'POST') {
					sentBody = JSON.parse(String(init?.body));
					return new Response('{"error":{"code":"conflict","message":"conflict"}}', { status: 409 });
				}
				return new Response(
					JSON.stringify({
						note: { id: 'kn_conflict1', type: 'text', title: 'Mine', body: 'v2-server', revision: 2 },
					}),
					{ status: 200 },
				);
			}),
		);
		const r1 = await flushQueue();
		expect(sentBody).toMatchObject({ id: 'kn_conflict1', body: 'v1', editedAt: '2026-12-25T10:00:00Z' });
		expect(r1).toMatchObject({ sent: 0, copyFailed: 1, plannerFailed: 0 });
		expect(queuedOp('new_conflict')?.failed).toBe(true);
		expect(queuedOp('new_conflict')?.payload.body).toBe('v1');

		// Case B: 409 after reply drop where server already holds the exact note -> settles as synced
		store.clear();
		enqueue({
			key: 'new_replayed',
			noteId: null,
			editedAt: '2026-12-25T10:00:00Z',
			payload: { id: 'kn_replayed1', type: 'text', title: 'Same', body: 'v1', color: '#FAEDB8' },
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if ((init?.method ?? 'GET') === 'POST') {
					return new Response('{"error":{"code":"conflict","message":"conflict"}}', { status: 409 });
				}
				return new Response(
					JSON.stringify({
						note: {
							id: 'kn_replayed1',
							type: 'text',
							title: 'Same',
							body: 'v1',
							color: '#FAEDB8',
							revision: 1,
						},
					}),
					{ status: 200 },
				);
			}),
		);
		const r2 = await flushQueue();
		expect(r2).toMatchObject({ sent: 1, copyFailed: 0, plannerFailed: 0 });
		expect(syncedNote('new_replayed')).toEqual({ id: 'kn_replayed1', revision: 1 });
		expect(queued()).toBe(0);
	});

	it('#3: sameNoteContent detects metadata and checklist parentId mismatches and allows reordered/new IDs', async () => {
		const baseServer = {
			id: 'kn_meta',
			type: 'checklist',
			title: 'List',
			body: '',
			color: '#C9DAE7',
			pinned: false,
			archived: false,
			trashed: false,
			labels: ['l1', 'l2'],
			binders: ['b1'],
			images: [att('att_1')],
			items: [
				{ id: 'kci_1', text: 'Parent', checked: false, parentId: null },
				{ id: 'kci_2', text: 'Child', checked: false, parentId: 'kci_1' },
			],
			revision: 2,
		};

		const diffs: Array<[string, Record<string, unknown>]> = [
			['color', { color: '#FAEDB8' }],
			['pinned', { pinned: true }],
			['archived', { archived: true }],
			['trashed', { trashed: true }],
			['labels', { labels: ['l1'] }],
			['binders', { binders: ['b1', 'b2'] }],
			['images', { images: ['att_2'] }],
			[
				'parentId',
				{
					items: [
						{ id: 't1', text: 'Parent', checked: false, parentId: null },
						{ id: 't2', text: 'Child', checked: false, parentId: null },
					],
				},
			],
		];

		for (const [field, override] of diffs) {
			store.clear();
			enqueue({
				key: 'kn_meta',
				noteId: 'kn_meta',
				revision: 1,
				attempted: true,
				payload: {
					type: 'checklist',
					title: 'List',
					body: '',
					color: '#C9DAE7',
					pinned: false,
					archived: false,
					trashed: false,
					labels: ['l1', 'l2'],
					binders: ['b1'],
					images: ['att_1'],
					items: [
						{ id: 't1', text: 'Parent', checked: false, parentId: null },
						{ id: 't2', text: 'Child', checked: false, parentId: 't1' },
					],
					...override,
				},
			});
			let copies = 0;
			vi.stubGlobal(
				'fetch',
				vi.fn(async (_url: string, init?: RequestInit) => {
					const m = init?.method ?? 'GET';
					if (m === 'PATCH') return new Response('{"message":"conflict"}', { status: 409 });
					if (m === 'GET') return new Response(JSON.stringify({ note: baseServer }), { status: 200 });
					copies++;
					return new Response(JSON.stringify({ note: { id: 'kn_copy' } }), { status: 201 });
				}),
			);
			const r = await flushQueue();
			expect(r, `field ${field} should trigger copy`).toMatchObject({ sent: 0, copies: 1 });
			expect(copies, `field ${field} should POST copy`).toBe(1);
		}

		// Equivalent content with reordered labels/duplicates and different checklist IDs should match
		store.clear();
		enqueue({
			key: 'kn_meta',
			noteId: 'kn_meta',
			revision: 1,
			attempted: true,
			payload: {
				type: 'checklist',
				title: 'List',
				body: '',
				color: '#C9DAE7',
				pinned: false,
				archived: false,
				trashed: false,
				labels: ['l2', 'l1', 'l1'],
				binders: ['b1'],
				images: ['att_1'],
				items: [
					{ id: 'tmp_a', text: 'Parent', checked: false, parentId: null },
					{ id: 'tmp_b', text: 'Child', checked: false, parentId: 'tmp_a' },
				],
			},
		});
		let copies = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const m = init?.method ?? 'GET';
				if (m === 'PATCH') return new Response('{"message":"conflict"}', { status: 409 });
				if (m === 'GET') return new Response(JSON.stringify({ note: baseServer }), { status: 200 });
				copies++;
				return new Response('{}', { status: 201 });
			}),
		);
		const r = await flushQueue();
		expect(r).toMatchObject({ sent: 1, copies: 0 });
		expect(copies).toBe(0);
	});

	it('#4: serialized IndexedDB mirror prevents out-of-order put from resurrecting wiped entries', async () => {
		const idbMap = new Map<string, string>();
		const ops: string[] = [];
		let openCount = 0;
		const makeDb = () => ({
			objectStoreNames: { contains: () => true },
			createObjectStore: () => {},
			close: () => {},
			transaction: () => {
				const tx = {
					oncomplete: null as null | (() => void),
					onerror: null as null | (() => void),
					onabort: null as null | (() => void),
					objectStore: () => ({
						put: (val: string, key: string) => {
							ops.push(`put:${key}`);
							idbMap.set(key, val);
							queueMicrotask(() => tx.oncomplete?.());
						},
						delete: (key: string) => {
							ops.push(`delete:${key}`);
							idbMap.delete(key);
							queueMicrotask(() => tx.oncomplete?.());
						},
						get: (key: string) => {
							const req = {
								result: idbMap.get(key),
								onsuccess: null as null | (() => void),
								onerror: null as null | (() => void),
							};
							queueMicrotask(() => req.onsuccess?.());
							return req;
						},
					}),
				};
				return tx;
			},
		});
		vi.stubGlobal('indexedDB', {
			open: () => {
				const n = ++openCount;
				const req = {
					result: makeDb(),
					onupgradeneeded: null as null | (() => void),
					onsuccess: null as null | (() => void),
					onerror: null as null | (() => void),
				};
				// First open resolves slower than later opens to simulate out-of-order IDB open
				setTimeout(() => req.onsuccess?.(), n === 1 ? 30 : 2);
				return req;
			},
		});
		try {
			// Write queued note, then wipe immediately on the same tick
			enqueue({ key: 'kn_race', noteId: 'kn_race', revision: 1, payload: { body: 'secret' } });
			wipe();
			const restored = await hydrateOfflineQueue();
			expect(restored).toBe(false);
			expect(idbMap.get('lt_keep_queue')).toBeUndefined();
			expect(ops.filter((o) => o === 'put:lt_keep_queue')).toHaveLength(0);
			expect(queued()).toBe(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('#5: flushQueue reports plannerFailed on 400/403/404/409 ActionOp failures and 0 when none fail', async () => {
		for (const status of [400, 403, 404, 409]) {
			store.clear();
			enqueueAction({
				key: `a_${status}`,
				method: 'PATCH',
				path: `/api/items/a_${status}`,
				payload: { status: 'done' },
			});
			reply(status);
			const r = await flushQueue();
			expect(r, `status ${status}`).toMatchObject({ planner: 0, plannerFailed: 1 });
			expect(queued()).toBe(0);
		}
		enqueueAction({ key: 'ok', method: 'PATCH', path: '/api/items/ok', payload: { status: 'done' } });
		reply(200);
		expect(await flushQueue()).toMatchObject({ planner: 1, plannerFailed: 0 });
	});

	it('#6: sign-out wipe or closeQueue racing an in-flight conflict-copy POST 4xx never re-persists failedOp', async () => {
		for (const mode of ['wipe', 'close'] as const) {
			store.clear();
			closeQueue(false);
			enqueue({
				key: 'kn_signout',
				noteId: 'kn_signout',
				revision: 1,
				payload: { title: 'Private', body: 'must not leak after sign out' },
			});
			vi.stubGlobal(
				'fetch',
				vi.fn(async (_url: string, init?: RequestInit) => {
					if ((init?.method ?? 'GET') === 'PATCH') {
						return new Response('{"message":"conflict"}', { status: 409 });
					}
					if (mode === 'wipe') wipe();
					else closeQueue(true);
					return new Response('{"message":"bad"}', { status: 400 });
				}),
			);
			await flushQueue();
			if (mode === 'wipe') {
				expect(store.get('lt_keep_queue'), 'wipe leaves queue empty').toBeUndefined();
			} else {
				const saved = JSON.parse(store.get('lt_keep_queue') ?? '[]') as Array<{
					failed?: boolean;
					payload?: { title?: string };
				}>;
				expect(saved.some((o) => o.failed || o.payload?.title?.includes('(offline copy)'))).toBe(false);
			}
			closeQueue(false);
		}
	});
});
