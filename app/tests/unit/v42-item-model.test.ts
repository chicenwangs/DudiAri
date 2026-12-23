// 4.2 server rules (docs/v4.2/DATA-CHANGE.md): every planner block belongs to an item. Driven through the real
// routes where a route exists, so each rule is checked together with its Undo.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import { getCalendar } from '../../src/lib/server/calendar';
import { importIcs, parseIcs } from '../../src/lib/server/ics-import';
import { purgeTrash } from '../../src/lib/server/purge';
import * as reminders from '../../src/lib/server/reminders';
import { importSeed, ORDER } from '../../src/lib/server/seed';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as items from '../../src/lib/server/repo/items';
import * as itemTypes from '../../src/lib/server/repo/itemtypes';
import * as keys from '../../src/lib/server/repo/sharekeys';
import { undo } from '../../src/lib/server/undo';
import { load as homeLoad } from '../../src/routes/+page.server';
import { load as trashLoad } from '../../src/routes/trash/+page.server';

let user: App.SafeUser;
let me: string;
beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2026-12-09T02:00:00Z'), toFake: ['Date'] });
	freshDb();
	user = newUser('jeremy');
	me = user.id;
});
afterEach(() => vi.useRealTimers());

const D = '2026-12-09';
const at = (h: number, day = D) => `${day}T${String(h).padStart(2, '0')}:00:00Z`;

