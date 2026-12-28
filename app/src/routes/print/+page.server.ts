// Export a timeframe (4.3): print any 1–42 day range of the planner via browser "Save as PDF".
// One sheet per 7 days; hours crop to the earliest start and latest end across visible entries in range.
import type { PageServerLoad } from './$types';
import { agenda } from '$lib/server/agenda';
import { withDetails } from '$lib/server/repo/blocks';
import { pageRef } from '$lib/server/repo/items';
import { addDays, todayLocal, weekStartDay } from '$lib/time';
import { MAX_PRINT_DAYS, cropHours, parsePrintOptions, rangeNote } from './options';

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user as App.SafeUser;
	const ws = weekStartDay(me);
	const today = todayLocal(me.timezone);
	const options = parsePrintOptions(url.searchParams, today, ws);
	const { from, last } = options;
	const to = addDays(last, 1);
	const cal = agenda(me, from, to, { maxDays: MAX_PRINT_DAYS });

	// #599: /week hides the blocks of hidden types; print must too (agenda() also feeds digest, widgets and
	// the ICS feed, whose hidden-type rule is a separate decision)
	const hidden = new Set(me.hiddenTypes ?? []);
	const blocks = withDetails(
		me.id,
		cal.blocks.filter((b) => !b.theirs && !hidden.has(b.itemType ?? b.type ?? 'None')),
	);

	const rawItems = cal.items.filter((i) => !i.theirs);
	const pageIds = [...new Set(rawItems.flatMap((i) => (i.pageId ? [i.pageId] : [])))];
	const pageMap = new Map(pageIds.map((id) => [id, pageRef(me.id, id)]));
	const items = rawItems.map((i) => {
		const page = i.pageId ? pageMap.get(i.pageId) : undefined;
		return page && 'title' in page ? { ...i, page } : i;
	});

	const visibleBlocks = options.done ? blocks : blocks.filter((b) => b.status !== 'done');
	const visibleItems = options.done ? items : items.filter((i) => i.status !== 'done');
	const { startH, endH } = cropHours(visibleBlocks, visibleItems, from, to, me.timezone);

	return {
		today,
		ws,
		options,
		from,
		last,
		to,
		tz: me.timezone,
		startH,
		endH,
		blocks,
		items,
		maxDays: MAX_PRINT_DAYS,
		note: rangeNote(url.searchParams),
	};
};
