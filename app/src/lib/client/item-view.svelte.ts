// State and saving of one open item (ItemView): load, save order, drafts, Undo, offline queue, close rules.
// The parts of the view (components/Item*.svelte) read and write it; repeat and postpone: item-schedule.svelte.ts.
import { onDestroy, onMount, tick, untrack } from 'svelte';
import { goto } from '$app/navigation';
import { typeName, typeOf } from '$lib/client/itemtypes.svelte';
import { askScope, type RepeatScope } from '$lib/client/dialog.svelte';
import { colorsFor } from '$lib/colors';
import { addDays, examCountdown, utcToLocal } from '$lib/time';
import { nextStatus, type BlockDTO, type Status, type UndoRef } from '$lib/types';
import { cycleRow } from '$lib/client/rowOps';
import { undoLast } from '$lib/client/undo.svelte';
import { get, patch, ApiError, onSignedOut, sendLast } from '$lib/client/api';
import { enqueueAction, isOffline } from '$lib/client/offline';
import { calendarBus } from '$lib/client/bus.svelte';
import { showError, showToast } from '$lib/client/toast.svelte';
import { isPhone } from '$lib/client/phone';
import { ItemSchedule } from './item-schedule.svelte';
import { ItemTimes } from './item-times.svelte';
import { changedText, shownBlock } from '$lib/item-sheet';
import { page } from '$app/state';
import { grow, setCameFrom, takeCameFrom, type ItemViewProps, type View } from './item-view-parts';

export { grow, type View };

/** a refresh must not supersede the address change. Shared: the page route remounts the view on the new row
 *  (#375), and the old instance's toast Undo still refreshes the host, which must wait for the new one's goto */
let nav: Promise<unknown> = Promise.resolve();

/** create it while ItemView is being set up: it registers the view's effects and lifecycle hooks */
export class ItemViewState {
	readonly props: ItemViewProps;
	v = $state<View | null>(null);
	failed = $state(false);
	missing = $state(false); // #627: the row was deleted elsewhere
	planDate = $state('');
	/** the time the sheet speaks about: the tapped one, then the one last edited */
	blockId = $state<string | null>(null);
	readonly block: BlockDTO | null = $derived.by(() => {
		const b = this.v ? shownBlock(this.v.blocks, this.v.tz, this.v.today, this.blockId) : null;
		return b && this.times.waiting(b);
	});
	/** counts loads, so parts with data of their own (reminders) reload with the item */
	loads = $state(0);
	dayBlocks = $state<BlockDTO[]>([]);
	// #158: editing one date of a repeating item detaches it into its own row; keep showing that row
	detached = $state<string | null>(null);
	readonly viewId: string = $derived.by(() => this.detached ?? this.props.id);
	readonly it = $derived.by(() => this.v?.item);
	readonly c = $derived.by(() => colorsFor(this.it?.type ?? null));
	readonly cd = $derived.by(() =>
		this.it && this.v ? examCountdown(this.it, this.v.today, !!typeOf(this.it.type)?.countsDown) : null,
	);
	/** card 09 C2: the radio group's own value, synced from the saved row on every load, so a failed save
	 *  puts it back (a bound `checked` alone would keep the tap when the stored value does not move) */
	fromCompletion = $state(false);
	phone = $state(false); // phone wording (#108); set after mount so SSR and hydration agree
	postponedDetach = false;
	readonly schedule: ItemSchedule;
	readonly times: ItemTimes;

	// sequence numbers: a slow older response never overwrites a newer one
	#loadSeq = 0;
	#gone = false; // #375: the page route remounted on another row; this old view's late failures are not the user's
	#daySeq = 0;

