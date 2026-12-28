import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { homeOf } from '$lib/features';
import { getCalendar } from '$lib/server/calendar';
import * as itemsRepo from '$lib/server/repo/items';
import { itemIdsOn, withDetails } from '$lib/server/repo/blocks';
import { baseItemId } from '$lib/rrule';
import { addDays, isDate, localToUtc, monthGridRange, todayLocal, weekStartDay } from '$lib/time';
import { itemSpans, planDay } from '$lib/planahead';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user as App.SafeUser; // guard ensures
	// opening the app with Calendar switched off; a link to a day (?d=) still opens and offers the switch
	if (!me.features.calendar && !url.search) redirect(307, homeOf(me.features));
	const today = todayLocal(me.timezone);
	const d = url.searchParams.get('d');
	let day = today;
	let planAhead = false;
	if (d && isDate(d)) day = d;
	else if (me.planMode === 'night') {
		// plan-ahead: no ?d= -> maybe open tomorrow (before-bed planners)
		const near = getCalendar(me, today, addDays(today, 2), { shared: false });
		const own = near.items.filter((i) => i.editable);
		day = planDay(me.planMode, today, me.timezone, [...near.blocks, ...itemSpans(own, me.timezone)]);
		planAhead = day !== today;
	}
	const m = url.searchParams.get('m');
	const mm = m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : day.slice(0, 7);
	const year = Number(mm.slice(0, 4));
	const month = Number(mm.slice(5, 7));
	const range = monthGridRange(year, month, weekStartDay(me));
	const month_ = getCalendar(me, range.from, range.to);
	const inMonth = day >= range.from && day < range.to;
	// Reuse month_ when the selected day falls inside it: avoids two extra full range + step-count passes
	const planner = inMonth
		? (() => {
				const fromZ = localToUtc(addDays(day, -1), 0, me.timezone);
				const toZ = localToUtc(addDays(day, 2), 0, me.timezone);
				return {
					items: month_.items.filter((i) => i.date && i.date <= day && (i.endDate ?? i.date) >= day),
					blocks: month_.blocks.filter((b) => b.startAt < toZ && b.endAt > fromZ),
				};
			})()
		: getCalendar(me, day, addDays(day, 1));
	// rule 6: an item with a block that day is on the planner already
	const planned = itemIdsOn(me.id, day);
	const due = inMonth
		? month_.items
				.filter((i) => !planned.has(baseItemId(i.id)))
				.filter(
					(i) =>
						!i.theirs &&
						!i.parentId &&
						(i.status === 'todo' || i.status === 'doing') &&
						i.date &&
						i.date <= day &&
						(i.endDate ?? i.date) >= day,
				)
				.sort((a, b) => {
					if ((a.time === null) !== (b.time === null)) return a.time === null ? -1 : 1;
					if (a.time && b.time && a.time !== b.time) return a.time < b.time ? -1 : 1;
					return a.title.localeCompare(b.title);
				})
		: itemsRepo.withCounts(itemsRepo.dueOn(me.id, day));
	return {
		today,
		day,
		planAhead,
		year,
		month,
		month_,
		planner: { ...planner, blocks: withDetails(me.id, planner.blocks) },
		due,
		// card 04: overdue one-off items, always from the real today (never the planner's ?d= day)
		slipped: itemsRepo.slipped(me.id, today),
	};
};
