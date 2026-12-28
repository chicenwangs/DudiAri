// Database property values, filters and sorts (DESIGN §7, FEATURES PG-DB / PG-SORTFILTER). Pure, shared.
// Operator list per type is written here first, as the spec asks.

import { MAX_TITLE } from './page-rules';
import { prettyDate } from './time';

export const PROP_TYPES = [
	'title',
	'text',
	'number',
	'date',
	'checkbox',
	'select',
	'multi_select',
	'url',
] as const;
export type PropType = (typeof PROP_TYPES)[number];
export interface SelectOption {
	id: string;
	label: string;
	color: string;
}
/** the select option colour tokens in the order a new option gets them (a colour is a token name, never raw CSS;
 *  DatabaseView's + Options and card 26's starter definitions share this one list) */
export const OPTION_COLORS = ['work', 'hobby', 'exam', 'event', 'dating', 'none'] as const;
export interface PropConfig {
	options?: SelectOption[];
}

/** keep the first option for each id so legacy duplicate ids never crash Svelte keyed loops (D-X164-2) */
export function uniqueOptions(options: SelectOption[] = []): SelectOption[] {
	const seen = new Set<string>();
	return options.filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
}

/** parse comma-separated choice labels, trimmed, non-empty, and deduplicated in order (#725) */
export function dedupeLabels(text: string): string[] {
	return [
		...new Set(
			text
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean),
		),
	];
}

/** parse comma-separated choice labels while preserving option ids and colours for exact matches
 *  and in-place renames at the same index (#725). Deduplicates labels and guarantees unique ids.
 *  A new label takes the old slot's id only when nothing was removed or moved: otherwise records on a
 *  dropped choice would silently switch to it. */
export function reconcileOptions(old: SelectOption[], text: string, makeId: () => string): SelectOption[] {
	// the server refuses an empty id, so a legacy one is replaced
	const base = uniqueOptions(old).map((o) => (o.id ? o : { ...o, id: makeId() }));
	const labels = dedupeLabels(text);
	const usedOld = new Set<string>();
	const exact = labels.map((label) => {
		const match = base.find((o) => o.label === label && !usedOld.has(o.id));
		if (match) {
			usedOld.add(match.id);
			return match;
		}
		return null;
	});
	const renameOnly = labels.length >= base.length && exact.every((o, i) => !o || base[i] === o);
	const usedIds = new Set<string>(usedOld);
	return labels.map((label, i) => {
		const keep = exact[i];
		if (keep) return keep;
		const at = base[i];
		if (renameOnly && at && !usedOld.has(at.id)) {
			usedOld.add(at.id);
			usedIds.add(at.id);
			return { ...at, label };
		}
		let id = makeId();
		while (usedIds.has(id)) id = makeId();
		usedIds.add(id);
		return {
			id,
			label,
			color: OPTION_COLORS[(base.length + i) % OPTION_COLORS.length] as string,
		};
	});
}

export const OPS: Record<PropType, readonly string[]> = {
	title: ['contains', 'not_contains', 'is', 'is_empty', 'not_empty'],
	text: ['contains', 'not_contains', 'is', 'is_empty', 'not_empty'],
	url: ['contains', 'not_contains', 'is', 'is_empty', 'not_empty'],
	number: ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'is_empty', 'not_empty'],
	date: ['is', 'before', 'after', 'is_empty', 'not_empty'],
	checkbox: ['is'],
	select: ['is', 'is_not', 'is_empty', 'not_empty'],
	multi_select: ['contains', 'not_contains', 'is_empty', 'not_empty'],
};
export const OP_LABEL: Record<string, string> = { contains: 'contains', not_contains: "doesn't contain", is: 'is', is_not: 'is not', is_empty: 'is empty', not_empty: 'is not empty', eq: '=', ne: '≠', gt: '>', lt: '<', gte: '≥', lte: '≤', before: 'is before', after: 'is after' }; // prettier-ignore
export const NO_VALUE_OPS = ['is_empty', 'not_empty'];

const NUMBER_RE = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s); // prettier-ignore

