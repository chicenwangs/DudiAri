// FEATURES PG-DB / PG-RECORDS / PG-SORTFILTER: PAGE-010..014, 021 (server side) + D-19.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import {
	checkValue,
	isEmptyValue,
	isValidFilter,
	reconcileOptions,
	uniqueOptions,
} from '../../src/lib/dbvalues';
import { handle } from '../../src/lib/server/db';

let me: string;
let other: string;
beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});
const prop = (dbId: string, name: string, type: Parameters<typeof dbs.addProp>[2]['type'], options?: string[]) =>
	dbs.addProp(me, dbId, dbs.propCreateSchema.parse({ name, type, config: options ? { options: options.map((l, i) => ({ id: `o${i}`, label: l, color: 'work' })) } : {} })); // prettier-ignore
const titles = (d: ReturnType<typeof dbs.get>) => {
	const t = d.props.find((p) => p.type === 'title')?.id ?? '';
	return d.rows.map((r) => r.values[t]);
};

describe('Databases', () => {
	it('PAGE-011: new database gets a Title property and a table view, on its own page', () => {
		const { id, pageId } = dbs.create(me, { pageId: null, title: 'Workouts' });
		const d = dbs.get(me, id);
		expect(d.props.map((p) => p.type)).toEqual(['title']);
		expect(d.views.map((v) => v.type)).toEqual(['table']);
		expect(pages.get(me, pageId).doc.content).toEqual([{ type: 'database', attrs: { databaseId: id } }]);
	});

	it('PAGE-012/013: number rejects text; records keep their values', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const kg = prop(id, 'kg', 'number');
		const r = dbs.addRecord(me, id);
		expect(() => dbs.setValues(me, r.id, { [kg.id]: 'heavy' })).toThrow(/kg: Number/);
		dbs.setValues(me, r.id, { [kg.id]: '62.5' });
		expect(dbs.get(me, id).rows[0]?.values[kg.id]).toBe(62.5);
		expect(checkValue('url', 'javascript:alert(1)').ok).toBe(false);
		expect(checkValue('date', '2026-02-30').ok).toBe(false);
	});

	it('PAGE-014: sort + filter are correct and stay on the view', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const d0 = dbs.get(me, id);
		const t = d0.props[0]?.id as string;
		const kg = prop(id, 'kg', 'number');
		const day = prop(id, 'Day', 'select', ['Push', 'Pull']);
		for (const [n, w, s] of [['Bench', 60, 'o0'], ['Row', 50, 'o1'], ['Press', 40, 'o0'], ['Curl', null, 'o1']] as const)
			dbs.addRecord(me, id, { [t]: n, [kg.id]: w, [day.id]: s });
		dbs.patchView(me, d0.viewId, { config: { sort: { prop: kg.id, dir: 'desc' } } });
		expect(titles(dbs.get(me, id))).toEqual(['Bench', 'Row', 'Press', 'Curl']); // empty last
		dbs.patchView(me, d0.viewId, { config: { sort: { prop: kg.id, dir: 'asc' }, filters: [{ prop: day.id, op: 'is', value: 'o0' }] } });
		expect(titles(dbs.get(me, id))).toEqual(['Press', 'Bench']);
		dbs.patchView(me, d0.viewId, { config: { conj: 'or', filters: [{ prop: kg.id, op: 'gt', value: 55 }, { prop: kg.id, op: 'is_empty' }] } });
		expect(titles(dbs.get(me, id)).sort()).toEqual(['Bench', 'Curl']);
		expect(() => dbs.patchView(me, d0.viewId, { config: { filters: [{ prop: kg.id, op: 'contains', value: 'x' }] } })).toThrow(/does not fit/);
	}); // prettier-ignore

	it('#172 a new record past the 500-row window returns its values', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const t = dbs.get(me, id).props[0]?.id as string;
		for (let i = 0; i < 500; i++) dbs.addRecord(me, id);
		expect(dbs.addRecord(me, id, { [t]: 'Press' }).values).toEqual({ [t]: 'Press' });
	});

	it('PAGE-015: record opens as a page (same identity every time); title syncs both ways; not in the sidebar', () => {
		const { id, pageId } = dbs.create(me, { pageId: null, title: 'W' });
		const t = dbs.get(me, id).props[0]?.id as string;
		const r = dbs.addRecord(me, id, { [t]: 'Leg day' });
		const p1 = dbs.recordPage(me, r.id);
		expect(dbs.recordPage(me, r.id)).toBe(p1);
		expect(pages.get(me, p1).title).toBe('Leg day');
		expect(pages.get(me, p1).parentId).toBe(pageId);
		dbs.setValues(me, r.id, { [t]: 'Legs' });
		expect(pages.get(me, p1).title).toBe('Legs');
		dbs.syncTitleFromPage(p1, 'Squats');
		expect(dbs.get(me, id).rows[0]?.values[t]).toBe('Squats');
		expect(pages.tree(me).map((n) => n.id)).not.toContain(p1);
		dbs.deleteRecord(me, r.id);
		expect(() => pages.get(me, p1)).toThrow(/Not found/); // in Trash with the record
	});

	it('D-19: type change that breaks values needs confirm; values kept + flagged, never rewritten', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const note = prop(id, 'Note', 'text');
		const r = dbs.addRecord(me, id, { [note.id]: 'heavy' });
		expect(() => dbs.patchProp(me, note.id, { type: 'number' })).toThrow(/1 value won't fit/);
		dbs.patchProp(me, note.id, { type: 'number', confirm: true });
		const row = dbs.get(me, id).rows[0];
		expect(row?.values[note.id]).toBe('heavy');
		expect(row?.invalid).toEqual([note.id]);
		expect(() => dbs.deleteProp(me, note.id, false)).toThrow(/removes 1 value/);
		dbs.deleteProp(me, note.id, true);
		expect(dbs.get(me, id).props).toHaveLength(1);
		expect(() => dbs.deleteProp(me, dbs.get(me, id).props[0]?.id as string, true)).toThrow(/title property/);
		void r;
	});

	it('PAGE-021: a workout tracker is buildable (props of every kind, one record per set)', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'Workout log' });
		const t = dbs.get(me, id).props[0]?.id as string;
		const ps = {
			date: prop(id, 'Date', 'date'),
			kg: prop(id, 'kg', 'number'),
			reps: prop(id, 'Reps', 'number'),
			effort: prop(id, 'Effort', 'select', ['light', 'moderate', 'heavy']),
			tags: prop(id, 'Muscles', 'multi_select', ['chest', 'triceps', 'back']),
			pr: prop(id, 'PR', 'checkbox'),
			video: prop(id, 'Form video', 'url'),
			notes: prop(id, 'Notes', 'text'),
		};
		dbs.addRecord(me, id, { [t]: 'Bench', [ps.date.id]: '2026-11-13', [ps.kg.id]: 62.5, [ps.reps.id]: 5, [ps.effort.id]: 'o2', [ps.tags.id]: ['o0', 'o1', 'o0'], [ps.pr.id]: true, [ps.video.id]: 'https://example.com/v', [ps.notes.id]: 'felt good' }); // prettier-ignore
		const row = dbs.get(me, id).rows[0];
		expect(row?.values[ps.tags.id]).toEqual(['o0', 'o1']); // deduped
		expect(row?.invalid).toBeUndefined();
	});

	it('card 25: rows carry the record page icon and cover; a record without a page says null', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const r = dbs.addRecord(me, id);
		expect(dbs.get(me, id).rows[0]).toMatchObject({ icon: null, coverId: null });
		const p = dbs.recordPage(me, r.id);
		pages.update(me, p, { icon: '🍿' });
		expect(dbs.get(me, id).rows[0]?.icon).toBe('🍿');
	});

	it('card 26: with the default Table view deleted, the remaining view opens the database', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'D' });
		const table = dbs.get(me, id).viewId;
		const gallery = dbs.addView(me, id, 'Gallery', 'gallery');
		dbs.deleteView(me, table);
		const d = dbs.get(me, id); // no viewId: the server picks the first by position
		expect(d.views.map((v) => v.type)).toEqual(['gallery']);
		expect(d.viewId).toBe(gallery.id);
	});

	it("someone else can't read or write my database, records or views", () => {
		const { id } = dbs.create(me, { pageId: null, title: 'W' });
		const r = dbs.addRecord(me, id);
		const v = dbs.get(me, id).viewId;
		expect(() => dbs.get(other, id)).toThrow(/Not found/);
		expect(() => dbs.setValues(other, r.id, {})).toThrow(/Not found/);
		expect(() => dbs.recordPage(other, r.id)).toThrow(/Not found/);
		expect(() => dbs.patchView(other, v, { name: 'x' })).toThrow(/Not found/);
		expect(() => dbs.create(other, { pageId: dbs.get(me, id).pageId, title: 'x' })).toThrow(/Not found/);
	});

	it('stale record revision returns 409 conflict unless sent values already match (#620)', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'ConflictDB' });
		const titleProp = dbs.get(me, id).props[0]?.id ?? '';
		const r = dbs.addRecord(me, id, { [titleProp]: 'A' });
		dbs.setValues(me, r.id, { [titleProp]: 'B' }, r.revision);
		// lost-reply retry with the exact same value succeeds idempotently
		expect(dbs.setValues(me, r.id, { [titleProp]: 'B' }, r.revision)).toEqual({ [titleProp]: 'B' });
		// a different value with stale revision still conflicts
		expect(() => dbs.setValues(me, r.id, { [titleProp]: 'C' }, r.revision)).toThrow(/Changed elsewhere/);
		expect(dbs.getRecord(me, r.id).row.values[titleProp]).toBe('B');
	});

	it('patchView merges partial configs and drops stale dateProp on unrelated filter saves (#633)', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'MergeDB' });
		const titleProp = dbs.get(me, id).props[0]?.id ?? '';
		const dprop = prop(id, 'When', 'date');
		const cal = dbs.addView(me, id, 'Cal', 'calendar');
		dbs.patchView(me, cal.id, {
			config: { dateProp: dprop.id, filters: [{ prop: titleProp, op: 'is_empty' }] },
		});
		// concurrent hidden save preserves existing filters
		dbs.patchView(me, cal.id, { config: { hidden: [dprop.id] } });
		const cfg1 = dbs.get(me, id, { viewId: cal.id }).views.find((v) => v.id === cal.id)?.config;
		expect(cfg1?.filters).toHaveLength(1);
		expect(cfg1?.hidden).toEqual([dprop.id]);
		// retyping the date column must not block a subsequent filter save
		dbs.patchProp(me, dprop.id, { type: 'text', confirm: true });
		dbs.patchView(me, cal.id, { config: { filters: [] } });
		const cfg2 = dbs.get(me, id, { viewId: cal.id }).views.find((v) => v.id === cal.id)?.config;
		expect(cfg2?.dateProp).toBeUndefined();
		expect(cfg2?.filters).toEqual([]);
	});

	it('#752: deleting or retyping groupBy, sort, cardProps, filters, hidden, or order does not block unrelated view saves', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'StaleViewDB' });
		const titleProp = dbs.get(me, id).props[0]?.id ?? '';
		const status = prop(id, 'Status', 'select', ['To do', 'Done']);
		const rank = prop(id, 'Rank', 'number');
		const note = prop(id, 'Note', 'text');
		const board = dbs.addView(me, id, 'Board', 'board');
		dbs.patchView(me, board.id, {
			config: {
				groupBy: status.id,
				sort: { prop: rank.id, dir: 'asc' },
				cardProps: [note.id, rank.id],
				filters: [{ prop: rank.id, op: 'gt', value: 0 }],
				hidden: [note.id],
				order: [titleProp, status.id, rank.id, note.id],
			},
		});
		// delete grouped-by, sorted-by, cardProps, filtered, hidden, ordered columns
		dbs.deleteProp(me, status.id, true);
		dbs.deleteProp(me, rank.id, true);
		dbs.deleteProp(me, note.id, true);
		// an unrelated save must succeed and prune every stale reference
		dbs.patchView(me, board.id, { config: { sort: { prop: titleProp, dir: 'desc' } } });
		const after = dbs.get(me, id, { viewId: board.id }).views.find((v) => v.id === board.id)?.config;
		expect(after?.groupBy).toBeUndefined();
		expect(after?.cardProps).toEqual([]);
		expect(after?.filters).toEqual([]);
		expect(after?.hidden).toEqual([]);
		expect(after?.order).toEqual([titleProp]);
		expect(after?.sort).toEqual({ prop: titleProp, dir: 'desc' });
		// deleting the sorted-by column itself: an unrelated hidden save still succeeds
		const extra = prop(id, 'Extra', 'text');
		dbs.patchView(me, board.id, { config: { sort: { prop: extra.id, dir: 'asc' } } });
		dbs.deleteProp(me, extra.id, true);
		dbs.patchView(me, board.id, { config: { conj: 'or' } });
		const after2 = dbs.get(me, id, { viewId: board.id }).views.find((v) => v.id === board.id)?.config;
		expect(after2?.sort).toBeUndefined();
		expect(after2?.conj).toBe('or');
		// explicitly sending an invalid groupBy or sort still fails with 400
		expect(() => dbs.patchView(me, board.id, { config: { groupBy: 'missing' } })).toThrow(
			/Board groups by a select property/,
		);
		expect(() => dbs.patchView(me, board.id, { config: { sort: { prop: 'missing', dir: 'asc' } } })).toThrow(
			/unknown sort property/,
		);
	});

	it('D-X164-2: propCreateSchema and propPatchSchema reject duplicate option ids', () => {
		const dup = {
			options: [
				{ id: 'dup1', label: 'Alpha', color: 'work' },
				{ id: 'dup1', label: 'Beta', color: 'hobby' },
			],
		};
		expect(dbs.propCreateSchema.safeParse({ name: 'Tags', type: 'select', config: dup }).success).toBe(false);
		expect(dbs.propPatchSchema.safeParse({ config: dup }).success).toBe(false);
		// empty option id is also rejected so keyed loops never collide on ''
		const blank = { options: [{ id: '', label: 'Blank', color: 'work' }] };
		expect(dbs.propCreateSchema.safeParse({ name: 'Tags', type: 'select', config: blank }).success).toBe(
			false,
		);
		expect(dbs.propPatchSchema.safeParse({ config: blank }).success).toBe(false);
		// distinct ids remain valid
		const ok = {
			options: [
				{ id: 'a1', label: 'Alpha', color: 'work' },
				{ id: 'b2', label: 'Beta', color: 'hobby' },
			],
		};
		expect(dbs.propCreateSchema.safeParse({ name: 'Tags', type: 'select', config: ok }).success).toBe(true);
	});

	it('#725 & D-X164-2: reconcileOptions preserves ids on in-place rename and avoids false rename on delete+append', () => {
		let n = 0;
		const mk = () => `new${++n}`;
		const old = [
			{ id: 'o1', label: 'Alpha', color: 'work' },
			{ id: 'o2', label: 'Beta', color: 'hobby' },
			{ id: 'o3', label: 'Gamma', color: 'event' },
		];
		// in-place rename keeps id and color
		expect(reconcileOptions(old, 'Alpha, Beta2, Gamma', mk)).toEqual([
			{ id: 'o1', label: 'Alpha', color: 'work' },
			{ id: 'o2', label: 'Beta2', color: 'hobby' },
			{ id: 'o3', label: 'Gamma', color: 'event' },
		]);
		// delete Beta + append Delta does NOT falsely rename Beta to Delta
		const delAppend = reconcileOptions(old, 'Alpha, Gamma, Delta', mk);
		expect(delAppend.map((o) => o.label)).toEqual(['Alpha', 'Gamma', 'Delta']);
		expect(delAppend[0]?.id).toBe('o1');
		expect(delAppend[1]?.id).toBe('o3');
		expect(delAppend[2]?.id).not.toBe('o2');
		// uniqueOptions keeps first option per id for legacy duplicate rows
		expect(
			uniqueOptions([
				{ id: 'x', label: 'First', color: 'work' },
				{ id: 'x', label: 'Second', color: 'hobby' },
				{ id: 'y', label: 'Third', color: 'event' },
			]),
		).toEqual([
			{ id: 'x', label: 'First', color: 'work' },
			{ id: 'y', label: 'Third', color: 'event' },
		]);
	});

	const abc = [
		{ id: 'o1', label: 'Work', color: 'work' },
		{ id: 'o2', label: 'Home', color: 'hobby' },
		{ id: 'o3', label: 'Gym', color: 'event' },
	];
	const ids = (old: typeof abc, text: string) => {
		let n = 0;
		return reconcileOptions(old, text, () => `new${++n}`).map((o) => o.id);
	};
	const opts = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label, color: 'work' }));

	it('#725: reconcileOptions gives no old id to a new label when a choice was removed', () => {
		expect(ids(abc, 'Gym, Swim')).toEqual(['o3', 'new1']);
		expect(ids(opts('A', 'B', 'C'), 'B2, C')).toEqual(['new1', 'o3']);
	});

	it('#725: reconcileOptions gives no old id to a new label when a choice moved', () => {
		expect(ids(opts('A', 'B'), 'B, A2')).toEqual(['o2', 'new1']);
	});

	it('#725: reconcileOptions still renames in place, one or several, also with an append', () => {
		expect(ids(abc, 'Job, House, Gym')).toEqual(['o1', 'o2', 'o3']);
		expect(ids(abc, 'Work, House, Gym, Swim')).toEqual(['o1', 'o2', 'o3', 'new1']);
	});

	it('reconcileOptions replaces an empty option id, kept or renamed', () => {
		const blank = [{ id: '', label: 'Blank', color: 'work' }];
		expect(ids(blank, 'Blank')).toEqual(['new1']);
		expect(ids(blank, 'Filled')).toEqual(['new1']);
	});

	const patchProp = (id: string, body: unknown) => dbs.patchProp(me, id, dbs.propPatchSchema.parse(body));
	const choiceDb = () => {
		const { id } = dbs.create(me, { pageId: null, title: 'C' });
		const p = prop(id, 'Status', 'select', ['Work', 'Home', 'Gym']); // ids o0 o1 o2
		const stored = () => dbs.get(me, id).props.find((x) => x.id === p.id)!;
		const rows = () => dbs.get(me, id).rows.map((r) => r.values[p.id]);
		const add = (v: unknown) => dbs.addRecord(me, id, { [p.id]: v });
		const labels = (...l: string[]) => ({
			options: l.map((label, i) => ({ id: `o${i}`, label, color: 'work' })),
		});
		return { p, stored, rows, add, labels };
	};

	it('a PATCH without config keeps the choices: rename, move, retype select to multi and back', () => {
		const { p, stored, rows, add, labels } = choiceDb();
		add('o1');
		patchProp(p.id, { name: 'State' });
		patchProp(p.id, { position: 5 });
		expect(stored().config).toEqual(labels('Work', 'Home', 'Gym'));
		expect(rows()).toEqual(['o1']);
		const empty = choiceDb();
		patchProp(empty.p.id, { type: 'multi_select' });
		patchProp(empty.p.id, { type: 'select' });
		expect(empty.stored().config).toEqual(empty.labels('Work', 'Home', 'Gym'));
	});

	it('retype to a non-choice type and back keeps values and choices (D-19)', () => {
		const { p, stored, rows, add, labels } = choiceDb();
		add('o1');
		patchProp(p.id, { type: 'text' });
		expect(stored().config).toEqual(labels('Work', 'Home', 'Gym'));
		patchProp(p.id, { type: 'select' });
		expect(stored().config).toEqual(labels('Work', 'Home', 'Gym'));
		expect(rows()).toEqual(['o1']);
	});

	it('renaming a used choice asks first; confirm saves it', () => {
		const { p, stored, add, labels } = choiceDb();
		add('o1');
		const config = labels('Work', 'Dentist', 'Gym');
		expect(() => patchProp(p.id, { config })).toThrow(
			'Rename "Home" to "Dentist"? 1 record uses it and will show the new name.',
		);
		expect(stored().config).toEqual(labels('Work', 'Home', 'Gym'));
		patchProp(p.id, { config, confirm: true });
		expect(stored().config).toEqual(config);
	});

	it('renaming several used choices is one question; unused choices are not named', () => {
		const { p, add, labels } = choiceDb();
		add('o0');
		add('o1');
		add('o1');
		expect(() => patchProp(p.id, { config: labels('Job', 'Dentist', 'Pool') })).toThrow(
			'Rename "Work" to "Job" and "Home" to "Dentist"? 3 records use them and will show the new names.',
		);
		patchProp(p.id, { config: labels('Work', 'Home', 'Pool') }); // nobody is on Gym
	});

	it('a rename asks about lost values only when the same edit removes a choice', () => {
		const { p, add, labels } = choiceDb();
		add('o1');
		add('o2');
		const gone = labels('Work', 'Dentist');
		let msg = '';
		try {
			patchProp(p.id, { config: gone });
		} catch (e) {
			msg = (e as Error).message;
		}
		expect(msg).toContain('Rename "Home" to "Dentist"?');
		expect(msg).toContain("1 value won't fit");
		patchProp(p.id, { config: gone, confirm: true }); // o2 is now a stale value
		expect(() => patchProp(p.id, { config: labels('Work', 'Doctor') })).toThrow(
			/^Rename "Dentist" to "Doctor"\? 1 record uses it and will show the new name\.$/,
		);
	});

	it('sort keeps empty text ("") and multi_select ([]) values last in both asc and desc', () => {
		expect(isEmptyValue(null)).toBe(true);
		expect(isEmptyValue(undefined)).toBe(true);
		expect(isEmptyValue('')).toBe(true);
		expect(isEmptyValue([])).toBe(true);
		expect(isEmptyValue(0)).toBe(false);
		expect(isEmptyValue(false)).toBe(false);
		expect(isEmptyValue('a')).toBe(false);
		expect(isEmptyValue(['o0'])).toBe(false);

		const { id } = dbs.create(me, { pageId: null, title: 'SortEmpties' });
		const d0 = dbs.get(me, id);
		const t = d0.props[0]?.id as string;
		const note = prop(id, 'Note', 'text');
		const tags = prop(id, 'Tags', 'multi_select', ['a', 'b']);

		const rBeta = dbs.addRecord(me, id, { [t]: 'beta', [note.id]: 'beta', [tags.id]: ['o1'] });
		const rEmpty = dbs.addRecord(me, id, { [t]: 'empty' });
		const rNull = dbs.addRecord(me, id, { [t]: 'unset' });
		const rAlpha = dbs.addRecord(me, id, { [t]: 'alpha', [note.id]: 'alpha', [tags.id]: ['o0'] });
		// write raw '' and [] directly to mirror legacy/imported empty JSON values
		const ins = handle().sqlite.prepare(
			`INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?)`,
		);
		ins.run(rEmpty.id, note.id, JSON.stringify(''), '2026-01-01T00:00:00Z');
		ins.run(rEmpty.id, tags.id, JSON.stringify([]), '2026-01-01T00:00:00Z');
		void rBeta;
		void rNull;
		void rAlpha;

		dbs.patchView(me, d0.viewId, { config: { sort: { prop: note.id, dir: 'asc' } } });
		expect(titles(dbs.get(me, id)).slice(0, 2)).toEqual(['alpha', 'beta']);
		expect(titles(dbs.get(me, id)).slice(2).sort()).toEqual(['empty', 'unset']);

		dbs.patchView(me, d0.viewId, { config: { sort: { prop: note.id, dir: 'desc' } } });
		expect(titles(dbs.get(me, id)).slice(0, 2)).toEqual(['beta', 'alpha']);
		expect(titles(dbs.get(me, id)).slice(2).sort()).toEqual(['empty', 'unset']);

		dbs.patchView(me, d0.viewId, { config: { sort: { prop: tags.id, dir: 'asc' } } });
		expect(titles(dbs.get(me, id)).slice(0, 2)).toEqual(['alpha', 'beta']);
		expect(titles(dbs.get(me, id)).slice(2).sort()).toEqual(['empty', 'unset']);

		dbs.patchView(me, d0.viewId, { config: { sort: { prop: tags.id, dir: 'desc' } } });
		expect(titles(dbs.get(me, id)).slice(0, 2)).toEqual(['beta', 'alpha']);
		expect(titles(dbs.get(me, id)).slice(2).sort()).toEqual(['empty', 'unset']);
	});

	it('checkValue("number") accepts decimal formats, normalizes -0 to 0, and rejects literals/bad commas', () => {
		const valid: [unknown, number][] = [
			['42', 42],
			[' 42 ', 42],
			['-3.5', -3.5],
			['1,234.56', 1234.56],
			['1,234,567', 1234567],
			['1e5', 100000],
			['1.5e-2', 0.015],
			['+10', 10],
			['.5', 0.5],
			['-.5', -0.5],
			['1.', 1],
			['0', 0],
			['-0', 0],
			[-0, 0],
			[42, 42],
		];
		for (const [input, expected] of valid) {
			const res = checkValue('number', input);
			expect(res.ok, String(input)).toBe(true);
			if (res.ok) {
				expect(res.value).toBe(expected);
				if (expected === 0) expect(Object.is(res.value, 0)).toBe(true);
			}
		}

		const invalid: unknown[] = [
			'0x10',
			'0b10',
			'0o10',
			'1,2,3',
			'1,,000',
			'1234,567',
			' ',
			'1e309',
			NaN,
			Infinity,
			-Infinity,
		];
		for (const input of invalid) {
			expect(checkValue('number', input).ok, String(input)).toBe(false);
		}
	});

	it('clamps non-positive/non-finite limit & offset in get() and validates filter value types in checkConfig()', () => {
		const { id } = dbs.create(me, { pageId: null, title: 'Guard DB' });
		const d0 = dbs.get(me, id);
		const t = d0.props[0]?.id as string;
		const chk = prop(id, 'Done', 'checkbox');
		const dt = prop(id, 'Due', 'date');
		const sel = prop(id, 'Tag', 'select', ['a']);
		dbs.addRecord(me, id, { [t]: 'r1' });
		dbs.addRecord(me, id, { [t]: 'r2' });
		dbs.addRecord(me, id, { [t]: 'r3' });

		// negative/NaN/Infinity limit & offset clamped safely
		expect(dbs.get(me, id, { limit: -5 }).rows).toHaveLength(1);
		expect(dbs.get(me, id, { offset: Number.POSITIVE_INFINITY, limit: Number.NaN }).rows).toHaveLength(3);

		// bad filter value types rejected
		expect(() =>
			dbs.patchView(me, d0.viewId, {
				config: { filters: [{ prop: chk.id, op: 'is', value: 'yes' }] },
			}),
		).toThrow(/Checkbox filters/);
		expect(() =>
			dbs.patchView(me, d0.viewId, {
				config: { filters: [{ prop: dt.id, op: 'is', value: 'not-a-date' }] },
			}),
		).toThrow(/Date filters/);
		expect(() =>
			dbs.patchView(me, d0.viewId, {
				config: { filters: [{ prop: sel.id, op: 'is', value: 123 }] },
			}),
		).toThrow(/Filter value must be text/);

		// the client drops exactly the filters the server refuses, or a view with one stale filter could never be saved again
		const ps = dbs.get(me, id).props;
		for (const [p, value] of [
			[chk, 'yes'],
			[dt, 'not-a-date'],
			[sel, 123],
		] as const)
			expect(isValidFilter({ prop: p.id, op: 'is', value }, ps)).toBe(false);
		expect(isValidFilter({ prop: dt.id, op: 'is', value: '2026-12-28' }, ps)).toBe(true);

		// non-finite position rejected
		expect(dbs.propPatchSchema.safeParse({ position: Number.POSITIVE_INFINITY }).success).toBe(false);
		expect(dbs.propPatchSchema.safeParse({ position: 2 }).success).toBe(true);
	});
});
