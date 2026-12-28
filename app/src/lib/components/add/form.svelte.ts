// The Add form's state: what is typed and picked, saving it, and its draft. Every value comes from addDraft.
// The phone sheet and the computer's palette and popup each give it a box: where its text, start and draft live.
import { onMount, untrack } from 'svelte';
import { page } from '$app/state';
import {
	addDraft,
	choose,
	ownStartPicks,
	queuedPicks,
	shiftKeep,
	type AddPicks,
	type AddPrefs,
	type AddStart,
} from '$lib/add-draft';
import { ApiError, post } from '$lib/client/api';
import { calendarChanged } from '$lib/client/bus.svelte';
import { buzz } from '$lib/client/haptics';
import { qaPrefs, typesState } from '$lib/client/itemtypes.svelte';
import { clearDraft, PLAN_DRAFT, PLAN_FIELDS, readDraft, writeDraft } from '$lib/client/mobile.svelte';
import { enqueueAction, isOffline, refusedAdd, takeRefusedAdd } from '$lib/client/offline';
import { peek } from '$lib/client/peek.svelte';
import { isPhone } from '$lib/client/phone';
import { showError, showToast } from '$lib/client/toast.svelte';
import { uid } from '$lib/client/uid';
import { undoLast } from '$lib/client/undo.svelte';
import type { QAContext } from '$lib/quickadd';
import { nowLocalMinutes, todayLocal } from '$lib/time';

export const PICKERS = {
	day: { label: 'Day', key: 'date', shows: 'day' },
	time: { label: 'Time', key: 'time', shows: 'time' },
	on: { label: 'Show on', key: 'on', shows: 'on' },
	type: { label: 'Type', key: 'type', shows: 'type' },
	remind: { label: 'Remind me', key: 'reminders', shows: 'remind' },
	repeat: { label: 'Repeat', key: 'rrule', shows: 'repeat' },
	/** a picker on the computer only: the phone has the box in its rows */
	notes: { label: 'Details', key: 'notes', shows: 'notes' },
	page: { label: 'Page', key: 'page', shows: 'page' },
} as const;
export type Field = keyof typeof PICKERS;

/** the one draft of this tab: phone and computer share it */
export const DRAFT_KEYS = { text: PLAN_DRAFT, fields: PLAN_FIELDS };

export interface AddBox {
	text: string;
	readonly from: AddStart | undefined;
	/** null = this opening keeps no draft */
	readonly keys: typeof DRAFT_KEYS | null;
	/** it brings its own day, time and Show on: a stored draft's are set aside */
	readonly ownStart?: boolean;
	/** saved, or waiting in the queue. `more` = typed or picked on meanwhile: the form is still in use */
	added?: (text: string, more: boolean) => void;
}

/** a box of its own, for the computer */
export function deskBox(from: () => AddStart | undefined, added?: AddBox['added']): AddBox {
	let text = $state('');
	return {
		get text() {
			return text;
		},
		set text(v: string) {
			text = v;
		},
		get from() {
			return from();
		},
		get ownStart() {
			return !!from();
		},
		keys: DRAFT_KEYS,
		added,
	};
}

type Saved = {
	picks?: AddPicks;
	keep?: number[];
	/** the key of an add that may already be saved, and what it was made of */
	sent?: { key: string; sig: string };
	problem?: string;
};
/** what a queued add carries so a refused one can be opened again */
export type QueuedDraft = Saved & { text: string };

export class AddForm {
	picks = $state<AddPicks>({});
	keep = $state<number[]>([]);
	picker = $state<Field | null>(null);
	/** the button was pressed: every problem shows now */
	tried = $state(false);
	problem = $state('');
	busy = $state(false);
	#sent: Saved['sent'];
	#aside: AddPicks = {};
	/** the stored draft as this form last wrote it */
	#stored = '';
	#box: AddBox;

	constructor(box: AddBox) {
		this.#box = box;
	}

