// The open item's planner times and "Show on" (4.2 item sheet): each change is one request with its Undo.
import { tick } from 'svelte';
import { askConfirm } from '$lib/client/dialog.svelte';
import { ApiError, post, sendLast } from '$lib/client/api';
import { blockScope, removeBlock } from '$lib/client/remove';
import { change, onceForDate } from '$lib/client/rowOps';
import { pendingPatch } from '$lib/client/offline';
import { showError, showToast } from '$lib/client/toast.svelte';
import { undoLast } from '$lib/client/undo.svelte';
import { baseItemId, splitOccId } from '$lib/rrule';
import { page } from '$app/state';
import {
	blockFields,
	doneText,
	editBlock,
	occurrenceOf,
	savedId,
	shortDay,
	shortHours,
	type ShowOn,
	type ViewBlock,
} from '$lib/item-sheet';
import { utcToLocal } from '$lib/time';
import type { Status, UndoRef } from '$lib/types';
import type { ItemViewState } from './item-view.svelte';

export const SHOW_NAME: Record<ShowOn, string> = { calendar: 'Calendar', planner: 'Planner', both: 'Both' };
type Times = { startAt: string; endAt?: string };
type Fields = Partial<ReturnType<typeof blockFields>>;
type Synced = { path: string; payload: Fields & Partial<ViewBlock>; result: unknown };
type Told = { reminders: { changed: number; dropped: number }; undo?: UndoRef };

const count = (n: number, what: string) => (n ? ` · ${n} reminder${n === 1 ? '' : 's'} ${what}` : '');

export class ItemTimes {
	readonly view: ItemViewState;
	/** the open "New time" row: for another time, or for the Show on choice that needs one */
	form = $state<{ on: ShowOn | null } | null>(null);
	/** phone: the Times list is a view of its own inside the sheet */
	listOpen = $state(false);
	/** the shown time's row is open for editing, in the list */
	rowOpen = $state(false);
	busy = false;
	#queue = $state(0);
	/** sent changes of this item that are not loaded yet */
	#landing = 0;
	/** a date of a series that became a row of its own keeps its place in the list, and what is typed there */
	#was: Record<string, string> = {};
	keyOf = (id: string) => this.#was[id] ?? id;
	constructor(view: ItemViewState) {
		this.view = view;
		$effect(() => {
			// while a sent change loads, the old load stays covered by what was drawn
			const bump = () => void (this.#landing || this.#queue++);
			const synced = (e: Event) => void this.#land((e as CustomEvent<Synced>).detail);
			addEventListener('lt:queue', bump);
			addEventListener('lt:synced', synced);
			return () => {
				removeEventListener('lt:queue', bump);
				removeEventListener('lt:synced', synced);
			};
		});
	}

	/** a time changed offline was sent: load the item again, and follow a date that got a row of its own */
	#land = async ({ path, payload, result }: Synced) => {
		const sent = decodeURIComponent(path.replace('/api/blocks/', ''));
		const made = (result as { block?: ViewBlock }).block;
		const v = this.view.v;
		// (by the item too: an edit queued behind another may go to a row this view has not loaded yet)
		const here = (b: ViewBlock) =>
			b.id === splitOccId(sent).id || (!!made?.itemId && b.itemId === made.itemId);
		if (!v || !made || !v.blocks.some(here)) return;
		// pinned: a load must not move the sheet to another date on its own
		const shown = this.view.blockId?.includes('@') ? this.view.blockId : this.view.block?.id;
		if (shown) this.view.blockId = shown;
		let at = savedId(made, sent, payload.startAt, v.tz);
		// no such date (the server kept its own): stay on the one that was sent
		if (at !== sent && occurrenceOf(made, v.tz, v.today, at).id !== at) at = sent;
		if (at !== sent) this.#was[at] = this.keyOf(sent);
		this.#landing++;
		try {
			// the load can move a field to another row: one holding something typed is left first
			const field = document.activeElement as HTMLInputElement | null;
			if (field?.dataset.shown !== undefined && field.value !== field.dataset.shown) {
				// until that load, an edit of a field that was drawn for the sent date goes to the new row
				this.#keep([sent], occurrenceOf(made, v.tz, v.today, at), this.view.loads);
				await new Promise((r) => field.addEventListener('focusout', r, { once: true }));
				await this.#edits.catch(() => {});
			}
			await this.view.load(true, this.view.blockId === sent ? at : undefined);
			await this.view.loadDay();
		} finally {
			if (!--this.#landing) this.#queue++;
		}
	};

	/** a time as it will be: a change still waiting to sync shows at once, also on one date of a series */
	waiting = (b: ViewBlock): ViewBlock => {
		void this.#queue;
		const p = pendingPatch(`/api/blocks/${encodeURIComponent(b.id)}`) as Partial<ViewBlock> | undefined;
		if (!p) return b;
		const { startAt = b.startAt, endAt = b.endAt, status = b.status } = p;
		return { ...b, startAt, endAt, status };
	};

	/** every time of the item as a row, a repeating one as one of its dates, in order */
	readonly rows: ViewBlock[] = $derived.by(() => {
		const { v, blockId } = this.view;
		if (!v) return [];
		return v.blocks
			.map((b) => this.waiting(occurrenceOf(b, v.tz, v.today, blockId)))
			.sort((a, b) => a.startAt.localeCompare(b.startAt));
	});

	/** `withRow`: the shown time opens too. After the list, so that Back closes the row first */
	openList = async (withRow: boolean) => {
		this.rowOpen = false;
		this.listOpen = true;
		if (!withRow) return;
		await tick();
		this.rowOpen = true;
	};

	#withUndo(text: string, undo?: UndoRef) {
		showToast(text, {
			undo: undo ? async () => void ((await undoLast(undo.id)) && (await this.view.changed())) : undefined,
		});
	}

