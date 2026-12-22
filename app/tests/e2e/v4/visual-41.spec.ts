import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../phone/helpers';

test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }) => {
	const ctx = await browser.newContext({ viewport: { width: 720, height: 900 } });
	page = await ctx.newPage();
	await signIn(page);
});
test.afterAll(async () => {
	await page.context().close();
});

test('#614: header stays on a single row at 720x900 with Search text visible and no horizontal overflow', async () => {
	await page.goto('/today');
	const hdr = page.locator('header.hdr');
	await expect(hdr).toBeVisible();
	await expect(hdr.getByRole('button', { name: /Search/ })).toContainText('Search');
	const m = await hdr.evaluate((el) => ({
		h: Math.round(el.getBoundingClientRect().height),
		sw: el.scrollWidth,
		docSw: document.documentElement.scrollWidth,
	}));
	expect(m.h).toBeLessThanOrEqual(72);
	expect(m.sw).toBeLessThanOrEqual(720);
	expect(m.docSw).toBeLessThanOrEqual(720);
});

test('#614: with 3 pinned pages, every header control stays on screen on one row from 700 to 1360px with full pin tooltips', async () => {
	const titles = ['Quarterly Roadmap Alpha', 'Grocery Shopping List', 'Reading Notes 2026'];
	const ids = await page.evaluate(async (ts) => {
		const mk = async (title: string) => {
			const r = await fetch('/api/pages', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title }),
			});
			return ((await r.json()) as { page: { id: string } }).page.id;
		};
		const created = [await mk(ts[0]!), await mk(ts[1]!), await mk(ts[2]!)];
		await fetch('/api/page-shortcuts', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ids: created }),
		});
		return created;
	}, titles);
	try {
		for (const w of [700, 720, 840, 960, 1040, 1121, 1200, 1280, 1360]) {
			await page.setViewportSize({ width: w, height: 900 });
			await page.goto('/today');
			const hdr = page.locator('header.hdr');
			await expect(hdr).toBeVisible();
			const m = await hdr.evaluate((el) => {
				const right = el.querySelector('.right') as HTMLElement;
				const search = el.querySelector('button.search') as HTMLElement;
				const acct = el.querySelector('.acct') as HTMLElement;
				const pinTitles = [...el.querySelectorAll('nav a.pin')].map((a) => a.getAttribute('title'));
				return {
					h: Math.round(el.getBoundingClientRect().height),
					sw: el.scrollWidth,
					docSw: document.documentElement.scrollWidth,
					searchRight: Math.round(search.getBoundingClientRect().right),
					acctRight: Math.round(acct.getBoundingClientRect().right),
					rightRight: Math.round(right.getBoundingClientRect().right),
					pinTitles,
				};
			});
			expect(m.h, `single row height at ${w}px`).toBeLessThanOrEqual(72);
			expect(m.sw, `header scrollWidth at ${w}px`).toBeLessThanOrEqual(w);
			expect(m.docSw, `doc scrollWidth at ${w}px`).toBeLessThanOrEqual(w);
			expect(m.searchRight, `Search visible at ${w}px`).toBeLessThanOrEqual(w);
			expect(m.acctRight, `Account visible at ${w}px`).toBeLessThanOrEqual(w);
			expect(m.pinTitles, `full pin titles on hover at ${w}px`).toEqual(titles);
		}
	} finally {
		await page.evaluate(async (pids) => {
			await fetch('/api/page-shortcuts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ids: [] }),
			});
			for (const id of pids) await fetch(`/api/pages/${id}`, { method: 'DELETE' });
		}, ids);
	}
});

test('#611: 10-column table at 412px keeps readable column width in scrollable wrapper with no page overflow', async () => {
	const id = await page.evaluate(async () => {
		const r = await fetch('/api/pages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: 'WideTable611' }),
		});
		const pid = ((await r.json()) as { page: { id: string } }).page.id;
		const headers = [
			'Name',
			'Status',
			'Owner',
			'Priority',
			'DueDate',
			'Category',
			'Effort',
			'Budget',
			'Region',
			'Notes',
		];
		const row = (type: string, vals: string[]) => ({
			type: 'tableRow',
			content: vals.map((t) => ({
				type,
				content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
			})),
		});
		await fetch(`/api/pages/${pid}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: 1,
				doc: {
					type: 'doc',
					content: [
						{
							type: 'table',
							content: [
								row('tableHeader', headers),
								row('tableCell', [
									'Alpha',
									'Active',
									'Jeremy',
									'High',
									'Dec 20',
									'Ops',
									'Med',
									'$400',
									'APAC',
									'Ok',
								]),
							],
						},
					],
				},
			}),
		});
		return pid;
	});
	try {
		await page.setViewportSize({ width: 412, height: 915 });
		await page.goto(`/pages/${id}`);
		const firstTh = page.locator('table th').first();
		await expect(firstTh).toBeVisible();
		const m = await page.evaluate(() => {
			const th = document.querySelector('table th') as HTMLElement;
			const tbl = document.querySelector('table') as HTMLElement;
			const wrap = tbl.closest('.tableWrapper') as HTMLElement | null;
			return {
				thW: Math.round(th.getBoundingClientRect().width),
				tableLayout: getComputedStyle(tbl).tableLayout,
				wrapOverflowX: wrap ? getComputedStyle(wrap).overflowX : '',
				wrapScrollable: wrap ? wrap.scrollWidth > wrap.clientWidth : false,
				docOverflow: document.documentElement.scrollWidth - window.innerWidth,
			};
		});
		expect(m.tableLayout).toBe('fixed');
		expect(m.thW).toBeGreaterThanOrEqual(70);
		expect(m.wrapOverflowX).toBe('auto');
		expect(m.wrapScrollable).toBe(true);
		expect(m.docOverflow).toBeLessThanOrEqual(1);
	} finally {
		await page.setViewportSize({ width: 720, height: 900 });
		await page.evaluate(async (pid) => {
			await fetch(`/api/pages/${pid}`, { method: 'DELETE' });
		}, id);
	}
});
