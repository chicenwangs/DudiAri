// The open item's planner times and "Show on" (4.2 item sheet): each change is one request with its Undo.
import { tick } from 'svelte';
import { askConfirm } from '$lib/client/dialog.svelte';
import { ApiError, post } from '$lib/client/api';
import { blockScope, removeBlock } from '$lib/client/remove';
import { change } from '$lib/client/rowOps';
import { showError, showToast } from '$lib/client/toast.svelte';
import { undoLast } from '$lib/client/undo.svelte';
import { baseItemId } from '$lib/rrule';
import { blockFields, doneText, editBlock, occurrenceOf, type ShowOn, type ViewBlock } from '$lib/item-sheet';
import { utcToLocal } from '$lib/time';
import type { Status, UndoRef } from '$lib/types';
import type { ItemViewState } from './item-view.svelte';

export const SHOW_NAME: Record<ShowOn, string> = { calendar: 'Calendar', planner: 'Planner', both: 'Both' };
type Times = { startAt: string; endAt?: string };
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
	constructor(view: ItemViewState) {
		this.view = view;
	}

	/** every time of the item as a row, a repeating one as one of its dates, in order */
	readonly rows: ViewBlock[] = $derived.by(() => {
		const { v, blockId } = this.view;
		if (!v) return [];
		return v.blocks
			.map((b) => occurrenceOf(b, v.tz, v.today, blockId))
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
		if (on) return void (await this.show(on, times));
		const it = this.view.it;
		if (!it) return;
		try {
			const r = await post<{ undo?: UndoRef }>('/api/blocks', { itemId: baseItemId(it.id), ...times });
			this.form = null;
			await this.view.changed();
			this.#withUndo('Time added', r.undo);
		} catch (e) {
			showError(e);
		}
	};

	/** day, start, end, "Ends on" of one time. A date of a repeating one asks which dates */
	edit = async (b: ViewBlock, set: Partial<ReturnType<typeof blockFields>>) => {
		const tz = this.view.v?.tz as string;
		const p = editBlock(b, tz, set);
		if (!p) return void showToast('A time needs its day, start and end');
		if (p.startAt === b.startAt && p.endAt === b.endAt) return;
		const scope = await blockScope(b.id, `Edit repeating block "${b.label}"?`, 'Save');
		if (scope === null) return;
		// a start sent alone moves a repeat with its length: always send the end that was shown
		await change(b, { ...p, ...(scope ? { scope } : {}) }, 'Saved', this.view.changed, {
			onResult: (r) => {
				const made = (r as { block?: ViewBlock }).block;
				if (made) this.view.blockId = made.rrule ? `${made.id}@${utcToLocal(p.startAt, tz).date}` : made.id;
			},
		});
		this.view.planDate = utcToLocal(p.startAt, tz).date;
		await this.view.loadDay();
	};

	setStatus = (b: ViewBlock, status: Status) => {
		const tz = this.view.v?.tz as string;
		const word = { todo: 'Not done', doing: 'Started', done: 'Done' }[status];
		const text = status === 'done' && this.rows.length > 1 ? doneText(this.rows, tz, b.id) : `${word}: "${b.label}"`; // prettier-ignore
		return change(b, { status }, text, this.view.changed);
	};

	remove = (b: ViewBlock) => removeBlock(b.id, b.label, this.view.changed);
}
