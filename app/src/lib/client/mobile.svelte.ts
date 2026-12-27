// Phone "+ Add" sheet state (FEATURES §10). One sheet for the whole app, opened from the bottom bar or Today.
// Back closes it: BottomSheet gives it a history entry (layers.ts, #91).
// #93: `day` = the day on screen (no day typed -> that day); `from` = where the + was, the sheet grows from it.
import { ownKey } from './api';
import { peek } from './peek.svelte';

export const PLAN_DRAFT = 'lt_add_plan_draft';
export const NOTE_DRAFT = 'lt_add_note_draft';
/** what was picked in the Add form (the typed text is PLAN_DRAFT) */
export const PLAN_FIELDS = 'lt_add_plan_fields';

export const addSheet = $state<{
	open: boolean;
	tab: 'plan' | 'note' | 'page';
	text: string;
	prefilled: boolean;
	day: string | null;
	from: { x: number; y: number } | null;
	/** where `day` came from: it decides the default "Show on" */
	kind: 'month' | null;
}>({ open: false, tab: 'plan', text: '', prefilled: false, day: null, from: null, kind: null });

export function openAdd(
	text = '',
	tab: 'plan' | 'note' | 'page' = 'plan',
	opts: {
		day?: string | null;
		from?: { x: number; y: number } | null;
		kind?: 'month';
	} = {},
) {
	if (peek.id) return; // never stack two sheets (G10)
	Object.assign(addSheet, {
		open: true,
		tab,
		text,
		prefilled: Boolean(text),
		day: opts.day ?? null,
		from: opts.from ?? null,
		kind: opts.kind ?? null,
	});
}

export function closeAdd() {
	addSheet.open = false;
}

export function readDraft(key: string): string {
	try {
		return sessionStorage.getItem(ownKey(key)) ?? '';
	} catch {
		return '';
	}
}

export function writeDraft(key: string, value: string): boolean {
	try {
		if (value) sessionStorage.setItem(ownKey(key), value);
		else sessionStorage.removeItem(ownKey(key));
		return true;
	} catch {
		return false; // private mode / full
	}
}

export function clearDraft(key: string): void {
	try {
		sessionStorage.removeItem(ownKey(key));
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
