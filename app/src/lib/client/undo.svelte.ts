// Ctrl+Z / Cmd+Z = undo my newest action (server journal). Inside a text field, the field's own undo wins.
import { SvelteSet } from 'svelte/reactivity';
import { ApiError, post } from './api';
import { calendarChanged } from './bus.svelte';
import { invalidateAll } from './refresh';
import { closeToast, showError } from './toast.svelte';

/** centre "Undid: …" note (FEATURES §3: centre, 5 s, newest replaces old, never blocks clicks) */
export const undid = $state<{ text: string; id: number }>({ text: '', id: 0 });
let timer: ReturnType<typeof setTimeout> | null = null;

function note(label: string) {
	if (timer) clearTimeout(timer);
	undid.text = `Undid: ${label}`;
	undid.id++;
	timer = setTimeout(() => (undid.text = ''), 5000);
}

/** open editors: an undo saves what is typed first (it is the newest change), then shows what came back */
export const openEditors = new SvelteSet<{ save: () => Promise<void>; reload: () => Promise<void> }>();

let busy = false;
/** undo the newest action, or a given one (toast Undo buttons pass the id the API returned) */
export async function undoLast(id?: string, opts?: { onConflict?: () => void }): Promise<boolean> {
	if (busy) return false;
	busy = true;
	try {
		for (const e of openEditors) await e.save();
		const r = await post<{ label: string }>('/api/undo', id ? { id } : {});
		for (const e of openEditors) await e.reload();
		note(r.label);
		calendarChanged();
		return true;
	} catch (e) {
		if (opts?.onConflict && e instanceof ApiError && e.status === 409) {
			opts.onConflict();
			return false;
		}
		showError(e);
		return false;
	} finally {
		busy = false;
	}
}

/** inputs with no text of their own to undo */
const NOT_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color'];
const typing = (el: EventTarget | null) =>
	el instanceof HTMLElement &&
	(el.isContentEditable ||
		(el instanceof HTMLInputElement
			? !NOT_TEXT.includes(el.type)
			: ['TEXTAREA', 'SELECT'].includes(el.tagName)) ||
		// a database block sits inside the editor but holds no text of the editor's
		(!el.closest('[data-db]') && !!el.closest('[contenteditable], canvas')));

export function onUndoKey(e: KeyboardEvent) {
	if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
	if (typing(e.target)) return; // native / editor undo
	e.preventDefault();
	void undoLast().then((ok) => {
		if (!ok) return;
		closeToast();
		void invalidateAll();
	});
}