type Row = Record<string, unknown>;
const all = (sql: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(sql)
		.all(...a) as Row[];
const itemRow = (id: string | null | undefined) => all('SELECT * FROM items WHERE id = ?', id)[0];
const blockRow = (id: string) => all('SELECT * FROM blocks WHERE id = ?', id)[0] as Row;
const orphans = () => all('SELECT id FROM blocks WHERE item_id IS NULL');
const count = (t: 'items' | 'blocks') => all(`SELECT id FROM ${t} WHERE deleted_at IS NULL`).length;

const mkItem = (over: Record<string, unknown> = {}) =>
	items.create(me, items.itemCreateSchema.parse({ title: 'Essay', ...over }));
const mkBlock = (over: Record<string, unknown> = {}) =>
	blocks.create(me, blocks.blockCreateSchema.parse({ label: 'Gym', startAt: at(3), ...over }));
const link = (itemId: string, h: number, over: Record<string, unknown> = {}) =>
	mkBlock({ label: undefined, itemId, startAt: at(h), ...over });

const post = (body: unknown, headers?: Record<string, string>) => call(user, 'POST /api/blocks', { body, headers }); // prettier-ignore
const patchBlock = (id: string, body: unknown) =>
	call(user, 'PATCH /api/blocks/[id]', { params: { id }, body });
const cycleBlock = (id: string) => call(user, 'POST /api/blocks/[id]/cycle', { params: { id } });
const delBlock = (id: string, query = '') => call(user, 'DELETE /api/blocks/[id]', { params: { id }, query });
const patchItem = (id: string, body: unknown) =>
	call(user, 'PATCH /api/items/[id]', { params: { id }, body });
const cycleItem = (id: string) => call(user, 'POST /api/items/[id]/cycle', { params: { id } });

/** one user action, then its Undo: every table must be as it was */
async function undone(act: () => Promise<{ undo?: { id: string } }>, check: () => void) {
	const before = dump();
	const n = entries(me);
	const r = await act();
	check();
	expect(orphans()).toEqual([]);
	expect(entries(me)).toBe(n + 1);
	undo(me, r.undo?.id);
	expect(dump()).toEqual(before);
	expect(orphans()).toEqual([]);
}

describe('a new block gets its item in the same step', () => {
	it('POST /api/blocks without an item', async () => {
		let id = '';
		await undone(
			async () => {
				const r = await post({ label: 'Gym', type: 'Hobby', startAt: at(3) });
				id = r.body.block.id;
				return r;
			},
			() => {
				const b = blockRow(id);
				expect(itemRow(b.item_id as string)).toMatchObject({
					title: 'Gym',
					type: 'Hobby',
					status: 'todo',
					date: null,
					time: null,
					private: 0,
				});
				expect([count('items'), count('blocks')]).toEqual([1, 1]);
			},
		);
		expect([count('items'), count('blocks')]).toEqual([0, 0]);
	});

	it('a refused block leaves no item behind', () => {
		expect(() => mkBlock({ endAt: at(3) })).toThrow();
		expect([count('items'), count('blocks')]).toEqual([0, 0]);
	});

	it('quick add to the planner', async () => {
		await undone(
			async () => {
				const r = await call(user, 'POST /api/quickadd', { body: { text: 'jog today 6pm to 7pm' } });
				expect(r.body.item).toBeNull(); // the client picks its Undo path by this
				return r;
			},
			() => {
				expect([count('items'), count('blocks')]).toEqual([1, 1]);
				expect(itemRow(all('SELECT item_id FROM blocks')[0]?.item_id as string)).toMatchObject({ title: 'jog', date: null }); // prettier-ignore
			},
		);
	});

	it('quick add /both still makes exactly one item', async () => {
		await undone(
			() => call(user, 'POST /api/quickadd', { body: { text: 'quiz today 6pm to 7pm /both' } }),
			() => expect([count('items'), count('blocks')]).toEqual([1, 1]),
		);
	});

	it('a retry from the offline queue makes one item and one block', async () => {
		const body = { label: 'Gym', startAt: at(3) };
		const headers = { 'x-idempotency-key': 'retry-1' };
		const a = await post(body, headers);
		const b = await post(body, headers);
		expect(b.body.block.id).toBe(a.body.block.id);
		expect([count('items'), count('blocks')]).toEqual([1, 1]);
		expect(orphans()).toEqual([]);
	});

	it('a copy is a second block of the same item, ticked on its own', async () => {
		const b = mkBlock();
		let copy = '';
		await undone(
			async () => {
				const r = await call(user, 'POST /api/blocks/[id]/duplicate', { params: { id: b.id }, body: { startAt: at(8) } }); // prettier-ignore
				copy = r.body.block.id;
				return r;
			},
			() => expect(blockRow(copy).item_id).toBe(b.itemId),
		);
	});

	it('Undo of "Add block" refuses once a copy shares the item', async () => {
		const r = await post({ label: 'Gym', startAt: at(3) });
		blocks.duplicateTo(me, r.body.block.id, at(8));
		expect(() => undo(me, r.undo?.id)).toThrow(/changed since/);
		expect([count('items'), count('blocks')]).toEqual([1, 2]);
		expect(orphans()).toEqual([]);
	});

	it('an imported block gets one too, also when the import runs again', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lt-v42-seed-'));
		const Z = '2026-01-01T00:00:00Z';
		const data: Record<string, unknown[]> = {
			blocks: [{ id: 'blk_000000000001', calendar_id: 'cal_jeremy_main', item_id: null, label: 'Gym', type: null, start_at: at(0), end_at: at(1), status: 'todo', created_at: Z, updated_at: Z }], // prettier-ignore
		};
		for (const t of ORDER) writeFileSync(join(dir, `${t}.json`), JSON.stringify(data[t] ?? []));
		writeFileSync(join(dir, '_report.json'), JSON.stringify({ counts: { blocks: 1 }, warnings: [] }));
		importSeed(dir, 'jeremy');
		const first = blockRow('blk_000000000001').item_id;
		expect(itemRow(first as string)).toMatchObject({ title: 'Gym' });
		importSeed(dir, 'jeremy');
		expect(blockRow('blk_000000000001').item_id).toBe(first);
		expect(count('items')).toBe(1);
		rmSync(dir, { recursive: true, force: true });
	});
});

