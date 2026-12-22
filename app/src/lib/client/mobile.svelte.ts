// Phone "+ Add" sheet state (FEATURES §10). One sheet for the whole app, opened from the bottom bar or Today.
// Back closes it: BottomSheet gives it a history entry (layers.ts, #91).
// #93: `day` = the day on screen (no day typed -> that day); `from` = where the + was, the sheet grows from it.
import { getTabUser } from './api';
import { peek } from './peek.svelte';

export const PLAN_DRAFT = 'lt_add_plan_draft';
export const NOTE_DRAFT = 'lt_add_note_draft';

export const addSheet = $state<{
	open: boolean;
	tab: 'plan' | 'note' | 'page';
	text: string;
	prefilled: boolean;
	day: string | null;
	from: { x: number; y: number } | null;
}>({ open: false, tab: 'plan', text: '', prefilled: false, day: null, from: null });

export function openAdd(
	text = '',
	tab: 'plan' | 'note' | 'page' = 'plan',
	opts: { day?: string | null; from?: { x: number; y: number } | null } = {},
) {
	if (peek.id) return; // never stack two sheets (G10)
	Object.assign(addSheet, {
		open: true,
		tab,
		text,
		prefilled: Boolean(text),
		day: opts.day ?? null,
		from: opts.from ?? null,
	});
}

export function closeAdd() {
	addSheet.open = false;
}

/** a tab's sessionStorage outlives its account: `_by` says whose the text is */
export function readDraft(key: string): string {
	try {
		const by = sessionStorage.getItem(`${key}_by`);
		if (by && by !== getTabUser()) return '';
		return sessionStorage.getItem(key) ?? '';
	} catch {
		return '';
	}
}

export function writeDraft(key: string, value: string): boolean {
	try {
		const user = getTabUser();
		if (value && user) sessionStorage.setItem(`${key}_by`, user);
		if (value) sessionStorage.setItem(key, value);
		else sessionStorage.removeItem(key);
		return true;
	} catch {
		return false; // private mode / full
	}
}

export function clearDraft(key: string): void {
	try {
		sessionStorage.removeItem(key);
	} catch {
		/* private mode */
	}
}

/** Restore saved drafts on sheet open. A pre-filled entry (e.g. a free time slot) is one-off and leaves PLAN_DRAFT alone. */
export function restoreAddDrafts(note: string): string {
	if (!addSheet.prefilled && !addSheet.text) {
		const d = readDraft(PLAN_DRAFT);
		if (d) addSheet.text = d;
	}
	if (!note) {
		const d = readDraft(NOTE_DRAFT);
		if (d) return d;
	}
	return note;
}

/** Persist edits while the sheet is open. A pre-filled entry never overwrites PLAN_DRAFT. */
export function persistAddDrafts(planText: string, noteText: string): void {
	if (!addSheet.prefilled) writeDraft(PLAN_DRAFT, planText);
	writeDraft(NOTE_DRAFT, noteText);
}
