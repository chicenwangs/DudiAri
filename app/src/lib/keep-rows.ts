// Keep checklist rows <-> plain text. The limits mirror the server's (repo/keep.ts noteSchema, zItem).
export const ROW_MAX = 1000;
export const ROWS_MAX = 500;
export const BODY_MAX = 20000;
const DEPTH_MAX = 4;

/** one row per non-blank line, "[x] " = ticked; a long line is split so that no text is lost (#681) */
export function textToRows(body: string): { text: string; checked: boolean }[] {
	const out: { text: string; checked: boolean }[] = [];
	for (const line of body.split('\n')) {
		if (!line.trim()) continue;
		const checked = line.startsWith('[x] ');
		let rest = line.replace(/^\[x\] /, '');
		while (rest.length > ROW_MAX) {
			// after the last space that fits, else before the character (emoji) that crosses the limit
			let cut = rest.lastIndexOf(' ', ROW_MAX - 1) + 1;
			if (!rest.slice(0, cut).trim())
				cut = new Intl.Segmenter().segment(rest).containing(ROW_MAX)?.index || ROW_MAX;
			out.push({ text: rest.slice(0, cut), checked });
			rest = rest.slice(cut);
		}
		out.push({ text: rest, checked });
	}
	return out;
}

type Row = { id: string; parentId: string | null };
/** how deep row `id` sits, 1 = top level, 0 = no such row */
const level = (rows: Row[], id: string | null): number => {
	const row = id && rows.find((x) => x.id === id);
	return row ? 1 + level(rows, row.parentId) : 0;
};

/**
 * A row belongs to the row it is shown under: when a row leaves its group, the rows below it on the old level
 * go under it. Without this a later move puts a child before its parent and the server refuses the note.
 */
export function regroup(items: Row[]): void {
	const depths = items.map((x) => level(items, x.parentId));
	const path: string[] = [];
	items.forEach((row, i) => {
		const at = row.parentId ? path.indexOf(row.parentId) : -1;
		path.length = at >= 0 ? at + 1 : Math.min(path.length, depths[i] ?? 0);
		if (at < 0) row.parentId = path.at(-1) ?? null;
		path.push(row.id);
	});
}

/** Undo of a deleted row and its children (#760): back at the old place, under its parent if that still exists */
export function restoreRows<T extends Row>(items: T[], removed: T[], at: number): void {
	const head = removed[0];
	if (!head) return;
	const deep = Math.max(...removed.map((x) => level(removed, x.id)));
	while (head.parentId && level(items, head.parentId) + deep > DEPTH_MAX)
		head.parentId = items.find((x) => x.id === head.parentId)?.parentId ?? null;
	const p = items.findIndex((x) => x.id === head.parentId);
	if (p >= 0) {
		const family = new Set([head.parentId]);
		let end = p + 1;
		for (let x = items[end]; x && family.has(x.parentId); x = items[++end]) family.add(x.id);
		at = Math.min(Math.max(at, p + 1), end);
	} else head.parentId = null;
	const d = level(items, head.parentId);
	// never inside another row's subtree: move on past the deeper rows
	for (let x = items[at]; x && level(items, x.parentId) > d; x = items[++at]);
	items.splice(at, 0, ...removed);
}

export const toLine = (i: { text: string; checked: boolean }) => (i.checked ? '[x] ' : '') + i.text;

/**
 * Deleted rows back into the note as it is now: under the row they followed (`above`), else at the old place `at`.
 * A string = over that limit, nothing changed.
 */
export function putBack<T extends Row & { text: string; checked: boolean }>(
	note: { type: 'text' | 'checklist'; items: T[]; body: string },
	removed: T[],
	above: string | undefined,
	at: number,
): 'rows' | 'long' | { items: T[]; body: string } {
	if (note.type === 'checklist') {
		// the deletion may never have reached this copy of the note: a row it still has is not added again
		const gone = removed.filter((r) => !note.items.some((x) => x.id === r.id));
		if (note.items.length + gone.length > ROWS_MAX) return 'rows';
		const items = [...note.items];
		const i = items.findIndex((x) => x.id === above);
		restoreRows(items, gone, i < 0 ? at : i + 1);
		return { items, body: note.body };
	}
	// the note was switched to plain text: the lines go back where the rows were (#760)
	const lines = note.body ? note.body.split('\n') : [];
	lines.splice(at, 0, ...removed.map(toLine));
	const body = lines.join('\n');
	return body.length > BODY_MAX ? 'long' : { items: note.items, body };
}
