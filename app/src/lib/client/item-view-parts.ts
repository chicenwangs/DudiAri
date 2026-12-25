// What item-view.svelte.ts stands on: the view's shapes, the "came from" memory and the textarea auto-height.
import type { ViewBlock } from '$lib/item-sheet';
import type { ItemDTO } from '$lib/types';

/** #278: split/detached row id -> the row the user came from. In sessionStorage: survives the page route
 *  remounting the view and a reload; storage may throw (private mode), then the view just stays */
const cameFromKey = (id: string) => `lt.cameFrom.${id}`;
export function setCameFrom(id: string, from: string) {
	try {
		sessionStorage.setItem(cameFromKey(id), from);
	} catch {
		/* no storage: no fallback */
	}
}
export function takeCameFrom(id: string): string | null {
	try {
		const from = sessionStorage.getItem(cameFromKey(id));
		sessionStorage.removeItem(cameFromKey(id));
		return from;
	} catch {
		return null;
	}
}

export interface View {
	item: ItemDTO & { notes: string | null };
	parent: { id: string; title: string } | null;
	steps: ItemDTO[];
	blocks: ViewBlock[];
	history: {
		createdAt: string | null;
		startedAt: string | null;
		completedAt: string | null;
		updatedAt: string | null;
		updatedBy: string | null;
		source: string | null;
	};
	today: string;
	tz: string;
}

/** ItemView's props, passed as getters: they are read when used, not when the view opens */
export interface ItemViewProps {
	readonly id: string;
	readonly initial: View | null;
	readonly peek: boolean;
	/** the planner block that was tapped to open the item */
	readonly block?: string | null;
	readonly onclose?: () => void;
	/** any write: host refreshes its calendar */
	readonly onchanged?: () => void;
	readonly ondeleted?: (parentId: string | null) => void;
}

export function grow(el: HTMLTextAreaElement | undefined) {
	if (!el) return;
	el.style.height = 'auto';
	el.style.height = `${el.scrollHeight}px`;
}
