// Keep checklist rows <-> plain text. The limits mirror the server's (repo/keep.ts noteSchema, zItem).
export const ROW_MAX = 1000;
export const ROWS_MAX = 500;
export const BODY_MAX = 20000;

/** one row per non-blank line, "[x] " = ticked; a long line is split so that no text is lost (#681) */
export function textToRows(body: string): { text: string; checked: boolean }[] {
	const graphemes = new Intl.Segmenter();
	const out: { text: string; checked: boolean }[] = [];
	for (const line of body.split('\n')) {
		if (!line.trim()) continue;
		const checked = line.startsWith('[x] ');
		let rest = line.replace(/^\[x\] /, '');
		while (rest.length > ROW_MAX) {
			// after the last space that fits, else before the character (emoji) that crosses the limit
			let cut = rest.lastIndexOf(' ', ROW_MAX - 1) + 1;
			if (!rest.slice(0, cut).trim()) cut = graphemes.segment(rest).containing(ROW_MAX)?.index || ROW_MAX;
			out.push({ text: rest.slice(0, cut), checked });
			rest = rest.slice(cut);
		}
		out.push({ text: rest, checked });
	}
	return out;
}

/** Undo of a deleted row and its children (#760): back at the old place, under its parent if that still exists */
export function restoreRows<T extends { id: string; parentId: string | null }>(
	items: T[],
	removed: T[],
	at: number,
): void {
	const head = removed[0];
	if (!head) return;
	const p = items.findIndex((x) => x.id === head.parentId);
	if (p >= 0) {
		const family = new Set([head.parentId]);
		let end = p + 1;
		for (let x = items[end]; x && family.has(x.parentId); x = items[++end]) family.add(x.id);
		at = Math.min(Math.max(at, p + 1), end);
	} else {
		head.parentId = null;
		while (items[at]?.parentId) at++; // never between another row and its children
	}
	items.splice(at, 0, ...removed);
}
