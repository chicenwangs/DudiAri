// Phone Today (FEATURES §10): the day's blocks + timed items for the Now card and the timeline wheel.
// (The "To do today · no time set" list was removed, owner 2026-11-16.)
import type { PageServerLoad } from './$types';
import { getCalendar } from '$lib/server/calendar';
import * as itemsRepo from '$lib/server/repo/items';
import { withDetails } from '$lib/server/repo/blocks';
import { addDays, dayBoundsMs, isDate, localToUtc, todayLocal, weekStartDay, weekStartOf } from '$lib/time';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user as App.SafeUser;
	const today = todayLocal(me.timezone);
	const d = url.searchParams.get('d');
	const day = d && isDate(d) ? d : today;
	// week strip (#94): which days of this week have something on them
	const from = weekStartOf(day, weekStartDay(me));
	const wkTo = addDays(from, 7);
	const wk = getCalendar(me, from, wkTo);
	// #160: every day a block or a multi-day item touches, not just its first
	const busySet = new Set<string>();
	const days: string[] = [];
	const bounds: Array<{ ds: number; de: number }> = [];
	for (let d = from; d < wkTo; d = addDays(d, 1)) {
		days.push(d);
		bounds.push(dayBoundsMs(d, me.timezone));
	}
	const lastDay = days[days.length - 1] ?? from;
	for (const i of wk.items) {
		if (!i.date) continue;
		const start = i.date < from ? from : i.date;
		const end = (i.endDate ?? i.date) > lastDay ? lastDay : (i.endDate ?? i.date);
		for (let dd = start; dd <= end; dd = addDays(dd, 1)) busySet.add(dd);
	}
	for (const b of wk.blocks) {
		const s = Date.parse(b.startAt);
		const e = Date.parse(b.endAt);
		for (let idx = 0; idx < bounds.length; idx++) {
			const bd = bounds[idx];
			const dayKey = days[idx];
			if (bd && dayKey && e > bd.ds && s < bd.de) busySet.add(dayKey);
		}
	}
	const busy = days.filter((dd) => busySet.has(dd));
	// Reuse wk for the viewed day (day is always inside [from, wkTo))
	const fromZ = localToUtc(addDays(day, -1), 0, me.timezone);
	const toZ = localToUtc(addDays(day, 2), 0, me.timezone);
	return {
		today,
		day,
		week: { from, busy },
		cal: {
			items: wk.items.filter((i) => i.date && i.date <= day && (i.endDate ?? i.date) >= day),
			blocks: withDetails(me.id, wk.blocks.filter((b) => b.startAt < toZ && b.endAt > fromZ)), // prettier-ignore
		},
		// card 04: the same strip as Home, from the real today (not the viewed ?d= day)
		slipped: itemsRepo.slipped(me.id, today),
	};
};
