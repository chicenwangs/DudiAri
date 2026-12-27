import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, bad, body, check, me } from '$lib/server/http';
import { withIdempotency } from '$lib/server/idempotency';
import { add, addSchema, quickAdd } from '$lib/server/quickadd-server';
import { isDate } from '$lib/time';

// slot = range dragged on a timeline (planner / week), or a month day (`day`: no time, start/end ignored).
// Typed day/time in `text` still wins.
const slotSchema = z
	.object({
		date: z.string().refine(isDate, 'bad date'),
		start: z.number().int().min(0).max(1439),
		end: z.number().int().min(0).max(2880),
		day: z.literal(true).optional(),
	})
	.strict()
	.refine((s) => s.day || s.end > s.start, 'end must be after start')
	.refine((s) => s.end - s.start <= 1440, 'slot can be at most 24 h');

export const POST = api(async (e) => {
	const u = me(e);
	const raw = await body(e, z.unknown());
	if (raw && typeof raw === 'object' && 'add' in raw) {
		const fields = check(raw, z.object({ add: addSchema }).strict()).add;
		// shortcut: the reply store is in memory, so a resend after a server restart makes a second item;
		// a keys table (a migration) closes that
		return withIdempotency(u.id, 'POST', '/api/quickadd#add', fields.key, async () =>
			json(add(u, fields), { status: 201 }),
		);
	}
	// the schema's own message is not a sentence a person can read
	const long = (raw as { text?: unknown } | null)?.text;
	if (typeof long === 'string' && long.length > 500) bad('Text can be at most 500 characters.');
	const { text, slot, day } = check(
		raw,
		z
			.object({
				text: z.string().max(500),
				slot: slotSchema.optional(),
				day: z.string().refine(isDate, 'bad date').optional(), // phone: day on screen = default day
			})
			.strict(),
	);
	return json(quickAdd(u, text, Date.now(), slot, day), { status: 201 });
});
