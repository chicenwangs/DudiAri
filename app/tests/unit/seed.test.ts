import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { importSeed, ORDER } from '../../src/lib/server/seed';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import { handle } from '../../src/lib/server/db';

const Z = '2026-01-01T00:00:00Z';
const O = 'usr_jeremy';
const C = 'cal_jeremy_main';

function fixture(over: Partial<Record<string, unknown[]>> = {}) {
	const d = mkdtempSync(join(tmpdir(), 'seed-'));
	const data: Record<string, unknown[]> = {
		items: [
			{
				id: 'itm_000000000001',
				calendar_id: C,
				title: 'DS Quiz',
				type: 'Exam',
				status: 'todo',
				date: '2026-11-13',
				time: null,
				end_date: null,
				course_id: 'crs_aaaaaaaaaaaa',
				parent_id: null,
				notes: 'ch 3',
				private: false,
				created_at: Z,
				updated_at: Z,
				started_at: null,
				completed_at: null,
				source: 'notion',
			},
			{
				id: 'itm_000000000002',
				calendar_id: C,
				title: 'Her Birthday',
				type: 'Dating',
				status: 'todo',
				date: null,
				time: null,
				end_date: null,
				course_id: null,
				parent_id: null,
				notes: null,
				private: false,
				created_at: Z,
				updated_at: Z,
				started_at: null,
				completed_at: null,
				source: 'notion',
			},
		],
		blocks: [
			{
				id: 'blk_000000000001',
				calendar_id: C,
				item_id: null,
				label: 'Gym',
				type: null,
				start_at: '2026-11-06T00:00:00Z',
				end_at: '2026-11-06T01:00:00Z',
				status: 'todo',
				created_at: Z,
				updated_at: Z,
			},
		],
		workout_split: [
			{
				id: 'wsp_000000000001',
				owner_id: O,
				weekday: 1,
				exercise: 'Bench',
				sort: 0,
				current_kg: 40,
				current_effort: 'moderate',
				legacy_weeks: { week1: { kg: 35, effort: null } },
			},
		],
		places: [
			{
				id: 'plc_000000000001',
				owner_id: O,
				name: 'Cafe Bujang',
				city: 'Kuching',
				areas: [],
				cuisines: ['Local'],
				open_when: ['Night'],
				closed_on: ['Mon'],
				halal: true,
				visited: false,
				approved: true,
				rating: null,
				notes: null,
				last_visited: null,
			},
		],
		lists: [{ id: 'lst_000000000001', owner_id: O, name: 'Watchlist', sort: 1 }],
		list_items: [
			{
				id: 'lit_000000000001',
				list_id: 'lst_000000000001',
				text: 'Dune 3',
				done: false,
				note: null,
				link: null,
				created_at: Z,
				sort: 0,
			},
		],
		people: [{ id: 'per_000000000001', owner_id: O, name: 'Neina', aliases: ['Nena'] }],
		person_facts: [
			{
				id: 'fct_000000000001',
				person_id: 'per_000000000001',
				category: 'likes',
				text: 'Matcha',
				detail: null,
				sort: 0,
			},
		],
		ideas: [
			{
				id: 'ida_000000000001',
				owner_id: O,
				channel: 'chicenwangs',
				stage: 'idea',
				text: 'vlog',
				created_at: Z,
				sort: 0,
			},
		],
		...over,
	};
	for (const t of ORDER) writeFileSync(join(d, `${t}.json`), JSON.stringify(data[t]));
	const counts = Object.fromEntries(ORDER.map((t) => [t, (data[t] ?? []).length]));
	writeFileSync(join(d, '_report.json'), JSON.stringify({ counts, warnings: ['4 stale doing'] }));
	return d;
}

let ownerId: string;
beforeEach(() => {
	freshDb();
	ownerId = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'Jeremy',
		passwordHash: 'x',
		role: 'admin',
	}).id;
});

