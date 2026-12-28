// 4.2 (docs/v4.2/DATA-CHANGE.md): migration 0013 gives every planner block an item. The old database is built
// with migrations 0000-0012 and plain SQL; every old column of every old row must come through unchanged, and
// every view must answer the same before and after.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDb, openDb, setHandle, type Handle } from '../../src/lib/server/db';
import { initEnv } from '../../src/lib/server/env';
import { agenda } from '../../src/lib/server/agenda';
import { getCalendar } from '../../src/lib/server/calendar';
import { digestCounts, digestText } from '../../src/lib/server/digest';
import { buildIcs } from '../../src/lib/server/ics';
import { absoluteInRange, list as reminderList } from '../../src/lib/server/reminders';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as itemTypes from '../../src/lib/server/repo/itemtypes';
import * as items from '../../src/lib/server/repo/items';
import * as usersRepo from '../../src/lib/server/repo/users';
import { undo } from '../../src/lib/server/undo';
import { load as homeLoad } from '../../src/routes/+page.server';
import { load as printLoad } from '../../src/routes/print/+page.server';
import { load as todayLoad } from '../../src/routes/today/+page.server';
import { load as trashLoad } from '../../src/routes/trash/+page.server';
import { load as weekLoad } from '../../src/routes/week/+page.server';
import { TEST_SECRET } from './helpers';

const SRC = resolve('drizzle');
const tmp = mkdtempSync(join(tmpdir(), 'lt-mig0013-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const NOW = new Date('2026-12-09T02:00:00Z'); // Wed 10:00 in Kuala Lumpur
const Z = '2026-12-01T00:00:00Z';
const A = 'usr_a';
const B = 'usr_b';

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	initEnv({
		NODE_ENV: 'test',
		DATABASE_PATH: ':memory:',
		ORIGIN: 'http://localhost:5173',
		APP_SECRET: TEST_SECRET,
		SETUP_TOKEN: 'setup-token-123-long-enough',
	});
});
afterEach(() => vi.useRealTimers());

/** a migrations folder holding the first `n` journal entries; `edit` changes the last one's SQL */
function folder(name: string, n?: number, edit?: (sql: string) => string): string {
	const f = join(tmp, name);
	mkdirSync(join(f, 'meta'), { recursive: true });
	const journal = JSON.parse(readFileSync(join(SRC, 'meta/_journal.json'), 'utf8')) as {
		entries: { tag: string }[];
	};
	journal.entries = journal.entries.slice(0, n ?? journal.entries.length);
	writeFileSync(join(f, 'meta/_journal.json'), JSON.stringify(journal));
	for (const e of journal.entries) copyFileSync(join(SRC, `${e.tag}.sql`), join(f, `${e.tag}.sql`));
	const last = journal.entries.at(-1);
	if (edit && last) writeFileSync(join(f, `${last.tag}.sql`), edit(readFileSync(join(f, `${last.tag}.sql`), 'utf8'))); // prettier-ignore
	return f;
}

type Row = Record<string, unknown>;
function insert(h: Handle, table: string, row: Row) {
	const cols = Object.keys(row);
	h.sqlite
		.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
		.run(...cols.map((c) => row[c]));
}
const item = (h: Handle, id: string, title: string, o: Row = {}) =>
	insert(h, 'items', { id, calendar_id: 'cal_a', title, created_at: Z, updated_at: Z, created_by: A, updated_by: A, ...o }); // prettier-ignore
const block = (h: Handle, id: string, label: string, start: string, o: Row = {}) =>
	insert(h, 'blocks', {
		id,
		calendar_id: 'cal_a',
		label,
		start_at: `${start}:00Z`,
		end_at: new Date(Date.parse(`${start}:00Z`) + 3_600_000).toISOString().slice(0, 19) + 'Z',
		created_at: '2026-11-20T08:00:00Z',
		updated_at: '2026-11-21T09:00:00Z',
		updated_by: A,
		...o,
	});

const L200 = 'x'.repeat(200);
const L350 = 'y'.repeat(350); // only an imported block can hold more than 200; items allow 300
/** every block without an item in the seed */
const LOOSE = ['simple00000001', 'done0000000001', 'series00000001', 'detached000001', 'trashed0000001', 'long0000000001', 'huge0000000001', 'empty000000001', 'umlaut00000001', 'gonetype000001', 'notype00000001', 'noowner0000001', 'multiday000001', 'nobatch0000001'].map((s) => `blk_${s}`).concat('blk_partner0000001'); // prettier-ignore

