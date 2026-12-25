import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { addDays, clipToDay, dayBoundsUtc } from '$lib/time';
import { expandRRule } from '$lib/rrule';
import { TZDate } from '@date-fns/tz';

function referenceClipToDay(
	startZ: string,
	endZ: string,
	date: string,
	tz: string,
): { top: number; bottom: number; clippedStart: boolean; clippedEnd: boolean } | null {
	const [y, m, d] = date.split('-').map(Number);
	const ds = new TZDate(y!, m! - 1, d!, 0, 0, tz).getTime();
	const next = addDays(date, 1);
	const [ny, nm, nd] = next.split('-').map(Number);
	const de = new TZDate(ny!, nm! - 1, nd!, 0, 0, tz).getTime();
	const s = Date.parse(startZ);
	const e = Date.parse(endZ);
	if (e <= ds || s >= de) return null;
	// positions are wall clock (the planner ruler), also on clock-change days
	const wall = (ms: number) => {
		const t = new TZDate(ms, tz);
		return t.getHours() * 60 + t.getMinutes();
	};
	return {
		top: wall(Math.max(s, ds)),
		bottom: e >= de ? 1440 : wall(e),
		clippedStart: s < ds,
		clippedEnd: e > de,
	};
}

/** best of up to three runs: a busy computer must not fail a time limit */
function bestMs(run: () => void, limit: number): number {
	let best = Infinity;
	for (let n = 0; n < 3 && best >= limit; n++) {
		const t0 = performance.now();
		run();
		best = Math.min(best, performance.now() - t0);
	}
	return best;
}

describe('#546 planner speed: clipToDay and expandRRule', () => {
	it('clipToDay matches TZDate reference across DST transitions and midnight crossings', () => {
		const cases: Array<[string, string, string, string]> = [
			// Normal KL day
			['2026-12-21T01:00:00Z', '2026-12-21T03:00:00Z', '2026-12-21', 'Asia/Kuala_Lumpur'],
			// Overnight crossing KL midnight (16:00Z = 00:00 KL)
			['2026-12-20T15:00:00Z', '2026-12-20T17:30:00Z', '2026-12-20', 'Asia/Kuala_Lumpur'],
			['2026-12-20T15:00:00Z', '2026-12-20T17:30:00Z', '2026-12-21', 'Asia/Kuala_Lumpur'],
			// US DST spring forward (2026-03-08: 23-hour day in America/New_York)
			['2026-03-08T04:00:00Z', '2026-03-09T05:00:00Z', '2026-03-08', 'America/New_York'],
			// US DST fall back (2026-11-01: 25-hour day in America/New_York)
			['2026-11-01T03:00:00Z', '2026-11-02T06:00:00Z', '2026-11-01', 'America/New_York'],
			// Outside day
			['2026-12-22T01:00:00Z', '2026-12-22T02:00:00Z', '2026-12-21', 'Asia/Kuala_Lumpur'],
		];
		for (const [s, e, d, tz] of cases) {
			expect(clipToDay(s, e, d, tz)).toEqual(referenceClipToDay(s, e, d, tz));
		}
		// dayBoundsUtc remains exact on DST days
		expect(dayBoundsUtc('2026-03-08', 'America/New_York')).toEqual({
			start: '2026-03-08T05:00:00Z',
			end: '2026-03-09T04:00:00Z',
		});
		expect(dayBoundsUtc('2026-11-01', 'America/New_York')).toEqual({
			start: '2026-11-01T04:00:00Z',
			end: '2026-11-02T05:00:00Z',
		});
	});

	it('clipToDay handles 42 days x 500 blocks in under 150 ms', () => {
		const blocks: Array<{ s: string; e: string }> = [];
		for (let i = 0; i < 500; i++) {
			const day = addDays('2026-12-01', i % 31);
			const h = String(8 + (i % 10)).padStart(2, '0');
			const h2 = String(9 + (i % 10)).padStart(2, '0');
			blocks.push({ s: `${day}T${h}:00:00Z`, e: `${day}T${h2}:00:00Z` });
		}
		let hits = 0;
		const elapsed = bestMs(() => {
			hits = 0;
			for (let d = '2026-11-30'; d < '2027-01-11'; d = addDays(d, 1)) {
				for (const b of blocks) {
					if (clipToDay(b.s, b.e, d, 'Asia/Kuala_Lumpur')) hits++;
				}
			}
		}, 150);
		expect(hits).toBeGreaterThanOrEqual(500);
		expect(elapsed).toBeLessThan(150);
	});

	it('expandRRule fast-forwards old DAILY and WEEKLY series identically and fast', () => {
		// Parity checks with interval, exdates, multi-day span, UNTIL, COUNT
		expect(
			expandRRule('2024-01-01', 'FREQ=DAILY;INTERVAL=3', ['2026-12-04'], '2026-12-01', '2026-12-10'),
		).toEqual(['2026-12-01', '2026-12-07']);
		expect(expandRRule('2024-01-01', 'FREQ=DAILY;INTERVAL=5', [], '2026-12-03', '2026-12-10', 2)).toEqual([
			'2026-12-01',
			'2026-12-06',
		]);
		expect(expandRRule('2024-01-01', 'FREQ=DAILY;UNTIL=2026-12-03', [], '2026-12-01', '2026-12-10')).toEqual([
			'2026-12-01',
			'2026-12-02',
			'2026-12-03',
		]);
		expect(
			expandRRule(
				'2024-01-01',
				'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR',
				['2026-12-14'],
				'2026-12-14',
				'2026-12-21',
			),
		).toEqual(['2026-12-16', '2026-12-18']);
		// COUNT must still count from startDate
		expect(expandRRule('2026-12-01', 'FREQ=DAILY;COUNT=4', [], '2026-12-03', '2026-12-10')).toEqual([
			'2026-12-03',
			'2026-12-04',
		]);

		// Speed check: 100 daily series started 3 years ago
		let total = 0;
		const elapsed = bestMs(() => {
			total = 0;
			for (let i = 0; i < 100; i++) {
				total += expandRRule('2023-12-01', 'FREQ=DAILY', [], '2026-12-01', '2027-01-12').length;
			}
		}, 50);
		expect(total).toBe(100 * 42);
		expect(elapsed).toBeLessThan(50);
	});
});
