// Shared FullCalendar single-day capping, honest +N more labels, and the popover's "N more" button (#546).
import { prettyDate } from '$lib/time';
import type { ItemDTO } from '$lib/types';

export const DAY_EVENT_CAP = 20;

/** `open` = days the user asked to see whole: no limit there */
export function capSingleDayItems(
	items: ItemDTO[],
	limit: number,
	open: ReadonlySet<string>,
): {
	multi: ItemDTO[];
	kept: ItemDTO[];
	extraByDay: Record<string, number>;
} {
	const multi: ItemDTO[] = [];
	const kept: ItemDTO[] = [];
	const extraByDay: Record<string, number> = {};
	const singleByDay: Record<string, ItemDTO[]> = {};
	for (const i of items) {
		if (!i.date) continue;
		if (!i.endDate || i.endDate === i.date) {
			(singleByDay[i.date] ??= []).push(i);
		} else {
			multi.push(i);
		}
	}
	for (const [day, bucket] of Object.entries(singleByDay)) {
		if (bucket.length > limit && !open.has(day)) {
			bucket.sort((a, b) => a.title.localeCompare(b.title)); // the calendars' own order, so the cell shows what it showed uncapped
			extraByDay[day] = bucket.length - limit;
			kept.push(...bucket.slice(0, limit));
		} else {
			kept.push(...bucket);
		}
	}
	return { multi, kept, extraByDay };
}

/** FullCalendar options: the link holds only FC's own count; watchMore writes the label (it can't double) */
export const moreLinkOptions = {
	// #245: FullCalendar puts aria-expanded/aria-controls on the "+N more" anchor; role=button makes them valid
	moreLinkHint: 'Show more events',
	moreLinkContent: (a: { num: number }) => {
		const s = document.createElement('span');
		s.dataset.num = String(a.num);
		return { domNodes: [s] };
	},
	moreLinkDidMount: (a: { el: HTMLElement }) => a.el.setAttribute('role', 'button'),
};

/**
 * Keeps the "+N more" links and the open popover in step with what was left out of the feed.
 * `expand(day)` must feed that day whole. Event content carries `data-lt-id`.
 */
export function watchMore(
	container: HTMLElement,
	extraByDay: () => Record<string, number>,
	expand: (day: string) => void,
): { sync: () => void; stop: () => void } {
	const popover = () => container.querySelector<HTMLElement>('.fc-popover');
	const shownIds = () =>
		[...(popover()?.querySelectorAll<HTMLElement>('[data-lt-id]') ?? [])].map((el) => el.dataset.ltId);

	function showAll(day: string) {
		const before = new Set(shownIds());
		expand(day);
		sync();
		const pop = popover();
		if (!pop) return;
		const added = [...pop.querySelectorAll<HTMLElement>('[data-lt-id]')].find(
			(el) => !before.has(el.dataset.ltId),
		);
		const target = added?.querySelector<HTMLElement>('a[href], button');
		if (target) return target.focus();
		pop.tabIndex = -1;
		pop.focus();
	}

	// only writes on a difference: the observer below sees our own changes too
	function sync() {
		const extra = extraByDay();
		for (const link of container.querySelectorAll<HTMLElement>('.fc-daygrid-more-link')) {
			const s = link.querySelector<HTMLElement>('[data-num]');
			if (!s) continue;
			const day = link.closest<HTMLElement>('[data-date]')?.dataset.date ?? '';
			const total = Number(s.dataset.num) + (extra[day] ?? 0);
			if (s.textContent !== `+${total} more`) s.textContent = `+${total} more`;
			const title = `Show ${total} more events`;
			if (link.title !== title) link.title = title;
		}
		const pop = popover();
		const body = pop?.querySelector('.fc-popover-body');
		if (!pop || !body) return;
		const day = pop.dataset.date ?? '';
		let btn = body.querySelector<HTMLButtonElement>('.lt-more-note');
		const n = extra[day];
		if (!n) return btn?.remove();
		if (!btn) {
			btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'lt-more-note';
			// not a click on the day: FullCalendar must not see the press
			for (const type of ['mousedown', 'pointerdown', 'touchstart'])
				btn.addEventListener(type, (e) => e.stopPropagation());
			btn.addEventListener('click', () => showAll(day));
		}
		if (btn.textContent !== `${n} more`) btn.textContent = `${n} more`;
		const label = `${n} more on ${prettyDate(day)}`;
		if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
		if (body.lastElementChild !== btn) body.append(btn); // new events land after it
	}

	const obs = new MutationObserver(sync);
	obs.observe(container, { childList: true, subtree: true });
	return { sync, stop: () => obs.disconnect() };
}