function seed(h: Handle) {
	setHandle(h);
	for (const [id, name, cal] of [
		[A, 'jeremy', 'cal_a'],
		[B, 'neina', 'cal_b'],
	] as const) {
		insert(h, 'users', { id, username: name, display_name: name, password_hash: 'x' });
		insert(h, 'calendars', { id: cal, owner_id: id, name: 'Main', is_default: 1 });
		itemTypes.seedFor(id);
	}
	insert(h, 'grants', { id: 'grt_1', calendar_id: 'cal_a', grantee_id: B, permission: 'view', visible_types: '["Work","Hobby","Blocks"]', hidden_as: 'busy', in_overlap: 1, created_at: Z }); // prettier-ignore

	item(h, 'itm_dated0000001', 'Essay', { type: 'Work', date: '2026-12-09', time: '14:00' });
	item(h, 'itm_allday000001', 'Pay rent', { date: '2026-12-09' });
	item(h, 'itm_slipped00001', 'Late thing', { date: '2026-12-01' });
	item(h, 'itm_undated00001', 'Some day');
	item(h, 'itm_undatedb0001', 'Some day, planned');
	item(h, 'itm_private00001', 'Secret biopsy', { private: 1, date: '2026-12-10', type: 'Dating' });
	item(h, 'itm_step00000001', 'A step', { parent_id: 'itm_dated0000001' });
	item(h, 'itm_repeat000001', 'Lecture', { date: '2026-12-04', time: '09:00', rrule: 'FREQ=WEEKLY;BYDAY=FR', type: 'Work' }); // prettier-ignore
	item(h, 'itm_gone00000001', 'Deleted one', { date: '2026-12-09', deleted_at: '2026-12-05T00:00:00Z', deleted_batch: 'del_item' }); // prettier-ignore
	item(h, 'itm_gone00000002', 'Deleted, block alive', { deleted_at: '2026-12-05T00:00:00Z', deleted_batch: 'del_item2' }); // prettier-ignore

	block(h, 'blk_linked0000001', 'Essay', '2026-12-09T01:00', { item_id: 'itm_dated0000001' });
	block(h, 'blk_linked0000002', 'Write intro', '2026-12-09T03:00', {
		item_id: 'itm_dated0000001',
		status: 'done',
	});
	block(h, 'blk_linked0000003', 'Some day, planned', '2026-12-10T03:00', { item_id: 'itm_undatedb0001' });
	block(h, 'blk_linked0000004', 'Secret biopsy', '2026-12-10T04:00', { item_id: 'itm_private00001' });
	block(h, 'blk_linked0000005', 'A step', '2026-12-10T05:00', { item_id: 'itm_step00000001' });
	block(h, 'blk_linked0000006', 'Lecture', '2026-12-04T01:00', { item_id: 'itm_repeat000001', rrule: 'FREQ=WEEKLY;BYDAY=FR' }); // prettier-ignore
	block(h, 'blk_linked0000007', 'Deleted one', '2026-12-09T06:00', { item_id: 'itm_gone00000001', deleted_at: '2026-12-05T00:00:00Z', deleted_batch: 'del_item' }); // prettier-ignore
	block(h, 'blk_linked0000008', 'Deleted, block alive', '2026-12-09T07:00', { item_id: 'itm_gone00000002' });

	block(h, 'blk_simple00000001', 'Gym', '2026-12-09T10:00', { type: 'Hobby' });
	block(h, 'blk_done0000000001', 'Nap', '2026-12-09T05:00', { status: 'done' });
	block(h, 'blk_series00000001', 'Run', '2026-12-02T23:00', { type: 'Hobby', rrule: 'FREQ=WEEKLY;BYDAY=TH', exdates: '["2026-12-10"]' }); // prettier-ignore
	block(h, 'blk_detached000001', 'Run', '2026-12-11T00:00', { type: 'Hobby', status: 'doing' });
	block(h, 'blk_trashed0000001', 'Old plan', '2026-12-09T08:00', { type: 'Work', deleted_at: '2026-12-08T00:00:00Z', deleted_batch: 'del_block' }); // prettier-ignore
	block(h, 'blk_nobatch0000001', 'Lost', '2026-12-09T08:30', { deleted_at: '2026-12-08T00:00:00Z' });
	block(h, 'blk_long0000000001', L200, '2026-12-11T08:00');
	block(h, 'blk_huge0000000001', L350, '2026-12-11T09:00');
	block(h, 'blk_empty000000001', '', '2026-12-11T10:00');
	block(h, 'blk_umlaut00000001', 'Übung für Ärzte 🦆 "quoted" \'single\'', '2026-12-11T11:00');
	block(h, 'blk_gonetype000001', 'Ghost type', '2026-12-09T12:00', { type: 'ity_gone' });
	block(h, 'blk_notype00000001', 'No type', '2026-12-09T13:00');
	block(h, 'blk_noowner0000001', 'No editor', '2026-12-09T14:00', { updated_by: null });
	block(h, 'blk_multiday000001', 'Trip', '2026-12-08T20:00', {
		end_at: '2026-12-10T02:00:00Z',
		type: 'Event',
	});
	block(h, 'blk_partner0000001', 'Her yoga', '2026-12-09T09:00', { calendar_id: 'cal_b', updated_by: B });

	for (const [id, type, source] of [
		['rem_block', 'planner_block', 'blk_simple00000001'],
		['rem_series', 'planner_block', 'blk_series00000001'],
		['rem_item', 'planner_item', 'itm_dated0000001'],
	] as const)
		insert(h, 'reminders', { id, owner_id: A, source_type: type, source_id: source, rule_kind: 'absolute', at_time: '2026-12-20T00:00:00Z', due_at: '2026-12-20T00:00:00Z', status: 'scheduled', created_at: Z, updated_at: Z }); // prettier-ignore

	// undo entries written by 4.1: a loose block just added, and an item just renamed
	const row = (t: string, id: string) => h.sqlite.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id) as Row;
	for (const [id, rows] of [
		['und_block', [{ t: 'blocks', id: 'blk_simple00000001', before: null, after: row('blocks', 'blk_simple00000001') }]], // prettier-ignore
		['und_item', [{ t: 'items', id: 'itm_allday000001', before: { ...row('items', 'itm_allday000001'), title: 'Rent' }, after: row('items', 'itm_allday000001') }]], // prettier-ignore
	] as const)
		insert(h, 'undo_actions', { id, user_id: A, label: id, rows: JSON.stringify(rows), created_at: '2026-12-09T01:59:00Z', expires_at: '2026-12-09T13:00:00Z' }); // prettier-ignore
}

