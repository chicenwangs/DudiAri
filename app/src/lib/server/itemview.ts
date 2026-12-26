// Item view payload (centre peek + /item/[id] page). Own items only (P2 adds partner read-only card).
import * as items from './repo/items';
import * as blocks from './repo/blocks';
import { parseExdates, splitOccId } from '$lib/rrule';
import { notFound } from './http';
import { addDays, diffDays, todayLocal } from '$lib/time';

export function itemView(me: App.SafeUser, rawId: string) {
	const { id, occDate } = splitOccId(rawId);
	const it = items.mustOwn(me.id, id); // 404 if not mine
	const parent = it.parentId ? items.getOwn(me.id, it.parentId) : undefined;
	const dto = { ...items.one(me.id, it), notes: it.notes };
	// #296: only dates the rule really generates are occurrences; any other @date is a 404
	if (occDate) {
		if (!it.rrule || !it.date || !items.isOccurrence(it, occDate)) return notFound();
		const span = it.endDate ? diffDays(it.date, it.endDate) : 0;
		dto.id = `${it.id}@${occDate}`;
		dto.seriesId = it.id;
		dto.date = occDate;
		dto.endDate = span > 0 ? addDays(occDate, span) : null;
		dto.occurrenceDate = occDate;
		dto.seriesDate = it.date;
	}
	return {
		item: dto,
		parent: parent ? { id: parent.id, title: parent.title } : null,
		steps: items.withCounts(items.steps(me.id, it.id)),
		// skipped dates too: the sheet works out which date of a repeating time to show
		blocks: blocks.forItem(me.id, it.id).map((b) => ({ ...blocks.toDTO(b, it.type), exdates: parseExdates(b.exdates) })), // prettier-ignore
		history: {
			createdAt: it.createdAt,
			startedAt: it.startedAt,
			completedAt: it.completedAt,
			updatedAt: it.updatedAt,
			updatedBy: items.editorName(it.updatedBy),
			source: it.source,
		},
		today: todayLocal(me.timezone),
		tz: me.timezone,
	};
}
export type ItemView = ReturnType<typeof itemView>;
