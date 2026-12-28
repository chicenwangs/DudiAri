// Hardening regression tests
import { readFileSync, readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, apiRaw, leaveForOtherAccount, onSignedOut, setTabUser } from '../../src/lib/client/api';
import {
	claimQueue,
	closeQueue,
	declineHeld,
	dropQueued,
	enqueue,
	enqueueAction,
	flushQueue,
	heldToAsk,
	hydrateOfflineQueue,
	keepPageDraft,
	markSignOut,
	pageDraft,
	pendingPatch,
	queued,
	queuedNewNotes,
	queuedNotes,
	queuedOp,
	settleSignOut,
	wipe,
	takeHeld,
} from '../../src/lib/client/offline';
import {
	clearDraft,
	NOTE_DRAFT,
	PLAN_FIELDS,
	readDraft,
	writeDraft,
} from '../../src/lib/client/mobile.svelte';
import { saveLine } from '../../src/lib/client/page-saves';

const storage = (m: Map<string, string>) => ({
	getItem: (k: string) => m.get(k) ?? null,
	setItem: (k: string, v: string) => void m.set(k, v),
	removeItem: (k: string) => void m.delete(k),
	key: (i: number) => [...m.keys()][i] ?? null,
	get length() {
		return m.size;
	},
});
const local = new Map<string, string>();
const session = new Map<string, string>();
type Call = { url: string; headers: Record<string, string>; body: string };
let calls: Call[] = [];
const reply = (status: number) =>
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, headers: { ...(init?.headers as object) }, body: String(init?.body ?? '') });
			return new Response(JSON.stringify({ note: { id: 'kn_1', revision: 2 } }), { status });
		}),
	);
beforeEach(() => {
	local.clear();
	session.clear();
	calls = [];
	onSignedOut.clear();
	vi.stubGlobal('localStorage', storage(local));
	vi.stubGlobal('sessionStorage', storage(session));
	vi.stubGlobal('location', { href: '', pathname: '/notes', search: '' });
	setTabUser('anna');
});
const note = (body: string, key = 'kn_1') => enqueue({ key, noteId: 'kn_1', revision: 1, payload: { body } });
const act = (title: string) =>
	enqueueAction({ key: 'a', method: 'PATCH', path: '/api/items/a', payload: { title } });

describe('waiting work belongs to one account', () => {
	it('another account sees, counts and sends none of it', async () => {
		note('private');
		act('mine');
		setTabUser('ben');
		expect(queued()).toBe(0);
		expect(queuedNotes()).toEqual([]);
		expect(queuedNewNotes()).toEqual([]);
		expect(queuedOp('kn_1')).toBeUndefined();
		expect(pendingPatch('/api/items/a')).toBeUndefined();
		dropQueued('kn_1');
		reply(200);
		await flushQueue();
		expect(calls).toEqual([]);
		setTabUser('anna');
		expect(queued()).toBe(2);
	});

	it('the same note or item edited by two accounts stays two entries', async () => {
		note('from anna');
		act('anna title');
		setTabUser('ben');
		note('from ben');
		act('ben title');
		expect(queuedOp('kn_1')?.payload.body).toBe('from ben');
		reply(200);
		await flushQueue();
		expect(calls.map((c) => c.body).join()).not.toContain('anna');
		setTabUser('anna');
		calls = [];
		await flushQueue();
		expect(calls).toHaveLength(2);
		expect(calls[0]!.body).toContain('from anna');
		expect(calls[1]!.body).toContain('anna title');
		await flushQueue();
		expect(calls).toHaveLength(2);
	});

	it('every request says whose page it is', async () => {
		reply(200);
		await apiFetch('GET', '/api/keep/notes');
		expect(calls[0]!.headers['x-lt-user']).toBe('anna');
	});

	it('entries saved by the old version go to who is signed in at the first load', () => {
		local.set('lt_keep_queue', JSON.stringify([{ key: 'new_1', noteId: null, payload: { body: 'old' } }]));
		claimQueue();
		expect(queued()).toBe(1);
		setTabUser('ben');
		expect(queued()).toBe(0);
	});

	it('entries saved by the old version are held when nobody is signed in at the first load', () => {
		local.set('lt_keep_queue', JSON.stringify([{ key: 'new_1', noteId: null, payload: { body: 'old' } }]));
		session.set(NOTE_DRAFT, 'old draft');
		setTabUser(null);
		claimQueue();
		setTabUser('ben');
		claimQueue();
		expect(queued()).toBe(0);
		// drafts differ: they wait under the old key for a sign-in (no record of who, see below)
		expect(readDraft(NOTE_DRAFT)).toBe('old draft');
		expect(local.get('lt_keep_queue')).toContain('old');
	});

	it('a durable copy without an account does not double an entry', async () => {
		note('mine');
		const stored = local.get('lt_keep_queue')!;
		const old = JSON.parse(stored).map((o: { user?: string }) => ({ ...o, user: undefined }));
		vi.stubGlobal('Capacitor', {
			isNativePlatform: () => true,
			Plugins: {
				OfflineStore: {
					get: async ({ key }: { key: string }) => ({
						value: key === 'lt_keep_queue' ? JSON.stringify(old) : null,
					}),
				},
			},
		});
		await hydrateOfflineQueue();
		expect(JSON.parse(local.get('lt_keep_queue')!)).toHaveLength(1);
		expect(queued()).toBe(1);
		vi.unstubAllGlobals();
	});
});

