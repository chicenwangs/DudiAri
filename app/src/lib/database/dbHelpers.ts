// Pure helpers and shared constants for DatabaseView and its sibling components.
import { cardDefaults, cardText, NO_VALUE_OPS, OP_LABEL, OPTION_COLORS, type Filter, type PropType, type ViewConfig } from '$lib/dbvalues'; // prettier-ignore
import type { DbProp } from '$lib/types';

export const TYPE_LABEL: Record<PropType, string> = { title: 'Aa Title', text: '¶ Text', number: '# Number', date: '▦ Date', checkbox: '☑ Checkbox', select: '◉ Select', multi_select: '◎ Multi-select', url: '↗ URL' }; // prettier-ignore

export const VIEW_ICON: Record<string, string> = {
	table: '▤',
	board: '▦',
	calendar: '▦',
	gallery: '▧',
	list: '☰',
};

// D-V4-35: the picker offered Table and Board; card 24 adds Calendar, card 25 Gallery
export const NEW_VIEW_TYPES = [
	{ type: 'table' as const, label: 'Table', cap: 'Rows and columns' },
	{ type: 'board' as const, label: 'Board', cap: 'Cards in columns' },
	{ type: 'calendar' as const, label: 'Calendar', cap: 'By date' },
	{ type: 'gallery' as const, label: 'Gallery', cap: 'Cards with cover' },
];

export type ViewPanel = 'filter' | 'sort' | 'cols' | 'add' | 'view' | 'settings' | null;
export type ViewPatch = Partial<ViewConfig> | ((cur: ViewConfig) => Partial<ViewConfig>);

/** sort properties according to a view's saved column order (unknown ids keep relative order at the end) */
export function orderProps(props: DbProp[], order?: string[]): DbProp[] {
	const list = order ?? [];
	const ix = (p: DbProp) => (list.includes(p.id) ? list.indexOf(p.id) : 1e6);
	return [...props].sort((a, b) => ix(a) - ix(b));
}

export function orderedPropIds(props: DbProp[], order?: string[]): string[] {
	return orderProps(props, order).map((p) => p.id);
}

/** human-readable summary of one filter pill */
export function formatFilterText(f: Filter, props: DbProp[]): string {
	const p = props.find((x) => x.id === f.prop);
	if (!p) return 'removed column';
	let v = '';
	if (!NO_VALUE_OPS.includes(f.op))
		v =
			p.type === 'checkbox'
				? f.value
					? 'checked'
					: 'unchecked'
				: cardText(p.type === 'multi_select' ? 'select' : p.type, f.value, p.config);
	return `${p.name} ${OP_LABEL[f.op] ?? f.op} ${v}`.trim();
}

/** update cardProps slot `i` to property `v`, swapping with the other slot if already shown */
export function swappedCardProps(props: DbProp[], cfg: ViewConfig, i: number, v: string): string[] {
	const next = [...cardDefaults(props, cfg)];
	const j = next.indexOf(v); // picking the other slot's property swaps the two
	if (j >= 0 && j !== i) next[j] = next[i] ?? '';
	next[i] = v;
	return [...new Set(next.filter(Boolean))].slice(0, 2);
}

/** payload for one-click Status (board) or Date (calendar) column creation */
export function quickPropBody(kind: 'status' | 'date', makeId: () => string) {
	return kind === 'date'
		? { name: 'Date', type: 'date' as const }
		: {
				name: 'Status',
				type: 'select' as const,
				config: {
					options: ['To do', 'Doing', 'Done'].map((label, i) => ({
						id: makeId(),
						label,
						color: OPTION_COLORS[i % OPTION_COLORS.length] as string,
					})),
				},
			};
}

/** position the column menu popup within the viewport, flipping above the anchor when near the bottom */
export function computeMenuPos(
	anchor: { left: number; top: number; bottom: number },
	menu: { width: number; height: number },
	viewport: { width: number; height: number },
): { left: number; top: number; maxHeight: number } {
	const mw = menu.width || 240;
	const mh = menu.height || 300;
	const maxHeight = Math.max(120, viewport.height - 16);
	const wantH = Math.min(mh, maxHeight);
	let top = anchor.bottom + 4;
	if (top + wantH > viewport.height - 8) {
		if (anchor.top - 4 - wantH >= 8) top = anchor.top - 4 - wantH;
		else top = Math.max(8, viewport.height - wantH - 8);
	}
	top = Math.max(8, top);
	const left = Math.max(8, Math.min(anchor.left, viewport.width - mw - 8));
	return { left, top, maxHeight };
}