	/** Calendar / Planner / Both. false = nothing changed */
	show = async (on: ShowOn, times?: Times, confirm = false): Promise<boolean> => {
		const it = this.view.it;
		if (!it) return false;
		try {
			const r = await post<Told>(`/api/items/${encodeURIComponent(it.id)}/show`, {
				on,
				...times,
				...(confirm ? { confirm: true } : {}),
			});
			this.form = null;
			this.view.blockId = null;
			await this.view.changed();
			const { changed, dropped } = r.reminders;
			this.#withUndo(`Shown on ${SHOW_NAME[on]}${count(changed, 'now at another time')}${count(dropped, 'stopped')}`, r.undo); // prettier-ignore
			return true;
		} catch (e) {
			const code = e instanceof ApiError ? e.code : '';
			if (code === 'confirm_remove') {
				const yes = await askConfirm((e as Error).message, { ok: 'Remove', danger: true, focusCancel: true });
				return yes ? this.show(on, times, true) : false;
			}
			// a time, or (from nothing) a day with its time: the row asks for both
			if (code === 'needs_time' || (code === 'needs_date' && on !== 'calendar')) this.form = { on };
			else showError(e);
			return false;
		}
	};

	add = async (times: Times) => {
		const on = this.form?.on;
		const it = this.view.it;
		if (!it || this.busy) return;
		this.busy = true;
		try {
			if (on) return void (await this.show(on, times));
			const r = await post<{ undo?: UndoRef }>('/api/blocks', { itemId: baseItemId(it.id), ...times });
			this.form = null;
			await this.view.changed();
			this.#withUndo('Time added', r.undo);
		} catch (e) {
			showError(e);
		} finally {
			this.busy = false;
		}
	};

	#edits: Promise<unknown> = Promise.resolve();
	/** by every id a field may be drawn with: the time as last sent, and up to which load of the item it is the newer
	 *  one (Infinity: still on its way) */
	#sent: Record<string, { loads: number; b: ViewBlock }> = {};
	#keep = (ids: string[], b: ViewBlock, loads: number) => {
		for (const id of ids) this.#sent[id] = { loads, b };
	};
	/** a field drawn before the last save came back still holds the old times: go on from what was sent */
	#now = (b: ViewBlock, seen: number): ViewBlock => {
		const s = this.#sent[b.id];
		return s && s.loads >= seen ? s.b : b;
	};

	/** day, start, end, "Ends on" of one time, one after the other. A date of a repeating one asks which dates */
	edit = (b: ViewBlock, set: Fields) => {
		const seen = this.view.loads;
		const tz = this.view.v?.tz as string;
		const run = () => this.#edit(b, set, seen, tz);
		return (this.#edits = this.#edits.then(run, run));
	};
	#edit = async (drawn: ViewBlock, set: Fields, seen: number, tz: string) => {
		const b = this.#now(drawn, seen);
		const p = editBlock(b, tz, set);
		if (!p) return void showToast('A time needs its day, start and end');
		if (p.startAt === b.startAt && p.endAt === b.endAt) return;
		const scope = await blockScope(b.id, `Edit repeating block "${b.label}"?`, 'Save');
		if (scope === null) return;
		const loads = this.view.loads;
		const ids = [drawn.id, b.id];
		this.#keep(ids, { ...b, ...p }, Infinity);
		let saved = false;
		// a start sent alone moves a repeat with its length: always send the end that was shown
		const now = blockFields({ ...b, ...p }, tz);
		const said = `Time: ${shortDay(now.day)}, ${shortHours(now.start, now.end, page.data.user?.region === 'us')}`;
		await change(b, { ...p, ...(scope ? { scope } : {}) }, said, this.view.changed, {
			onResult: (r) => {
				const made = (r as { block?: ViewBlock }).block;
				saved = true;
				const at = made && savedId(made, b.id, p.startAt, tz);
				const id = at ?? b.id;
				this.#keep([...ids, id], { ...b, ...p, id }, this.view.loads);
				if (at) this.view.blockId = at;
			},
		});
		if (!saved) {
			// offline keeps the change: change() put it on `b`. Refused: the next edit starts from `b` as it was
			if (b.startAt === p.startAt && b.endAt === p.endAt) Object.assign(drawn, p);
			this.#keep(ids, b, loads);
		}
		this.view.planDate = utcToLocal(p.startAt, tz).date;
		// offline there is no day to read, and its error would cover "Waiting to sync"
		if (saved) await this.view.loadDay();
	};

	/** the page is going away with a field still being typed */
	last = (drawn: ViewBlock, set: Fields) => {
		const b = this.#now(drawn, this.view.loads);
		const p = this.view.v && editBlock(b, this.view.v.tz, set);
		// shortcut: a repeating time is not sent, nobody has said which dates it is for
		if (!p || b.id.includes('@')) return;
		this.#keep([drawn.id, b.id], { ...b, ...p }, this.view.loads); // another field may be unsaved too
		sendLast(`/api/blocks/${encodeURIComponent(b.id)}`, p);
	};

	setStatus = (b: ViewBlock, status: Status) => {
		const tz = this.view.v?.tz as string;
		const word = { todo: 'Not done', doing: 'Started', done: 'Done' }[status];
		const text = status === 'done' && this.rows.length > 1 ? doneText(this.rows, tz, b.id) : `${word}: "${b.label}"`; // prettier-ignore
		return onceForDate(b.id, () => change(b, { status }, text, this.view.changed));
	};

	remove = (b: ViewBlock) => removeBlock(b.id, b.label, this.view.changed);
}