/** every row of every table, as stored, in table order (new rows come last) */
function dump(h: Handle): Record<string, Row[]> {
	const names = h.sqlite
		.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' ORDER BY name`,
		) // prettier-ignore
		.all() as { name: string }[];
	return Object.fromEntries(names.map(({ name }) => [name, h.sqlite.prepare(`SELECT * FROM "${name}"`).all() as Row[]])); // prettier-ignore
}

/** an old (0012) database file with the seed in it */
function oldDb(name: string): { h: Handle; file: string } {
	mkdirSync(join(tmp, name)); // its own folder: the frozen clock gives every backup the same name
	const file = join(tmp, name, 'app.db');
	const h = openDb(file);
	migrateDb(h, folder('upto12', 13));
	seed(h);
	return { h, file };
}

const suffix = (id: string) => id.slice(4);

/** what the migration may and must change, against a dump taken before */
function expectOnlyNewThings(before: Record<string, Row[]>, after: Record<string, Row[]>) {
	expect(Object.keys(after)).toEqual(Object.keys(before));
	for (const [table, rows] of Object.entries(before)) {
		const now = after[table] as Row[];
		if (table !== 'items') expect(now.length, table).toBe(rows.length);
		rows.forEach((old, i) => {
			const cur = now[i] as Row;
			const expected = { ...old };
			if (table === 'blocks' && LOOSE.includes(old.id as string)) expected.item_id = `itm_${suffix(old.id as string)}`; // prettier-ignore
			if (table === 'items') expected.page_id = null;
			if (table === 'users') Object.assign(expected, { week_start: null, features_json: null }); // 0014, 0015
			expect(cur, `${table} row ${i}`).toEqual(expected);
		});
	}
}

