// The foreign key check runs inside the migration transaction; a user's devices are pushed to side by side.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	sendNotification: vi.fn(),
}));

vi.mock('web-push', () => ({
	sendNotification: mocks.sendNotification,
}));

import { handle, migrateDb, openDb, pendingMigrations } from '../../src/lib/server/db';
import { pushTo, subscribe } from '../../src/lib/server/jobs';
import * as usersRepo from '../../src/lib/server/repo/users';
import { freshDb } from './helpers';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-c12-fk-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function copyMigrationsWithBadFk(name: string): string {
	const dir = join(tmp, name);
	mkdirSync(join(dir, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		version: string;
		dialect: string;
		entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
	};
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(dir, `${e.tag}.sql`));
	const last = journal.entries.at(-1)!;
	const badTag = '0014_bad_fk';
	writeFileSync(
		join(dir, `${badTag}.sql`),
		[
			'CREATE TABLE bad_parent (id text PRIMARY KEY);',
			'--> statement-breakpoint',
			'CREATE TABLE bad_child (id text PRIMARY KEY, parent_id text NOT NULL REFERENCES bad_parent(id));',
			'--> statement-breakpoint',
			`INSERT INTO bad_child (id, parent_id) VALUES ('c1', 'missing_parent');`,
		].join('\n'),
	);
	journal.entries.push({
		idx: last.idx + 1,
		version: last.version,
		when: last.when + 1000,
		tag: badTag,
		breakpoints: true,
	});
	writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
	return dir;
}

describe('atomic migration foreign_key_check', () => {
	it('applies existing migrations cleanly, is idempotent, and restores foreign_keys = ON', () => {
		const h = openDb(join(tmp, 'clean.db'));
		try {
			migrateDb(h, SRC);
			expect(pendingMigrations(h, SRC)).toBe(0);
			expect(h.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
			expect(h.sqlite.pragma('foreign_key_check')).toEqual([]);
			const before = (
				h.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }
			).n;
			migrateDb(h, SRC);
			const after = (
				h.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }
			).n;
			expect(after).toBe(before);
			expect(h.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
		} finally {
			h.sqlite.close();
		}
	});

	it('rolls back DDL and __drizzle_migrations on FK violation so retry still fails', () => {
		const badDir = copyMigrationsWithBadFk('bad-fk');
		const h = openDb(join(tmp, 'rollback.db'));
		try {
			migrateDb(h, SRC);
			const appliedBefore = (
				h.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }
			).n;
			expect(pendingMigrations(h, badDir)).toBe(1);

			expect(() => migrateDb(h, badDir)).toThrow(/foreign key violations/);

			// Both DDL and migration ledger row must be rolled back, and FK enforcement restored.
			expect(h.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
			expect(pendingMigrations(h, badDir)).toBe(1);
			const appliedAfter = (
				h.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }
			).n;
			expect(appliedAfter).toBe(appliedBefore);
			const tables = h.sqlite
				.prepare(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('bad_parent', 'bad_child')`,
				)
				.all();
			expect(tables).toEqual([]);

			// Second boot must still fail rather than silently serving a violated schema.
			expect(() => migrateDb(h, badDir)).toThrow(/foreign key violations/);
		} finally {
			h.sqlite.close();
		}
	});
});

const VAPID_ENV = {
	JOBS_ENABLED: 'false',
	VAPID_PUBLIC_KEY: 'test-public-key',
	VAPID_PRIVATE_KEY: 'test-private-key',
	VAPID_SUBJECT: 'mailto:test@example.com',
};

const mkUser = (username: string) =>
	usersRepo.createWithCalendar({ username, displayName: username, passwordHash: 'x', role: 'member' }).id;

const mkSub = (endpoint: string) => ({ endpoint, keys: { p256dh: 'p256dh', auth: endpoint.slice(-8) } });

describe('concurrent pushTo', () => {
	beforeEach(() => {
		mocks.sendNotification.mockReset();
		freshDb(VAPID_ENV);
	});

	it('sends to all live subscriptions concurrently and preserves counts and revocation', async () => {
		const uid = mkUser('alice');
		subscribe(uid, mkSub('https://fcm.googleapis.com/dev-ok'), null);
		subscribe(uid, mkSub('https://fcm.googleapis.com/dev-gone'), null);
		subscribe(uid, mkSub('https://fcm.googleapis.com/dev-err'), null);
		// Legacy pre-allowlist row must be revoked without calling web-push.
		handle()
			.sqlite.prepare(
				`INSERT INTO push_subscriptions (id, user_id, endpoint_hash, endpoint, p256dh, auth, created_at) VALUES ('psub_bad', ?, 'hash_bad', 'https://evil.example/push', 'p', 'a', '2026-01-01T00:00:00Z')`,
			)
			.run(uid);

		const gates: (() => void)[] = [];
		let inFlight = 0;
		let maxInFlight = 0;
		mocks.sendNotification.mockImplementation((sub: { endpoint: string }) => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			return new Promise<void>((resolvePromise, rejectPromise) => {
				gates.push(() => {
					inFlight--;
					if (sub.endpoint.endsWith('dev-ok')) resolvePromise();
					else if (sub.endpoint.endsWith('dev-gone'))
						rejectPromise(Object.assign(new Error('gone'), { statusCode: 410 }));
					else rejectPromise(Object.assign(new Error('boom'), { statusCode: 503 }));
				});
			});
		});

		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const pending = pushTo(uid, { title: 'Hi', route: '/today' });
			// All 3 allowed sends must have started before any finishes.
			expect(mocks.sendNotification).toHaveBeenCalledTimes(3);
			expect(maxInFlight).toBe(3);

			for (const done of gates) done();
			const res = await pending;
			expect(res).toEqual({ sent: 1, failed: 2, error: 'push service error' });
		} finally {
			errSpy.mockRestore();
		}

		const rows = handle()
			.sqlite.prepare(
				`SELECT endpoint, last_success_at, revoked_at FROM push_subscriptions WHERE user_id = ?`,
			)
			.all(uid) as { endpoint: string; last_success_at: string | null; revoked_at: string | null }[];
		const byEp = new Map(rows.map((r) => [r.endpoint, r]));
		expect(byEp.get('https://fcm.googleapis.com/dev-ok')?.last_success_at).toBeTruthy();
		expect(byEp.get('https://fcm.googleapis.com/dev-ok')?.revoked_at).toBeNull();
		expect(byEp.get('https://fcm.googleapis.com/dev-gone')?.revoked_at).toBeTruthy();
		expect(byEp.get('https://fcm.googleapis.com/dev-err')?.revoked_at).toBeNull();
		expect(byEp.get('https://evil.example/push')?.revoked_at).toBeTruthy();
	});
});
