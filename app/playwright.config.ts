import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Fresh temp DB each run. First time on a PC: npx playwright install chromium
// (or set PW_CHROME=/path/to/chrome to use an installed browser).
const dir = process.env.E2E_DIR ?? mkdtempSync(join(tmpdir(), 'lt-e2e-'));
process.env.E2E_DIR = dir;
// E2E_PORT lets parallel checkouts (worktrees) run e2e at the same time
const PORT = Number(process.env.E2E_PORT ?? 4173);
// Pixel 7 at its full screen (412×915), not Playwright's 839 px browser-chrome height
const pixel7 = { ...devices['Pixel 7'], viewport: { width: 412, height: 915 } };

export default defineConfig({
	testDir: 'tests/e2e',
	// keep phone-baseline screenshots alive across runs (Playwright clears outputDir)
	outputDir: 'test-results/run',
	workers: 1,
	fullyParallel: false,
	// D-V4-57: CI (4-way shards + argon2 logins) gets generous waits and 2 retries; the local gate stays 5 s/60 s/0
	timeout: process.env.CI ? 90_000 : 60_000,
	expect: { timeout: process.env.CI ? 10_000 : 5_000 },
	retries: process.env.CI ? 2 : 0,
	reporter: [['list']],
	use: {
		baseURL: `http://localhost:${PORT}`,
		// the one-time "new name" note would cover what other tests click
		storageState: {
			cookies: [],
			origins: [
				{
					origin: `http://localhost:${PORT}`,
					localStorage: [{ name: 'lt-rebrand-dudi-ari-seen', value: '1' }],
				},
			],
		},
		viewport: { width: 1440, height: 900 },
		timezoneId: 'Asia/Kuala_Lumpur',
		launchOptions: process.env.PW_CHROME
			? { executablePath: process.env.PW_CHROME, args: ['--no-sandbox'] }
			: {},
	},
	projects: [
		{ name: 'desktop', testIgnore: 'phone/**' },
		// phone tests only (tests/e2e/phone): npm run test:e2e:phone
		{ name: 'phone', testDir: 'tests/e2e/phone', use: pixel7 },
		{
			name: 'phone-landscape',
			testDir: 'tests/e2e/phone',
			use: { ...pixel7, viewport: { width: 915, height: 412 } },
		},
	],
	webServer: {
		// E2E_PREBUILT=1: a caller (tests/e2e/run-phone.mjs) built once and runs several projects in parallel
		command: process.env.E2E_PREBUILT === '1' ? 'node build' : 'npm run build && node build',
		port: PORT,
		reuseExistingServer: false,
		timeout: 180_000,
		env: {
			DATABASE_PATH: join(dir, 'app.db'),
			ORIGIN: `http://localhost:${PORT}`,
			APP_SECRET: 'e2e-secret-'.padEnd(48, 'x'),
			SETUP_TOKEN: 'e2e-setup-token-long-enough',
			PORT: String(PORT),
			HOST: '127.0.0.1',
			// same as the image (Dockerfile): form uploads reach the app, which caps non-upload bodies itself
			BODY_SIZE_LIMIT: '26M',
			REMINDER_POLL_INTERVAL_MS: '2000', // reminders fire within the test's wait
		},
	},
});
