// E2E regression tests for PR 879: #698, #703, #716, #724, #753, #847.
import { expect, test, type Page } from '@playwright/test';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

const api = (page: Page, m: string, p: string, b?: unknown) =>
	page.evaluate(
		async ([m, p, b]) => {
			const r = await fetch(p as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[m, p, b] as const,
	);

const ics = (body: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...body, 'END:VCALENDAR', ''].join('\r\n');
const ev = (lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const file = (text: string, name = 'test-879.ics') => ({
	name,
	mimeType: 'text/calendar',
	buffer: Buffer.from(text),
});
const day = (n: number) => {
	const d = new Date(Date.now() + n * 86_400_000);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const unfold = (raw: string) => raw.replace(/\r\n /g, '').split('\r\n');

test('#698 weekly TZID event over midnight keeps its first date and weekday', async ({ page }) => {
	await signIn(page);
	let sid: string | undefined;
	try {
		await page.goto('/settings/import');
		const text = ics(
			ev([
				'UID:e2e-879-698',
				'SUMMARY:PR879 Berlin Late',
				'DTSTART;TZID=Europe/Berlin:20260714T230000',
				'RRULE:FREQ=WEEKLY;BYDAY=TU',
			]),
		);
		await page.getByLabel('Calendar file (.ics)').setInputFiles(file(text));
		await expect(page.getByText('1 event · 1 repeating · 0 skipped')).toBeVisible();
		await page.getByRole('button', { name: 'Import 1' }).click();
		await expect(page.locator('.toast')).toContainText('Imported 1 events');

		const cal = (await api(page, 'GET', '/api/calendar?from=2026-07-01&to=2026-08-15')).j as {
			items: { id: string; seriesId?: string; title: string; date: string; time: string }[];
		};
		const hits = cal.items.filter((i) => i.title === 'PR879 Berlin Late');
		sid = hits[0]?.seriesId ?? hits[0]?.id;
		expect(hits.map((h) => [h.date, h.time])).toEqual([
			['2026-07-15', '05:00'],
			['2026-07-22', '05:00'],
			['2026-07-29', '05:00'],
			['2026-08-05', '05:00'],
			['2026-08-12', '05:00'],
		]);
	} finally {
		if (sid) await api(page, 'DELETE', `/api/items/${sid}`);
	}
});

test('#703 truncated VEVENT is skipped with a reason and the next complete one imports', async ({ page }) => {
	await signIn(page);
	let goodId: string | undefined;
	try {
		await page.goto('/settings/import');
		const text = ics([
			'BEGIN:VEVENT',
			'UID:e2e-879-703-cut',
			'SUMMARY:PR879 Cut Event',
			'DTSTART:20260701T090000',
			...ev(['UID:e2e-879-703-ok', 'SUMMARY:PR879 Good Event', 'DTSTART:20260702T100000']),
		]);
		await page.getByLabel('Calendar file (.ics)').setInputFiles(file(text));
		await expect(page.getByText('1 event · 0 repeating · 1 skipped')).toBeVisible();
		await page.getByText('Skipped (1)').click();
		await expect(page.locator('.skipped')).toContainText('PR879 Cut Event');
		await expect(page.locator('.skipped')).toContainText('missing END:VEVENT');
		await page.getByRole('button', { name: 'Import 1' }).click();
		await expect(page.locator('.toast')).toContainText('Imported 1 events');

		const cal = (await api(page, 'GET', '/api/calendar?from=2026-07-01&to=2026-07-05')).j as {
			items: { id: string; title: string; date: string }[];
		};
		const good = cal.items.find((i) => i.title === 'PR879 Good Event');
		goodId = good?.id;
		expect(good?.date).toBe('2026-07-02');
	} finally {
		if (goodId) await api(page, 'DELETE', `/api/items/${goodId}`);
	}
});

test('#753 unscheduled re-import keeps null rule/time and #847 re-import recalculates reminder', async ({
	page,
}) => {
	await signIn(page);
	const ids: string[] = [];
	try {
		const d = day(4);
		const c = d.replace(/-/g, '');
		const importFile = async (hhmmss: string, uid: string, title: string, extra: string[] = []) => {
			const text = ics(ev([`UID:${uid}`, `SUMMARY:${title}`, `DTSTART:${c}T${hhmmss}`, ...extra]));
			const res = await page.evaluate(async (raw) => {
				const fd = new FormData();
				fd.set('ics', 'import');
				fd.set('file', new File([raw], 'reimp.ics', { type: 'text/calendar' }));
				const r = await fetch('/settings/import', {
					method: 'POST',
					headers: { 'x-sveltekit-action': 'true' },
					body: fd,
				});
				return r.status;
			}, text);
			expect(res).toBe(200);
		};

		await page.goto('/settings/import');
		// #847
		await importFile('100000', 'e2e-879-847', 'PR879 Remind Move');
		const cal1 = (await api(page, 'GET', `/api/calendar?from=${d}&to=${day(5)}`)).j as {
			items: { id: string; title: string; time: string }[];
		};
		const it = cal1.items.find((i) => i.title === 'PR879 Remind Move')!;
		ids.push(it.id);
		const rem1 = (
			await api(page, 'POST', '/api/reminders', { source: 'planner_item', sourceId: it.id, offset: '2h' })
		).j as {
			reminder: { dueAt: string };
		};
		await importFile('080000', 'e2e-879-847', 'PR879 Remind Move');
		const rem2 = (await api(page, 'GET', `/api/reminders?source=planner_item&id=${it.id}`)).j as {
			reminders: { dueAt: string }[];
		};
		expect(Date.parse(rem1.reminder.dueAt) - Date.parse(rem2.reminders[0]!.dueAt)).toBe(2 * 3_600_000);

		// #753
		await importFile('170000', 'e2e-879-753', 'PR879 Unsched', ['RRULE:FREQ=DAILY;COUNT=5']);
		const cal2 = (await api(page, 'GET', `/api/calendar?from=${d}&to=${day(6)}`)).j as {
			items: { id: string; seriesId?: string; title: string }[];
		};
		const sid = cal2.items.find((i) => i.title === 'PR879 Unsched')!;
		const baseId = sid.seriesId ?? sid.id;
		ids.push(baseId);
		expect((await api(page, 'PATCH', `/api/items/${baseId}`, { date: null, rrule: null })).s).toBe(200);
		await importFile('170000', 'e2e-879-753', 'PR879 Unsched', ['RRULE:FREQ=DAILY;COUNT=5']);
		const row = (await api(page, 'GET', `/api/items/${baseId}`)).j as {
			item: { date: string | null; time: string | null; rrule: string | null };
		};
		expect(row.item.date).toBeNull();
		expect(row.item.time).toBeNull();
		expect(row.item.rrule).toBeUndefined();
	} finally {
		for (const id of ids) await api(page, 'DELETE', `/api/items/${id}`);
	}
});

test('#724 and #716 feed emits clamped RDATEs and spring-forward UNTIL', async ({ page }) => {
	await signIn(page);
	const ids: string[] = [];
	let origTz: string | null = null;
	let createdFeed = false;
	try {
		const me = (await api(page, 'PATCH', '/api/me/prefs', {})).j as { user: { timezone: string } };
		origTz = me.user.timezone;

		const m31 = (
			await api(page, 'POST', '/api/items', {
				title: 'PR879 Month31',
				date: '2027-01-31',
				time: '09:00',
				rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=2027-05-31',
			})
		).j as { item: { id: string } };
		ids.push(m31.item.id);

		expect((await api(page, 'PATCH', '/api/me/prefs', { timezone: 'America/New_York' })).s).toBe(200);
		const dst = (
			await api(page, 'POST', '/api/items', {
				title: 'PR879 SpringFwd',
				date: '2027-03-13',
				time: '09:00',
				rrule: 'FREQ=DAILY;UNTIL=2027-03-16',
			})
		).j as { item: { id: string } };
		ids.push(dst.item.id);

		await page.goto('/settings/calendar-feed');
		const off = page.getByRole('button', { name: 'Turn off' });
		if (await off.isVisible().catch(() => false)) await off.click();
		await page.getByRole('button', { name: 'Create feed link' }).click();
		createdFeed = true;
		const url = (await page.locator('code[aria-label="Your calendar feed link"]').innerText()).trim();
		const raw = await (await fetch(url)).text();
		const lines = unfold(raw);

		const mStart = lines.indexOf(`UID:${m31.item.id}@lifetracker`);
		const mEnd = lines.indexOf('END:VEVENT', mStart);
		const mLines = lines.slice(mStart, mEnd);
		expect(mLines.some((l) => l.startsWith('RDATE:20270228T'))).toBe(true);
		expect(mLines.some((l) => l.startsWith('RDATE:20270430T'))).toBe(true);

		const dStart = lines.indexOf(`UID:${dst.item.id}@lifetracker`);
		const dEnd = lines.indexOf('END:VEVENT', dStart);
		const dLines = lines.slice(dStart, dEnd);
		expect(dLines).toContain('RRULE:FREQ=DAILY;UNTIL=20270316T140000Z');
	} finally {
		for (const id of ids) await api(page, 'DELETE', `/api/items/${id}`);
		if (origTz) await api(page, 'PATCH', '/api/me/prefs', { timezone: origTz });
		if (createdFeed) {
			await page.goto('/settings/calendar-feed');
			const off = page.getByRole('button', { name: 'Turn off' });
			if (await off.isVisible().catch(() => false)) await off.click();
		}
	}
});