/** check one value for a property. null = empty (always allowed, except an empty title shows "Untitled"). */
export function checkValue(type: PropType, v: unknown, config: PropConfig = {}): { ok: true; value: unknown } | { ok: false; error: string } {
	if (v === null || v === undefined || v === '') return { ok: true, value: type === 'checkbox' ? false : null };
	switch (type) {
		case 'title':
			return typeof v === 'string' && Array.from(v).length <= MAX_TITLE ? { ok: true, value: v.trim() || null } : { ok: false, error: 'Title: text up to 300 characters.' };
		case 'text':
			return typeof v === 'string' && v.length <= 10_000 ? { ok: true, value: v } : { ok: false, error: 'Text: up to 10,000 characters.' };
		case 'number': {
			const raw = typeof v === 'string' ? v.trim() : null;
			const n = typeof v === 'number' ? v : raw !== null && NUMBER_RE.test(raw) ? Number(raw.replace(/,/g, '')) : NaN;
			return Number.isFinite(n) ? { ok: true, value: Object.is(n, -0) ? 0 : n } : { ok: false, error: 'Number: type digits, like 42 or 3.5.' };
		}
		case 'date':
			return typeof v === 'string' && isDate(v) ? { ok: true, value: v } : { ok: false, error: 'Date: pick a date (YYYY-MM-DD).' };
		case 'checkbox':
			return typeof v === 'boolean' ? { ok: true, value: v } : { ok: false, error: 'Checkbox: on or off.' };
		case 'select':
			return typeof v === 'string' && config.options?.some((o) => o.id === v) ? { ok: true, value: v } : { ok: false, error: 'Select: pick one of the options.' };
		case 'multi_select':
			if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && config.options?.some((o) => o.id === x))) return { ok: false, error: 'Multi-select: pick from the options.' };
			return { ok: true, value: v.length ? [...new Set(v as string[])] : null };
		case 'url':
			return typeof v === 'string' && /^(https?:\/\/|mailto:)\S+$/i.test(v.trim()) && v.length <= 2000 ? { ok: true, value: v.trim() } : { ok: false, error: 'URL: must start with http://, https:// or mailto:.' };
	}
} // prettier-ignore

/** the value as plain text (display, contains-filters, sort fallback) */
export function asText(type: PropType, v: unknown, config: PropConfig = {}): string {
	if (v === null || v === undefined) return '';
	const opt = (id: unknown) => config.options?.find((o) => o.id === id)?.label ?? '';
	if (type === 'select') return opt(v);
	if (type === 'multi_select') return Array.isArray(v) ? v.map(opt).join(', ') : '';
	if (type === 'checkbox') return v ? 'Yes' : 'No';
	return String(v);
}

/** asText for the screen: a date reads like everywhere else in the app (exports and sorting keep ISO) */
export function cardText(type: PropType, v: unknown, config: PropConfig = {}): string {
	const s = asText(type, v, config);
	return type === 'date' && isDate(s) ? prettyDate(s) : s;
}

export interface Filter {
	prop: string;
	op: string;
	value?: unknown;
}
/** what is wrong with a filter: its column, its operator or the kind of its value; null = nothing (#752) */
export function filterError(f: Filter, props: { id: string; type: PropType }[]): string | null {
	const p = props.find((x) => x.id === f.prop);
	if (!p || !OPS[p.type].includes(f.op)) return 'That filter does not fit the property type.';
	if (NO_VALUE_OPS.includes(f.op)) return null;
	if (p.type === 'number') return Number.isFinite(f.value) ? null : 'Number filters need a number.';
	if (p.type === 'checkbox')
		return typeof f.value === 'boolean' ? null : 'Checkbox filters need true or false.';
	if (typeof f.value !== 'string') return 'Filter value must be text.';
	return p.type !== 'date' || !f.value || isDate(f.value) ? null : 'Date filters need a YYYY-MM-DD date.';
}
export const isValidFilter = (f: Filter, props: { id: string; type: PropType }[]) => !filterError(f, props);
export interface ViewConfig {
	sort?: { prop: string; dir: 'asc' | 'desc' } | null;
	filters?: Filter[];
	conj?: 'and' | 'or';
	hidden?: string[];
	order?: string[];
	/** board (card 23): the select property the columns come from, and up to two properties shown as chips */
	groupBy?: string;
	cardProps?: string[];
	/** calendar (card 24) and gallery (card 25) settings; stored now so the client can write them */
	dateProp?: string;
	cardSize?: 's' | 'm' | 'l';
}

export interface BoardColumn<T> {
	/** null = the last "No value" column */
	option: SelectOption | null;
	rows: T[];
}

/** board columns: one per option in the property's order, then a last "No value" (a stale id groups there too) */
export function groupRows<T extends { values: Record<string, unknown> }>(
	rows: T[],
	propId: string,
	options: SelectOption[],
): BoardColumn<T>[] {
	const cols: BoardColumn<T>[] = options.map((option) => ({ option, rows: [] }));
	const byId = new Map(options.map((o, i) => [o.id, cols[i] as BoardColumn<T>]));
	const none: BoardColumn<T> = { option: null, rows: [] };
	for (const r of rows) {
		const id = r.values[propId];
		const col = typeof id === 'string' ? byId.get(id) : undefined;
		if (col) col.rows.push(r);
		else none.rows.push(r);
	}
	return [...cols, none];
}

