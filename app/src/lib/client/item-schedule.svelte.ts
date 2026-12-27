// Repeat (#72) and Postpone (card 03) of the open item: the drafts and how they are saved.
import { askDate } from '$lib/client/dialog.svelte';
import {
	baseItemId,
	formatRRule,
	endsBeforeFirst,
	nthWeekdayOfDate,
	parseRRule,
	WD_CODES,
	type Freq,
	type WdCode,
	splitOccId,
} from '$lib/rrule';
import { change } from '$lib/client/rowOps';
import { changedText } from '$lib/item-sheet';
import { typeName } from '$lib/client/itemtypes.svelte';
import { addDays, isDate, utcToLocal, weekdayOf } from '$lib/time';
import type { ItemDTO } from '$lib/types';
import { isOccurrence, reschedule, rescheduleTo, skipRow, type RescheduleKind } from '$lib/client/reschedule';
import { showToast } from '$lib/client/toast.svelte';
import type { ItemViewState } from './item-view.svelte';

const NO_DATE = 'No date falls between the start and that end date';

export class ItemSchedule {
	readonly view: ItemViewState;
	constructor(view: ItemViewState) {
		this.view = view;
	}

	// ---------- repeat (#72) ----------
	/** what repeats: the item's date, or (no date, or a time that repeats by itself) the shown planner block */
	readonly subject = $derived.by(() => {
		const { it, v, block } = this.view;
		if (!it) return null;
		const own = !it.parentId && block && (!it.date || (!!block.rrule && !it.rrule));
		const series = own ? v?.blocks.find((b) => b.id === splitOccId(block.id).id) : undefined;
		return series && v
			? { block: series, date: utcToLocal(series.startAt, v.tz).date, rrule: series.rrule ?? null }
			: { block: null, date: it.date, rrule: it.rrule ?? null };
	});
	customRepeat = $state(false);
	cFreq = $state<Freq>('WEEKLY');
	cInterval = $state(1);
	cDays = $state<WdCode[]>(['MO']);
	cMonthKind = $state<'day' | 'nth'>('day');