describe('one title, one type, one secret', () => {
	const three = () => {
		const i = mkItem({ type: 'Work' });
		const same = link(i.id, 3);
		const own = link(i.id, 5, { label: 'Write intro' });
		return { i, same: same.id, own: own.id };
	};
	const labels = (s: { same: string; own: string }) => [blockRow(s.same).label, blockRow(s.own).label];

	it('renaming the item renames the blocks that carried its title', async () => {
		const s = three();
		await undone(
			() => patchItem(s.i.id, { title: 'Report' }),
			() => expect(labels(s)).toEqual(['Report', 'Write intro']),
		);
	});

	it('renaming a block with the item title renames the item; a block with its own text does not', async () => {
		const s = three();
		const other = link(s.i.id, 7).id;
		await undone(
			() => patchBlock(s.same, { label: 'Report' }),
			() => {
				expect(itemRow(s.i.id)?.title).toBe('Report');
				expect([...labels(s), blockRow(other).label]).toEqual(['Report', 'Write intro', 'Report']);
			},
		);
		await undone(
			() => patchBlock(s.own, { label: 'Outline' }),
			() => {
				expect(itemRow(s.i.id)?.title).toBe('Essay');
				expect(labels(s)).toEqual(['Essay', 'Outline']);
			},
		);
	});

	it('the type comes from the item, both ways', async () => {
		const i = mkItem({ type: 'Work' });
		const b = link(i.id, 3, { type: 'Work' }).id;
		await undone(
			() => patchItem(i.id, { type: 'Exam' }),
			() => expect(blockRow(b).type).toBe('Exam'),
		);
		await undone(
			() => patchBlock(b, { type: 'Hobby' }),
			() => expect([itemRow(i.id)?.type, blockRow(b).type]).toEqual(['Hobby', 'Hobby']),
		);
	});

	it('"Keep secret" on the item hides its blocks from a partner', async () => {
		const partner = newUser('neina');
		const b = mkBlock({ label: 'Surprise', type: 'Work' });
		keys.redeem(partner.id, keys.create(me, { types: ['Work', 'Blocks'], hiddenAs: 'busy', expiry: '7d' }).code); // prettier-ignore
		const seen = () => getCalendar(partner, D, '2026-12-10').blocks.map((x) => x.label);
		expect(seen()).toEqual(['Surprise']);
		await patchItem(b.itemId as string, { private: true });
		expect(seen()).toEqual(['Busy']);
	});

	it('unlinking a block gives it an item of its own; the old item stays', async () => {
		const i = mkItem({ date: D });
		const b = link(i.id, 3).id;
		await undone(
			() => patchBlock(b, { itemId: null }),
			() => {
				const id = blockRow(b).item_id;
				expect(id).not.toBe(i.id);
				expect(itemRow(id as string)).toMatchObject({ title: 'Essay', date: null });
				expect(itemRow(i.id)?.deleted_at).toBeNull();
			},
		);
	});

	it('unlinking with a new type leaves the old item as it was', async () => {
		const i = mkItem({ date: D, type: 'Work' });
		const b = link(i.id, 3, { type: 'Work' }).id;
		await undone(
			() => patchBlock(b, { itemId: null, type: 'Hobby' }),
			() => {
				expect(itemRow(i.id)?.type).toBe('Work');
				expect(itemRow(blockRow(b).item_id as string)?.type).toBe('Hobby');
			},
		);
	});

	it('moving a block to another item and ticking it in one edit is one Undo', async () => {
		const from = mkItem({ date: D });
		const to = mkItem({ title: 'Other' });
		const b = link(from.id, 3).id;
		await undone(
			() => patchBlock(b, { itemId: to.id, status: 'done' }),
			() => expect(itemRow(to.id)?.status).toBe('done'),
		);
	});

	it('a type in use is counted once', async () => {
		mkBlock({ type: 'Hobby' });
		const hobby = () => itemTypes.listWithUse(me).find((t) => t.key === 'Hobby');
		expect(hobby()?.used).toBe(1);
		const r = await call(user, 'DELETE /api/item-types/[id]', { params: { id: hobby()?.id ?? '' }, body: { moveTo: 'Work' } }); // prettier-ignore
		expect(r.body.moved).toBe(1);
		expect(all('SELECT type FROM items UNION ALL SELECT type FROM blocks')).toEqual([{ type: 'Work' }, { type: 'Work' }]); // prettier-ignore
	});
});

