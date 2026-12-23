// GET ?source=&id= reminders on one thing · POST {source, sourceId, offset | at}
import { undoable } from '$lib/server/undo';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, bad, body, me, notFound } from '$lib/server/http';
import * as rem from '$lib/server/reminders';

const SOURCES = ['planner_item', 'planner_block', 'keep_note', 'database_record', 'page_todo'] as const;
export const GET = api((e) => {
	const s = e.url.searchParams.get('source');
	if (!SOURCES.includes(s as never)) bad('unknown source');
	const id = e.url.searchParams.get('id') ?? '';
	// card 30 C8: a page to-do belongs to its page owner (a foreign page id is not found)
	if (s === 'page_todo' && !rem.sourceInfo(me(e).id, 'page_todo', id)) notFound();
	return json({ reminders: rem.list(me(e).id, s as rem.Source, id) });
});
const schema = z
	.object({ source: z.enum(SOURCES), sourceId: z.string().max(40), offset: z.string().max(20).optional(), at: z.string().max(25).optional() })
	.strict(); // prettier-ignore
export const POST = api(async (e) => {
	const u = me(e);
	const p = await body(e, schema);
	const rule = rem.addSchema.safeParse({ offset: p.offset, at: p.at });
	if (!rule.success) bad(rule.error.issues[0]?.message ?? 'bad reminder');
	const r = undoable(u.id, 'Add reminder', [], () => {
		const reminder = rem.add(u.id, p.source, p.sourceId, rule.data as z.infer<typeof rem.addSchema>);
		return { result: reminder, created: [{ t: 'reminders', id: reminder.id }] };
	});
	return json({ reminder: r.result, undo: r.undo }, { status: 201 });
});
