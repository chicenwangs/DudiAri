// DESIGN §12 / ADR-005 / D-12.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import { addRef, cleanName, gc, readable, save } from '../../src/lib/server/attachments';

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

	it('truncates long names on grapheme boundaries without splitting ZWJ emoji (C8 #8)', () => {
		const fam = '👨‍👩‍👧‍👦';
		const out = cleanName(fam.repeat(40) + '.png');
		expect([...out].length).toBeLessThanOrEqual(200);
		expect(out.endsWith('.png')).toBe(true);
		const [before = '', after = ''] = out.split('…');
		expect(before.endsWith('\u200d')).toBe(false);
		expect(after.startsWith('\u200d')).toBe(false);
		expect(out).toBe(`${fam.repeat(25)}…${fam.repeat(2)}.png`);
		// Combining mark stays attached to its base character
		const combined = cleanName('a'.repeat(178) + 'e\u0301' + 'b'.repeat(50) + '.txt');
		expect(combined.startsWith('a'.repeat(178) + '…')).toBe(true);
		expect(combined.endsWith('.txt')).toBe(true);
		// ASCII stays exact 200 chars
		const ascii = cleanName('a'.repeat(250) + '.txt');
		expect(ascii).toHaveLength(200);
		expect(ascii.endsWith('.txt')).toBe(true);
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
});