describe('the tick', () => {
	const two = () => {
		const i = mkItem();
		return { i: i.id, a: link(i.id, 3).id, b: link(i.id, 5).id };
	};
	const status = (s: { i: string; a: string; b: string }) => [itemRow(s.i)?.status, blockRow(s.a).status, blockRow(s.b).status]; // prettier-ignore

	it('the item is doing when one block is started and done when all are', async () => {
		const s = two();
		await undone(
			() => cycleBlock(s.a),
			() => expect(status(s)).toEqual(['doing', 'doing', 'todo']),
		);
		await patchBlock(s.a, { status: 'done' });
		expect(status(s)).toEqual(['doing', 'done', 'todo']);
		await undone(
			() => patchBlock(s.b, { status: 'done' }),
			() => {
				expect(status(s)).toEqual(['done', 'done', 'done']);
				expect(itemRow(s.i)?.completed_at).toBeTruthy();
			},
		);
		await patchBlock(s.a, { status: 'todo' });
		expect(status(s)).toEqual(['todo', 'todo', 'todo']);
	});

	it('ticking the item ticks its open blocks, in one Undo', async () => {
		const s = two();
		await patchBlock(s.a, { status: 'doing' });
		await cycleItem(s.i); // doing -> done
		expect(status(s)).toEqual(['done', 'done', 'done']);
		const t = two();
		await undone(
			() => patchItem(t.i, { status: 'done' }),
			() => expect(status(t)).toEqual(['done', 'done', 'done']),
		);
	});

	it('a repeating block never finishes the item and is not ticked by it', async () => {
		const i = mkItem();
		const s = link(i.id, 3, { rrule: 'FREQ=WEEKLY' }).id;
		await cycleBlock(`${s}@2026-12-16`);
		await cycleBlock(all('SELECT id FROM blocks WHERE rrule IS NULL')[0]?.id as string);
		expect(all('SELECT status FROM blocks WHERE rrule IS NULL')).toEqual([{ status: 'done' }]);
		expect(itemRow(i.id)?.status).toBe('doing');
		await patchItem(i.id, { status: 'done' });
		expect(blockRow(s).status).toBe('todo');
	});

	it('a repeating item keeps its own status', async () => {
		const i = mkItem({ date: D, rrule: 'FREQ=WEEKLY' });
		const b = link(i.id, 3).id;
		await patchBlock(b, { status: 'done' });
		expect(itemRow(i.id)?.status).toBe('todo');
	});

	it('a tick does not make an earlier offline edit of the item lose', async () => {
		const s = two();
		vi.setSystemTime(new Date('2026-12-09T03:00:00Z'));
		await cycleBlock(s.a);
		await patchItem(s.i, { notes: 'typed offline', editedAt: '2026-12-09T02:30:00Z' });
		expect(itemRow(s.i)?.notes).toBe('typed offline');
	});
});

