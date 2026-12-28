import { describe, expect, it } from 'vitest';
import { diffDays } from '../../src/lib/time';
import {
	MAX_PRINT_DAYS,
	activePreset,
	buildPrintSearch,
	cropHours,
	pageRuleCss,
	pageSpec,
	parsePrintOptions,
	rangeNote,
	plainPageName,
	presetRange,
	printUrl,
} from '../../src/routes/print/options';

describe('print options: presets', () => {
	it('computes Monday-start ranges for default region (my)', () => {
		// 2026-12-16 is Wednesday
		const tw = presetRange('this-week', '2026-12-16', 1);
		expect(tw).toEqual({ from: '2026-12-14', last: '2026-12-20' });
		expect(diffDays(tw.from, tw.last) + 1).toBe(7);

		const nw = presetRange('next-week', '2026-12-16', 1);
		expect(nw).toEqual({ from: '2026-12-21', last: '2026-12-27' });
		expect(diffDays(nw.from, nw.last) + 1).toBe(7);

		const tm = presetRange('this-month', '2026-12-16', 1);
		expect(tm).toEqual({ from: '2026-12-01', last: '2026-12-31' });
		expect(diffDays(tm.from, tm.last) + 1).toBeLessThanOrEqual(MAX_PRINT_DAYS);
	});

	it('respects Sunday-start week for US region', () => {
		// 2026-12-16 is Wednesday; US week starts Sun 2026-12-13
		const tw = presetRange('this-week', '2026-12-16', 7);
		expect(tw).toEqual({ from: '2026-12-13', last: '2026-12-19' });

		const nw = presetRange('next-week', '2026-12-16', 7);
		expect(nw).toEqual({ from: '2026-12-20', last: '2026-12-26' });
	});

	it('handles February in leap and non-leap years within MAX_PRINT_DAYS', () => {
		expect(presetRange('this-month', '2026-02-10', 1)).toEqual({
			from: '2026-02-01',
			last: '2026-02-28',
		});
		expect(presetRange('this-month', '2028-02-10', 1)).toEqual({
			from: '2028-02-01',
			last: '2028-02-29',
		});
	});

	it('identifies active preset cleanly', () => {
		expect(activePreset('2026-12-14', '2026-12-20', '2026-12-16', 1)).toBe('this-week');
		expect(activePreset('2026-12-21', '2026-12-27', '2026-12-16', 1)).toBe('next-week');
		expect(activePreset('2026-12-01', '2026-12-31', '2026-12-16', 1)).toBe('this-month');
		expect(activePreset('2026-12-15', '2026-12-18', '2026-12-16', 1)).toBeNull();
	});
});

