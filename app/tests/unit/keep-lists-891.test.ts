// PR #891 unit tests: #679 restore from Trash clears archived, #685 atomic bulkUpdate, #695 active binder/label counts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as keep from '../../src/lib/server/repo/keep';

let me: string;
let other: string;
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'lt-keep-891-'));
	freshDb({ UPLOAD_DIR: dir });
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('owner891');
	other = mk('other891');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ids = (l: keep.NoteDTO[]) => l.map((n) => n.id);

describe('Keep lists #891', () => {
	it('#679: restoring an archived-then-trashed note returns it to active', () => {
		const n = keep.create(me, { title: 'Archived then trashed', body: 'x' });
		keep.update(me, n.id, { archived: true });
		keep.update(me, n.id, { trashed: true });

		const restored = keep.update(me, n.id, { trashed: false });
		expect(restored).toMatchObject({ trashed: false, archived: false });
		expect(ids(keep.list(me, { scope: 'active' }))).toContain(n.id);
		expect(ids(keep.list(me, { scope: 'archive' }))).not.toContain(n.id);
		expect(ids(keep.list(me, { scope: 'trash' }))).not.toContain(n.id);
	});

	it('#679: explicit archived:true on restore keeps it archived; non-trashed archived note stays archived', () => {
		const n1 = keep.create(me, { title: 'Explicit archive', body: 'x' });
		keep.update(me, n1.id, { archived: true });
		keep.update(me, n1.id, { trashed: true });
		expect(keep.update(me, n1.id, { trashed: false, archived: true })).toMatchObject({
			trashed: false,
			archived: true,
		});

		const n2 = keep.create(me, { title: 'Only archived', body: 'x' });
		keep.update(me, n2.id, { archived: true });
		expect(keep.update(me, n2.id, { trashed: false })).toMatchObject({
			trashed: false,
			archived: true,
		});
	});

	it('#695: binder and label counts exclude archived and trashed notes', () => {
		const b = keep.createBinder(me, 'CountBinder');
		const l = keep.createLabel(me, 'CountLabel');
		const active = keep.create(me, { title: 'Active', body: 'x', binders: [b.id], labels: [l.id] });
		const archived = keep.create(me, { title: 'Archived', body: 'x', binders: [b.id], labels: [l.id] });
		const trashed = keep.create(me, { title: 'Trashed', body: 'x', binders: [b.id], labels: [l.id] });

		keep.update(me, archived.id, { archived: true });
		keep.update(me, trashed.id, { trashed: true });

		expect(ids(keep.list(me, { binder: b.id }))).toEqual([active.id]);
		expect(ids(keep.list(me, { labels: [l.id] }))).toEqual([active.id]);
		expect(keep.binders(me).find((x) => x.id === b.id)?.count).toBe(1);
		expect(keep.labels(me).find((x) => x.id === l.id)?.count).toBe(1);

		keep.update(me, active.id, { archived: true });
		expect(keep.list(me, { binder: b.id })).toEqual([]);
		expect(keep.binders(me).find((x) => x.id === b.id)?.count).toBe(0);
		expect(keep.labels(me).find((x) => x.id === l.id)?.count).toBe(0);
	});

	it('#685: bulkUpdate is all-or-nothing and reports every failing id without leaking others', () => {
		const n1 = keep.create(me, { title: 'One', body: 'x' });
		const n2 = keep.create(me, { title: 'Two', body: 'x' });
		const n3 = keep.create(me, { title: 'Three', body: 'x' });
		const foreign = keep.create(other, { title: 'Secret', body: 'x' });
		keep.update(me, n2.id, { trashed: true });

		let err: unknown;
		try {
			(
				keep as unknown as {
					bulkUpdate: (
						o: string,
						ids: string[],
						p: { archived?: boolean; trashed?: boolean },
					) => keep.NoteDTO[];
				}
			).bulkUpdate(me, [n1.id, n2.id, n3.id, foreign.id], { archived: true });
		} catch (e) {
			err = e;
		}
		expect(err).toBeDefined();
		expect((err as { failedIds?: string[] }).failedIds?.sort()).toEqual([n2.id, foreign.id].sort());
		expect(String((err as Error).message)).not.toContain('Secret');
		// All-or-nothing: neither n1 nor n3 changed
		expect(keep.get(me, n1.id).archived).toBe(false);
		expect(keep.get(me, n3.id).archived).toBe(false);
		expect(keep.get(other, foreign.id).archived).toBe(false);

		// Retrying with only valid notes updates all of them together
		const updated = (
			keep as unknown as {
				bulkUpdate: (
					o: string,
					ids: string[],
					p: { archived?: boolean; trashed?: boolean },
				) => keep.NoteDTO[];
			}
		).bulkUpdate(me, [n1.id, n3.id], { archived: true });
		expect(updated).toHaveLength(2);
		expect(keep.get(me, n1.id).archived).toBe(true);
		expect(keep.get(me, n3.id).archived).toBe(true);
	});
});
