import { addDays, addMonths, clipToDay, diffDays, isDate, makeDate, monthOf, weekRange } from '$lib/time';
import type { PageRef } from '$lib/types';

export const MAX_PRINT_DAYS = 42;

export type PrintPaper = 'a4' | 'letter';
export type PrintLayout = 'landscape' | 'portrait';
export type PrintPreset = 'this-week' | 'next-week' | 'this-month';

export interface PrintOptions {
	from: string;
	last: string;
	desc: boolean;
	pages: boolean;
	done: boolean;
	allDay: boolean;
	paper: PrintPaper;
	layout: PrintLayout;
}

export interface PageSpec {
	label: string;
	cssSize: string;
	aspectRatio: string;
	minHeightMm: number;
}

const PAGE_SPECS: Record<PrintPaper, Record<PrintLayout, PageSpec>> = {
	a4: {
		landscape: {
			label: 'A4 landscape',
			cssSize: 'A4 landscape',
			aspectRatio: '297 / 210',
			minHeightMm: 188,
		},
		portrait: {
			label: 'A4 portrait',
			cssSize: 'A4 portrait',
			aspectRatio: '210 / 297',
			minHeightMm: 275,
		},
	},
	letter: {
		landscape: {
			label: 'Letter landscape',
			cssSize: 'letter landscape',
			aspectRatio: '279.4 / 215.9',
			minHeightMm: 193,
		},
		portrait: {
			label: 'Letter portrait',
			cssSize: 'letter portrait',
			aspectRatio: '215.9 / 279.4',
			minHeightMm: 257,
		},
	},
};

function parseBool(raw: string | null, fallback: boolean): boolean {
	if (raw === null) return fallback;
	const v = raw.trim().toLowerCase();
	if (v === '1' || v === 'true' || v === 'yes') return true;
	if (v === '0' || v === 'false' || v === 'no') return false;
	return fallback;
}

export function presetRange(
	preset: PrintPreset,
	today: string,
	ws: 1 | 7 = 1,
): { from: string; last: string } {
	if (preset === 'this-week') {
		const { from } = weekRange(today, ws);
		return { from, last: addDays(from, 6) };
	}
	if (preset === 'next-week') {
		const from = addDays(weekRange(today, ws).from, 7);
		return { from, last: addDays(from, 6) };
	}
	const { year, month } = monthOf(today);
	const from = makeDate(year, month, 1);
	return { from, last: addDays(addMonths(from, 1), -1) };
}

export function activePreset(from: string, last: string, today: string, ws: 1 | 7 = 1): PrintPreset | null {
	for (const p of ['this-week', 'next-week', 'this-month'] as const) {
		const r = presetRange(p, today, ws);
		if (r.from === from && r.last === last) return p;
	}
	return null;
}

export function parsePrintOptions(params: URLSearchParams, today: string, ws: 1 | 7 = 1): PrintOptions {
	const week = weekRange(today, ws);
	const qf = params.get('from');
	const qt = params.get('to');
	const validFrom = !!(qf && isDate(qf));
	const from = validFrom ? (qf as string) : week.from;
	let last = qt && isDate(qt) && qt >= from ? qt : addDays(from, 6);
	if (diffDays(from, last) >= MAX_PRINT_DAYS) last = addDays(from, MAX_PRINT_DAYS - 1);

	const rawPaper = params.get('paper')?.trim().toLowerCase();
	const rawLayout = params.get('layout')?.trim().toLowerCase();
	const paper: PrintPaper = rawPaper === 'letter' ? 'letter' : 'a4';
	const layout: PrintLayout = rawLayout === 'portrait' ? 'portrait' : 'landscape';

	return {
		from,
		last,
		desc: parseBool(params.get('desc'), true),
		pages: parseBool(params.get('pages'), true),
		done: parseBool(params.get('done'), true),
		allDay: parseBool(params.get('allDay'), true),
		paper,
		layout,
	};
}

/** never change the range without saying so */
export function rangeNote(params: URLSearchParams): string {
	const from = params.get('from');
	const to = params.get('to');
	if (!from || !to || !isDate(from) || !isDate(to)) return '';
	if (to < from) return 'The end date is before the start date, so 7 days are shown.';
	return diffDays(from, to) >= MAX_PRINT_DAYS
		? `You can print ${MAX_PRINT_DAYS} days at most, so the range ends early.`
		: '';
}

export function buildPrintSearch(opts: PrintOptions): string {
	const sp = new URLSearchParams();
	sp.set('from', opts.from);
	sp.set('to', opts.last);
	if (!opts.desc) sp.set('desc', '0');
	if (!opts.pages) sp.set('pages', '0');
	if (!opts.done) sp.set('done', '0');
	if (!opts.allDay) sp.set('allDay', '0');
	if (opts.paper !== 'a4') sp.set('paper', opts.paper);
	if (opts.layout !== 'landscape') sp.set('layout', opts.layout);
	return sp.toString();
}

export function printUrl(opts: PrintOptions): string {
	return `/print?${buildPrintSearch(opts)}`;
}

export function pageSpec(paper: PrintPaper, layout: PrintLayout): PageSpec {
	return PAGE_SPECS[paper][layout];
}

export function pageRuleCss(paper: PrintPaper, layout: PrintLayout): string {
	return `@page { size: ${pageSpec(paper, layout).cssSize}; margin: 8mm; }`;
}

export function plainPageName(page: PageRef | undefined): string | null {
	if (!page || !('title' in page)) return null;
	return page.title || 'Untitled';
}

export function cropHours(
	blocks: { startAt: string; endAt: string }[],
	items: { time: string | null }[],
	from: string,
	to: string,
	tz: string,
): { startH: number; endH: number } {
	let lo = Infinity;
	let hi = -Infinity;
	for (let d = from; d < to; d = addDays(d, 1)) {
		for (const b of blocks) {
			const c = clipToDay(b.startAt, b.endAt, d, tz);
			if (!c) continue;
			lo = Math.min(lo, c.top);
			hi = Math.max(hi, c.bottom);
		}
	}
	for (const i of items) {
		if (!i.time) continue;
		const m = Number(i.time.slice(0, 2)) * 60 + Number(i.time.slice(3, 5));
		lo = Math.min(lo, m);
		hi = Math.max(hi, m + 30);
	}
	const startH = Number.isFinite(lo) ? Math.floor(lo / 60) : 8;
	const endH = Number.isFinite(hi) ? Math.min(24, Math.max(startH + 1, Math.ceil(hi / 60))) : 18;
	return { startH, endH };
}
