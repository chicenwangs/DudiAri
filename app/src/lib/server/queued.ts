// What a device needs to send the edits it queued behind this one (lib/client/offline.ts `follow`).
type Row = { id: string; updatedAt: string; rrule: string | null };

/** `raw` = the id that was edited, `was`/`is` = its row before and after, `made` = the row the answer is,
 *  `day` = the day the sent date is on now */
export function queuedInfo(raw: string, was: Row, is: Row, made: Row, day: string | null | undefined) {
	const moved = made.id !== was.id;
	const now = moved
		? made.rrule
			? `${made.id}@${day}`
			: made.id
		: raw.includes('@') && day
			? `${was.id}@${day}`
			: raw;
	return {
		/** the series row's updated_at before and after this write */
		before: was.updatedAt,
		after: made.updatedAt > is.updatedAt ? made.updatedAt : is.updatedAt,
		/** the sent date goes by another id now; `own`: a row of its own, which only edits of that date follow */
		...(now === raw ? {} : { now, own: moved && !made.rrule }),
	};
}
