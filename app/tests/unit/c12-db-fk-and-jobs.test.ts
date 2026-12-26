// Charter 12 #7 (FK check before migration commit), #10 (concurrent pushTo + fresh digest timestamp),
// and #11 (skip digest work when push off / 0 subscriptions, hourly purgeDigest throttle).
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
import * as digest from '../../src/lib/server/digest';
import { pushTo, runDigests, subscribe, tick } from '../../src/lib/server/jobs';
import * as items from '../../src/lib/server/repo/items';
import * as meta from '../../src/lib/server/repo/meta';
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

describe('Charter 12 #7: atomic migration foreign_key_check', () => {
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

describe('Charter 12 #10: concurrent pushTo and fresh digest timestamp', () => {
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

	it('passes a fresh Date.now() to runDigests after the reminder loop in tick()', async () => {
		const uid = mkUser('bob');
		usersRepo.setPrefs(uid, { timezone: 'UTC', digestTime: '07:30', notifyPlanner: true });
		subscribe(uid, mkSub('https://fcm.googleapis.com/bob-dev'), null);
		items.create(uid, items.itemCreateSchema.parse({ title: 'Today', date: '2026-12-26' }));

		// At tick start it is 07:29 UTC (digest not yet due). While sending the reminder, clock advances to 07:31 UTC.
		let clock = Date.parse('2026-12-26T07:29:00Z');
		const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
		mocks.sendNotification.mockImplementation(async (_sub: unknown, body: string) => {
			const payload = JSON.parse(body) as { reminderId?: string };
			if (payload.reminderId) clock = Date.parse('2026-12-26T07:31:00Z');
		});

		handle()
			.sqlite.prepare(
				`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, due_at, status, created_at, updated_at) VALUES ('rem_t1', ?, 'planner_item', ?, 'absolute', '2026-12-26T07:28:00Z', 'scheduled', '2026-12-26T07:00:00Z', '2026-12-26T07:00:00Z')`,
			)
			.run(uid, items.create(uid, items.itemCreateSchema.parse({ title: 'Due now', date: '2026-12-26' })).id);

		try {
			expect(await tick()).toBe(1);
			// Digest must have seen 07:31 UTC and marked the day sent.
			expect(meta.get(digest.digestKey(uid, '2026-12-26'))).toBe('2026-12-26T07:31:00Z');
		} finally {
			nowSpy.mockRestore();
		}
	});
});

describe('Charter 12 #11: skip idle digest work and throttle purgeDigest', () => {
	beforeEach(() => {
		mocks.sendNotification.mockReset();
	});

	it('skips user/digest evaluation when push is disabled', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		const uid = mkUser('alice');
		usersRepo.setPrefs(uid, { timezone: 'UTC', digestTime: '07:30', notifyPlanner: true });
		items.create(uid, items.itemCreateSchema.parse({ title: 'Task', date: '2026-12-26' }));

		const dueSpy = vi.spyOn(digest, 'digestDue');
		const listSpy = vi.spyOn(usersRepo, 'list');
		try {
			expect(await runDigests(Date.parse('2026-12-26T08:00:00Z'))).toBe(0);
			expect(listSpy).not.toHaveBeenCalled();
			expect(dueSpy).not.toHaveBeenCalled();
		} finally {
			dueSpy.mockRestore();
			listSpy.mockRestore();
		}
	});

	it('skips users with 0 active subscriptions and runs for users with >= 1', async () => {
		freshDb(VAPID_ENV);
		const noDev = mkUser('nodev');
		usersRepo.setPrefs(noDev, { timezone: 'UTC', digestTime: '07:30', notifyPlanner: true });
		items.create(noDev, items.itemCreateSchema.parse({ title: 'Task', date: '2026-12-26' }));
		// Only a revoked subscription exists: still counts as 0 active devices.
		subscribe(noDev, mkSub('https://fcm.googleapis.com/revoked-1'), null);
		handle()
			.sqlite.prepare(`UPDATE push_subscriptions SET revoked_at = '2026-12-25T00:00:00Z' WHERE user_id = ?`)
			.run(noDev);

		const withDev = mkUser('withdev');
		usersRepo.setPrefs(withDev, { timezone: 'UTC', digestTime: '07:30', notifyPlanner: true });
		items.create(withDev, items.itemCreateSchema.parse({ title: 'Task', date: '2026-12-26' }));
		subscribe(withDev, mkSub('https://fcm.googleapis.com/active-1'), null);

		mocks.sendNotification.mockResolvedValue(undefined);
		const dueSpy = vi.spyOn(digest, 'digestDue');
		try {
			expect(await runDigests(Date.parse('2026-12-26T08:00:00Z'))).toBe(1);
			expect(dueSpy).toHaveBeenCalledTimes(1);
			expect(dueSpy.mock.calls[0]?.[0].id).toBe(withDev);
			expect(mocks.sendNotification).toHaveBeenCalledTimes(1);
		} finally {
			dueSpy.mockRestore();
		}
	});

	it('throttles purgeDigest to at most once per hour per DB handle', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		const purgeSpy = vi.spyOn(digest, 'purgeDigest');
		const t0 = Date.parse('2026-12-26T08:00:00Z');
		try {
			await runDigests(t0);
			await runDigests(t0 + 30_000);
			await runDigests(t0 + 59 * 60_000 + 59_000);
			expect(purgeSpy).toHaveBeenCalledTimes(1);

			await runDigests(t0 + 60 * 60_000);
			expect(purgeSpy).toHaveBeenCalledTimes(2);
		} finally {
			purgeSpy.mockRestore();
		}
	});
});
