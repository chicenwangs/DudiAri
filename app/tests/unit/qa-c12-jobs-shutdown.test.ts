import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';

const sendNotificationMock = vi.fn();
vi.mock('web-push', () => ({
	sendNotification: (...args: unknown[]) => sendNotificationMock(...args),
}));

import { backupBeforeMigrate, handle, migrateDb, openDb } from '../../src/lib/server/db';
import * as items from '../../src/lib/server/repo/items';
import * as meta from '../../src/lib/server/repo/meta';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as rem from '../../src/lib/server/reminders';
import { digestKey } from '../../src/lib/server/digest';
import { jobsRunning, runDigests, start, stop, subscribe, tick } from '../../src/lib/server/jobs';
import { addDays, localToUtc, todayLocal } from '../../src/lib/time';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-c12-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function folderUpTo(n: number): string {
	const f = join(tmp, `upto-${n}-${Date.now()}`);
	mkdirSync(join(f, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		entries: { tag: string }[];
	};
	journal.entries = journal.entries.slice(0, n);
	writeFileSync(join(f, 'meta/_journal.json'), JSON.stringify(journal));
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(f, `${e.tag}.sql`));
	return f;
}

const mkUser = (username: string) =>
	usersRepo.createWithCalendar({ username, displayName: username, passwordHash: 'x', role: 'member' });

