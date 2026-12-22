// Shared FullCalendar single-day capping, honest +N more labels/tooltips, and popover notes (#546).
import type { ItemDTO } from '$lib/types';

export const DAY_EVENT_CAP = 20;

export function capSingleDayItems(items: ItemDTO[]): {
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
		if (bucket.length > DAY_EVENT_CAP) {
			bucket.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
			extraByDay[day] = bucket.length - DAY_EVENT_CAP;
			kept.push(...bucket.slice(0, DAY_EVENT_CAP));
		} else {
			kept.push(...bucket);
		}
	}
	return { multi, kept, extraByDay };
}

export function syncMoreLink(
	link: HTMLElement,
	extraByDay: Record<string, number>,
	baseNum?: number,
): number {
	const base =
		baseNum ?? (Number(link.dataset.ltBase) || Number(/\+(\d+)/.exec(link.textContent ?? '')?.[1] ?? 0));
	if (!base) return 0;
	link.dataset.ltBase = String(base);
	const key = link.closest('[data-date]')?.getAttribute('data-date');
	const extra = key ? (extraByDay[key] ?? 0) : 0;
	const total = base + extra;
	link.textContent = `+${total} more`;
	link.title = `Show ${total} more events`;
	return total;
}

export function moreLinkDateKey(arg: { date: Date; jsEvent?: Event }): string {
	const target = arg.jsEvent?.target as HTMLElement | null;
	const attr = target?.closest?.('[data-date]')?.getAttribute('data-date');
	if (attr && /^\d{4}-\d{2}-\d{2}$/.test(attr)) return attr;
	const d = arg.date;
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function watchMorePopover(
	container: HTMLElement,
	arg: { date: Date; hiddenSegs?: unknown[]; jsEvent?: Event },
	extraByDay: Record<string, number>,
): () => void {
	const link = (arg.jsEvent?.target as HTMLElement | null)?.closest<HTMLElement>('.fc-more-link') ?? null;
	const key = moreLinkDateKey(arg);
	const extra = extraByDay[key] ?? 0;
	const base = Number(link?.dataset.ltBase ?? 0) || arg.hiddenSegs?.length || 0;
	const total = base + extra;
	if (!link && extra <= 0) return () => {};

	let done = false;
	const apply = (): boolean => {
		if (done) return true;
		if (link && total > 0) {
			const wantTitle = `Show ${total} more events`;
			if (link.title !== wantTitle) link.title = wantTitle;
		}
		if (extra <= 0) return Boolean(link?.getAttribute('aria-controls'));
		const popId = link?.getAttribute('aria-controls');
		if (link && !popId) return false;
		const pop = popId ? document.getElementById(popId) : container.querySelector('.fc-popover');
		const body = pop?.querySelector('.fc-popover-body');
		if (!body) return false;
		let note = body.querySelector<HTMLElement>('.lt-more-note');
		if (!note) {
			note = document.createElement('p');
			note.className = 'lt-more-note';
			body.append(note);
		}
		note.textContent = `+${extra} more on this day`;
		return true;
	};

	let obs: MutationObserver | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const stop = () => {
		if (done) return;
		done = true;
		obs?.disconnect();
		obs = null;
		if (timer) clearTimeout(timer);
		timer = null;
	};

	const raf = requestAnimationFrame(() => {
		if (apply()) stop();
	});
	obs = new MutationObserver(() => {
		if (apply()) stop();
	});
	obs.observe(container, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['aria-controls'],
	});
	timer = setTimeout(stop, 1000);

	return () => {
		cancelAnimationFrame(raf);
		stop();
	};
}
