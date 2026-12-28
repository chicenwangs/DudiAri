// Background jobs: a passing database error must never cancel a reminder, and stop() must end before Docker's kill.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';

const send = vi.hoisted(() => vi.fn());
vi.mock('web-push', () => ({ sendNotification: send }));

import { handle } from '../../src/lib/server/db';
import { stop, subscribe, tick } from '../../src/lib/server/jobs';
import * as rem from '../../src/lib/server/reminders';
import * as pages from '../../src/lib/server/repo/pages';
import * as items from '../../src/lib/server/repo/items';
import * as usersRepo from '../../src/lib/server/repo/users';

const mkUser = () =>
	usersRepo.createWithCalendar({ username: 'amy', displayName: 'Amy', passwordHash: 'x', role: 'member' }).id;

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('a passing database error', () => {
	it('never cancels a page to-do reminder', async () => {
		freshDb({ JOBS_ENABLED: 'false' });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const uid = mkUser();
		const page = pages.create(uid, { parentId: null, title: 'P' });
		const db = handle().sqlite;
		db.prepare(
			`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, due_at, status, created_at, updated_at) VALUES ('rem_todo', ?, 'page_todo', ?, 'absolute', '2026-11-20T01:00:00Z', 'scheduled', '2026-11-19T00:00:00Z', '2026-11-19T00:00:00Z')`,
		).run(uid, `${page.id}:abcd1234`);
		const prepare = db.prepare.bind(db);
		const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
			if (sql.includes('json_tree')) throw new Error('database is locked');
			return prepare(sql);
		}) as typeof db.prepare);
		await tick(Date.parse('2026-11-20T01:00:30Z'));
		spy.mockRestore();
		expect(db.prepare(`SELECT status, attempts FROM reminders WHERE id = 'rem_todo'`).get()).toEqual({
			status: 'scheduled',
			attempts: 1,
		});
	});
});

describe('shutdown time', () => {
	it('stop() gives up on a hanging send before Docker kills the app', async () => {
		freshDb({ JOBS_ENABLED: 'false', VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' });
		const uid = mkUser();
		subscribe(uid, { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }, null);
		const item = items.create(
			uid,
			items.itemCreateSchema.parse({ title: 'T', date: '2026-11-20', time: '10:00' }),
		);
		rem.add(uid, 'planner_item', item.id, { at: '2026-11-20T01:00:00Z' }, Date.parse('2026-11-19T00:00:00Z'));
		let release!: () => void;
		send.mockImplementation(() => new Promise<void>((r) => (release = r)));
		const running = tick(Date.parse('2026-11-20T01:00:30Z'));
		vi.useFakeTimers();
		let done = false;
		const stopping = stop().then(() => (done = true));
		await vi.advanceTimersByTimeAsync(10_000); // a send may take this long: stopping sooner sends it twice
		const atTen = done;
		await vi.advanceTimersByTimeAsync(1_000);
		const atEleven = done;
		release();
		await Promise.all([running, stopping]);
		expect([atTen, atEleven]).toEqual([false, true]);
	});

	it('compose gives the app longer than requests (30 s) plus jobs (11 s) need', () => {
		const compose = readFileSync('../deploy/compose.yaml', 'utf8');
		expect(Number(/stop_grace_period: (\d+)s/.exec(compose)?.[1] ?? 10)).toBeGreaterThan(41);
	});
});
