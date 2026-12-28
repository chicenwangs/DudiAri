// A release with a failing migration restarts in a loop: each boot must leave the database as it was and must not
// pile up copies of it until the disk is full.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'; // prettier-ignore
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { migrateDb, openDb, type Handle } from '../../src/lib/server/db';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-badmig-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function badFolder(name: string, sql: string): string {
	const dir = join(tmp, name);
	mkdirSync(join(dir, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
	};
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(dir, `${e.tag}.sql`));
	const last = journal.entries.at(-1)!;
	writeFileSync(join(dir, '9999_bad.sql'), sql);
	journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: '9999_bad' });
	writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
	return dir;
}

const state = (h: Handle) => ({
	schema: h.sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all(),
	users: h.sqlite.prepare('SELECT * FROM users').all(),
	ledger: h.sqlite.prepare('SELECT * FROM __drizzle_migrations').all(),
});

describe('a failing migration, booted three times', () => {
	it.each([
		['bad statement', 'CREATE TABLE half (id text);\n--> statement-breakpoint\nSELECT * FROM missing;'],
		[
			'broken foreign key',
			"CREATE TABLE par (id text PRIMARY KEY);\n--> statement-breakpoint\nCREATE TABLE kid (p text REFERENCES par(id));\n--> statement-breakpoint\nINSERT INTO kid VALUES ('none');",
		],
	])('%s: database unchanged, at most one copy', (name, sql) => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const dir = join(tmp, `db-${name.replaceAll(' ', '-')}`);
		mkdirSync(dir);
		const file = join(dir, 'app.db');
		const first = openDb(file);
		migrateDb(first, SRC);
		first.sqlite
			.prepare(
				`INSERT INTO users (id, username, display_name, password_hash, role) VALUES ('usr_1', 'amy', 'A', 'x', 'admin')`,
			) // prettier-ignore
			.run();
		const before = state(first);
		first.sqlite.close();

		const folder = badFolder(name.replaceAll(' ', '-'), sql);
		for (let boot = 0; boot < 3; boot++) {
			const h = openDb(file);
			expect(() => migrateDb(h, folder)).toThrow();
			expect(state(h)).toEqual(before);
			h.sqlite.close();
		}
		const copies = join(dir, 'pre-migrate');
		expect(existsSync(copies) ? readdirSync(copies).length : 0).toBeLessThanOrEqual(1);
	});
});