	openCustomRepeat = () => {
		const it = this.subject;
		if (!it?.date) return;
		const p = parseRRule(it.rrule);
		this.cFreq = p?.freq ?? 'WEEKLY';
		this.cInterval = p?.interval ?? 1;
		const defWd = WD_CODES[weekdayOf(it.date) - 1] as WdCode;
		this.cDays = p?.freq === 'WEEKLY' && p.byday?.length ? (p.byday as WdCode[]) : [defWd];
		this.cMonthKind = p?.freq === 'MONTHLY' && p.byday?.length ? 'nth' : 'day';
		this.customRepeat = true;
	};
	toggleWd = (w: WdCode) => {
		if (this.cDays.includes(w)) {
			if (this.cDays.length > 1) this.cDays = this.cDays.filter((x) => x !== w);
		} else {
			this.cDays = [...this.cDays, w].sort((a, b) => WD_CODES.indexOf(a) - WD_CODES.indexOf(b));
		}
	};
	/** owner review: every rule change waits for the one before and starts from the saved rule, so a quick
	 *  "Repeat ends" + date never rebuilds from a stale copy and drops the other edit */
	#repeatQ: Promise<void> = Promise.resolve();
	saveRule = (build: (p: ReturnType<typeof parseRRule>) => string | null | undefined) => {
		this.#repeatQ = this.#repeatQ.then(async () => {
			const rule = build(parseRRule(this.subject?.rrule ?? ''));
			if (rule === undefined) return;
			if (this.seriesStart && endsBeforeFirst(this.seriesStart, rule)) return void showToast(NO_DATE);
			const block = this.subject?.block;
			// a planner time's rule is about the whole series, so it does not ask which dates
			if (block)
				await change(block, { rrule: rule }, changedText({ rrule: rule }, typeName), this.view.changed);
			else await this.view.save({ rrule: rule });
		});
		return this.#repeatQ;
	};
	/** Custom… sets the pattern only; the end lives on the "Repeat ends" row (one place, owner review) */
	applyCustomRepeat = async () => {
		const it = this.subject;
		if (!it?.date) return;
		const dNum = Number(it.date.slice(8, 10));
		const nth = nthWeekdayOfDate(it.date);
		this.customRepeat = false;
		await this.saveRule((p) =>
			formatRRule({
				freq: this.cFreq,
				interval: Math.max(1, Math.min(99, Number(this.cInterval) || 1)),
				byday:
					this.cFreq === 'WEEKLY'
						? this.cDays
						: this.cFreq === 'MONTHLY' && this.cMonthKind === 'nth'
							? [nth.token]
							: undefined,
				bymonthday: this.cFreq === 'MONTHLY' && this.cMonthKind === 'day' ? dNum : undefined,
				until: p?.until,
				count: p?.count,
				// the rule's own week: without it an imported series would move
				wkst: p?.wkst,
			}),
		);
	};
	/** #263: a repeat end is visible on the normal row, not only inside Custom… */
	setRepeatEndKind = async (kind: 'never' | 'until' | 'count') => {
		await this.saveRule((p) =>
			!p
				? undefined
				: formatRRule({
						...p,
						// #296: a later date, not the start date (that would cut the series to one occurrence)
						until:
							kind === 'until'
								? (p.until ?? (this.seriesStart ? addDays(this.seriesStart, 30) : undefined))
								: undefined,
						count: kind === 'count' ? p.count || 5 : undefined,
					}),
		);
	};
	readonly seriesStart: string | null = $derived.by(() =>
		this.subject?.block ? this.subject.date : (this.view.it?.seriesDate ?? this.view.it?.date ?? null),
	);
	setRepeatEnd = async (date: string | null, input: HTMLInputElement) => {
		const p = parseRRule(this.subject?.rrule ?? '');
		if (!p) return;
		const next = date && formatRRule({ ...p, until: date, count: undefined });
		if (date && this.seriesStart && next && endsBeforeFirst(this.seriesStart, next)) {
			showToast(date < this.seriesStart ? 'The end date must be on or after the start date' : NO_DATE);
			input.value = parseRRule(this.subject?.rrule ?? '')?.until ?? ''; // put the input back
			return;
		}
		await this.saveRule((q) =>
			q ? formatRRule({ ...q, until: date ?? undefined, count: undefined }) : undefined,
		);
	};
	setRepeatCount = async (n: number) => {
		await this.saveRule((p) =>
			p ? formatRRule({ ...p, count: Math.max(1, Math.min(999, n || 5)), until: undefined }) : undefined,
		);
	};

	// ---------- reschedule (card 03, D-V4-04 / D-V4-16) ----------
	postponeOpen = $state(false);
	/** C7: the earliest linked planner block's local day (D-V4-08 rule); it stays where it is */
	#linkedBlockDay(): string | null {
		const v = this.view.v;
		if (!v?.blocks.length) return null;
		const b = [...v.blocks].sort((a, c) => (a.startAt < c.startAt ? -1 : 1))[0];
		return b ? utcToLocal(b.startAt, v.tz).date : null;
	}
	#rescheduleOpts(cur: ItemDTO) {
		const view = this.view;
		return {
			blockDay: this.#linkedBlockDay(),
			// C6: the sheet follows the detached row, as it does for a date edit
			onResult: (r: { item?: { id: string } }) => {
				view.postponedDetach = !!r.item && r.item.id !== cur.id;
				view.follow(cur.id, r);
			},
			// C5 / D-V4-16: Undo deleted the detached row this sheet shows -> close it, don't show a dead row
			onUndone: () => {
				const gone = view.postponedDetach;
				view.postponedDetach = false;
				if (gone && view.props.peek) return view.props.onclose?.();
				return view.changed();
			},
		};
	}
	postpone = (kind: RescheduleKind) => {
		const cur = this.view.it;
		if (!cur?.date) return;
		this.postponeOpen = false;
		this.view.postponedDetach = false;
		void reschedule(cur, kind, this.view.changed, this.#rescheduleOpts(cur));
	};
	pickPostpone = async () => {
		const cur = this.view.it;
		if (!cur?.date) return;
		this.postponeOpen = false;
		this.view.postponedDetach = false;
		const d = await askDate(`Postpone "${cur.title}" to`, { value: cur.date, ok: 'Move' });
		if (!d || !isDate(d)) return;
		await rescheduleTo(cur, d, this.view.changed, this.#rescheduleOpts(cur));
	};
	skipThisOne = async () => {
		const cur = this.view.it;
		if (!cur || !isOccurrence(cur)) return;
		this.postponeOpen = false;
		await skipRow(cur, async () => {
			// the occurrence is gone: close the sheet (peek) or show the series (item page)
			if (this.view.props.peek) {
				this.view.props.onchanged?.();
				this.view.props.onclose?.();
			} else this.view.showAt(baseItemId(cur.id));
		});
	};
}
