// Random sequences of everything that touches items and blocks, two users. The 4.2 guarantees must hold
// after every step, and Undo must give back the state before the step. Seeded: a failure names seed and step.
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, newUser, type Reply } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import { importIcs, parseIcs } from '../../src/lib/server/ics-import';
import { purgeTrash } from '../../src/lib/server/purge';
import * as reminders from '../../src/lib/server/reminders';
import * as pages from '../../src/lib/server/repo/pages';
import { addDays } from '../../src/lib/time';

afterEach(() => vi.useRealTimers());

const DAY = '2026-12-09';
type Row = Record<string, unknown>;
const all = (sql: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(sql)
		.all(...a) as Row[];

/** live undated items that are no step and have a block */
const planned = () =>
	all(
		`SELECT DISTINCT i.id FROM items i JOIN blocks b ON b.item_id = i.id AND b.deleted_at IS NULL
		 WHERE i.deleted_at IS NULL AND i.date IS NULL AND i.parent_id IS NULL`,
	).map((r) => r.id as string);

function broken(): string[] {
	const out: string[] = [];
	const add = (what: string, rows: Row[]) => rows.length && out.push(`${what}: ${JSON.stringify(rows)}`);
	add('block without an item', all('SELECT id FROM blocks WHERE item_id IS NULL'));
	add(
		'live block of a trashed or missing item',
		all(
			`SELECT b.id, b.item_id, i.deleted_at FROM blocks b LEFT JOIN items i ON i.id = b.item_id
			 WHERE b.deleted_at IS NULL AND (i.id IS NULL OR i.deleted_at IS NOT NULL)`,
		),
	);
	add(
		'done item with an open time, or an open item with every time done',
		all(
			`SELECT i.id, i.status, group_concat(b.status || COALESCE(b.rrule, '')) AS blocks
			 FROM items i JOIN blocks b ON b.item_id = i.id AND b.deleted_at IS NULL
			 WHERE i.deleted_at IS NULL AND i.rrule IS NULL GROUP BY i.id
			 HAVING (i.status = 'done' AND SUM(b.rrule IS NULL AND b.status <> 'done') > 0)
			     OR (i.status <> 'done' AND SUM(b.rrule IS NOT NULL OR b.status <> 'done') = 0)`,
		),
	);
	add(
		'item linked to someone else’s page',
		all(
			`SELECT i.id FROM items i JOIN calendars c ON c.id = i.calendar_id JOIN pages p ON p.id = i.page_id
			 WHERE p.owner_id <> c.owner_id`,
		),
	);
	add('foreign key', all('PRAGMA foreign_key_check'));
	return out;
}

async function run(seed: number, steps: number) {
	vi.useFakeTimers({ now: new Date(`${DAY}T02:00:00Z`), toFake: ['Date'] });
	freshDb();
	const users = [newUser('jeremy'), newUser('neina')];
	const notes = users.map((u) => pages.create(u.id, { title: 'Notes', parentId: null }).id);

	let n = seed;
	const rnd = () => {
		n = (n + 0x6d2b79f5) | 0;
		let t = Math.imul(n ^ (n >>> 15), 1 | n);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (k: number) => Math.floor(rnd() * k);
	const pick = <T>(a: T[]): T | undefined => a[int(a.length)];

	const at = () => `${addDays(DAY, int(21))}T${String(1 + int(20)).padStart(2, '0')}:00:00Z`;
	const title = () => pick(['Gym', 'Essay', 'Exam', 'Run', 'Call'])!;
	const type = () => pick([null, 'Work', 'Hobby', 'Exam'])!;
	const status = () => pick(['todo', 'doing', 'done'])!;
	const scope = () => pick(['this', 'following', 'all', undefined]);

	const log: string[] = [];
	const done = new Map<string, number>();

	for (let step = 0; step < steps; step++) {
		vi.setSystemTime(Date.now() + 60_000);
		const user = users[int(2)]!;
		const mine = (t: 'items' | 'blocks', trashed = false) =>
			all(
				`SELECT x.* FROM ${t} x JOIN calendars c ON c.id = x.calendar_id
				 WHERE c.owner_id = ? AND x.deleted_at IS ${trashed ? 'NOT NULL' : 'NULL'} ORDER BY x.rowid`,
				user.id,
			);
		const block = pick(mine('blocks'));
		const item = pick(mine('items'));
		/** a series is also addressed by one of its dates */
		const ref = (row: Row, start: string | null) =>
			row.rrule && start && rnd() < 0.7 ? `${row.id}@${addDays(start, 7 * int(3))}` : (row.id as string);
		const bid = block ? ref(block, String(block.start_at).slice(0, 10)) : '';
		const iid = item ? ref(item, item.date as string | null) : '';
		/** items that may lose their last block in this step: unlinked, or kept out of the planner */
		const excused: unknown[] = [];

		const c =
			(key: string, o: Parameters<typeof call>[2] = {}) =>
			() =>
				call(user, key, o);
		const patchB = (body: Row) => c('PATCH /api/blocks/[id]', { params: { id: bid }, body });
		const patchI = (body: Row) => c('PATCH /api/items/[id]', { params: { id: iid }, body });

		const ops: [string, number, (() => Promise<unknown>) | null][] = [
			['new block', 8, c('POST /api/blocks', { body: { label: title(), type: type(), startAt: at(), rrule: rnd() < 0.2 ? 'FREQ=WEEKLY' : null } })], // prettier-ignore
			['quick add', 2, c('POST /api/quickadd', { body: { text: `${title()} today 6pm to 7pm` } })],
			['new item', 5, c('POST /api/items', { body: { title: title(), type: type(), date: rnd() < 0.5 ? addDays(DAY, int(14)) : null, parentId: rnd() < 0.15 && item ? item.id : null } })], // prettier-ignore
			['link block', 8, item ? c('POST /api/blocks', { body: { itemId: item.id, startAt: at(), rrule: rnd() < 0.15 ? 'FREQ=WEEKLY' : null } }) : null], // prettier-ignore
			['copy block', 3, block ? c('POST /api/blocks/[id]/duplicate', { params: { id: block.id as string }, body: { startAt: at() } }) : null], // prettier-ignore
			['copy item', 1, item ? c('POST /api/items/[id]/duplicate', { params: { id: item.id as string }, body: { date: addDays(DAY, int(14)) } }) : null], // prettier-ignore
			['move block', 4, block ? patchB({ startAt: at(), scope: scope() }) : null],
			['rename block', 3, block ? patchB({ label: title(), scope: scope() }) : null],
			['retype block', 2, block ? patchB({ type: type(), scope: scope() }) : null],
			['status block', 4, block ? patchB({ status: status(), scope: scope() }) : null],
			['tick block', 4, block ? c('POST /api/blocks/[id]/cycle', { params: { id: bid } }) : null],
			['repeat block', 1, block ? patchB({ rrule: rnd() < 0.5 ? 'FREQ=WEEKLY' : null }) : null],
			['unlink', 2, block ? async () => (excused.push(block.item_id), patchB({ itemId: null })()) : null],
			['relink', 3, block && item ? async () => (excused.push(block.item_id), patchB({ itemId: item.id, status: rnd() < 0.3 ? status() : undefined })()) : null], // prettier-ignore
			['delete block', 6, block ? c('DELETE /api/blocks/[id]', { params: { id: bid }, query: scope() ? `?scope=${scope()}` : '' }) : null], // prettier-ignore
			['unplan block', 3, block ? async () => (excused.push(block.item_id), c('DELETE /api/blocks/[id]', { params: { id: bid }, query: '?keep=item' })()) : null], // prettier-ignore
			['rename item', 3, item ? patchI({ title: title(), scope: scope() }) : null],
			['retype item', 2, item ? patchI({ type: type(), scope: scope() }) : null],
			['status item', 4, item ? patchI({ status: status() }) : null],
			['tick item', 3, item ? c('POST /api/items/[id]/cycle', { params: { id: iid } }) : null],
			[
				'date item',
				2,
				item ? patchI({ date: rnd() < 0.4 ? null : addDays(DAY, int(14)), scope: scope() }) : null,
			],
			['repeat item', 1, item ? patchI({ rrule: rnd() < 0.5 ? 'FREQ=WEEKLY' : null }) : null],
			['skip', 1, item ? c('POST /api/items/[id]/skip', { params: { id: iid } }) : null],
			['move slipped', 1, c('POST /api/items/move-all')],
			['delete item', 4, item ? c('DELETE /api/items/[id]', { params: { id: iid }, query: scope() ? `?scope=${scope()}` : '' }) : null], // prettier-ignore
			[
				'restore',
				5,
				(() => {
					const batch = pick([...mine('items', true), ...mine('blocks', true)])?.deleted_batch;
					return batch ? c('POST /api/trash/[batch]/restore', { params: { batch: String(batch) } }) : null;
				})(),
			],
			[
				'import',
				1,
				async () => {
					const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e${int(3)}@x\r\nSUMMARY:${title()}\r\nDTSTART;VALUE=DATE:20261215\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
					return { status: 200, body: null, undo: importIcs(user, parseIcs(ics, 'UTC'), null).undo };
				},
			],
			[
				'reminder',
				3,
				block
					? async () => {
							const [source, id] = rnd() < 0.5 ? ['planner_block', block.id] : ['planner_item', block.item_id]; // prettier-ignore
							try {
								reminders.add(user.id, source as 'planner_block', id as string, { at: '2027-06-01T00:00:00Z' }); // prettier-ignore
							} catch {
								/* already one at that time, or the source is gone */
							}
						}
					: null,
			],
			[
				'reminder done',
				3,
				(() => {
					const r = pick(all(`SELECT id FROM reminders WHERE owner_id = ? AND status = 'scheduled' ORDER BY rowid`, user.id)); // prettier-ignore
					return r ? c('POST /api/reminders/[id]', { params: { id: r.id as string }, body: { action: 'done' } }) : null; // prettier-ignore
				})(),
			],
			['show', 9, item ? c('POST /api/items/[id]/show', { params: { id: iid }, body: { on: pick(['calendar', 'planner', 'both']), startAt: rnd() < 0.5 ? at() : undefined, confirm: rnd() < 0.7 } }) : null], // prettier-ignore
			['pageId', 3, item ? patchI({ pageId: pick([...notes, null]) }) : null],
			['purge', 1, async () => (vi.setSystemTime(Date.now() + 31 * 86_400_000), purgeTrash())],
			['undo older', 4, c('POST /api/undo', { body: {} })],
			[
				'undo any',
				4,
				(() => {
					const u = pick(all('SELECT id FROM undo_actions WHERE user_id = ? AND undone_at IS NULL ORDER BY rowid', user.id)); // prettier-ignore
					return u ? c('POST /api/undo', { body: { id: u.id } }) : null;
				})(),
			],
		];

		const open = ops.filter((o) => o[2]);
		let k = rnd() * open.reduce((s, o) => s + o[1], 0);
		const [name, , act] = open.find((o) => (k -= o[1]) < 0) ?? open[0]!;
		log.push(`${step} ${user.username} ${name} b=${bid} i=${iid}`);
		const where = () => `seed ${seed}, step ${step}\n${log.slice(-8).join('\n')}`;

		// not every write re-checks reminders; settle them so Undo is compared with a settled state
		for (const u of users) reminders.recalcOwner(u.id);
		const had = planned();
		const before = dump();
		let r: Reply | undefined;
		try {
			r = (await act!()) as Reply | undefined;
		} catch (e) {
			// only the import is called without its route; a refusal there changes nothing
			if (name !== 'import') throw new Error(`${where()}\n${String(e)}`, { cause: e });
			r = { status: 400, body: null };
		}
		expect(r?.status ?? 200, `${where()}\n${JSON.stringify(r?.body)}`).toBeLessThan(500);
		if (r && r.status >= 400 && !name.startsWith('undo'))
			expect(dump(), `${where()}\nrefused`).toEqual(before);
		else done.set(name, (done.get(name) ?? 0) + 1);
		expect(broken(), where()).toEqual([]);

		if (!name.startsWith('undo') && name !== 'restore') {
			const lost = had.filter(
				(id) =>
					!excused.includes(id) &&
					all(`SELECT 1 FROM items WHERE id = ? AND deleted_at IS NULL AND date IS NULL`, id).length &&
					!all(`SELECT 1 FROM blocks WHERE item_id = ? AND deleted_at IS NULL`, id).length &&
					// a step with its own day or block keeps its parent
					!all(
						`SELECT 1 FROM items s LEFT JOIN blocks b ON b.item_id = s.id AND b.deleted_at IS NULL
						 WHERE s.parent_id = ? AND s.deleted_at IS NULL AND (s.date IS NOT NULL OR b.id IS NOT NULL)`,
						id,
					).length,
			);
			expect(lost, `${where()}\nlive undated item left without a block`).toEqual([]);
		}

		if (r?.undo && !name.startsWith('undo') && rnd() < 0.3) {
			const after = dump();
			const u = await call(user, 'POST /api/undo', { body: { id: r.undo.id } });
			expect(u.status, `${where()}\nundo ${JSON.stringify(u.body)}`).toBe(200);
			const now = dump();
			if (!isDeepStrictEqual(now, before)) expect(now, `${where()}\nundo`).toEqual(before);
			expect(broken(), `${where()}\nafter undo`).toEqual([]);
			log.push(`  undone (was changed: ${!isDeepStrictEqual(after, before)})`);
		}
	}
	return done;
}

describe('random sequences', () => {
	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 23, 54, 120, 129])(
		'seed %i holds every guarantee',
		async (seed) => {
			const done = await run(seed, 400);
			expect(done.size).toBeGreaterThan(20);
		},
		120_000,
	);
});
