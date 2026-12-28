// Owner rule (2026-12-01): the server auto-pulls releases, so a boot that has migrations to run first writes a
// checked copy of the DB to data/pre-migrate. A v3.1.2-shaped file (migrations 0000-0010 + a user) upgraded to now
// leaves one backup holding the old rows; a second boot (nothing pending) and a fresh install write none.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'; // prettier-ignore
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, expect, it } from 'vitest';
import { migrateDb, openDb, pendingMigrations } from '../../src/lib/server/db';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-migbak-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** a migrations folder holding only the first `n` journal entries (what an older release shipped) */
function folderUpTo(n: number): string {
	const f = join(tmp, `upto-${n}`);
	mkdirSync(join(f, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		entries: { tag: string }[];
	};
	journal.entries = journal.entries.slice(0, n);
	writeFileSync(join(f, 'meta/_journal.json'), JSON.stringify(journal));
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(f, `${e.tag}.sql`));
	return f;
}
const backupsIn = (dir: string) =>
	existsSync(join(dir, 'pre-migrate')) ? readdirSync(join(dir, 'pre-migrate')) : [];

it('an upgrade writes one checked backup with the old rows; a current DB and a fresh install write none', () => {
	const dir = join(tmp, 'live');
	mkdirSync(dir);
	const file = join(dir, 'app.db');

	// v3.1.2: migrations 0000-0010 and one user
	const old = openDb(file);
	migrateDb(old, folderUpTo(11));
	old.sqlite
		.prepare(`INSERT INTO users (id, username, display_name, password_hash, role) VALUES ('usr_1', 'jeremy', 'J', 'x', 'admin')`)
		.run(); // prettier-ignore
	expect(backupsIn(dir)).toEqual([]); // that first install had no data before it migrated
	old.sqlite.close();

	// a kill during an earlier copy left half a file: it goes, a finished copy stays
	mkdirSync(join(dir, 'pre-migrate'));
	writeFileSync(join(dir, 'pre-migrate', 'pre-migrate-0011-2026-01-01T00-00-00-000Z.db.tmp'), 'half');

	// v4: the new release boots on the same file
	const h = openDb(file);
	expect(pendingMigrations(h, SRC)).toBeGreaterThan(0);
	migrateDb(h, SRC);
	expect(pendingMigrations(h, SRC)).toBe(0);
	const made = backupsIn(dir);
	expect(made).toHaveLength(1);
	expect(made[0]).toMatch(/^pre-migrate-0011-.*\.db$/);
	const copy = new Database(join(dir, 'pre-migrate', made[0]!), { readonly: true });
	expect(copy.prepare('SELECT username FROM users').all()).toEqual([{ username: 'jeremy' }]);
	// the copy is the old schema: no v4 column yet
	const cols = (copy.pragma('table_info("pages")') as { name: string }[]).map((c) => c.name);
	expect(cols).not.toContain('is_template');
	copy.close();

	// a second boot has nothing pending: no new backup
	migrateDb(h, SRC);
	expect(backupsIn(dir)).toHaveLength(1);
	h.sqlite.close();

	// a fresh install has no data to lose
	const freshDir = join(tmp, 'fresh');
	mkdirSync(freshDir);
	const fresh = openDb(join(freshDir, 'app.db'));
	migrateDb(fresh, SRC);
	expect(backupsIn(freshDir)).toEqual([]);
	fresh.sqlite.close();
});