describe('jobs shutdown, isolation, backup tmp', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		sendNotificationMock.mockReset();
	});

	it('#3 stop() waits for an in-flight tick and prevents subsequent reminders from sending', async () => {
		freshDb({
			JOBS_ENABLED: 'true',
			REMINDER_POLL_INTERVAL_MS: '60000',
			VAPID_PUBLIC_KEY: 'pub',
			VAPID_PRIVATE_KEY: 'priv',
		});
		const u = mkUser('alice');
		subscribe(u.id, { endpoint: 'https://fcm.googleapis.com/dev1', keys: { p256dh: 'p', auth: 'a' } }, null);
		const now = Date.parse('2026-11-20T03:00:00Z');
		const addAt = Date.parse('2026-11-19T00:00:00Z');
		const i1 = items.create(
			u.id,
			items.itemCreateSchema.parse({ title: 'First', date: '2026-11-20', time: '10:00' }),
		);
		const i2 = items.create(
			u.id,
			items.itemCreateSchema.parse({ title: 'Second', date: '2026-11-20', time: '10:30' }),
		);
		const r1 = rem.add(u.id, 'planner_item', i1.id, { at: '2026-11-20T01:00:00Z' }, addAt);
		const r2 = rem.add(u.id, 'planner_item', i2.id, { at: '2026-11-20T02:00:00Z' }, addAt);

		let enteredFirst!: () => void;
		const firstStarted = new Promise<void>((res) => (enteredFirst = res));
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((res) => (releaseFirst = res));

		sendNotificationMock.mockImplementation(async () => {
			enteredFirst();
			await firstGate;
			return {};
		});

		start();
		expect(jobsRunning()).toBe(true);

		const tickPromise = tick(now);
		await firstStarted;

		let stopFinished = false;
		const stopPromise = stop().then(() => {
			stopFinished = true;
		});

		// Give microtasks a turn: stop() must still be waiting on the in-flight tick.
		await Promise.resolve();
		await Promise.resolve();
		expect(stopFinished).toBe(false);
		expect(jobsRunning()).toBe(false);

		releaseFirst();
		await Promise.all([tickPromise, stopPromise]);
		expect(stopFinished).toBe(true);
		expect(sendNotificationMock).toHaveBeenCalledTimes(1);

		const db = handle().sqlite;
		const row1 = db.prepare(`SELECT status FROM reminders WHERE id = ?`).get(r1.id) as { status: string };
		const row2 = db.prepare(`SELECT status, attempts, claimed_at FROM reminders WHERE id = ?`).get(r2.id) as {
			status: string;
			attempts: number;
			claimed_at: string | null;
		};
		expect(row1.status).toBe('missed'); // > 1h late in test clock, recorded cleanly before stop completed
		expect(row2).toEqual({ status: 'scheduled', attempts: 0, claimed_at: null });
	});

	it('#5 poison-pill reminder error does not abort healthy reminders and marks itself missed at MAX_ATTEMPTS', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const u = mkUser('bob');
		const addAt = Date.parse('2026-11-19T00:00:00Z');
		const now = Date.parse('2026-11-20T01:30:00Z');
		const badItem = items.create(
			u.id,
			items.itemCreateSchema.parse({ title: 'Bad', date: '2026-11-20', time: '10:00' }),
		);
		const goodItem = items.create(
			u.id,
			items.itemCreateSchema.parse({ title: 'Good', date: '2026-11-20', time: '10:30' }),
		);
		const rBad = rem.add(u.id, 'planner_item', badItem.id, { at: '2026-11-20T01:00:00Z' }, addAt);
		const rGood = rem.add(u.id, 'planner_item', goodItem.id, { at: '2026-11-20T01:10:00Z' }, addAt);

		const realSourceInfo = rem.sourceInfo;
		const srcSpy = vi.spyOn(rem, 'sourceInfo').mockImplementation((ownerId, type, rawId) => {
			if (rawId === badItem.id) throw new Error('corrupt source');
			return realSourceInfo(ownerId, type, rawId);
		});

		await tick(now);

		const db = handle().sqlite;
		expect(
			db.prepare(`SELECT status, attempts, last_error FROM reminders WHERE id = ?`).get(rBad.id),
		).toEqual({ status: 'scheduled', attempts: 1, last_error: 'error' });
		expect(db.prepare(`SELECT status FROM reminders WHERE id = ?`).get(rGood.id)).toEqual({
			status: 'sent',
		});

		// Reaching MAX_ATTEMPTS (5) marks only the failing reminder missed.
		db.prepare(`UPDATE reminders SET attempts = 4 WHERE id = ?`).run(rBad.id);
		await tick(now);
		expect(
			db.prepare(`SELECT status, attempts, last_error FROM reminders WHERE id = ?`).get(rBad.id),
		).toEqual({ status: 'missed', attempts: 5, last_error: 'error' });
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes(rBad.id))).toBe(true);
		srcSpy.mockRestore();
	});

	it('#5 advanceRepeating throw after marking sent never reverts reminder to scheduled', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const u = mkUser('repeat-err');
		const addAt = Date.parse('2026-11-19T00:00:00Z');
		const now = Date.parse('2026-11-20T01:30:00Z');
		const itm = items.create(
			u.id,
			items.itemCreateSchema.parse({ title: 'Recurring', date: '2026-11-20', time: '10:00' }),
		);
		const r = rem.add(u.id, 'planner_item', itm.id, { at: '2026-11-20T01:10:00Z' }, addAt);

		const advSpy = vi.spyOn(rem, 'advanceRepeating').mockImplementation(() => {
			throw new Error('advance boom');
		});

		await tick(now);

		const db = handle().sqlite;
		expect(db.prepare(`SELECT status, attempts, last_error FROM reminders WHERE id = ?`).get(r.id)).toEqual({
			status: 'sent',
			attempts: 0,
			last_error: null,
		});
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes(r.id))).toBe(true);
		advSpy.mockRestore();
	});

	it('#5 runDigests isolates per-user errors and still purges stale digest keys', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const tz = 'Asia/Kuala_Lumpur';
		const today = todayLocal(tz);
		const u1 = mkUser('u1');
		const u2 = mkUser('u2');
		for (const u of [u1, u2]) {
			usersRepo.setPrefs(u.id, { timezone: tz, digestTime: '07:30', notifyPlanner: true });
			items.create(u.id, items.itemCreateSchema.parse({ title: 'Today', date: today }));
		}
		const oldKey = digestKey(u1.id, addDays(today, -10));
		meta.set(oldKey, 'old');

		const dueAt = Date.parse(localToUtc(today, '07:30', tz));
		const sent = await runDigests(dueAt, async (userId) => {
			if (userId === u1.id) throw new Error('boom for u1');
			return { sent: 1, failed: 0 };
		});

		expect(sent).toBe(1);
		expect(meta.get(digestKey(u1.id, today))).toBeUndefined();
		expect(meta.get(digestKey(u2.id, today))).toBeTruthy();
		expect(meta.get(oldKey)).toBeUndefined();
		expect(errSpy.mock.calls.some((c) => String(c[0]).includes(u1.id))).toBe(true);
	});

	it('#9 backupBeforeMigrate leaves no partial .db or .tmp file on failure', () => {
		const dir = join(tmp, `bak-fail-${Date.now()}`);
		mkdirSync(dir);
		const file = join(dir, 'app.db');

		const old = openDb(file);
		migrateDb(old, folderUpTo(11));
		old.sqlite
			.prepare(
				`INSERT INTO users (id, username, display_name, password_hash, role) VALUES ('usr_1', 'jeremy', 'J', 'x', 'admin')`,
			)
			.run();
		old.sqlite.close();

		const h = openDb(file);
		const origPrepare = h.sqlite.prepare.bind(h.sqlite);
		vi.spyOn(h.sqlite, 'prepare').mockImplementation(((sql: string) => {
			if (sql === 'VACUUM INTO ?') {
				return {
					run: (target: string) => {
						writeFileSync(target, 'partial');
						throw new Error('disk full');
					},
				};
			}
			return origPrepare(sql);
		}) as typeof h.sqlite.prepare);

		expect(() => backupBeforeMigrate(h, SRC, new Date('2026-12-25T12:00:00Z'))).toThrow(/disk full/);
		const bakDir = join(dir, 'pre-migrate');
		expect(existsSync(bakDir) ? readdirSync(bakDir) : []).toEqual([]);
		h.sqlite.close();
	});
});