	constructor(props: ItemViewProps) {
		this.props = props;
		this.v = props.initial;
		this.fromCompletion = !!props.initial?.item.repeatFromCompletion;
		this.schedule = new ItemSchedule(this);
		this.times = new ItemTimes(this);
		this.blockId = props.block ?? null;
		this.times.rowOpen = !!props.block;

		// #278: Undo (Ctrl+Z or a toast) and other writes bump the bus: refetch what this sheet shows
		let busSeen = calendarBus.version;
		$effect(() => {
			const n = calendarBus.version;
			if (n === busSeen) return;
			busSeen = n;
			untrack(() => void Promise.all([this.load(true), this.loadDay()]));
		});

		onMount(async () => {
			this.phone = isPhone();
			if (!this.v) await this.load();
			const day = this.block && this.v ? utcToLocal(this.block.startAt, this.v.tz).date : '';
			this.planDate = this.v ? (this.blockId ? day : this.#startDay(this.v)) : '';
			await this.loadDay();
		});
		// a save still waiting on its 700 ms timer must not be dropped when the view closes or the page unloads
		onDestroy(() => {
			this.#gone = true;
			if (this.#saveTimer) void this.#flushNotes();
			void this.endTitle(true); // closed with Back while still typing; the blur that follows sends nothing more
			// those last saves can still meet a 401
			void Promise.allSettled([this.#sending, this.#titleSave]).then(() =>
				onSignedOut.delete(this.#keepTyped),
			);
		});
		onMount(() => void onSignedOut.add(this.#keepTyped));
		// sign-out: the layout waits (max 2 s) for this save before it drops the session (#288)
		$effect(() => {
			const h = (e: Event) => {
				if (this.#saveTimer)
					(e as CustomEvent<{ wait: (p: Promise<unknown>) => void }>).detail.wait(this.#flushNotes());
			};
			addEventListener('lt:signout', h);
			return () => removeEventListener('lt:signout', h);
		});
	}

	follow = (sent: string, got: { item?: { id: string } } | undefined) => {
		if (got?.item && sent === this.it?.id && got.item.id !== sent) {
			this.detached = got.item.id;
			setCameFrom(got.item.id, sent);
			this.showAt(got.item.id);
		}
	};
	/** #278: the address follows the row on screen, so a reload or a copied link shows the same item */
	showAt = (itemId: string) => {
		// #626 #763: the view closed while a load or a save was in flight: the address is no longer its own
		if (!itemId || this.#gone) return;
		const url = `/item/${encodeURIComponent(itemId)}`;
		try {
			// the page route must move through the router: with a raw replaceState invalidateAll re-runs the old URL's load (#362)
			if (this.props.peek) history.replaceState(history.state, '', url);
			else nav = goto(url, { replaceState: true, noScroll: true, keepFocus: true }).catch(() => {});
		} catch {
			/* sandboxed frame: the URL stays, the view still works */
		}
	};

	/** the `at` of a load that a newer one overtook still counts, unless another time was picked meanwhile */
	#next: { from: string | null; to: string } | null = null;

	/** `at`: the time to speak about from this load on */
	load = async (quiet = false, at?: string): Promise<void> => {
		const n = ++this.#loadSeq;
		if (at) this.#next = { from: this.blockId, to: at };
		try {
			const r = await get<View>(`/api/items/${encodeURIComponent(this.viewId)}/view`);
			if (n !== this.#loadSeq) return;
			if (this.#next && this.#next.from === this.blockId) this.blockId = this.#next.to;
			this.#next = null;
			this.v = r;
			this.fromCompletion = !!r.item.repeatFromCompletion;
			this.failed = false;
			this.missing = false;
			this.loads++;
		} catch (e) {
			if (n !== this.#loadSeq) return;
			const back = takeCameFrom(this.viewId);
			if (back) {
				// C5 / D-V4-16: Undo removed the detached occurrence this sheet shows (toast Undo or Ctrl+Z) -> close
				if (this.postponedDetach && this.props.peek) {
					this.postponedDetach = false;
					this.props.onclose?.();
					return;
				}
				// #278: Undo deleted the row this sheet followed: fall back to the row it came from
				this.detached = null;
				if (!this.props.peek) return void this.showAt(back); // the page route reloads with it
				if (!this.props.id) return; // #626: the sheet closed while this load was in flight
				this.showAt(this.props.id);
				return this.load(quiet);
			}
			if (this.#gone) return; // the sheet is closed: a late failure must not move the address
			if (e instanceof ApiError && e.status === 404) {
				// #627: the row is deleted elsewhere: say so, do not keep the dead item editable or offer Retry
				this.v = null;
				this.missing = true;
				this.failed = true;
				return;
			}
			if (quiet) return; // a bus refetch after this item was deleted: the host is closing the sheet
			this.failed = true;
			showError(e);
		}
	};
	loadDay = async () => {
		if (!this.planDate) return;
		const n = ++this.#daySeq;
		try {
			const r = await get<{ blocks: BlockDTO[] }>(
				`/api/calendar?from=${this.planDate}&to=${addDays(this.planDate, 1)}`,
			);
			if (n === this.#daySeq) this.dayBlocks = r.blocks;
		} catch (e) {
			if (n === this.#daySeq) showError(e);
		}
	};
	changed = async () => {
		await nav;
		await Promise.all([this.load(), this.loadDay()]);
		await nav; // #375: a fallback after Undo moves the address; the host refresh must see the new URL, not the deleted row's
		// #667: the item page of a deleted item must not be reloaded into a 404
		if (this.props.peek || !this.missing) this.props.onchanged?.();
	};

	/** planner opens on: next upcoming block of this item, else today (block time before it's due), else its date */
	#startDay(view: View): string {
		const up = view.blocks
			.map((b) => utcToLocal(b.startAt, view.tz).date)
			.filter((d) => d >= view.today)
			.sort()[0];
		if (up) return up;
		const d = view.item.date;
		return d && d < view.today ? d : view.today;
	}

	/** the row as it is now, read again after a wait (a dialog, a request): it may have changed meanwhile */
	get #row() {
		return this.it as View['item'];
	}

	save = async (p: Record<string, unknown>) => {
		const it = this.it;
		if (!it) return;
		let body = p;
		// card 09 C2 (D-V4-10): a from-completion series is one row — no this/following/all dialog.
		// The flag itself is a series-level setting, so it never asks either.
		if (
			it.rrule &&
			!it.repeatFromCompletion &&
			!('rrule' in p) &&
			!('scope' in p) &&
			!('repeatFromCompletion' in p)
		) {
			const scope = await askScope(`Edit repeating item "${it.title}"?`, { ok: 'Save' });
			if (!scope) {
				await this.load();
				return;
			}
			body = { ...p, scope };
		}
		try {
			const r = await patch<{ item: View['item']; undo?: UndoRef }>(`/api/items/${encodeURIComponent(this.#row.id)}`, body); // prettier-ignore
			this.follow(this.#row.id, r);
			// shown from the answer: a change made offline before the reload arrives keeps it on screen
			if (this.v) {
				const notes = 'notes' in p ? (p.notes as string | null) : this.v.item.notes;
				this.v = { ...this.v, item: { ...this.v.item, ...r.item, notes } };
			}
			const u = r.undo; // #293: touch has no Ctrl+Z
			// toast before the refetch: a message raised meanwhile (e.g. a refused end date) must not be overwritten
			showToast(changedText(p, typeName, page.data.user?.region === 'us'), {
				undo: u ? async () => void ((await undoLast(u.id)) && (await this.changed())) : undefined,
			});
			await this.changed();
		} catch (e) {
			if (isOffline(e)) {
				this.#loadSeq++; // shown from here on: a reload asked before this edit must not put the old values back
				const now = this.#row;
				Object.assign(now, p);
				enqueueAction({
					key: `/api/items/${now.id}`,
					method: 'PATCH',
					path: `/api/items/${now.id}`,
					payload: { ...body }, // #208: with the repeat scope the user picked
				});
				showToast('Waiting to sync');
				return;
			}
			showError(e);
			await this.load();
		}
	};
	cycle = async (itemId: string, cur: Status, name: string, seenDate?: string | null) => {
		const r = await cycleRow('items', itemId, cur, name, this.changed, (got) => this.follow(itemId, got), seenDate); // prettier-ignore
		const it = this.it;
		if (r === 'queued' && it && it.id === itemId) {
			this.#loadSeq++; // as in save()
			it.status = nextStatus(cur); // shown now, sent on reconnect
		}
	};
	cycleBlock = async (blockId: string) => {
		const b = this.dayBlocks.find((x) => x.id === blockId);
		if (b) await cycleRow('blocks', blockId, b.status, b.label, this.changed);
	};

	// ---------- title: edit in place ----------
	#titleSending = '';
	editingTitle = $state(false);
	titleDraft = $state('');
	titleEl: HTMLTextAreaElement | undefined = $state();
	startTitle = async () => {
		if (!this.it) return;
		this.titleDraft = this.it.title;
		this.editingTitle = true;
		await tick();
		this.titleEl?.focus();
		this.titleEl?.select();
		grow(this.titleEl);
	};
	#titleSave: Promise<void> = Promise.resolve();
	endTitle = async (commit: boolean) => {
		const it = this.it;
		if (!this.editingTitle || !it) return;
		this.editingTitle = false;
		const t = this.titleDraft.replace(/\s+/g, ' ').trim();
		if (commit && t && t !== it.title && t !== this.#titleSending) {
			this.v = this.v && { ...this.v, item: { ...this.v.item, title: t } }; // optimistic
			this.#titleSending = t;
			await (this.#titleSave = this.save({ title: t }));
			this.#titleSending = '';
		}
	};

	// ---------- notes: the page body ----------
	editingNotes = $state(false);
	notesDraft = $state('');
	notesEl: HTMLTextAreaElement | undefined = $state();
	saveState = $state<'idle' | 'saving' | 'saved' | 'waiting'>('idle');
	#saveTimer: ReturnType<typeof setTimeout> | null = null;
	// #243: notes on a repeating item ask the same scope as every other field, once per edit
	#notesScope: RepeatScope | null = null;
	readonly notes = $derived.by(() => this.it?.notes ?? '');

	startNotes = async (e?: MouseEvent) => {
		if ((e?.target as HTMLElement | undefined)?.closest('a')) return; // let links work
		const it = this.it;
		// card 09 C2: a from-completion series is one row — no this/following/all dialog
		if (it?.rrule && !it.repeatFromCompletion) {
			const scope = await askScope(`Edit notes on repeating item "${it.title}"?`, { ok: 'Edit' });
			if (!scope) return;
			this.#notesScope = scope;
		}
		this.notesDraft = this.notes;
		this.#notesDirty = false;
		this.editingNotes = true;
		await tick();
		this.notesEl?.focus();
		grow(this.notesEl);
	};
	onNotesInput = () => {
		this.#notesDirty = true;
		grow(this.notesEl);
		this.saveState = 'saving';
		if (this.#saveTimer) clearTimeout(this.#saveTimer);
		this.#saveTimer = setTimeout(this.#flushNotes, 700);
	};
	#notesDirty = false; // typed and not yet saved or queued
	#sending: Promise<boolean> = Promise.resolve(true);
	#flushNotes = () => (this.#sending = this.#sendNotes());
	async #sendNotes(): Promise<boolean> {
		if (this.#saveTimer) clearTimeout(this.#saveTimer);
		this.#saveTimer = null;
		const it = this.it;
		if (!it || this.notesDraft === (it.notes ?? '')) {
			this.saveState = this.saveState === 'saving' ? 'saved' : this.saveState;
			return true;
		}
		const typed = this.notesDraft;
		const stored = () => void (this.notesDraft === typed && (this.#notesDirty = false));
		const val = this.notesDraft.trim() === '' ? null : this.notesDraft;
		const body = this.#notesScope ? { notes: val, scope: this.#notesScope } : { notes: val };
		try {
			const sent = it.id;
			this.follow(
				sent,
				await patch<{ item: { id: string } }>(`/api/items/${encodeURIComponent(sent)}`, body),
			);
			if (this.detached) await this.load();
			if (this.v) this.v = { ...this.v, item: { ...this.v.item, notes: val } };
			this.saveState = 'saved';
			stored();
			await nav;
			this.props.onchanged?.();
			return true;
		} catch (e) {
			if (isOffline(e)) {
				// #209: offline notes wait on this device like every other edit
				const path = `/api/items/${this.#row.id}`;
				enqueueAction({ key: path, method: 'PATCH', path, payload: body });
				this.#loadSeq++; // as in save()
				if (this.v) this.v = { ...this.v, item: { ...this.v.item, notes: val } };
				this.saveState = 'waiting';
				stored();
				showToast('Waiting to sync');
				return true;
			}
			this.saveState = 'idle';
			showError(e);
			return false;
		}
	}
	// the page is about to leave (session ended, another account): typed text joins the offline queue
	#keepTyped = (): boolean => {
		const it = this.it;
		if (!it) return true;
		const path = `/api/items/${it.id}`;
		const queue = (payload: Record<string, unknown>) => enqueueAction({ key: path, method: 'PATCH', path, payload }); // prettier-ignore
		let ok = true;
		const typedTitle = this.titleDraft.replace(/\s+/g, ' ').trim();
		const title = this.editingTitle ? (typedTitle !== it.title ? typedTitle : '') : this.#titleSending;
		// a repeating item's title needs a scope nobody has picked: the tab stays
		if (title) ok = !(it.rrule && !it.repeatFromCompletion) && queue({ title });
		if (this.editingNotes && this.#notesDirty && this.notesDraft !== (it.notes ?? '')) {
			const val = this.notesDraft.trim() === '' ? null : this.notesDraft;
			ok = queue(this.#notesScope ? { notes: val, scope: this.#notesScope } : { notes: val }) && ok;
		}
		return ok;
	};
	/** the page is going away with a field still being typed */
	last = (p: Record<string, unknown>) => {
		const it = this.it;
		// shortcut: a repeating item's typed value is not sent, nobody has said which dates it is for
		if (it && !(it.rrule && !it.repeatFromCompletion)) sendLast(`/api/items/${it.id}`, p);
	};
	onUnload = () => {
		const it = this.it;
		if (!it) return;
		const title = this.titleDraft.replace(/\s+/g, ' ').trim();
		if (this.editingTitle && title && title !== it.title) this.last({ title });
		if (this.#saveTimer)
			sendLast(`/api/items/${it.id}`, {
				notes: this.notesDraft.trim() === '' ? null : this.notesDraft,
				...(this.#notesScope ? { scope: this.#notesScope } : {}),
			});
	};
	endNotes = async () => {
		// failed save: stay in the editor so the draft isn't lost
		if (await this.#flushNotes()) {
			this.editingNotes = false;
			this.#notesScope = null;
		}
	};
}
