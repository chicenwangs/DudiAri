import { regroup } from '$lib/keep-rows';
import type { ChecklistItem, NoteDTO } from '$lib/types';

export const OFFLINE_SAVE_MSG = "Offline: will save when you're back"; // one line: tests match it whole
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp'] as const;

export type ChecklistRow = ChecklistItem & { open?: boolean };
export type DeletedRows = {
	rows: ChecklistItem[];
	above: string | undefined;
	at: number;
	undo: () => void;
	saved?: NoteDTO;
};
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'offline';
export type SheetKind = 'add' | 'more' | 'colour' | 'labels' | 'remind' | 'speak' | null;
export type NoteSeed = { title: string; body: string; id?: string; done?: () => void };

export function groupedRows(list: ChecklistItem[]): ChecklistRow[] {
	const own: ChecklistRow[] = list.map((i) => ({ ...i }));
	regroup(own);
	return own;
}

export function depthOfRow(items: readonly ChecklistRow[], i: number): number {
	let d = 1;
	let p = items[i]?.parentId;
	while (p) {
		d++;
		p = items.find((x) => x.id === p)?.parentId ?? null;
	}
	return d;
}

export function isRowHidden(items: readonly ChecklistRow[], i: number): boolean {
	let p = items[i]?.parentId;
	while (p) {
		const par = items.find((x) => x.id === p);
		if (par?.open === false) return true;
		p = par?.parentId ?? null;
	}
	return false;
}

export function hasChildRows(items: readonly ChecklistRow[], id: string): boolean {
	return items.some((x) => x.parentId === id);
}

/** the item plus everything under it */
export function subtreeRange(items: readonly ChecklistRow[], i: number): readonly [number, number] {
	let j = i + 1;
	const d = depthOfRow(items, i);
	while (j < items.length && depthOfRow(items, j) > d) j++;
	return [i, j] as const;
}

export function indentRows(items: ChecklistRow[], i: number, dir: 1 | -1): 'moved' | 'noop' | 'max-depth' {
	const it = items[i];
	if (!it) return 'noop';
	if (dir === 1) {
		// becomes a child of the item above at the same level
		let k = i - 1;
		while (k >= 0 && depthOfRow(items, k) > depthOfRow(items, i)) k--;
		if (k < 0 || depthOfRow(items, k) !== depthOfRow(items, i)) return 'noop';
		let maxSub = 0;
		const [, end] = subtreeRange(items, i);
		for (let j = i; j < end; j++) maxSub = Math.max(maxSub, depthOfRow(items, j) - depthOfRow(items, i) + 1);
		if (depthOfRow(items, i) + maxSub > 4) return 'max-depth';
		it.parentId = items[k]?.id ?? null;
	} else {
		if (!it.parentId) return 'noop';
		it.parentId = items.find((x) => x.id === it.parentId)?.parentId ?? null;
		regroup(items);
	}
	return 'moved';
}

export function moveRows(items: ChecklistRow[], i: number, dir: -1 | 1): boolean {
	const [a, b] = subtreeRange(items, i);
	const block = items.slice(a, b);
	const d = depthOfRow(items, i);
	// sibling to swap with
	let k = dir === -1 ? a - 1 : b;
	if (dir === -1) while (k >= 0 && depthOfRow(items, k) > d) k--;
	if (k < 0 || k >= items.length || depthOfRow(items, k) !== d || items[k]?.parentId !== items[i]?.parentId)
		return false;
	const [ka, kb] = subtreeRange(items, k);
	const other = items.slice(ka, kb);
	const lo = Math.min(a, ka);
	items.splice(
		lo,
		block.length + other.length,
		...(dir === -1 ? [...block, ...other] : [...other, ...block]),
	);
	return true;
}

export function toggleListValue(list: string[], v: string): string[] {
	return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function imageExt(name: string): string {
	return (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
}

export function isAllowedImageName(name: string): boolean {
	return (IMAGE_EXTENSIONS as readonly string[]).includes(imageExt(name));
}

export function hasNoteContent(note: {
	title: string;
	body: string;
	items: readonly { text: string }[];
	images: readonly unknown[];
}): boolean {
	return !!(
		note.title.trim() ||
		note.body.trim() ||
		note.items.some((i) => i.text.trim()) ||
		note.images.length
	);
}

/** a clear no from the server stays on the device as "Couldn't sync"; 409 goes on to keep both copies */
export function isRefusedStatus(status: number): boolean {
	return status >= 400 && status < 500 && ![401, 408, 409, 429].includes(status);
}

export function resolveInitialNewNoteId(
	isQueuedNew: boolean,
	startId: string | undefined,
	seedId: string | undefined,
	randomId: () => string,
): string {
	if (isQueuedNew && startId && /^kn_[0-9a-z]{8,40}$/.test(startId)) return startId;
	return `kn_${seedId ?? randomId().replaceAll('-', '').slice(0, 26)}`; // same id on every create attempt: no duplicate (#308 #309)
}
