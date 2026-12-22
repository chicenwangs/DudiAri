// FEATURES PG-DB / PG-RECORDS / PG-SORTFILTER: PAGE-010..014, 021 (server side) + D-19.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import { checkValue } from '../../src/lib/dbvalues';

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

	it('#674 trashing a record page hides its stale pageId and reopening restores the same page identity', () => {
		const { id, pageId: dbPageId } = dbs.create(me, { pageId: null, title: 'IdentityDB' });
		const t = dbs.get(me, id).props[0]?.id ?? '';
		const r = dbs.addRecord(me, id, { [t]: 'First row' });
		const firstPageId = dbs.recordPage(me, r.id);
		pages.update(me, firstPageId, {
			doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'kept body' }] }] },
		});

		pages.trash(me, firstPageId);

		// while trashed, reads do not advertise a stale pageId (view-only Open stays disabled)
		expect(dbs.get(me, id).rows[0]?.pageId).toBeNull();
		expect(dbs.getRecord(me, r.id).row.pageId).toBeNull();
		expect(() =>
			dbs.recordPage(me, r.id, () => {
				throw new Error('read_only');
			}),
		).toThrow(/read_only/);
		expect(() => pages.get(me, firstPageId)).toThrow(/Not found/);

		// reopening with edit access restores the exact same page instead of making a second one
		const reopenedId = dbs.recordPage(me, r.id);
		expect(reopenedId).toBe(firstPageId);
		const restored = pages.get(me, firstPageId);
		expect(restored.parentId).toBe(dbPageId);
		expect(JSON.stringify(restored.doc)).toContain('kept body');
		expect(dbs.recordOfPage(me, firstPageId)?.recordId).toBe(r.id);
		expect(dbs.get(me, id).rows[0]?.pageId).toBe(firstPageId);
		expect(dbs.getRecord(me, r.id).row.pageId).toBe(firstPageId);

		// if the trashed row has been purged completely, reopening creates a fresh page
		handle().sqlite.prepare(`DELETE FROM pages WHERE id = ?`).run(firstPageId);
		expect(dbs.get(me, id).rows[0]?.pageId).toBeNull();
		const freshPageId = dbs.recordPage(me, r.id);
		expect(freshPageId).not.toBe(firstPageId);
		expect(dbs.recordOfPage(me, freshPageId)?.recordId).toBe(r.id);
	});
});