describe('done means every time is done, whichever way the blocks change', () => {
	const statuses = (id: string) => [
		itemRow(id)?.status,
		...all('SELECT status FROM blocks WHERE item_id = ? AND deleted_at IS NULL ORDER BY start_at', id).map((b) => b.status), // prettier-ignore
	];
	const doneItem = () => {
		const i = mkItem();
		const b = link(i.id, 3);
		items.patch(me, i.id, { status: 'done' });
		return { i, b };
	};

	it('a new block, a copy and a linked block reopen a done item', async () => {
		const { i } = doneItem();
		await undone(
			() => post({ itemId: i.id, startAt: at(5) }),
			() => expect(statuses(i.id)).toEqual(['doing', 'done', 'todo']),
		);
		const { i: j, b } = doneItem();
		await undone(
			() => call(user, 'POST /api/blocks/[id]/duplicate', { params: { id: b.id }, body: { startAt: at(6) } }),
			() => expect(statuses(j.id)).toEqual(['doing', 'done', 'todo']),
		);
		const loose = mkBlock({ startAt: at(8) });
		await undone(
			() => patchBlock(loose.id, { itemId: j.id }),
			() => expect(statuses(j.id)).toEqual(['doing', 'done', 'todo']),
		);
	});

	it('a new block leaves the status of a started item alone', async () => {
		const i = mkItem();
		link(i.id, 3);
		link(i.id, 4);
		items.patch(me, i.id, { status: 'doing' });
		await post({ itemId: i.id, startAt: at(5) });
		expect(itemRow(i.id)?.status).toBe('doing');
	});

	it('deleting the last open block finishes the item; restoring it reopens the item', async () => {
		const i = mkItem();
		const b1 = link(i.id, 3);
		const b2 = link(i.id, 5);
		blocks.patch(me, b1.id, { status: 'done' });
		await undone(
			() => delBlock(b2.id),
			() => expect(statuses(i.id)).toEqual(['done', 'done']),
		);
		blocks.softDelete(me, b2.id);
		const batch = String(blockRow(b2.id).deleted_batch);
		await undone(
			() => call(user, 'POST /api/trash/[batch]/restore', { params: { batch } }),
			() => expect(statuses(i.id)).toEqual(['doing', 'done', 'todo']),
		);
	});

	it('splitting a series leaves a done item done; a date taken out is an open time of its own', async () => {
		const i = mkItem();
		const b = link(i.id, 3, { rrule: 'FREQ=DAILY' });
		items.patch(me, i.id, { status: 'done' });
		await undone(
			() => patchBlock(`${b.id}@2026-12-12`, { startAt: at(4, '2026-12-12'), scope: 'following' }),
			() => expect(statuses(i.id)).toEqual(['done', 'todo', 'todo']),
		);
		await undone(
			() => patchBlock(`${b.id}@2026-12-12`, { startAt: at(4, '2026-12-12'), scope: 'this' }),
			() => expect(statuses(i.id)).toEqual(['todo', 'todo', 'todo']),
		);
	});

	it('Undo out of order never leaves a done item with an open time', async () => {
		const i = mkItem();
		const a = link(i.id, 3);
		const b = link(i.id, 5);
		const del = await delBlock(a.id);
		await cycleBlock(b.id);
		await cycleBlock(b.id);
		expect(statuses(i.id)).toEqual(['done', 'done']);
		undo(me, del.undo?.id);
		expect(statuses(i.id)).toEqual(['doing', 'todo', 'done']);

		const { i: j } = doneItem();
		const add = await post({ itemId: j.id, startAt: at(5) });
		await post({ itemId: j.id, startAt: at(6) });
		undo(me, add.undo?.id);
		expect(statuses(j.id)).toEqual(['doing', 'done', 'todo']);
	});

	it.each([
		['done', 'todo'],
		['todo', 'done'],
	])('Undo puts a 4.1 row back exactly: item %s, block %s', async (item, block) => {
		const i = mkItem({ date: D });
		const b = link(i.id, 3);
		const nothing = () => {};
		const old = () => {
			handle().sqlite.prepare('UPDATE items SET status = ? WHERE id = ?').run(item, i.id);
			handle().sqlite.prepare('UPDATE blocks SET status = ? WHERE id = ?').run(block, b.id);
		};
		for (const act of [
			() => call(user, 'DELETE /api/items/[id]', { params: { id: i.id } }),
			() => delBlock(b.id, '?keep=item'),
			() => post({ itemId: i.id, startAt: at(6) }),
			() => cycleBlock(b.id),
			() => cycleItem(i.id),
		]) {
			old();
			await undone(act, nothing);
		}
	});

	it('Undo of a block delete is refused once its item is in Trash; Restore brings back both', async () => {
		const i = mkItem();
		const a = link(i.id, 3);
		link(i.id, 5);
		const del = await delBlock(a.id);
		items.softDelete(me, i.id);
		const before = dump();
		expect((await call(user, 'POST /api/undo', { body: { id: del.undo?.id } })).status).toBe(409);
		expect(dump()).toEqual(before);
		items.restore(me, String(blockRow(a.id).deleted_batch));
		expect(blockRow(a.id).deleted_at).toBeNull();
		expect(itemRow(i.id)?.deleted_at).toBeNull();
	});

	it('the end of an item repeat puts the status right', async () => {
		const i = mkItem({ date: D, rrule: 'FREQ=WEEKLY' });
		const b = link(i.id, 3);
		blocks.patch(me, b.id, { status: 'done' });
		expect(statuses(i.id)).toEqual(['todo', 'done']);
		await undone(
			() => patchItem(i.id, { rrule: null }),
			() => expect(statuses(i.id)).toEqual(['done', 'done']),
		);
		handle().sqlite.prepare("UPDATE items SET ics_uid = 'e1@x' WHERE id = ?").run(i.id);
		const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e1@x\r\nSUMMARY:Essay\r\nDTSTART;VALUE=DATE:20261209\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'; // prettier-ignore
		await undone(
			async () => ({ undo: importIcs(user, parseIcs(ics, 'UTC'), null).undo as { id: string } }),
			() => expect(statuses(i.id)).toEqual(['done', 'done']),
		);
	});

	it('unticking an item with several blocks opens them again', async () => {
		const i = mkItem();
		link(i.id, 3);
		link(i.id, 5);
		await cycleItem(i.id);
		await cycleItem(i.id);
		expect(statuses(i.id)).toEqual(['done', 'done', 'done']);
		await undone(
			() => cycleItem(i.id),
			() => expect(statuses(i.id)).toEqual(['todo', 'todo', 'todo']),
		);
	});
});

