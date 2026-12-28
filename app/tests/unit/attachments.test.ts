// DESIGN §12 / ADR-005 / D-12.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import { addRef, cleanName, gc, readable, save } from '../../src/lib/server/attachments';
import { GET as downloadGet } from '../../src/routes/api/attachments/[id]/+server';

let me: string;
let other: string;
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-up-'));
	freshDb({ UPLOAD_DIR: dir, MAX_UPLOAD_BYTES: '4096' });
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'J',
		passwordHash: 'x',
		role: 'admin',
	}).id;
	other = usersRepo.createWithCalendar({
		username: 'neina',
		displayName: 'N',
		passwordHash: 'x',
		role: 'member',
	}).id;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const body = (b: Buffer) => new Blob([new Uint8Array(b)]).stream();
const PNG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.alloc(100, 1),
]);
const tmpLeft = () => (existsSync(join(dir, '.tmp')) ? readdirSync(join(dir, '.tmp')).length : 0);

describe('attachments', () => {
	it('stores a png under <2-char>/<key>, only the owner can read it', async () => {
		const a = await save(me, body(PNG), 'photo.png', PNG.length);
		expect(a).toMatchObject({ name: 'photo.png', mime: 'image/png', size: PNG.length });
		const r = readable(me, a.id);
		expect(readFileSync(r.path).equals(PNG)).toBe(true);
		expect(r.inline).toBe(true);
		expect(() => readable(other, a.id)).toThrow(/Not found/);
		expect(tmpLeft()).toBe(0);
	});

	it('refuses wrong type, fake content, over the limit; leaves nothing behind', async () => {
		await expect(save(me, body(PNG), 'x.exe', 10)).rejects.toThrow(/isn't allowed/);
		await expect(save(me, body(Buffer.from('hello')), 'fake.png', 5)).rejects.toThrow(/doesn't match/);
		await expect(save(me, body(Buffer.alloc(5000, 65)), 'big.txt', 5000)).rejects.toThrow(/up to/); // declared
		await expect(save(me, body(Buffer.alloc(5000, 65)), 'big.txt', null)).rejects.toThrow(/up to/); // counted
		expect(tmpLeft()).toBe(0);
	});

	it('#170 quota holds against a lying Content-Length and parallel uploads', async () => {
		freshDb({ UPLOAD_DIR: dir, MAX_UPLOAD_BYTES: '4096', UPLOAD_QUOTA_BYTES: '2048' });
		const big = Buffer.concat([PNG, Buffer.alloc(800, 1)]); // 908 B
		const u = usersRepo.createWithCalendar({
			username: 'q',
			displayName: 'Q',
			passwordHash: 'x',
			role: 'admin',
		}).id;
		const all = await Promise.allSettled([1, 2, 3].map(() => save(u, body(big), 'p.png', 1)));
		expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(2); // 2 × 908 B fit in 2048, the 3rd doesn't
		expect(tmpLeft()).toBe(0);
	});

	it('cleans names: no paths, no control chars', () => {
		expect(cleanName('..\\..\\etc/passwd')).toBe('passwd');
		expect(cleanName('a\u0000b"c.txt')).toBe('abc.txt');
		expect(cleanName('')).toBe('file');
	});

	it('GC: unreferenced files go after 7 days, referenced ones stay', async () => {
		const keep = await save(me, body(Buffer.from('a')), 'a.txt', 1);
		const drop = await save(me, body(Buffer.from('b')), 'b.txt', 1);
		addRef(me, keep.id, 'keep_note', 'kn_x');
		const path = readable(me, drop.id).path;
		gc(Date.now() + 8 * 86_400_000);
		expect(readable(me, keep.id)).toBeTruthy();
		expect(() => readable(me, drop.id)).toThrow(/Not found/);
		expect(existsSync(path)).toBe(false);
	});

	it('GC removes the row and the file together or not at all, goes on with the rest and tries again', async () => {
		const first = await save(me, body(Buffer.from('one')), 'one.txt', 3);
		const firstPath = readable(me, first.id).path;
		const sqlite = handle().sqlite;
		sqlite.exec(
			`CREATE TRIGGER fail_del BEFORE DELETE ON attachments BEGIN SELECT RAISE(ABORT, 'delete failed'); END`,
		);
		const errLog = vi.spyOn(console, 'error').mockImplementation(() => {});
		gc(Date.now() + 8 * 86_400_000);
		expect(existsSync(firstPath)).toBe(true);
		expect(readable(me, first.id).row.status).toBe('ready');
		sqlite.exec(`DROP TRIGGER fail_del`);

		// Replace the first file with a directory so rmSync(path, { force: true }) throws (EISDIR),
		// the second dead file still goes; the first row stays for the next run.
		const second = await save(me, body(Buffer.from('two')), 'two.txt', 3);
		const secondPath = readable(me, second.id).path;
		rmSync(firstPath);
		mkdirSync(firstPath);
		gc(Date.now() + 8 * 86_400_000);
		expect(readable(me, first.id).row.status).toBe('ready');
		expect(() => readable(me, second.id)).toThrow(/Not found/);
		expect(existsSync(secondPath)).toBe(false);

		rmSync(firstPath, { recursive: true });
		gc(Date.now() + 8 * 86_400_000);
		expect(() => readable(me, first.id)).toThrow(/Not found/);
		errLog.mockRestore();
	});

	it('GET /api/attachments/[id] returns 404 when the backing file is missing on disk', async () => {
		const a = await save(me, body(PNG), 'gone.png', PNG.length);
		const path = readable(me, a.id).path;
		const ev = {
			locals: { user: { id: me } },
			params: { id: a.id },
		} as unknown as RequestEvent;

		const ok = await downloadGet(ev);
		expect(ok.status).toBe(200);
		expect(Buffer.from(await ok.arrayBuffer()).equals(PNG)).toBe(true);

		rmSync(path);
		const errLog = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const res = await downloadGet(ev);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } });
		} finally {
			errLog.mockRestore();
		}
	});

	it('save() throws 409 upload_expired and removes the moved file if the row was reaped mid-upload', async () => {
		let deleted = 0;
		const stream = new ReadableStream<Uint8Array>(
			{
				pull(c) {
					c.enqueue(new Uint8Array(PNG));
					deleted = handle().sqlite.prepare(`DELETE FROM attachments WHERE owner_id = ?`).run(me).changes;
					c.close();
				},
			},
			{ highWaterMark: 0 },
		);
		await expect(save(me, stream, 'slow.png', PNG.length)).rejects.toMatchObject({
			status: 409,
			code: 'upload_expired',
		});
		expect(deleted).toBe(1);
		expect(tmpLeft()).toBe(0);
		const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
		expect(stored).toHaveLength(0);
	});

	it('save() cleans up the moved file when the final ready UPDATE throws', async () => {
		const sqlite = handle().sqlite;
		sqlite.exec(
			`CREATE TRIGGER fail_ready BEFORE UPDATE ON attachments WHEN NEW.status = 'ready' BEGIN SELECT RAISE(ABORT, 'write failed'); END`,
		);
		await expect(save(me, body(PNG), 'fail.png', PNG.length)).rejects.toThrow(/write failed/);
		expect(tmpLeft()).toBe(0);
		const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
		expect(stored).toHaveLength(0);
		const row = sqlite.prepare(`SELECT status FROM attachments WHERE owner_id = ?`).get(me) as {
			status: string;
		};
		expect(row.status).toBe('failed');
	});
});