describe('sign-out', () => {
	it('removes the work and drafts of who signed out, nobody else', () => {
		setTabUser('ben');
		note('ben stays');
		setTabUser('anna');
		note('anna goes');
		keepPageDraft('pg_1', 1, { title: 'anna page' });
		writeDraft(NOTE_DRAFT, 'anna draft');
		writeDraft(PLAN_FIELDS, 'anna picks');
		markSignOut();
		setTabUser(null);
		expect(settleSignOut(false)).toBe(true);
		expect(local.get('lt_keep_queue')).toContain('ben stays');
		expect(local.get('lt_keep_queue')).not.toContain('anna goes');
		expect([...local.keys()].some((k) => k.startsWith('lt_page_draft:anna'))).toBe(false);
		expect([...session.values()]).not.toContain('anna draft');
		expect([...session.values()]).not.toContain('anna picks');
		expect(local.get('lt_signed_out')).toContain('anna');
	});

	it('a tab told about a sign-out stores nothing more', () => {
		closeQueue();
		expect(note('late')).toBe(false);
		expect(act('late')).toBe(false);
		expect(keepPageDraft('pg_1', 1, { title: 'late' })).toBe(false);
		expect(local.size).toBe(0);
		closeQueue(false);
	});

	it('a draft of another account is never read', () => {
		writeDraft(NOTE_DRAFT, 'anna draft');
		setTabUser('ben');
		expect(readDraft(NOTE_DRAFT)).toBe('');
		keepPageDraft('pg_1', 1, { title: 'ben page' });
		setTabUser('anna');
		expect(pageDraft('pg_1')).toBeNull();
	});
});

describe('the session ends', () => {
	it('open editors store their text before the page leaves', async () => {
		onSignedOut.add(() => note('typed'));
		reply(401);
		await apiFetch('GET', '/api/x').catch(() => {});
		expect(queuedOp('kn_1')?.payload.body).toBe('typed');
		expect(location.href).toContain('/login');
	});

	it('the page stays when the text cannot be stored', async () => {
		onSignedOut.add(() => false);
		reply(401);
		await expect(apiFetch('GET', '/api/x')).rejects.toThrow(/copy/i);
		expect(location.href).toBe('');
	});

	it('a page save that meets it leaves a draft on the revision it was based on', async () => {
		const line = saveLine({
			id: 'pg_9',
			revision: 4,
			title: 't',
			icon: null,
			coverAttachmentId: null,
			doc: { type: 'doc', content: [] },
		});
		reply(401);
		await line.save({ title: 'typed title' }).catch(() => {});
		expect(pageDraft('pg_9')).toMatchObject({ revision: 4, title: 'typed title' });
	});

	it('an older draft field keeps its older revision when more is added', () => {
		keepPageDraft('pg_1', 2, { title: 'old' });
		keepPageDraft('pg_1', 5, { doc: { type: 'doc', content: [] } });
		expect(pageDraft('pg_1')).toMatchObject({ revision: 2, title: 'old' });
		keepPageDraft('pg_1', 5, { title: 'new', doc: { type: 'doc', content: [] } });
		expect(pageDraft('pg_1')).toMatchObject({ revision: 5, title: 'new' });
	});
});