describe('delete, Trash, restore', () => {
	const trash = () =>
		(trashLoad as unknown as (e: unknown) => { batches: Row[] })({ locals: { user } }).batches;

	it('the last block of an item without a date takes the item along', async () => {
		const i = mkItem();
		const a = link(i.id, 3).id;
		const b = link(i.id, 5).id;
		await delBlock(a);
		expect(itemRow(i.id)?.deleted_at).toBeNull();
		await undone(
			() => delBlock(b),
			() => {
				expect(itemRow(i.id)?.deleted_batch).toBe(blockRow(b).deleted_batch);
				expect(itemRow(i.id)?.deleted_at).toBeTruthy();
			},
		);
	});

	it('an item with a date stays, and so does a step', async () => {
		const dated = mkItem({ date: D });
		const step = mkItem({ parentId: mkItem({ date: D }).id });
		await delBlock(link(dated.id, 3).id);
		await delBlock(link(step.id, 5).id);
		expect([itemRow(dated.id)?.deleted_at, itemRow(step.id)?.deleted_at]).toEqual([null, null]);
	});

	it.each(['block', 'date'])(
		'a step with its own %s keeps the item when the last block goes',
		async (own) => {
			const i = mkItem();
			const step = mkItem({ title: 'Step', parentId: i.id, date: own === 'date' ? D : null });
			if (own === 'block') link(step.id, 5);
			const b = link(i.id, 3).id;
			await undone(
				() => delBlock(b),
				() => expect([itemRow(i.id)?.deleted_at, itemRow(step.id)?.deleted_at]).toEqual([null, null]),
			);
		},
	);

	it('Restore of a block brings its imported item back, also when the file was imported again', async () => {
		const uid = (id: string) => handle().sqlite.prepare("UPDATE items SET ics_uid = 'uid-1' WHERE id = ?").run(id); // prettier-ignore
		const it1 = mkItem();
		uid(it1.id);
		const b = link(it1.id, 3);
		link(it1.id, 5);
		blocks.softDelete(me, b.id);
		const batch = String(blockRow(b.id).deleted_batch);
		items.softDelete(me, it1.id);
		const twin = mkItem();
		uid(twin.id);
		expect(items.restore(me, batch)).toBe(2);
		expect(blockRow(b.id).deleted_at).toBeNull();
		expect(itemRow(it1.id)).toMatchObject({ deleted_at: null, ics_uid: null, title: 'Essay' });
		expect(itemRow(twin.id)).toMatchObject({ deleted_at: null, ics_uid: 'uid-1' });
	});

	it('Trash shows one line with the day, and Restore brings both back', async () => {
		const b = mkBlock({ type: 'Hobby' });
		const r = await delBlock(b.id);
		expect(trash()).toEqual([expect.objectContaining({ title: 'Gym', type: 'Hobby', date: D, count: 1 })]);
		await call(user, 'POST /api/trash/[batch]/restore', { params: { batch: r.body.batch } });
		expect([count('items'), count('blocks')]).toEqual([1, 1]);
	});

	it('restoring an older deleted block brings its item back too', async () => {
		const i = mkItem();
		const a = link(i.id, 3).id;
		const b = link(i.id, 5).id;
		const first = await delBlock(a);
		await delBlock(b);
		await undone(
			() => call(user, 'POST /api/trash/[batch]/restore', { params: { batch: first.body.batch } }),
			() => {
				expect(itemRow(i.id)?.deleted_at).toBeNull();
				expect(blockRow(a).deleted_at).toBeNull();
				expect(blockRow(b).deleted_at).toBeTruthy();
			},
		);
	});

	it('restoring a block brings its item back, also one with a date', async () => {
		const i = mkItem({ date: D });
		const b = link(i.id, 3).id;
		const first = await delBlock(b);
		await call(user, 'DELETE /api/items/[id]', { params: { id: i.id } });
		await undone(
			() => call(user, 'POST /api/trash/[batch]/restore', { params: { batch: first.body.batch } }),
			() => expect([itemRow(i.id)?.deleted_at, blockRow(b).deleted_at]).toEqual([null, null]),
		);
	});

	it('?keep=item removes the block only (dragging back to "Not scheduled")', async () => {
		const b = mkBlock();
		await undone(
			() => delBlock(b.id, '?keep=item'),
			() => {
				expect([count('items'), count('blocks')]).toEqual([1, 0]);
				expect(items.unscheduled(me).map((i) => i.id)).toEqual([b.itemId]);
			},
		);
	});

	it('repeating: one date or from a date on keeps the item; the whole series takes it along', async () => {
		const s = mkBlock({ rrule: 'FREQ=WEEKLY' });
		await delBlock(`${s.id}@2026-12-16`, '?scope=this');
		await delBlock(`${s.id}@2026-12-23`, '?scope=following');
		expect([count('items'), count('blocks')]).toEqual([1, 1]);
		await undone(
			() => delBlock(`${s.id}@2026-12-09`, '?scope=all'),
			() => expect([count('items'), count('blocks')]).toEqual([0, 0]),
		);
		await undone(
			() => delBlock(`${s.id}@2026-12-09`, '?scope=following'), // from the first date = all
			() => expect([count('items'), count('blocks')]).toEqual([0, 0]),
		);
	});

	it('expired Trash goes away whole', async () => {
		const b = mkBlock();
		await delBlock(b.id);
		purgeTrash(Date.now() + 31 * 86_400_000);
		expect(all('SELECT id FROM items')).toEqual([]);
		expect(all('SELECT id FROM blocks')).toEqual([]);
	});

	it.each([false, true])('a block that outlives its purged item gets a new one (secret: %s)', (secret) => {
		const i = mkItem({ title: 'Therapy', date: D, private: secret });
		const b = link(i.id, 3).id;
		// only old data has this: before 4.2 a restored block could stay behind its trashed item
		items.softDelete(me, i.id);
		handle().sqlite.prepare('UPDATE blocks SET deleted_at = NULL, deleted_batch = NULL WHERE id = ?').run(b);
		purgeTrash(Date.now() + 31 * 86_400_000);
		expect(itemRow(i.id)).toBeUndefined();
		expect(itemRow(blockRow(b).item_id as string)).toMatchObject({
			title: secret ? 'Block' : 'Therapy',
			date: null,
			deleted_at: null,
		});
	});
});

