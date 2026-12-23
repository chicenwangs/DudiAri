// In-app confirm / text / repeat-scope dialogs (#109, #72): the browser's confirm() / prompt() show the site address and ignore the
// theme on a phone. One dialog at a time; Dialog.svelte (root layout) renders it. Back / Esc / scrim = cancel.
export type RepeatScope = 'this' | 'following' | 'all';

export type Ask =
	| {
			kind: 'confirm';
			text: string;
			ok: string;
			cancel?: string;
			/** focus starts on cancel, so Enter does not agree */
			focusCancel?: boolean;
			/** the cancel button itself was pressed (scrim, Esc and Back do not count) */
			onCancel?: () => void;
			danger: boolean;
			done: (v: boolean) => void;
	  }
	| {
			kind: 'text';
			text: string;
			ok: string;
			value: string;
			label: string;
			done: (v: string | null) => void;
	  }
	| {
			kind: 'date';
			text: string;
			ok: string;
			value: string;
			label: string;
			done: (v: string | null) => void;
	  }
	| {
			kind: 'scope';
			text: string;
			ok: string;
			danger: boolean;
			done: (v: RepeatScope | null) => void;
	  };

export const dialog = $state<{ current: Ask | null }>({ current: null });

function open(a: Ask) {
	dialog.current?.done(null as never); // a new question cancels the old one
	dialog.current = a;
}

/** true = the user chose `ok`. `danger` paints it red (deletes). */
export function askConfirm(
	text: string,
	opts: { ok?: string; cancel?: string; danger?: boolean; focusCancel?: boolean; onCancel?: () => void } = {},
) {
	return new Promise<boolean>((done) =>
		open({
			kind: 'confirm',
			text,
			ok: opts.ok ?? 'OK',
			cancel: opts.cancel,
			focusCancel: opts.focusCancel,
			onCancel: opts.onCancel,
			danger: opts.danger ?? false,
			done: (v) => done(!!v),
		}),
	);
}

/** the trimmed text, or null when cancelled */
export function askText(text: string, opts: { value?: string; ok?: string; label?: string } = {}) {
	return new Promise<string | null>((done) =>
		open({
			kind: 'text',
			text,
			ok: opts.ok ?? 'OK',
			value: opts.value ?? '',
			label: opts.label ?? text,
			done: (v) => done(v === null ? null : v.trim()),
		}),
	);
}

/** a native date picker in the shared dialog (reschedule "Pick date…"): YYYY-MM-DD or null */
export function askDate(text: string, opts: { value?: string; ok?: string; label?: string } = {}) {
	return new Promise<string | null>((done) =>
		open({
			kind: 'date',
			text,
			ok: opts.ok ?? 'OK',
			value: opts.value ?? '',
			label: opts.label ?? text,
			done: (v) => done(v === null || v === '' ? null : v),
		}),
	);
}

/** repeating item scope choice (#72): 'this' | 'following' | 'all' | null */
export function askScope(text: string, opts: { ok?: string; danger?: boolean } = {}) {
	return new Promise<RepeatScope | null>((done) =>
		open({
			kind: 'scope',
			text,
			ok: opts.ok ?? 'OK',
			danger: opts.danger ?? false,
			done: (v) => done(v),
		}),
	);
}

export function answer(v: boolean | string | null) {
	const a = dialog.current;
	if (!a) return;
	dialog.current = null;
	if (a.kind === 'confirm') a.done(v === true);
	else if (a.kind === 'scope') a.done(v === 'this' || v === 'following' || v === 'all' ? v : null);
	else a.done(typeof v === 'string' ? v : null);
}
