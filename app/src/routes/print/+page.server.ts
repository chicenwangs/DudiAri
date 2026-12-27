// Owner review (2026-12-01): print any date range of the planner. One sheet per 7 days; the hours are cropped to
// the earliest start and latest end across the whole range, so empty mornings and evenings are not printed.
import type { PageServerLoad } from './$types';
import { agenda } from '$lib/server/agenda';
import { addDays, clipToDay, diffDays, isDate, todayLocal, weekRange, weekStartDay } from '$lib/time';

const MAX_DAYS = 42;

export const load: PageServerLoad = ({ locals, url }) => {
	const me = locals.user as App.SafeUser;
	const week = weekRange(todayLocal(me.timezone), weekStartDay(me));
	const qf = url.searchParams.get('from');
	const qt = url.searchParams.get('to'); // inclusive last day
	const from = qf && isDate(qf) ? qf : week.from;
	let last = qt && isDate(qt) && qt >= from ? qt : addDays(from, 6);
	// never change the range without saying so
	let note =
		qt && isDate(qt) && qt < from ? 'The end date is before the start date, so 7 days are shown.' : '';
	if (diffDays(from, last) >= MAX_DAYS) {
		last = addDays(from, MAX_DAYS - 1);
		note = `You can print ${MAX_DAYS} days at most, so the range ends early.`;
	}
	const to = addDays(last, 1);
	const cal = agenda(me, from, to, { maxDays: MAX_DAYS });
	// #599: /week hides the blocks of hidden types; print must too (agenda() also feeds digest, widgets and
	// the ICS feed, whose hidden-type rule is a separate decision)
	const hidden = new Set(me.hiddenTypes ?? []);
	const blocks = cal.blocks.filter((b) => !b.theirs && !hidden.has(b.itemType ?? b.type ?? 'None'));
	const items = cal.items.filter((i) => !i.theirs);

	// crop: earliest start / latest end over every block piece and timed item in the range (whole hours)
	let lo = Infinity;
	let hi = -Infinity;
	for (let d = from; d < to; d = addDays(d, 1)) {
		for (const b of blocks) {
			const c = clipToDay(b.startAt, b.endAt, d, me.timezone);
			if (!c) continue;
			lo = Math.min(lo, c.top);
			hi = Math.max(hi, c.bottom);
		}
	}
	for (const i of items)
		if (i.time) {
			const m = Number(i.time.slice(0, 2)) * 60 + Number(i.time.slice(3, 5));
			lo = Math.min(lo, m);
			hi = Math.max(hi, m + 30);
		}
	const startH = Number.isFinite(lo) ? Math.floor(lo / 60) : 8;
	const endH = Number.isFinite(hi) ? Math.min(24, Math.max(startH + 1, Math.ceil(hi / 60))) : 18;
	return { from, last, to, tz: me.timezone, startH, endH, blocks, items, maxDays: MAX_DAYS, note };
};
