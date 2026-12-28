// Ctrl+Z / Cmd+Z = undo my newest action (server journal). Inside a text field, the field's own undo wins.
import { SvelteSet } from 'svelte/reactivity';
import { ApiError, clearDbSteps, dropDbStep, post, sending } from './api';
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

/** true = every change on its way has landed; false = one still has not after 10 s */
async function settled(): Promise<boolean> {
	let late = false;
	let limit: ReturnType<typeof setTimeout> | undefined;
	const wait = async () => {
		for (;;) {
			for (const e of openEditors) await e.save();
			// nothing on its way: go at once, no extra tick
			if (!sending.size || late) return true;
			await Promise.allSettled(sending);
			// a macrotask: a save chained behind the last one starts first
			await new Promise((r) => setTimeout(r));
		}
	};
	const giveUp = new Promise<boolean>((r) => (limit = setTimeout(() => r(!(late = true)), 10_000)));
	try {
		return await Promise.race([wait(), giveUp]);
	} finally {
		clearTimeout(limit);
	}
}

let busy = false;
/** undo the newest action, or a given one (toast Undo buttons pass the id the API returned) */
export async function undoLast(id?: string, opts?: { onConflict?: () => void }): Promise<boolean> {
	if (busy) return false;
	busy = true;
	try {
		if (!(await settled())) {
			showError(new Error('A change is still being saved. Nothing was undone: try again in a moment.'));
			return false;
		}
		const r = await post<{ id: string; label: string }>('/api/undo', id ? { id } : {});
		dropDbStep(r.id);
		for (const e of openEditors) await e.reload();
		note(r.label);
		calendarChanged();
		return true;
	} catch (e) {
		// a refused entry is retired, so it no longer counts — drop only the refused entry's id, never an unrelated step
		if (e instanceof ApiError) {
			const refused = e.id ?? (e.status === 409 ? id : undefined);
			if (refused) dropDbStep(refused);
			else if (e.status === 404 && !id) clearDbSteps();
		}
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

/** data-undo = a tick box that passes Ctrl+Z on. Others may save without an entry: Ctrl+Z there would undo an older change. */
const typing = (el: EventTarget | null) =>
	el instanceof HTMLElement &&
	!('undo' in el.dataset) &&
	(el.isContentEditable ||
		['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ||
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