describe('repeating blocks and their one item', () => {
	const series = () => mkBlock({ rrule: 'FREQ=WEEKLY' });
	const items_ = () => all('SELECT title FROM items').map((i) => i.title);

	it('moving one date or from a date on stays the same item', async () => {
		const s = series();
		for (const scope of ['this', 'following'] as const)
			await undone(
				() => patchBlock(`${s.id}@2026-12-16`, { startAt: at(9, '2026-12-16'), scope }),
				() => {
					expect(count('blocks')).toBe(2);
					expect(all('SELECT DISTINCT item_id FROM blocks')).toEqual([{ item_id: s.itemId }]);
					expect(items_()).toEqual(['Gym']);
				},
			);
	});

	it('renaming one date keeps the title; renaming all of them renames the item', async () => {
		const s = series();
		await patchBlock(`${s.id}@2026-12-16`, { label: 'Swim', scope: 'this' });
		expect(items_()).toEqual(['Gym']);
		await undone(
			() => patchBlock(`${s.id}@2026-12-23`, { label: 'Run', scope: 'all' }),
			() => {
				expect(items_()).toEqual(['Run']);
				expect(blockRow(s.id).label).toBe('Run');
			},
		);
	});
});

describe('where an item shows', () => {
	it('Unscheduled leaves out an item with a live block', async () => {
		const b = mkBlock();
		expect(items.unscheduled(me)).toEqual([]);
		await delBlock(b.id, '?keep=item');
		expect(items.unscheduled(me)).toHaveLength(1);
	});

	it('"Due today" leaves out an item with a block that day', () => {
		const planned = mkItem({ date: D });
		link(planned.id, 3);
		const series_ = mkItem({ title: 'Lecture', date: D, rrule: 'FREQ=WEEKLY' });
		link(series_.id, 5, { rrule: 'FREQ=WEEKLY' });
		const other = mkItem({ title: 'Elsewhere', date: D });
		link(other.id, 3, { startAt: at(3, '2026-12-11') });
		const due = (d: string) =>
			(homeLoad as unknown as (e: unknown) => { due: { title: string }[] })({
				locals: { user },
				url: new URL(`http://x/?d=${d}`),
			}).due.map((i) => i.title);
		expect(due(D)).toEqual(['Elsewhere']);
		expect(items.dueOn(me, D).map((i) => i.title)).toEqual(['Elsewhere']);
		expect(items.dueOn(me, '2026-12-16').map((i) => i.title)).toEqual([]);
	});
});