/** the two properties a board or gallery card shows: the config's `cardProps` when present, else the
 *  first two non-title properties. A config with one pick is kept as written (never padded). */
export function cardDefaults<P extends { id: string; type: PropType }>(
	props: P[],
	cfg: ViewConfig,
): string[] {
	const kept = (cfg.cardProps ?? []).filter((id) => props.some((p) => p.id === id && p.type !== 'title'));
	if (cfg.cardProps) return [...new Set(kept)];
	return props
		.filter((p) => p.type !== 'title')
		.map((p) => p.id)
		.slice(0, 2);
}

/** board settings when the view config has none: first select property, first two non-title properties. */
export function boardDefaults<P extends { id: string; type: PropType }>(
	props: P[],
	cfg: ViewConfig,
): { groupBy: string; cardProps: string[] } {
	const groupBy =
		props.find((p) => p.id === cfg.groupBy && p.type === 'select')?.id ??
		props.find((p) => p.type === 'select')?.id ??
		'';
	return { groupBy, cardProps: cardDefaults(props, cfg) };
}

/** gallery (card 25): the base card width per size (DESIGN §2.7 line 120); phone caps it at two columns */
export const CARD_WIDTHS: Record<'s' | 'm' | 'l', number> = { s: 180, m: 240, l: 320 };

/** true when a database cell value counts as empty for filters and sorting */
export const isEmptyValue = (v: unknown): boolean =>
	v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

// ---------- calendar (card 24) ----------
/** the date properties only: the calendar's `Date property` picker */
export const dateProps = <P extends { type: PropType }>(props: P[]): P[] =>
	props.filter((p) => p.type === 'date');

/** a record's stored date as its day key, or null when it has none (no `new Date('YYYY-MM-DD')` anywhere) */
export function dateOf(r: { values: Record<string, unknown> }, propId: string): string | null {
	const v = r.values[propId];
	return typeof v === 'string' && isDate(v) ? v : null;
}

/** the month's records by day (view order) plus the undated ones; a record from another month is in neither */
export function calendarRows<T extends { values: Record<string, unknown> }>(
	rows: T[],
	propId: string,
	month: string, // YYYY-MM
): { days: Record<string, T[]>; undated: T[] } {
	const days: Record<string, T[]> = {};
	const undated: T[] = [];
	for (const r of rows) {
		const d = dateOf(r, propId);
		if (!d) undated.push(r);
		else if (d.startsWith(`${month}-`)) (days[d] ??= []).push(r);
	}
	return { days, undated };
}

export function matches(type: PropType, op: string, v: unknown, want: unknown, config: PropConfig = {}): boolean {
	if (op === 'is_empty') return type === 'checkbox' ? v !== true : isEmptyValue(v);
	if (op === 'not_empty') return type === 'checkbox' ? v === true : !isEmptyValue(v);
	switch (type) {
		case 'number': {
			if (typeof v !== 'number' || typeof want !== 'number') return false;
			return { eq: v === want, ne: v !== want, gt: v > want, lt: v < want, gte: v >= want, lte: v <= want }[op] ?? false;
		}
		case 'date':
			if (typeof v !== 'string' || typeof want !== 'string') return false;
			return op === 'is' ? v === want : op === 'before' ? v < want : op === 'after' ? v > want : false;
		case 'checkbox':
			return (v === true) === (want === true);
		case 'select':
			return op === 'is' ? v === want : op === 'is_not' ? v !== want : false;
		case 'multi_select': {
			const has = Array.isArray(v) && v.includes(want);
			return op === 'contains' ? has : op === 'not_contains' ? !has : false;
		}
		default: {
			const a = asText(type, v, config).toLowerCase();
			const b = String(want ?? '').toLowerCase();
			return op === 'contains' ? a.includes(b) : op === 'not_contains' ? !a.includes(b) : op === 'is' ? a === b : false;
		}
	}
} // prettier-ignore

/** sort compare; empty values always last (both directions) */
export function compare(type: PropType, a: unknown, b: unknown, config: PropConfig = {}): number {
	if (isEmptyValue(a) || isEmptyValue(b))
		return isEmptyValue(a) === isEmptyValue(b) ? 0 : isEmptyValue(a) ? 1 : -1;
	if (type === 'number') return (a as number) - (b as number);
	if (type === 'checkbox') return Number(a) - Number(b);
	if (type === 'select') {
		const ix = (id: unknown) => config.options?.findIndex((o) => o.id === id) ?? 0;
		return ix(a) - ix(b);
	}
	return asText(type, a, config).localeCompare(asText(type, b, config), undefined, {
		numeric: true,
		sensitivity: 'base',
	});
}