describe('print options: URL parsing and serialization', () => {
	it('keeps backwards-compatible defaults for old /print?from=...&to=... links', () => {
		const opts = parsePrintOptions(new URLSearchParams('from=2026-12-14&to=2026-12-20'), '2026-12-16', 1);
		expect(opts).toEqual({
			from: '2026-12-14',
			last: '2026-12-20',
			desc: true,
			pages: true,
			done: true,
			allDay: true,
			paper: 'a4',
			layout: 'landscape',
		});
		expect(buildPrintSearch(opts)).toBe('from=2026-12-14&to=2026-12-20');
	});

	it('falls back safely on invalid dates, out-of-order range, or unknown enum values', () => {
		const opts = parsePrintOptions(
			new URLSearchParams('from=nope&to=2020-01-01&paper=tabloid&layout=diagonal&done=maybe&desc=wat'),
			'2026-12-16',
			1,
		);
		expect(opts).toEqual({
			from: '2026-12-14',
			last: '2026-12-20',
			desc: true,
			pages: true,
			done: true,
			allDay: true,
			paper: 'a4',
			layout: 'landscape',
		});
	});

	it('shows 7 days for an inverted range, and says so', () => {
		const opts = parsePrintOptions(new URLSearchParams('from=2026-12-20&to=2026-12-10'), '2026-12-16', 1);
		expect(opts.from).toBe('2026-12-20');
		expect(opts.last).toBe('2026-12-26');
		expect(rangeNote(new URLSearchParams('from=2026-12-20&to=2026-12-10'))).toContain('7 days');
		expect(rangeNote(new URLSearchParams('from=2026-01-01&to=2026-12-10'))).toContain('at most');
		expect(rangeNote(new URLSearchParams('from=2026-12-14&to=2026-12-20'))).toBe('');
	});

	it('clamps ranges exceeding 42 days', () => {
		const opts = parsePrintOptions(new URLSearchParams('from=2026-01-01&to=2026-12-31'), '2026-01-05', 1);
		expect(opts.from).toBe('2026-01-01');
		expect(opts.last).toBe('2026-02-11');
		expect(diffDays(opts.from, opts.last) + 1).toBe(MAX_PRINT_DAYS);
	});

	it('round-trips non-default toggles, paper, and layout', () => {
		const raw = new URLSearchParams(
			'from=2026-12-14&to=2026-12-20&desc=0&pages=0&done=0&allDay=0&paper=LETTER&layout=Portrait',
		);
		const opts = parsePrintOptions(raw, '2026-12-16', 1);
		expect(opts).toEqual({
			from: '2026-12-14',
			last: '2026-12-20',
			desc: false,
			pages: false,
			done: false,
			allDay: false,
			paper: 'letter',
			layout: 'portrait',
		});
		const url = printUrl(opts);
		expect(url).toBe(
			'/print?from=2026-12-14&to=2026-12-20&desc=0&pages=0&done=0&allDay=0&paper=letter&layout=portrait',
		);
		expect(parsePrintOptions(new URLSearchParams(url.split('?')[1]), '2026-12-16', 1)).toEqual(opts);
	});
});

describe('print options: paper, layout, page names, and hour cropping', () => {
	it('returns correct @page rules and preview aspect ratios', () => {
		expect(pageSpec('a4', 'landscape').aspectRatio).toBe('297 / 210');
		expect(pageSpec('a4', 'portrait').aspectRatio).toBe('210 / 297');
		expect(pageSpec('letter', 'landscape').aspectRatio).toBe('279.4 / 215.9');
		expect(pageSpec('letter', 'portrait').aspectRatio).toBe('215.9 / 279.4');

		expect(pageRuleCss('a4', 'landscape')).toContain('size: A4 landscape');
		expect(pageRuleCss('a4', 'portrait')).toContain('size: A4 portrait');
		expect(pageRuleCss('letter', 'landscape')).toContain('size: letter landscape');
		expect(pageRuleCss('letter', 'portrait')).toContain('size: letter portrait');
	});

	it('formats plain page shortcut text and omits gone pages', () => {
		expect(plainPageName({ id: 'p1', title: 'FYP chapter plan', icon: '📘' })).toBe('FYP chapter plan');
		expect(plainPageName({ id: 'p2', title: '', icon: null })).toBe('Untitled');
		expect(plainPageName({ id: 'p3', gone: 'trash' })).toBeNull();
		expect(plainPageName(undefined)).toBeNull();
	});

	it('crops hours from visible entries and defaults to 08–18 when empty', () => {
		expect(cropHours([], [], '2026-12-14', '2026-12-21', 'Asia/Kuala_Lumpur')).toEqual({
			startH: 8,
			endH: 18,
		});
		const cropped = cropHours(
			[
				{
					startAt: '2026-12-14T00:30:00Z', // 08:30 KL
					endAt: '2026-12-14T02:15:00Z', // 10:15 KL
				},
			],
			[{ time: '18:30' }],
			'2026-12-14',
			'2026-12-21',
			'Asia/Kuala_Lumpur',
		);
		expect(cropped).toEqual({ startH: 8, endH: 19 });
	});
});