describe('importSeed', () => {
	it('imports all + remaps owner/calendar', () => {
		const r = importSeed(fixture(), 'jeremy');
		expect(r.inserted.items).toBe(2);
		expect(r.counts.places).toBe(1);
		expect(r.counts.courses).toBeUndefined();
		const s = handle().sqlite;
		expect(
			s
				.prepare(`SELECT count(*) c FROM items i JOIN calendars c ON c.id=i.calendar_id WHERE c.owner_id=?`)
				.get(ownerId),
		).toEqual({ c: 3 }); // 2 items + the one made for the loose block
		expect(s.prepare(`SELECT owner_id FROM places`).get()).toEqual({ owner_id: ownerId });
		expect(s.prepare(`SELECT halal, open_when FROM places`).get()).toEqual({
			halal: 1,
			open_when: '["Night"]',
		});
		// v2: the index holds Keep + Pages only (old planner/places index dropped, DESIGN §9); import adds neither
		expect(s.prepare(`SELECT count(*) c FROM content_search WHERE owner_id=?`).get(ownerId)).toEqual({
			c: 0,
		});
		expect(r.warnings).toEqual(['4 stale doing']);
	});

	it('second run changes nothing; app edits kept', () => {
		const d = fixture();
		importSeed(d, 'jeremy');
		items.patch(ownerId, 'itm_000000000001', { title: 'DS Quiz (edited)' });
		const r2 = importSeed(d, 'jeremy');
		expect(r2.inserted.items).toBe(0);
		expect(items.getOwn(ownerId, 'itm_000000000001')?.title).toBe('DS Quiz (edited)');
		expect(handle().sqlite.prepare(`SELECT count(*) c FROM items`).get()).toEqual({ c: 3 }); // 2 items + the one made for the loose block
	});

	it('bad row -> fails loud with file + index, nothing written', () => {
		const d = fixture({ items: [{ id: 'itm_000000000009', title: '' }] });
		expect(() => importSeed(d, 'jeremy')).toThrow(/items\.json\[0\]/);
		expect(handle().sqlite.prepare(`SELECT count(*) c FROM places`).get()).toEqual({ c: 0 });
	});

	it('unknown owner -> error', () => {
		expect(() => importSeed(fixture(), 'nobody')).toThrow(/owner user not found/);
	});
});

function nonCollidingB(): Record<string, unknown[]> {
	return {
		items: [
			{
				id: 'itm_b00000000001',
				calendar_id: C,
				title: 'B Item',
				type: 'Work',
				status: 'todo',
				date: '2026-11-14',
				time: null,
				end_date: null,
				parent_id: null,
				notes: null,
				private: false,
				created_at: Z,
				updated_at: Z,
				started_at: null,
				completed_at: null,
				source: 'notion',
			},
		],
		blocks: [
			{
				id: 'blk_b00000000001',
				calendar_id: C,
				item_id: 'itm_b00000000001',
				label: 'B Block',
				type: null,
				start_at: '2026-11-07T00:00:00Z',
				end_at: '2026-11-07T01:00:00Z',
				status: 'todo',
				created_at: Z,
				updated_at: Z,
			},
		],
		workout_split: [
			{
				id: 'wsp_b00000000001',
				owner_id: O,
				weekday: 2,
				exercise: 'Squat',
				sort: 0,
				current_kg: 60,
				current_effort: 'light',
				legacy_weeks: null,
			},
		],
		places: [
			{
				id: 'plc_b00000000001',
				owner_id: O,
				name: 'B Cafe',
				city: 'KL',
				areas: [],
				cuisines: ['Local'],
				open_when: ['Day'],
				closed_on: [],
				halal: true,
				visited: false,
				approved: false,
				rating: null,
				notes: null,
				last_visited: null,
			},
		],
		lists: [{ id: 'lst_b00000000001', owner_id: O, name: 'B List', sort: 1 }],
		list_items: [
			{
				id: 'lit_b00000000001',
				list_id: 'lst_b00000000001',
				text: 'B Entry',
				done: false,
				note: null,
				link: null,
				created_at: Z,
				sort: 0,
			},
		],
		people: [{ id: 'per_b00000000001', owner_id: O, name: 'B Person', aliases: [] }],
		person_facts: [
			{
				id: 'fct_b00000000001',
				person_id: 'per_b00000000001',
				category: 'likes',
				text: 'Tea',
				detail: null,
				sort: 0,
			},
		],
		ideas: [
			{
				id: 'ida_b00000000001',
				owner_id: O,
				channel: 'bchan',
				stage: 'idea',
				text: 'b idea',
				created_at: Z,
				sort: 0,
			},
		],
	};
}

function countsForOwner(userId: string) {
	const s = handle().sqlite;
	const n = (sql: string) => (s.prepare(sql).get(userId) as { c: number }).c;
	return {
		items: n(`SELECT count(*) c FROM items i JOIN calendars c ON c.id = i.calendar_id WHERE c.owner_id = ?`),
		blocks: n(
			`SELECT count(*) c FROM blocks b JOIN calendars c ON c.id = b.calendar_id WHERE c.owner_id = ?`,
		),
		workout_split: n(`SELECT count(*) c FROM workout_split WHERE owner_id = ?`),
		places: n(`SELECT count(*) c FROM places WHERE owner_id = ?`),
		lists: n(`SELECT count(*) c FROM lists WHERE owner_id = ?`),
		list_items: n(
			`SELECT count(*) c FROM list_items li JOIN lists l ON l.id = li.list_id WHERE l.owner_id = ?`,
		),
		people: n(`SELECT count(*) c FROM people WHERE owner_id = ?`),
		person_facts: n(
			`SELECT count(*) c FROM person_facts pf JOIN people p ON p.id = pf.person_id WHERE p.owner_id = ?`,
		),
		ideas: n(`SELECT count(*) c FROM ideas WHERE owner_id = ?`),
	};
}

