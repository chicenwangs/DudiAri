// PR #897 (closes #544 #572, part of #559): Duck Pond look removed; Classic stays.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_ROOT = resolve(import.meta.dirname, '../..');

function walk(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walk(p));
		else out.push(p);
	}
	return out;
}

describe('remove Duck Pond look (#544 #572)', () => {
	it('removes Duck Pond stylesheet, components, and font packages', () => {
		for (const rel of [
			'src/duck.css',
			'src/lib/components/Duck.svelte',
			'src/lib/components/Wave.svelte',
			'src/lib/components/SpeechBubble.svelte',
		]) {
			expect(existsSync(join(APP_ROOT, rel)), `${rel} should be deleted`).toBe(false);
		}
		const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};
		expect(pkg.dependencies?.['@fontsource-variable/fredoka']).toBeUndefined();
		expect(pkg.dependencies?.['@fontsource/lilita-one']).toBeUndefined();
		expect(pkg.devDependencies?.['@fontsource-variable/fredoka']).toBeUndefined();
		expect(pkg.devDependencies?.['@fontsource/lilita-one']).toBeUndefined();
	});

	it('leaves no Duck Pond code, identifiers, or assets in src/ or static/', () => {
		const hits: string[] = [];
		const banned =
			/\b(duck|pond|duckpond|lt_look|data-look|lookState|setLook|wavewrap|SpeechBubble|fredoka|lilita)\b|lt\.look|#ffd21f|#221e18|swam away|Quack/i;
		for (const sub of ['src', 'static']) {
			for (const file of walk(join(APP_ROOT, sub))) {
				if (/\.(png|jpg|jpeg|webp|ico|woff2?|ttf)$/i.test(file)) continue;
				const rel = relative(APP_ROOT, file).replaceAll('\\', '/');
				const text = readFileSync(file, 'utf8');
				text.split(/\r?\n/).forEach((line, i) => {
					const isCookieCleanup =
						rel === 'src/hooks.server.ts' && /event\.cookies\.(get|delete)\('lt_look'/.test(line);
					if (!isCookieCleanup && banned.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
				});
			}
		}
		expect(hits).toEqual([]);
	});

	it('app.html has no data-look attribute and hooks.server.ts clears stale lt_look cookie', () => {
		const html = readFileSync(join(APP_ROOT, 'src/app.html'), 'utf8');
		expect(html).not.toContain('data-look');
		expect(html).not.toContain('%lt.look%');
		expect(html).toContain('data-theme="%lt.theme%"');

		const hooks = readFileSync(join(APP_ROOT, 'src/hooks.server.ts'), 'utf8');
		expect(hooks).not.toContain('#FFD21F');
		expect(hooks).not.toContain('#221E18');
		expect(hooks).toContain("cookies.delete('lt_look'");
	});
});
