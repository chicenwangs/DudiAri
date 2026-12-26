// 4.4 Settings › Features: unit + migration + API guard tests.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
	EXISTING_USER_FEATURES,
	NEW_USER_FEATURES,
	isLastPrimaryOn,
	resolveFeatures,
	validateFeatures,
} from '../../src/lib/features';
import { handle, migrateDb, openDb } from '../../src/lib/server/db';
import * as pagesRepo from '../../src/lib/server/repo/pages';
import * as usersRepo from '../../src/lib/server/repo/users';
import { PATCH } from '../../src/routes/api/me/prefs/+server';
import { freshDb } from './helpers';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-mig0014-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function folderUpTo(name: string, count: number): string {
	const f = join(tmp, name);
	mkdirSync(join(f, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		entries: { tag: string }[];
	};
	journal.entries = journal.entries.slice(0, count);
	writeFileSync(join(f, 'meta/_journal.json'), JSON.stringify(journal));
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(f, `${e.tag}.sql`));
	return f;
}

async function patchPrefs(
	userId: string,
	body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
	const row = usersRepo.byId(userId);
	if (!row) throw new Error('missing user');
	const url = 'http://localhost/api/me/prefs';
	const res = await PATCH({
		params: {},
		locals: { user: usersRepo.safe(row) },
		url: new URL(url),
		request: new Request(url, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	} as unknown as Parameters<typeof PATCH>[0]);
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('features helpers', () => {
	it('defaults null, undefined, and corrupt JSON to all 4 ON (existing accounts safe)', () => {
		expect(resolveFeatures(null)).toEqual(EXISTING_USER_FEATURES);
		expect(resolveFeatures(undefined)).toEqual(EXISTING_USER_FEATURES);
		expect(resolveFeatures('not-json')).toEqual(EXISTING_USER_FEATURES);
		expect(resolveFeatures('{}')).toEqual(EXISTING_USER_FEATURES);
		expect(EXISTING_USER_FEATURES).toEqual({ calendar: true, notes: true, pages: true, graph: true });
	});

	it('defaults new accounts to Graph OFF and the rest ON', () => {
		expect(NEW_USER_FEATURES).toEqual({ calendar: true, notes: true, pages: true, graph: false });
	});

	it('forces graph off whenever pages is off', () => {
		expect(resolveFeatures({ calendar: true, notes: true, pages: false, graph: true })).toEqual({
			calendar: true,
			notes: true,
			pages: false,
			graph: false,
		});
		expect(validateFeatures({ calendar: true, notes: true, pages: false, graph: true })).toEqual({
			ok: true,
			value: { calendar: true, notes: true, pages: false, graph: false },
		});
	});

	it('refuses turning off the last of calendar, notes, or pages', () => {
		const res = validateFeatures({ calendar: false, notes: false, pages: false, graph: false });
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.code).toBe('last_feature');
	});

	it('identifies the last remaining enabled primary feature', () => {
		expect(isLastPrimaryOn({ calendar: true, notes: false, pages: false, graph: false }, 'calendar')).toBe(
			true,
		);
		expect(isLastPrimaryOn({ calendar: true, notes: false, pages: false, graph: false }, 'notes')).toBe(
			false,
		);
		expect(isLastPrimaryOn({ calendar: true, notes: true, pages: false, graph: false }, 'calendar')).toBe(
			false,
		);
		expect(isLastPrimaryOn({ calendar: false, notes: false, pages: true, graph: true }, 'pages')).toBe(true);
		expect(isLastPrimaryOn({ calendar: false, notes: false, pages: true, graph: true }, 'graph')).toBe(false);
	});
});

describe('migration 0014_v44_features', () => {
	it('keeps existing accounts all-ON, keeps COLLATE NOCASE, and leaves a sound DB', () => {
		const path = join(tmp, 'existing.db');
		const h = openDb(path);
		try {
			migrateDb(h, folderUpTo('pre0014', 14));
			h.sqlite
				.prepare(
					`INSERT INTO users (id, username, display_name, password_hash, role, created_at)
					 VALUES ('usr_old', 'Jeremy', 'Jeremy', 'hash', 'admin', '2026-12-01T00:00:00Z')`,
				)
				.run();

			migrateDb(h, SRC);
			expect(h.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
			expect(h.sqlite.pragma('foreign_key_check')).toEqual([]);

			// COLLATE NOCASE preserved on users.username
			const nocase = h.sqlite.prepare(`SELECT id FROM users WHERE username = 'jeremy'`).get() as
				{ id: string } | undefined;
			expect(nocase?.id).toBe('usr_old');

			// Existing row stays all ON
			const raw = h.sqlite.prepare(`SELECT features_json FROM users WHERE id = 'usr_old'`).get() as {
				features_json: string | null;
			};
			expect(raw.features_json).toBeNull();
			expect(resolveFeatures(raw.features_json)).toEqual({
				calendar: true,
				notes: true,
				pages: true,
				graph: true,
			});
		} finally {
			h.sqlite.close();
		}
	});
});

describe('PATCH /api/me/prefs features', () => {
	let aId = '';
	let bId = '';

	beforeEach(() => {
		freshDb({ JOBS_ENABLED: 'false' });
		aId = usersRepo.createWithCalendar({
			username: 'alice',
			displayName: 'Alice',
			passwordHash: 'x',
			role: 'member',
		}).id;
		bId = usersRepo.createWithCalendar({
			username: 'bob',
			displayName: 'Bob',
			passwordHash: 'x',
			role: 'member',
		}).id;
	});

	it('creates new accounts with graph OFF and the other three ON', () => {
		const u = usersRepo.safe(usersRepo.byId(aId)!);
		expect(u.features).toEqual({ calendar: true, notes: true, pages: true, graph: false });
	});

	it('refuses turning off the last of calendar, notes, or pages', async () => {
		const r1 = await patchPrefs(aId, { features: { calendar: false, notes: false } });
		expect(r1.status).toBe(200);
		expect((r1.json.user as App.SafeUser).features).toEqual({
			calendar: false,
			notes: false,
			pages: true,
			graph: false,
		});

		const r2 = await patchPrefs(aId, { features: { pages: false } });
		expect(r2.status).toBe(400);
		expect((r2.json.error as { code: string }).code).toBe('last_feature');
		expect(usersRepo.safe(usersRepo.byId(aId)!).features.pages).toBe(true);
	});

	it('disables graph when pages is turned off, and refuses graph ON while pages is off', async () => {
		// turn graph ON first
		const on = await patchPrefs(aId, { features: { graph: true } });
		expect(on.status).toBe(200);
		expect((on.json.user as App.SafeUser).features.graph).toBe(true);

		// turn pages OFF -> graph goes OFF too
		const off = await patchPrefs(aId, { features: { pages: false } });
		expect(off.status).toBe(200);
		expect((off.json.user as App.SafeUser).features).toEqual({
			calendar: true,
			notes: true,
			pages: false,
			graph: false,
		});

		// turning graph ON while pages is OFF fails
		const bad = await patchPrefs(aId, { features: { graph: true } });
		expect(bad.status).toBe(400);
		expect((bad.json.error as { code: string }).code).toBe('graph_needs_pages');
	});

	it('never deletes pages or changes another account', async () => {
		const p = pagesRepo.create(aId, { parentId: null, title: 'Keep me safe' });
		expect(pagesRepo.countLive(aId)).toBe(1);

		const off = await patchPrefs(aId, { features: { pages: false } });
		expect(off.status).toBe(200);

		// data untouched
		expect(pagesRepo.countLive(aId)).toBe(1);
		expect(handle().sqlite.prepare('SELECT title FROM pages WHERE id = ?').get(p.id)).toEqual({
			title: 'Keep me safe',
		});

		// bob unaffected
		expect(usersRepo.safe(usersRepo.byId(bId)!).features).toEqual({
			calendar: true,
			notes: true,
			pages: true,
			graph: false,
		});
	});

	it('rejects out-of-range or too-narrow visibleHours instead of resetting to 7-24', async () => {
		const ok = await patchPrefs(aId, { visibleHours: '6-22' });
		expect(ok.status).toBe(200);
		expect((ok.json.user as App.SafeUser).visibleHours).toBe('6-22');

		for (const bad of ['25-99', '20-5', '10-11']) {
			const res = await patchPrefs(aId, { visibleHours: bad });
			expect(res.status).toBe(400);
			expect(usersRepo.safe(usersRepo.byId(aId)!).visibleHours).toBe('6-22');
		}
	});
});