describe('migration 0013', () => {
	it('keeps every value of every row and gives each loose block its item', () => {
		const { h } = oldDb('plain');
		const before = dump(h);
		migrateDb(h);
		const after = dump(h);
		expectOnlyNewThings(before, after);

		const made = (after.items as Row[]).slice((before.items as Row[]).length);
		expect(made.map((i) => i.id).sort()).toEqual(LOOSE.map((id) => `itm_${suffix(id)}`).sort());
		for (const i of made) {
			const b = (before.blocks as Row[]).find((x) => `itm_${suffix(x.id as string)}` === i.id) as Row;
			const label = b.label as string;
			expect(i).toMatchObject({
				calendar_id: b.calendar_id,
				title: label === '' ? 'Block' : label.slice(0, 300),
				type: b.type,
				status: b.status,
				date: null,
				time: null,
				end_date: null,
				rrule: null,
				exdates: null,
				parent_id: null,
				page_id: null,
				private: 0,
				notes: null,
				created_at: b.created_at,
				updated_at: b.updated_at,
				created_by: b.updated_by,
				updated_by: b.updated_by,
				deleted_at: b.deleted_at,
				deleted_batch: b.deleted_batch,
			});
		}
		expect((after.blocks as Row[]).filter((b) => b.item_id === null)).toEqual([]);
		expect(h.sqlite.pragma('foreign_key_check')).toEqual([]);
		expect(h.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');

		migrateDb(h); // the next start: nothing left to do
		expect(dump(h)).toEqual(after);
		h.sqlite.close();
	});

	it('scripts/compare-db.mjs accepts the update and nothing else', () => {
		const { h, file } = oldDb('compare');
		item(h, 'itm_simple00000001', 'Someone else'); // the 'blk' tail is allowed too
		h.sqlite.pragma('wal_checkpoint(TRUNCATE)');
		const old = `${file}.old`;
		copyFileSync(file, old);
		migrateDb(h);
		const compare = () =>
			spawnSync(process.execPath, ['scripts/compare-db.mjs', old, file], { encoding: 'utf8' });
		expect(compare().stdout).toContain('OK');
		expect(compare().status).toBe(0);

		const tamper: [string, RegExp][] = [
			["UPDATE blocks SET label = 'Gim' WHERE id = 'blk_simple00000001'", /blocks.*blk_simple00000001.*label/],
			["UPDATE blocks SET item_id = 'itm_dated0000001' WHERE id = 'blk_done0000000001'", /blk_done0000000001.*item_id/],
			["UPDATE items SET title = 'Essay 2' WHERE id = 'itm_dated0000001'", /items.*itm_dated0000001.*title/],
			["UPDATE items SET title = 'Napp' WHERE id = 'itm_done0000000001'", /itm_done0000000001.*title/],
			["UPDATE items SET date = '2026-12-09' WHERE id = 'itm_umlaut00000001'", /itm_umlaut00000001.*date/],
			["INSERT INTO items (id, calendar_id, title, created_at, updated_at) VALUES ('itm_extra', 'cal_a', 'x', 'a', 'a')", /itm_extra/],
			["DELETE FROM reminders WHERE id = 'rem_block'", /reminders.*missing.*rem_block/],
			['DROP INDEX reminders_due', /reminders_due/],
		]; // prettier-ignore
		for (const [sql, message] of tamper) {
			h.sqlite.exec('SAVEPOINT t');
			h.sqlite.exec(sql);
			h.sqlite.exec('RELEASE t');
			h.sqlite.pragma('wal_checkpoint(TRUNCATE)');
			const r = compare();
			expect(r.status, sql).toBe(1);
			expect(r.stdout, sql).toMatch(message);
		}
		h.sqlite.close();
	}, 60_000); // starts node once per difference

	it('a taken item id does not stop the update', () => {
		const { h } = oldDb('taken');
		item(h, 'itm_simple00000001', 'Someone else');
		migrateDb(h);
		const id = h.sqlite.prepare("SELECT item_id FROM blocks WHERE id = 'blk_simple00000001'").get();
		expect(id).toEqual({ item_id: 'itm_simple00000001blk' });
		expect(h.sqlite.prepare("SELECT title FROM items WHERE id = 'itm_simple00000001'").get()).toEqual({ title: 'Someone else' }); // prettier-ignore
		h.sqlite.close();
	});

	it('cut off in the middle it leaves the old database whole, and the next start finishes', () => {
		const { h, file } = oldDb('cut');
		const before = dump(h);
		h.sqlite.close();

		// every statement of 0013 has run, then the process fails: nothing of it may stay
		const broken = folder(
			'broken',
			undefined,
			(sql) => `${sql}\n--> statement-breakpoint\nSELECT no_such_function();`,
		);
		const h2 = openDb(file);
		expect(() => migrateDb(h2, broken)).toThrow(/no_such_function/);
		expect(dump(h2)).toEqual(before);
		expect(h2.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({ n: 13 });
		h2.sqlite.close();

		vi.setSystemTime(new Date(NOW.getTime() + 60_000));
		const h3 = openDb(file);
		migrateDb(h3);
		expectOnlyNewThings(before, dump(h3));
		h3.sqlite.close();
	});

	it('an undo entry from before the update never half-applies', () => {
		const { h } = oldDb('undo');
		migrateDb(h);
		const before = dump(h);
		// the block's row changed (it has an item now): refused, nothing written
		expect(() => undo(A, 'und_block')).toThrow(/changed since/);
		expect({ ...dump(h), undo_actions: [] }).toEqual({ ...before, undo_actions: [] });
		// an item entry still works: the new empty column is not a change
		undo(A, 'und_item');
		expect(items.getOwn(A, 'itm_allday000001')?.title).toBe('Rent');
		h.sqlite.close();
	});
});

// ---------- nothing looks different ----------

type Me = App.SafeUser;
const me = (id: string): Me => usersRepo.safe(usersRepo.byId(id) as usersRepo.UserRow);
const run = (load: unknown, user: Me, query = '') =>
	(load as (e: unknown) => Record<string, unknown>)({ locals: { user }, url: new URL(`http://x/${query}`) });

/** the same block shows the same colour and opens or does not open: only the new link to its own item is new */
function plain(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(plain);
	if (!v || typeof v !== 'object') return v;
	const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
	if (!('startAt' in o) || !('itemType' in o)) return o;
	const { type, itemType, itemId, ...rest } = o;
	delete rest.itemDated;
	const loose = LOOSE.includes(String(o.id).split('@')[0] as string);
	// a partner reads the item's title: one that could not hold the whole label (imports only) is the one change
	if (rest.theirs && ['blk_huge0000000001', 'blk_empty000000001'].includes(o.id as string)) delete rest.label;
	return { ...rest, shownType: itemType ?? type, ...(loose ? {} : { itemId }) };
}

function views() {
	const a = me(A);
	const b = me(B);
	const [from, to] = ['2026-11-30', '2027-01-11'];
	const feed = agenda(a, '2026-11-09', '2027-01-15', { maxDays: 400 }).items;
	const series = [...new Set(feed.map((i) => i.seriesId ?? i.id))];
	const blockMin = blocks.earliestLength(series);
	const days = ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
	return plain({
		own: getCalendar(a, from, to),
		partnerBusy: getCalendar(b, from, to),
		agenda: agenda(a, from, to),
		home: days.map((d) => run(homeLoad, a, `?d=${d}`)),
		today: days.map((d) => run(todayLoad, a, `?d=${d}`)),
		week: run(weekLoad, a),
		print: run(printLoad, a),
		trash: run(trashLoad, a),
		digest: days.map((d) => [digestCounts(a, d), digestText(a, d)]),
		feed: buildIcs({ timezone: a.timezone, rows: feed, notes: items.notesFor(series), blockMin: (id) => blockMin.get(id) }), // prettier-ignore
		slipped: items.slipped(A, '2026-12-09'),
		due: days.map((d) => items.dueOn(A, d).map((i) => i.id)),
		unscheduled: items.unscheduled(A).map((i) => i.id),
		unblocked: items.allDayUnblocked(A, from, to).map((i) => i.id),
		types: itemTypes.listWithUse(A).map((t) => [t.key, t.used]),
		reminders: [
			reminderList(A, 'planner_block', 'blk_simple00000001'),
			reminderList(A, 'planner_item', 'itm_dated0000001'),
			absoluteInRange(A, 'itm_dated0000001', from, to),
		],
	});
}

describe('nothing looks different', () => {
	it('owner and partner get the same answers before and after', () => {
		const { h } = oldDb('views');
		// the new code needs the new columns to read at all: add them alone, then take the answers
		h.sqlite.exec('ALTER TABLE items ADD page_id text REFERENCES pages(id) ON DELETE SET NULL');
		h.sqlite.exec('ALTER TABLE users ADD week_start text'); // and 0014's
		h.sqlite.exec('ALTER TABLE users ADD features_json text DEFAULT NULL');
		const grant = (hidden: string, types: string) => h.sqlite.prepare('UPDATE grants SET hidden_as = ?, visible_types = ?').run(hidden, types); // prettier-ignore
		const modes: [string, string][] = [
			['busy', '["Work","Hobby","Blocks"]'],
			['none', '["Work","Hobby","Blocks"]'],
			['busy', '["None","Blocks"]'],
			['none', '["None","Blocks"]'],
			['busy', '["Work"]'],
		];
		const take = () => modes.map(([hidden, types]) => (grant(hidden, types), views()));
		const before = take();
		h.sqlite.exec('ALTER TABLE items DROP COLUMN page_id');
		h.sqlite.exec('ALTER TABLE users DROP COLUMN week_start');
		h.sqlite.exec('ALTER TABLE users DROP COLUMN features_json');
		migrateDb(h);
		expect(h.sqlite.prepare('SELECT count(*) AS n FROM blocks WHERE item_id IS NULL').get()).toEqual({
			n: 0,
		});
		expect(take()).toEqual(before);
		h.sqlite.close();
	}, 60_000);
});