describe('the other ways to tick or rename', () => {
	const remind = (type: 'planner_item' | 'planner_block', id: string) =>
		reminders.add(me, type, id, { at: at(4) });
	const done = (id: string) => call(user, 'POST /api/reminders/[id]', { params: { id }, body: { action: 'done' } }); // prettier-ignore

	it('"Done" on a block reminder ticks the item too', async () => {
		const b = mkBlock();
		const r = remind('planner_block', b.id);
		await undone(
			() => done(r.id),
			() => expect([itemRow(b.itemId)?.status, blockRow(b.id).status]).toEqual(['done', 'done']),
		);
	});

	it('"Done" on an item reminder ticks its blocks, and Undo takes both back', async () => {
		const i = mkItem({ date: D });
		const b = link(i.id, 3).id;
		const r = remind('planner_item', i.id);
		await undone(
			() => done(r.id),
			() => expect([itemRow(i.id)?.status, blockRow(b).status]).toEqual(['done', 'done']),
		);
	});

	it('Undo of an import that renamed an event gives the block its title back', () => {
		const file = (title: string) =>
			parseIcs(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a@x\r\nSUMMARY:${title}\r\nDTSTART;VALUE=DATE:20261209\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`, 'UTC'); // prettier-ignore
		importIcs(user, file('Exam'), null);
		const b = link(all('SELECT id FROM items')[0]?.id as string, 3).id;
		const before = dump();
		const r = importIcs(user, file('Final exam'), null);
		expect(blockRow(b).label).toBe('Final exam');
		undo(me, r.undo?.id);
		expect(dump()).toEqual(before);
	});
});

describe('one block, one tick', () => {
	it('un-ticking or starting the item does the same to its only block', async () => {
		const b = mkBlock();
		const i = b.itemId as string;
		await cycleBlock(b.id);
		await cycleBlock(b.id);
		expect([itemRow(i)?.status, blockRow(b.id).status]).toEqual(['done', 'done']);
		await undone(
			() => cycleItem(i),
			() => expect([itemRow(i)?.status, blockRow(b.id).status]).toEqual(['todo', 'todo']),
		);
		await undone(
			() => patchItem(i, { status: 'doing' }),
			() => expect(blockRow(b.id).status).toBe('doing'),
		);
	});

	it('with several blocks, un-ticking the item opens them all', async () => {
		const i = mkItem();
		const a = link(i.id, 3).id;
		const b = link(i.id, 5).id;
		await patchItem(i.id, { status: 'done' });
		await patchItem(i.id, { status: 'todo' });
		expect([blockRow(a).status, blockRow(b).status]).toEqual(['todo', 'todo']);
	});

	it('an edit that keeps the status does not touch a block that differs', async () => {
		const i = mkItem({ date: D });
		const b = link(i.id, 3).id;
		handle().sqlite.prepare(`UPDATE blocks SET status = 'done' WHERE id = ?`).run(b);
		await patchItem(i.id, { status: 'todo', notes: 'x' });
		expect(blockRow(b).status).toBe('done');
	});

	it('a repeating block keeps its own status', async () => {
		const i = mkItem();
		const s = link(i.id, 3, { rrule: 'FREQ=WEEKLY' }).id;
		await patchItem(i.id, { status: 'doing' });
		expect(blockRow(s).status).toBe('todo');
	});
});