	get text() {
		return this.#box.text;
	}
	set text(v: string) {
		this.keep = shiftKeep(this.keep, this.#box.text, v);
		this.#box.text = v;
		this.tried = false;
	}
	get types() {
		return typesState.list;
	}
	get prefs(): AddPrefs {
		const u = page.data.user;
		const tz = u?.timezone ?? 'Asia/Kuala_Lumpur';
		return {
			today: todayLocal(tz),
			nowMinutes: nowLocalMinutes(tz),
			tz,
			...qaPrefs(u),
			defaultReminder: u?.defaultReminder ?? null,
		};
	}
	/** for the "/" menu in the title box */
	get ctx(): QAContext {
		return { ...this.prefs, day: this.from?.date };
	}
	get from(): AddStart | undefined {
		return this.#box.from;
	}
	draft = $derived.by(() => addDraft(this.text, this.picks, this.from, this.prefs, this.keep));
	/** something a Clear would empty, or a draft worth keeping */
	get dirty() {
		return !!this.text.trim() || Object.keys(this.picks).some((k) => k !== 'on');
	}

	pick(patch: AddPicks) {
		this.picks = choose(this.picks, patch);
		this.problem = '';
	}
	unpick(key: keyof AddPicks) {
		this.picks = Object.fromEntries(Object.entries(this.picks).filter(([k]) => k !== key));
	}
	toggleWord(from: number) {
		this.keep = this.keep.includes(from) ? this.keep.filter((k) => k !== from) : [...this.keep, from];
	}

	restore() {
		const keys = this.#box.keys;
		if (keys && !this.#box.text) this.#box.text = readDraft(keys.text);
		let saved: Saved = {};
		try {
			saved = keys ? (JSON.parse(readDraft(keys.fields) || '{}') as Saved) : {};
		} catch {
			/* a broken draft = only its text */
		}
		[this.picks, this.#aside] = this.#box.ownStart
			? ownStartPicks(saved.picks ?? {})
			: [saved.picks ?? {}, {}];
		this.keep = saved.keep ?? [];
		this.#sent = saved.sent;
		this.problem = saved.problem ?? '';
		this.picker = null;
		this.tried = false;
	}
	#inStore() {
		const keys = this.#box.keys;
		return keys ? JSON.stringify([readDraft(keys.text), readDraft(keys.fields)]) : '';
	}
	/** false = not stored */
	persist() {
		const keys = this.#box.keys;
		if (!keys) return false;
		const fields: Saved = { picks: { ...this.#aside, ...this.picks }, keep: this.keep, sent: this.#sent };
		const json = this.dirty || Object.keys(this.#aside).length ? JSON.stringify(fields) : '';
		const text = writeDraft(keys.text, this.text);
		const ok = writeDraft(keys.fields, json) && text;
		this.#stored = this.#inStore();
		return ok;
	}
	#drop(mine = true) {
		const keys = mine && this.#box.keys;
		this.#box.text = '';
		this.keep = [];
		this.#sent = undefined;
		this.#aside = {};
		this.tried = false;
		this.problem = '';
		if (keys) {
			clearDraft(keys.text);
			clearDraft(keys.fields);
		}
	}
	clear() {
		this.picks = {};
		this.#drop();
	}

	async send() {
		const d = this.draft;
		if (this.busy || !d.add.title) return;
		this.tried = true;
		if (d.errors.length) return;
		if (d.missing.includes('start')) return void (this.picker = 'time');
		this.busy = true;
		const fields = $state.snapshot(d.add);
		const sig = JSON.stringify(fields);
		// the same key on every retry of the same add; anything changed is a new add
		if (this.#sent?.sig !== sig) this.#sent = { key: uid(), sig };
		this.persist();
		const body = { add: { key: this.#sent.key, ...fields } };
		const added = `Added "${fields.title}"`;
		const text = this.text;
		const picks = $state.snapshot(this.picks);
		const keep = $state.snapshot(this.keep);
		const done = () => {
			// only what was sent goes, and never the draft of a form opened since
			const typedOn = this.text !== text;
			const newer = Object.entries($state.snapshot(this.picks)).filter(
				([k, v]) => JSON.stringify(v) !== JSON.stringify(picks[k as keyof AddPicks]),
			);
			const pickedOn = newer.length > 0;
			const mine = this.#inStore() === this.#stored;
			// "Show on" chosen by hand stays for the next add while the form is open
			this.picks = { ...(this.picks.on && { on: this.picks.on }), ...Object.fromEntries(newer) };
			if (typedOn || pickedOn) {
				if (!typedOn) this.text = '';
				this.#sent = undefined;
				this.tried = false;
				this.problem = '';
				if (mine) this.persist();
			} else {
				this.picker = null;
				this.#drop(mine);
			}
			this.#box.added?.(text, typedOn || pickedOn);
		};
		try {
			const r = await post<{ warnings?: string[]; undo?: { id: string } }>('/api/quickadd', body);
			buzz('success');
			const when = [d.shows.day, fields.start === undefined ? '' : d.shows.time].filter(Boolean).join(' · ');
			const undoId = r.undo?.id;
			showToast(`${added} · ${when}` + (r.warnings?.length ? ` · ${r.warnings.join(' · ')}` : ''), {
				ms: r.warnings?.length ? 8000 : undefined,
				undo: undoId ? () => void undoLast(undoId) : undefined,
			});
			done();
			calendarChanged();
		} catch (e) {
			// offline, or the session ended (401 redirects to sign-in): it waits in the queue (#305)
			const later = isOffline(e) || (e instanceof ApiError && e.status === 401);
			const draft: QueuedDraft = {
				text,
				picks: queuedPicks(picks, fields, this.from),
				keep,
			};
			if (
				later &&
				enqueueAction({ key: `qa_${body.add.key}`, method: 'POST', path: '/api/quickadd', payload: body, meta: { draft } }) // prettier-ignore
			) {
				buzz('success');
				showToast(`${added} · Waiting to sync`);
				return done();
			}
			showError(e); // every field stays
		} finally {
			this.busy = false;
		}
	}
}

let told = false;
/**
 * A queued add the server refused opens again with everything, once no other draft is in the way.
 * Both Adds watch; only the one of the current layout takes it. Call while a component is set up.
 */
export function watchRefused(
	phone: boolean,
	to: { inTheWay: () => boolean; show: (d: QueuedDraft) => void; changed: () => void },
) {
	function reopen() {
		if (isPhone() !== phone) return;
		const why = refusedAdd();
		if (why === null) return void (told = false);
		if (peek.id) return;
		if (to.inTheWay()) {
			if (!told) showToast(`An add was refused: ${why} It opens after this one.`, { kind: 'error' });
			told = true;
			return;
		}
		const r = takeRefusedAdd();
		if (!r) return;
		const d = r.draft as QueuedDraft;
		writeDraft(PLAN_DRAFT, d.text);
		writeDraft(PLAN_FIELDS, JSON.stringify({ picks: d.picks, keep: d.keep, problem: r.error }));
		to.show(d);
	}
	const soon = () => void setTimeout(reopen);
	onMount(() => {
		addEventListener('lt:queue', soon);
		return () => removeEventListener('lt:queue', soon);
	});
	$effect(() => {
		to.changed();
		untrack(soon);
	});
}
