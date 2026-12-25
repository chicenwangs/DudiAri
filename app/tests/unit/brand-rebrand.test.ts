import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const APP_ROOT = resolve(import.meta.dirname, '../..');
const REPO_ROOT = resolve(APP_ROOT, '..');
const BRAND_DIR = join(REPO_ROOT, 'brand');
const STATIC_DIR = join(APP_ROOT, 'static');
const SRC_DIR = join(APP_ROOT, 'src');

function walk(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) walk(full, out);
		else out.push(full);
	}
	return out;
}

describe('Dudi Ari rebrand and logo (4.4)', () => {
	it('ships canonical brand folder at repo root /brand/', () => {
		const expected = [
			'logo.svg',
			'logo-mark.svg',
			'logo-one-colour.svg',
			'favicon.svg',
			'android-foreground.svg',
			'android-one-colour.svg',
			'README.md',
			'make-icons.mjs',
		];
		for (const file of expected) {
			expect(existsSync(join(BRAND_DIR, file)), `missing brand/${file}`).toBe(true);
		}
		expect(existsSync(join(BRAND_DIR, 'drafts-2026-12-20.png'))).toBe(false);
	});

	it('copies brand favicon.svg and drop-in PNG icons into app/static/', () => {
		const brandFavicon = readFileSync(join(BRAND_DIR, 'favicon.svg'), 'utf8');
		const staticFavicon = readFileSync(join(STATIC_DIR, 'favicon.svg'), 'utf8');
		expect(staticFavicon).toBe(brandFavicon);
		for (const icon of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
			expect(existsSync(join(STATIC_DIR, icon)), `missing static/${icon}`).toBe(true);
			expect(statSync(join(STATIC_DIR, icon)).size).toBeGreaterThan(1000);
		}
	});

	it('updates manifest.webmanifest and offline.html to Dudi Ari', () => {
		const manifest = JSON.parse(readFileSync(join(STATIC_DIR, 'manifest.webmanifest'), 'utf8')) as {
			name: string;
			short_name: string;
		};
		expect(manifest.name).toBe('Dudi Ari');
		expect(manifest.short_name).toBe('Dudi Ari');

		const offline = readFileSync(join(STATIC_DIR, 'offline.html'), 'utf8');
		expect(offline).toContain('<title>Offline · Dudi Ari</title>');
		expect(offline).toContain('Dudi Ari');
		expect(offline).not.toMatch(/Life Tracker/i);

		const sw = readFileSync(join(STATIC_DIR, 'sw.js'), 'utf8');
		expect(sw).toContain("const CACHE = 'lt-shell-v3';");
	});

	it('has zero stray "Life Tracker" strings in app/src outside RenameNotice.svelte', () => {
		const offenders: string[] = [];
		for (const file of walk(SRC_DIR)) {
			if (!/\.(svelte|ts|js|html)$/.test(file)) continue;
			if (file.endsWith('RenameNotice.svelte')) continue;
			const content = readFileSync(file, 'utf8');
			if (/Life Tracker/i.test(content)) {
				offenders.push(file.slice(REPO_ROOT.length + 1));
			}
		}
		expect(offenders).toEqual([]);
	});

	it('updates AppIcon.svelte to use favicon.svg (<32 px) and logo.svg (>=32 px) with Dudi Ari default label', () => {
		const src = readFileSync(join(SRC_DIR, 'lib/components/AppIcon.svelte'), 'utf8');
		expect(src).toContain("label = 'Dudi Ari'");
		expect(src).toContain('viewBox="0 0 16 16"');
		expect(src).toContain('viewBox="0 0 96 96"');
		expect(src).toContain('#00003D');
		expect(src).toContain('#F3D053');
		expect(src).toContain('#F3A2BD');
		expect(src).toContain('#B6B1D9');
		expect(src).toMatch(/size\s*<\s*32/);
	});

	it('updates AuthShell.svelte to 64 px logo and "Dudi Ari" with no unapproved tagline', () => {
		const src = readFileSync(join(SRC_DIR, 'lib/components/AuthShell.svelte'), 'utf8');
		expect(src).toContain('size={64}');
		expect(src).toContain('<h1>Dudi Ari</h1>');
		expect(src).not.toContain('Your planner, notes and pages in one place.');
		expect(src).not.toContain('The days ahead.');
	});

	it('updates AppHeader.svelte to Dudi Ari wordmark and removes old rect fill override', () => {
		const src = readFileSync(join(SRC_DIR, 'lib/components/AppHeader.svelte'), 'utf8');
		expect(src).toContain('aria-label="Dudi Ari home"');
		expect(src).toContain('Dudi Ari');
		expect(src).not.toContain('rect:first-child');
	});

	it('includes one-time RenameNotice.svelte with exact spec copy and localStorage key', () => {
		const path = join(SRC_DIR, 'lib/components/RenameNotice.svelte');
		expect(existsSync(path)).toBe(true);
		const src = readFileSync(path, 'utf8');
		expect(src).toContain('Life Tracker is now Dudi Ari');
		expect(src).toContain("Same app, same data, new name. You don't need to do anything.");
		expect(src).toContain('OK');
		expect(src).toContain('lt-rebrand-dudi-ari-seen');
		expect(src).toContain("import { page } from '$app/state';");
		expect(src).toContain('print');
	});

	it('updates Capacitor shell fallback files while preserving appId', () => {
		const cap = JSON.parse(readFileSync(join(REPO_ROOT, 'mobile/capacitor.config.json'), 'utf8')) as {
			appId: string;
			appName: string;
		};
		expect(cap.appName).toBe('Dudi Ari');
		expect(cap.appId).toBe('io.github.chicenwangs.lifetracker');

		const mobileOffline = readFileSync(join(REPO_ROOT, 'mobile/www/offline.html'), 'utf8');
		expect(mobileOffline).toContain('<title>Offline · Dudi Ari</title>');
		expect(mobileOffline).toContain("<h1>Can't reach Dudi Ari</h1>");
		expect(mobileOffline).not.toMatch(/Life Tracker/i);

		const mobileIndex = readFileSync(join(REPO_ROOT, 'mobile/www/index.html'), 'utf8');
		expect(mobileIndex).toContain('<title>Dudi Ari</title>');
		expect(mobileIndex).not.toMatch(/Life Tracker/i);
	});

	it('preserves critical invariants: Android package/applicationId, ICS UID domain, cookies', () => {
		const stringsXml = readFileSync(
			join(REPO_ROOT, 'mobile/android/app/src/main/res/values/strings.xml'),
			'utf8',
		);
		expect(stringsXml).toContain('<string name="app_name">Dudi Ari</string>');
		expect(stringsXml).toContain('<string name="title_activity_main">Dudi Ari</string>');
		expect(stringsXml).toContain('<string name="package_name">io.github.chicenwangs.lifetracker</string>');
		expect(stringsXml).toContain(
			'<string name="custom_url_scheme">io.github.chicenwangs.lifetracker</string>',
		);

		const ics = readFileSync(join(SRC_DIR, 'lib/server/ics.ts'), 'utf8');
		expect(ics).toContain("const PRODID = '-//Dudi Ari//Calendar feed//EN';");
		expect(ics).toContain('UID:${key}@lifetracker');

		const cookiesSrc = readFileSync(join(SRC_DIR, 'lib/server/auth.ts'), 'utf8');
		expect(cookiesSrc).toContain('lt_session');
	});

	it('never refers to the app as standalone "Dudi" in user-facing UI titles', () => {
		const offenders: string[] = [];
		for (const file of walk(join(SRC_DIR, 'routes'))) {
			if (!file.endsWith('.svelte')) continue;
			const content = readFileSync(file, 'utf8');
			for (const m of content.matchAll(/<title>([^<]+)<\/title>/g)) {
				const title = m[1] ?? '';
				if (!title.includes('Dudi Ari')) offenders.push(`${file.slice(REPO_ROOT.length + 1)}: ${title}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