const ZERO_COUNTS = {
	items: 0,
	blocks: 0,
	workout_split: 0,
	places: 0,
	lists: 0,
	list_items: 0,
	people: 0,
	person_facts: 0,
	ideas: 0,
};

describe('importSeed cross-account isolation', () => {
	let secondId: string;

	beforeEach(() => {
		secondId = usersRepo.createWithCalendar({
			username: 'second',
			displayName: 'Second',
			passwordHash: 'y',
			role: 'member',
		}).id;
		importSeed(fixture(), 'jeremy');
	});

	const idCollisions: Array<{ table: (typeof ORDER)[number]; collidingId: string }> = [
		{ table: 'items', collidingId: 'itm_000000000001' },
		{ table: 'blocks', collidingId: 'blk_000000000001' },
		{ table: 'workout_split', collidingId: 'wsp_000000000001' },
		{ table: 'places', collidingId: 'plc_000000000001' },
		{ table: 'lists', collidingId: 'lst_000000000001' },
		{ table: 'list_items', collidingId: 'lit_000000000001' },
		{ table: 'people', collidingId: 'per_000000000001' },
		{ table: 'person_facts', collidingId: 'fct_000000000001' },
		{ table: 'ideas', collidingId: 'ida_000000000001' },
	];

	for (const { table, collidingId } of idCollisions) {
		it(`rejects colliding ${table} id for another account without partial inserts`, () => {
			const beforeA = countsForOwner(ownerId);
			const seedB = nonCollidingB();
			const rows = seedB[table] as Record<string, unknown>[];
			rows[0] = { ...rows[0], id: collidingId };
			// when testing child tables, ensure list_items/person_facts keep Account B's parent id
			// so only the child row id collides with Account A
			expect(() => importSeed(fixture(seedB), 'second')).toThrow(
				`This seed was already imported into another account (${table} ${collidingId}).`,
			);
			expect(countsForOwner(secondId)).toEqual(ZERO_COUNTS);
			expect(countsForOwner(ownerId)).toEqual(beforeA);
		});
	}

	it('rejects list_items referencing another account list even with a new child id', () => {
		const beforeA = countsForOwner(ownerId);
		const seedB = nonCollidingB();
		const rows = seedB.list_items as Record<string, unknown>[];
		rows[0] = { ...rows[0], id: 'lit_b00000000009', list_id: 'lst_000000000001' };
		expect(() => importSeed(fixture(seedB), 'second')).toThrow(
			'This seed was already imported into another account (lists lst_000000000001).',
		);
		expect(countsForOwner(secondId)).toEqual(ZERO_COUNTS);
		expect(countsForOwner(ownerId)).toEqual(beforeA);
	});

	it('rejects person_facts referencing another account person even with a new child id', () => {
		const beforeA = countsForOwner(ownerId);
		const seedB = nonCollidingB();
		const rows = seedB.person_facts as Record<string, unknown>[];
		rows[0] = { ...rows[0], id: 'fct_b00000000009', person_id: 'per_000000000001' };
		expect(() => importSeed(fixture(seedB), 'second')).toThrow(
			'This seed was already imported into another account (people per_000000000001).',
		);
		expect(countsForOwner(secondId)).toEqual(ZERO_COUNTS);
		expect(countsForOwner(ownerId)).toEqual(beforeA);
	});

	it('allows idempotent re-import into the same account across all 9 tables', () => {
		const r = importSeed(fixture(), 'jeremy');
		for (const t of ORDER) expect(r.inserted[t]).toBe(0);
		expect(r.counts).toEqual({
			items: 2,
			blocks: 1,
			workout_split: 1,
			places: 1,
			lists: 1,
			list_items: 1,
			people: 1,
			person_facts: 1,
			ideas: 1,
		});
		expect(countsForOwner(secondId)).toEqual(ZERO_COUNTS);
	});

	it('allows fresh import into another account with non-colliding ids', () => {
		const beforeA = countsForOwner(ownerId);
		const r = importSeed(fixture(nonCollidingB()), 'second');
		for (const t of ORDER) {
			expect(r.inserted[t]).toBe(1);
			expect(r.counts[t]).toBe(1);
		}
		expect(countsForOwner(secondId)).toEqual({
			items: 1,
			blocks: 1,
			workout_split: 1,
			places: 1,
			lists: 1,
			list_items: 1,
			people: 1,
			person_facts: 1,
			ideas: 1,
		});
		expect(countsForOwner(ownerId)).toEqual(beforeA);
	});
});
