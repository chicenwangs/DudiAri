import type { PageServerLoad } from './$types';
import { getCalendar } from '$lib/server/calendar';
import * as itemsRepo from '$lib/server/repo/items';
import { withDetails } from '$lib/server/repo/blocks';
import type { HeatDay } from '$lib/types';
import {
	addDays,
	clipBoundsMs,
	dayBoundsMs,
	isDate,
	monthGridRange,
	todayLocal,
	weekRange,
	weekStartDay,
} from '$lib/time';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user as App.SafeUser;
	const today = todayLocal(me.timezone);
	const w = url.searchParams.get('w');
	const ws = weekStartDay(me);
	const { from, to } = weekRange(w && isDate(w) ? w : today, ws);
	const cal = getCalendar(me, from, to);
	const ownItems = cal.items.filter((i) => !i.theirs);
	const done = ownItems.filter((i) => i.status === 'done').length;
	const doing = ownItems.filter((i) => i.status === 'doing').length;

	// Precompute day bounds once for week stats (#160: only the part inside this week)
	const weekBounds: Array<{ ds: number; de: number }> = [];
	for (let d = from; d < to; d = addDays(d, 1)) weekBounds.push(dayBoundsMs(d, me.timezone));
	let blockedMin = 0;
	for (const b of cal.blocks) {
		if (b.theirs) continue;
		const s = Date.parse(b.startAt);
		const e = Date.parse(b.endAt);
		for (const wb of weekBounds) {
			const c = clipBoundsMs(s, e, wb.ds, wb.de);
			if (c) blockedMin += c.bottom - c.top;
		}
	}

	// month heatmap: the month this week belongs to (its Thursday, ISO style)
	const thu = addDays(from, 3);
	const year = Number(thu.slice(0, 4));
	const month = Number(thu.slice(5, 7));
	const grid = monthGridRange(year, month, ws);
	const mcal = getCalendar(me, grid.from, grid.to, { shared: false });
	// Query unblocked once over the union of [grid.from, grid.to) and [from, to)
	const unbFrom = from < grid.from ? from : grid.from;
	const unbTo = to > grid.to ? to : grid.to;
	const allUnblocked = itemsRepo.allDayUnblocked(me.id, unbFrom, unbTo);

	const gridDays: string[] = [];
	const gridBounds: Array<{ ds: number; de: number }> = [];
	const unbCount = new Map<string, number>();
	for (let d = grid.from; d < grid.to; d = addDays(d, 1)) {
		gridDays.push(d);
		gridBounds.push(dayBoundsMs(d, me.timezone));
	}
	const blockedByDay = new Array<number>(gridDays.length).fill(0);
	const lastGridDay = gridDays[gridDays.length - 1] ?? grid.from;
	for (const b of mcal.blocks) {
		const s = Date.parse(b.startAt);
		const e = Date.parse(b.endAt);
		for (let i = 0; i < gridBounds.length; i++) {
			const gb = gridBounds[i];
			if (!gb) continue;
			const c = clipBoundsMs(s, e, gb.ds, gb.de);
			if (c) blockedByDay[i] = (blockedByDay[i] ?? 0) + (c.bottom - c.top);
		}
	}
	for (const it of allUnblocked) {
		if (!it.date) continue;
		const start = it.date < grid.from ? grid.from : it.date;
		const end = (it.endDate ?? it.date) > lastGridDay ? lastGridDay : (it.endDate ?? it.date);
		for (let d = start; d <= end; d = addDays(d, 1)) unbCount.set(d, (unbCount.get(d) ?? 0) + 1);
	}
	const heat: HeatDay[] = gridDays.map((d, i) => ({
		date: d,
		inMonth: Number(d.slice(5, 7)) === month,
		blockedMin: blockedByDay[i] ?? 0,
		unblocked: unbCount.get(d) ?? 0,
	}));
	const weekUnblocked = allUnblocked.filter((i) => i.date && i.date < to && (i.endDate ?? i.date) >= from);

	return {
		today,
		from,
		to,
		cal: { ...cal, blocks: withDetails(me.id, cal.blocks) },
		// undated items have no other home in the UI: list them here too
		notBlocked: itemsRepo.withCounts([...weekUnblocked, ...itemsRepo.unscheduled(me.id)]),
		month: { year, month, heat },
		stats: { done, doing, blockedH: Math.round((blockedMin / 60) * 10) / 10 },
	};
};
