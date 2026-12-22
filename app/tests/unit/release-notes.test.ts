// A release tag needs docs/releases/<tag>.md: its first line is the title, the rest the text on GitHub.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
let dir = '';
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-rel-'));
	mkdirSync(join(dir, 'docs/releases'), { recursive: true });
	mkdirSync(join(dir, 'app'));
	writeFileSync(join(dir, 'app/package.json'), '{"version":"4.1.1"}');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const notes = (text: string, tag = 'v4.1.1') => writeFileSync(join(dir, `docs/releases/${tag}.md`), text);
const run = (tag = 'v4.1.1') =>
	spawnSync(process.execPath, [join(root, '.github/release-notes.mjs'), tag, 'title.txt', 'notes.md'], {
		cwd: dir,
		encoding: 'utf8',
	});

it('writes the title and the text', () => {
	notes('# v4.1.1: Nothing gets lost\r\n\r\nShort text.\r\n\r\n## Fixed\r\n- One.\r\n');
	expect(run().status).toBe(0);
	expect(readFileSync(join(dir, 'title.txt'), 'utf8')).toBe('v4.1.1: Nothing gets lost');
	expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('Short text.\n\n## Fixed\n- One.\n');
});

it.each([
	['no file', () => {}, /docs\/releases\/v4\.1\.1\.md is missing/],
	['no title line', () => notes('Short text.\n'), /first line/],
	['title of another version', () => notes('# v4.1.0: Old words\n\nText.\n'), /first line/],
	['no text', () => notes('# v4.1.1: Words here\n\n'), /no text/],
	[
		'another app version',
		() => {
			notes('# v4.1.1: Words here\n\nText.\n');
			writeFileSync(join(dir, 'app/package.json'), '{"version":"4.1.0"}');
		},
		/package\.json/,
	],
])('stops: %s', (_, make, why) => {
	make();
	const r = run();
	expect(r.status).toBe(1);
	expect(r.stderr + r.stdout).toMatch(why);
});

it('the release workflow checks the notes first and never writes its own', () => {
	const yml = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
	expect(yml).not.toContain('--generate-notes');
	expect(yml).toMatch(/ci:\s+needs: notes/);
	expect(yml).toContain('--notes-file "$RUNNER_TEMP/notes.md"');
});
