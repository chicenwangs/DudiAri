import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	unlinkSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as schema from './schema';

export type DB = BetterSQLite3Database<typeof schema>;

export interface Handle {
	sqlite: Database.Database;
	db: DB;
}

/** Open + pragmas. Creates parent dir. ':memory:' allowed (tests). */
export function openDb(path: string): Handle {
	if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
	const sqlite = new Database(path);
	if (path !== ':memory:') {
		try {
			chmodSync(path, 0o600); // hashes + private data: owner only (-wal/-shm copy this mode)
		} catch {
			/* read-only mount or not ours: leave as is */
		}
	}
	sqlite.pragma('journal_mode = WAL');
	sqlite.pragma('foreign_keys = ON');
	sqlite.pragma('busy_timeout = 5000');
	sqlite.pragma('synchronous = NORMAL');
	return { sqlite, db: drizzle(sqlite, { schema }) };
}

/** migrations in the folder's journal that this DB has not applied yet (0 on a current DB) */
export function pendingMigrations(h: Handle, folder: string): number {
	const journal = JSON.parse(readFileSync(resolve(folder, 'meta', '_journal.json'), 'utf8')) as {
		entries: unknown[];
	};
	return Math.max(0, journal.entries.length - appliedMigrations(h));
}
function appliedMigrations(h: Handle): number {
	const has = h.sqlite
		.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'`)
		.get();
	return has
		? (h.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n
		: 0;
}

/**
 * Owner rule (2026-12-01, the server auto-pulls releases): before a migration touches a DB that already holds
 * data, write a consistent copy next to it (`backups/pre-migrate-<applied>-<stamp>.db`; VACUUM INTO works under
 * WAL). If the copy cannot be written and checked, refuse to migrate: the app stays down on the old schema rather
 * than risk data. Returns the backup path, or null when there was nothing to protect.
 */
export function backupBeforeMigrate(h: Handle, folder: string, now = new Date()): string | null {
	const path = h.sqlite.name;
	if (!path || path === ':memory:') return null;
	if (!pendingMigrations(h, folder)) return null;
	const hasData = h.sqlite
		.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
		.get();
	if (!hasData) return null; // a fresh install: nothing to lose
	const dir = resolve(dirname(resolve(path)), 'pre-migrate');
	const stamp = now.toISOString().replace(/[:.]/g, '-');
	const out = resolve(dir, `pre-migrate-${String(appliedMigrations(h)).padStart(4, '0')}-${stamp}.db`);
	const tmp = `${out}.tmp`;
	try {
		mkdirSync(dir, { recursive: true });
		// halves left by a kill during an earlier copy
		for (const f of readdirSync(dir)) if (f.endsWith('.db.tmp')) unlinkSync(resolve(dir, f));
		h.sqlite.prepare('VACUUM INTO ?').run(tmp);
		try {
			chmodSync(tmp, 0o600);
		} catch {
			/* not ours to chmod: leave it */
		}
		const check = new Database(tmp, { readonly: true });
		try {
			const ok = check.pragma('quick_check', { simple: true });
			if (ok !== 'ok') throw new Error(`backup check said ${String(ok)}`);
		} finally {
			check.close();
		}
		renameSync(tmp, out);
	} catch (e) {
		try {
			if (existsSync(tmp)) unlinkSync(tmp);
		} catch {
			/* best effort cleanup */
		}
		throw new Error(
			`Refusing to migrate: could not write a backup to ${out} (${e instanceof Error ? e.message : String(e)}). ` +
				'Free some disk space or fix the data folder permissions, then start again. Nothing was changed.',
			{ cause: e },
		);
	}
	console.log(`[migrate] backup before migration: ${out}`);
	return out;
}

/** Forward-only. Folder = ./drizzle relative to process cwd (app/ in dev, /app in Docker). */
export function migrateDb(h: Handle, folder = resolve(process.cwd(), 'drizzle')): void {
	const copy = backupBeforeMigrate(h, folder);
	const migrations = readMigrationFiles({ migrationsFolder: folder });
	// Table rebuilds (DROP + RENAME) must run with FKs off, or dropping `items` fires ON DELETE SET NULL on
	// blocks.item_id. The pragma is ignored inside a transaction, so toggle it outside and run all migrations
	// plus foreign_key_check in a single transaction so a violation rolls back both DDL and __drizzle_migrations.
	h.sqlite.pragma('foreign_keys = OFF');
	try {
		h.sqlite.transaction(() => {
			h.sqlite.exec(`
				CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
					id SERIAL PRIMARY KEY,
					hash text NOT NULL,
					created_at numeric
				)
			`);
			const lastDbMigration = h.sqlite
				.prepare('SELECT id, hash, created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1')
				.get() as { id: number; hash: string; created_at: number } | undefined;
			const record = h.sqlite.prepare(
				'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
			);
			for (const migration of migrations) {
				if (!lastDbMigration || Number(lastDbMigration.created_at) < migration.folderMillis) {
					for (const stmt of migration.sql) h.sqlite.exec(stmt);
					record.run(migration.hash, migration.folderMillis);
				}
			}
			const bad = h.sqlite.pragma('foreign_key_check') as unknown[];
			if (bad.length) throw new Error(`migration left ${bad.length} foreign key violations`);
		})();
	} catch (e) {
		// rolled back: the file is as before, and a restart loop would fill the disk with copies of it
		if (copy) rmSync(copy, { force: true });
		throw e;
	} finally {
		h.sqlite.pragma('foreign_keys = ON');
	}
}

export function healthy(h: Handle): boolean {
	try {
		return h.sqlite.prepare('SELECT 1 AS ok').get() !== undefined;
	} catch {
		return false;
	}
}

// ---- app singleton (set in hooks init) ----
let current: Handle | null = null;

export function setHandle(h: Handle): void {
	current = h;
}

export function handle(): Handle {
	if (!current) throw new Error('DB not open. hooks init must run first.');
	return current;
}

export const db = (): DB => handle().db;

/** BEGIN IMMEDIATE transaction (setup, redeem, signup). */
export function txImmediate<T>(fn: () => T): T {
	return handle().sqlite.transaction(fn).immediate();
}
