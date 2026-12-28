// A queued new note the server refuses must end somewhere the person can see it, also when the device clock is
// behind the server's. The real create() answers, so the refusal is the one the app gives.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { enqueue, flushQueue, queuedNotes } from '../../src/lib/client/offline';
import * as keep from '../../src/lib/server/repo/keep';
import * as usersRepo from '../../src/lib/server/repo/users';

const store = new Map<string, string>();
beforeEach(() => {
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
	});
	vi.stubGlobal('location', { href: '', pathname: '/notes', search: '' });
});

/** the server: the note routes over the real repo */
function serve(me: string, refuseCopy = false) {
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		try {
			if (init?.method !== 'POST') return Response.json({ note: keep.get(me, url.split('/').at(-1)!) });
			const p = keep.noteSchema.parse(JSON.parse(String(init.body)));
			if (refuseCopy && !p.id) return Response.json({ error: { message: 'no' } }, { status: 400 });
			return Response.json({ note: keep.create(me, p) }, { status: 201 });
		} catch (e) {
			const x = e as { status?: number; message: string };
			return Response.json({ error: { message: x.message } }, { status: x.status ?? 500 });
		}
	});
}

const mine = () => {
	freshDb({});
	return usersRepo.createWithCalendar({
		username: 'amy',
		displayName: 'A',
		passwordHash: 'x',
		role: 'member',
	}).id;
};

/** the first send reached the server, its reply was lost, more was typed; the device clock is an hour slow */
function lostReply(me: string) {
	keep.create(me, keep.noteSchema.parse({ id: 'kn_0123456789', title: 'Shopping', body: 'milk' }));
	enqueue({
		key: 'new_1',
		noteId: null,
		editedAt: new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
		payload: { id: 'kn_0123456789', title: 'Shopping', body: 'milk and eggs' },
	});
}

describe('a refused create', () => {
	it('becomes an (offline copy) note', async () => {
		const me = mine();
		lostReply(me);
		serve(me);
		expect(await flushQueue()).toMatchObject({ copies: 1, copyFailed: 0 });
		expect(queuedNotes()).toEqual([]);
		expect(
			keep
				.list(me, {})
				.map((n) => [n.title, n.body])
				.sort(),
		).toEqual([
			['Shopping (offline copy)', 'milk and eggs'],
			['Shopping', 'milk'],
		]);
	});

	it('whose copy is refused too waits on the device under no server id, so /notes shows it', async () => {
		const me = mine();
		lostReply(me);
		serve(me, true);
		expect(await flushQueue()).toMatchObject({ copyFailed: 1 });
		const [left, ...rest] = queuedNotes();
		expect(rest).toEqual([]);
		expect(left).toMatchObject({ failed: true, noteId: null, payload: { title: 'Shopping (offline copy)' } });
		expect(left?.payload.id).toBeUndefined();
	});
});