describe('entries held from the old version', () => {
	const seed = () => {
		local.set('lt_keep_queue', JSON.stringify([{ key: 'kn_1', noteId: 'kn_1', opId: 'op_old', revision: 1, payload: { body: 'old' } }])); // prettier-ignore
		setTabUser(null);
		claimQueue();
	};

	it('are offered to a signed-in account until it says no, each account for itself', () => {
		seed();
		expect(heldToAsk()).toBe(0);
		setTabUser('anna');
		expect(heldToAsk()).toBe(1);
		declineHeld();
		expect(heldToAsk()).toBe(0);
		expect(queued()).toBe(0);
		setTabUser('ben');
		expect(heldToAsk()).toBe(1);
	});

	it('taken, they are sent after the newer entry of the same note, and stay two', async () => {
		seed();
		setTabUser('anna');
		note('newer');
		takeHeld();
		expect(heldToAsk()).toBe(0);
		expect(queued()).toBe(2);
		expect(queuedOp('kn_1')?.payload.body).toBe('newer');
		reply(200);
		await flushQueue();
		expect(calls.map((c) => (JSON.parse(c.body) as { body: string }).body)).toEqual(['newer', 'old']);
		expect(queued()).toBe(0);
	});
});

describe('a second account in the same tab', () => {
	it('leaves the drafts of the first one alone', () => {
		writeDraft(NOTE_DRAFT, 'anna draft');
		setTabUser('ben');
		expect(readDraft(NOTE_DRAFT)).toBe('');
		writeDraft(NOTE_DRAFT, '');
		clearDraft(NOTE_DRAFT);
		writeDraft(NOTE_DRAFT, 'ben draft');
		wipe();
		expect(readDraft(NOTE_DRAFT)).toBe('');
		setTabUser('anna');
		expect(readDraft(NOTE_DRAFT)).toBe('anna draft');
	});

	it('a draft under the old key goes to who is signed in at the first load', () => {
		session.set(NOTE_DRAFT, 'old draft');
		claimQueue();
		expect(readDraft(NOTE_DRAFT)).toBe('old draft');
		expect(session.has(NOTE_DRAFT)).toBe(false);
	});
});

describe('a newer page draft', () => {
	it('is not written over by text based on an older copy', () => {
		keepPageDraft('pg_1', 7, { title: 'newer' });
		expect(keepPageDraft('pg_1', 3, { title: 'older copy' })).toBe(false);
		expect(pageDraft('pg_1')).toMatchObject({ revision: 7, title: 'newer' });
	});
});

describe('a tab of an account that is no longer signed in', () => {
	it('sends its account with uploads and other direct requests', async () => {
		reply(200);
		await apiRaw('/api/attachments', { method: 'POST', body: 'x' });
		expect(calls[0]!.headers['x-lt-user']).toBe('anna');
	});

	it('stores what is typed, then sends nothing', async () => {
		onSignedOut.add(() => note('typed'));
		reply(200);
		expect(leaveForOtherAccount()).toBe(true);
		expect(queuedOp('kn_1')?.payload.body).toBe('typed');
		await expect(apiFetch('POST', '/api/x', {})).rejects.toThrow(/copy/i);
		await expect(apiRaw('/api/attachments')).rejects.toThrow(/copy/i);
		expect(calls).toEqual([]);
	});

	it('no request to the api goes around the shared helpers', () => {
		const direct = readdirSync('src', { recursive: true, encoding: 'utf8' })
			.map((f) => f.replaceAll('\\', '/'))
			.filter((f) => /\.(ts|svelte)$/.test(f) && !f.startsWith('lib/server') && f !== 'lib/client/api.ts')
			.filter((f) => /(?<![\w.])fetch\(\s*[`'"]\/api\//.test(readFileSync(`src/${f}`, 'utf8')));
		expect(direct).toEqual([]);
	});
});

describe('a 4.1.0 draft first met signed out', () => {
	it('waits under its old key and is claimed by the next signed-in load', () => {
		session.set(NOTE_DRAFT, 'old draft');
		setTabUser(null);
		claimQueue();
		expect(session.get(NOTE_DRAFT)).toBe('old draft');
		setTabUser('anna');
		claimQueue();
		expect(readDraft(NOTE_DRAFT)).toBe('old draft');
	});

	it('stays with the account signed in last, not shown to another one', () => {
		local.set('lt_last_user', 'anna');
		session.set(NOTE_DRAFT, 'anna old draft');
		setTabUser('ben');
		claimQueue();
		expect(readDraft(NOTE_DRAFT)).toBe('');
		setTabUser('anna');
		expect(readDraft(NOTE_DRAFT)).toBe('anna old draft');
	});
});

describe('a 401', () => {
	it('goes home, not back to this address, when another account is the one signed in', async () => {
		local.set('lt_last_user', 'ben');
		reply(401);
		await expect(apiFetch('GET', '/api/x')).rejects.toThrow();
		expect(location.href).toBe('/');
	});

	it('goes to sign-in with the way back when the session ended', async () => {
		local.set('lt_last_user', 'anna');
		reply(401);
		await expect(apiFetch('GET', '/api/x')).rejects.toThrow();
		expect(location.href).toBe('/login?next=%2Fnotes');
	});
});
