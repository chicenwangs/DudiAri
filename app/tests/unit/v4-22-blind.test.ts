// Blind tests for card 22 (page templates), written from its Done-when lines only. In-memory DB. The flag POST,
// the from-template POST, undo and DELETE go through their real route handlers; reads go through the repos and
// SQLite. No builder test was opened.
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as shares from '../../src/lib/server/repo/shares';
import * as databases from '../../src/lib/server/repo/databases';
import { search } from '../../src/lib/server/search';
import { POST as templatePost } from '../../src/routes/api/pages/[id]/template/+server';
import { POST as fromTemplatePost } from '../../src/routes/api/pages/[id]/from-template/+server';
import { DELETE as pageDelete } from '../../src/routes/api/pages/[id]/+server';
import { GET as findGet } from '../../src/routes/api/pages/find/+server';
import { POST as undoPost } from '../../src/routes/api/undo/+server';
import type { PageDTO } from '../../src/lib/types';

let me: string;
let partner: string;
let editor: string;
let stranger: string;

beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	partner = mk('neina');
	editor = mk('eddie');
	stranger = mk('sam');
});

const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string) => ({ type: 'text', text: t });
const link = (pageId: string) => ({ type: 'pageLink', attrs: { pageId } });
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });
const page = (title: string, parentId: string | null = null, who: string = me) => {
	const p = pages.create(who, { parentId, title });
	return pages.get(who, p.id, false);
};
const save = (id: string, content: unknown[], who: string = me) =>
	pages.update(who, id, { doc: doc(...content) });

interface Reply {
	page?: PageDTO;
	undo?: { id: string; label: string };
	unpinned?: number;
	label?: string;
	error?: { code: string; message: string };
	hits?: { kind: string; id: string; title: string }[];
}
const user = (id: string) =>
	({ id, username: id, displayName: id, role: 'member' }) as unknown as App.SafeUser;
function event(
	userId: string,
	id: string,
	body?: unknown,
	url = 'http://localhost/api/x',
	extra: Record<string, string> = {},
): RequestEvent {
	return {
		locals: { user: user(userId) },
		params: { id },
		url: new URL(url),
		request: new Request(url, {
			method: 'POST',
			headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
}
async function setFlag(userId: string, id: string, body: unknown) {
	const res = await templatePost(event(userId, id, body));
	return { status: res.status, json: (await res.json()) as Reply };
}
async function fromTemplate(userId: string, id: string, body: unknown) {
	const res = await fromTemplatePost(event(userId, id, body));
	return { status: res.status, json: (await res.json()) as Reply };
}
async function delPage(userId: string, id: string) {
	// the toast Undo's own delete sends x-no-undo: no journal row (D-V4-23)
	const res = await pageDelete(event(userId, id, undefined, undefined, { 'x-no-undo': '1' }));
	return { status: res.status, json: (await res.json()) as { batch?: string } };
}
async function undo(userId: string, id?: string) {
	const res = await undoPost(event(userId, '', id ? { id } : {}));
	return { status: res.status, json: (await res.json()) as Reply };
}
const rows = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.all(...a) as T[];
const one = <T>(q: string, ...a: unknown[]) =>
	handle()
		.sqlite.prepare(q)
		.get(...a) as T;
const undoCount = () => one<{ n: number }>('SELECT count(*) AS n FROM undo_actions').n;
const flagOf = (id: string) => one<{ is_template: number }>('SELECT is_template FROM pages WHERE id = ?', id).is_template; // prettier-ignore
const dbNodeId = (p: PageDTO) =>
	(p.doc.content as { type?: string; attrs?: { databaseId?: string } }[]).find((n) => n.type === 'database')
		?.attrs?.databaseId as string;

function templateWithDb(title: string) {
	const tpl = page(title);
	pages.update(me, tpl.id, { icon: '📚' });
	const db = databases.create(me, { pageId: tpl.id, title: `${title} DB` });
	databases.addProp(me, db.id, {
		name: 'Status',
		type: 'select',
		config: { options: [{ id: 'opt1', label: 'Done', color: 'green' }] },
	});
	databases.addView(me, db.id, 'Board');
	databases.addRecord(me, db.id, {});
	return { tpl: pages.get(me, tpl.id, false), dbId: db.id };
}
const schemaOf = (dbId: string) => {
	const d = databases.get(me, dbId);
	return {
		title: d.title,
		props: d.props.map((p) => ({ name: p.name, type: p.type, config: p.config })),
		views: d.views.map((v) => ({ name: v.name, type: v.type })),
		total: d.total,
	};
};

// ---- C1 ----------------------------------------------------------------------------------------------------
describe('C1 the owner-only template flag route', () => {
	it('C1 POST /api/pages/:id/template {on} sets and clears the flag and journals one entry each way', async () => {
		const p = page('Blind22 C1 page');
		expect(flagOf(p.id)).toBe(0);

		const on = await setFlag(me, p.id, { on: true });
		expect(on.status, JSON.stringify(on.json)).toBe(200);
		expect(on.json.page?.isTemplate).toBe(true);
		expect(flagOf(p.id)).toBe(1);
		expect(on.json.undo?.label).toBe('Make template');
		expect(undoCount()).toBe(1);

		const off = await setFlag(me, p.id, { on: false });
		expect(off.status).toBe(200);
		expect(off.json.page?.isTemplate).toBe(false);
		expect(flagOf(p.id)).toBe(0);
		expect(off.json.undo?.label).toBe('Stop being a template');
		expect(undoCount()).toBe(2);

		// the same flag round trip through the repo (the route is a thin owner check over it)
		pages.setTemplate(me, p.id, true);
		expect(pages.get(me, p.id, false).isTemplate).toBe(true);
		pages.setTemplate(me, p.id, false);
		expect(pages.get(me, p.id, false).isTemplate).toBe(false);
	});

	it('C1 an edit share is 403 and changes nothing; an id I cannot see is 404 (stranger, unknown, trashed)', async () => {
		const p = page('Blind22 C1 shared');
		shares.put('page', me, p.id, { username: 'eddie', permission: 'edit' });

		const edit = await setFlag(editor, p.id, { on: true });
		expect(edit.status).toBe(403);
		expect(edit.json.error?.code).toBe('read_only');
		expect(edit.json.error?.message).toBe('Only the owner can do that.');
		expect(flagOf(p.id)).toBe(0);

		const view = await setFlag(stranger, p.id, { on: true });
		expect(view.status).toBe(404);
		expect(view.json.error?.code).toBe('not_found');

		const unknown = await setFlag(me, 'pg_0000000000000000', { on: true });
		expect(unknown.status).toBe(404);

		const gone = page('Blind22 C1 trashed');
		pages.trash(me, gone.id);
		expect((await setFlag(me, gone.id, { on: true })).status).toBe(404);
		expect(flagOf(gone.id)).toBe(0);
	});

	it('C1 bad bodies are 400 and leave the flag alone; turning a template on removes its pins', async () => {
		const p = page('Blind22 C1 bad body');
		pages.setPins(me, [p.id]);
		expect(pages.get(me, p.id, false).pinned).toBe(true);

		for (const body of [{}, { on: 'yes' }, { on: true, extra: 1 }]) {
			const r = await setFlag(me, p.id, body);
			expect(r.status, JSON.stringify(body)).toBe(400);
			expect(r.json.error?.code).toBe('bad_request');
			expect(flagOf(p.id)).toBe(0);
			expect(undoCount()).toBe(0);
		}

		const on = await setFlag(me, p.id, { on: true });
		expect(on.status).toBe(200);
		expect(on.json.unpinned).toBe(1);
		expect(pages.get(me, p.id, false).pinned).toBe(false);
	});
});

// ---- C2 ----------------------------------------------------------------------------------------------------
describe('C2 tree and recent exclude templates while search keeps them', () => {
	it('C2 tree drops the template and keeps its subpage under the hidden parent; recent drops it too', () => {
		const tpl = page('Blind22 C2 template');
		const child = page('Blind22 C2 child', tpl.id);
		const other = page('Blind22 C2 other');
		save(tpl.id, [para(text('blind22c2bodyword'))]);

		expect(pages.recent(me, 10).map((r) => r.id)).toContain(tpl.id);
		expect(pages.tree(me).map((n) => n.id)).toContain(tpl.id);
		pages.setTemplate(me, tpl.id, true);

		const tree = pages.tree(me);
		expect(tree.map((n) => n.id)).not.toContain(tpl.id);
		expect(tree.map((n) => n.id)).toContain(other.id);
		// the subpage keeps its parent id; it never becomes a top-level row
		const node = tree.find((n) => n.id === child.id);
		expect(node).toMatchObject({ parentId: tpl.id, title: 'Blind22 C2 child' });
		expect(tree.filter((n) => n.parentId === null).map((n) => n.id)).toEqual([other.id]);

		expect(pages.recent(me, 10).map((r) => r.id)).not.toContain(tpl.id);
		// findByTitle and full-text search still find it (D-V4-34)
		expect(pages.findByTitle(me, 'Blind22 C2 template').map((h) => h.id)).toContain(tpl.id);
		const hits = search(me, 'blind22c2bodyword');
		expect(hits.map((h) => h.id)).toContain(tpl.id);

		// clearing the flag puts it back
		pages.setTemplate(me, tpl.id, false);
		expect(pages.tree(me).map((n) => n.id)).toContain(tpl.id);
		expect(pages.recent(me, 10).map((r) => r.id)).toContain(tpl.id);
	});
});

// ---- C5 ----------------------------------------------------------------------------------------------------
describe('C5 a page made from a template is a duplicate with the Untitled title', () => {
	it('C5 copies title, parent, icon, blocks, links and database schema with zero records; children and shares stay', async () => {
		const target = page('Blind22 C5 target');
		const parent = page('Blind22 C5 parent');
		const { tpl, dbId } = templateWithDb('Blind22 C5 template');
		save(tpl.id, [
			para(text('Blind22 C5 first block')),
			para(text('see '), link(target.id)),
			{ type: 'database', attrs: { databaseId: dbId } },
		]);
		const child = page('Blind22 C5 child', tpl.id);
		shares.put('page', me, tpl.id, { username: 'neina', permission: 'view' });
		pages.setTemplate(me, tpl.id, true);

		const r = await fromTemplate(me, tpl.id, { parentId: parent.id });
		expect(r.status, JSON.stringify(r.json)).toBe(201);
		const copy = r.json.page!;
		expect(copy).toMatchObject({
			title: 'Untitled Blind22 C5 template',
			parentId: parent.id,
			icon: '📚',
			isTemplate: false,
		});

		// blocks match, except the database block points at the copy's own database
		const src = pages.get(me, tpl.id, false);
		expect(copy.doc.content).toHaveLength(3);
		expect(copy.doc.content[0]).toEqual(src.doc.content[0]);
		expect(JSON.stringify(copy.doc.content[1])).toContain(target.id);
		const copyDb = dbNodeId(copy);
		expect(copyDb).toMatch(/^pdb_/);
		expect(copyDb).not.toBe(dbId);

		// page_links rebuilt for the copy: the link target survives, the source keeps its own row
		expect(rows<{ target_page_id: string }>('SELECT target_page_id FROM page_links WHERE source_page_id = ?', copy.id)).toEqual([{ target_page_id: target.id }]); // prettier-ignore
		expect(rows<{ target_page_id: string }>('SELECT target_page_id FROM page_links WHERE source_page_id = ?', tpl.id)).toEqual([{ target_page_id: target.id }]); // prettier-ignore

		// schema only, zero records (O-3)
		const copySchema = schemaOf(copyDb);
		expect(copySchema.title).toBe('Blind22 C5 template DB');
		expect(copySchema.props.map((p) => p.name)).toEqual(['Name', 'Status']);
		expect(copySchema.props.map((p) => p.type)).toEqual(['title', 'select']);
		expect(copySchema.views.map((v) => v.name)).toEqual(['Table', 'Board']);
		expect(copySchema.total).toBe(0);
		expect(databases.get(me, copyDb).rows).toEqual([]);
		const sourceSchema = schemaOf(dbId);
		expect(sourceSchema.total).toBe(1); // the template keeps its record
		expect(sourceSchema.props).toEqual(copySchema.props);
		expect(sourceSchema.views).toEqual(copySchema.views);

		// child pages and shares are not copied
		expect(pages.tree(me).filter((n) => n.parentId === copy.id)).toEqual([]);
		expect(pages.tree(me).find((n) => n.id === child.id)?.parentId).toBe(tpl.id);
		expect(shares.list('page', me, copy.id)).toEqual([]);
		expect(shares.list('page', me, tpl.id)).toHaveLength(1);
	});

	it('C5 the copy title is "Untitled <name>" trimmed to 300 characters; an unnamed template gives "Untitled"', async () => {
		// the route title is `Untitled <template name>` cut at 300 UTF-16 units
		const tpl = page('Blind22 C5 long ' + 'x'.repeat(283));
		pages.setTemplate(me, tpl.id, true);
		const r = await fromTemplate(me, tpl.id, { parentId: null });
		expect(r.status).toBe(201);
		const long = r.json.page!;
		expect(long.title.startsWith('Untitled Blind22 C5 long ')).toBe(true);
		expect(long.title.length).toBe(300);
		expect(long.title.isWellFormed()).toBe(true);

		const empty = page('');
		pages.setTemplate(me, empty.id, true);
		expect((await fromTemplate(me, empty.id, { parentId: null })).json.page?.title).toBe('Untitled');
	});

	it('C5 the route refuses a non-template, an archived template, and a template I cannot see', async () => {
		const normal = page('Blind22 C5 not a template');
		const notTpl = await fromTemplate(me, normal.id, { parentId: null });
		expect(notTpl.status).toBe(400);
		expect(notTpl.json.error?.code).toBe('not_template');
		expect(notTpl.json.error?.message).toBe("That page isn't a template.");

		const tpl = page('Blind22 C5 archived template');
		pages.setTemplate(me, tpl.id, true);
		pages.archive(me, tpl.id);
		expect((await fromTemplate(me, tpl.id, { parentId: null })).status).toBe(400);

		const theirs = page('Blind22 C5 partner template', null, partner);
		pages.setTemplate(partner, theirs.id, true);
		expect((await fromTemplate(me, theirs.id, { parentId: null })).status).toBe(404);
	});
});

// ---- C6 ----------------------------------------------------------------------------------------------------
describe('C6 a copy and its template never change each other', () => {
	it('C6 editing the template leaves the copy s title, body, blocks and database schema alone, and the reverse', async () => {
		const { tpl, dbId } = templateWithDb('Blind22 C6 template');
		save(tpl.id, [para(text('Blind22 C6 template body')), { type: 'database', attrs: { databaseId: dbId } }]);
		pages.setTemplate(me, tpl.id, true);
		const copy = (await fromTemplate(me, tpl.id, { parentId: null })).json.page!;
		const copyDb = dbNodeId(copy);

		const copyBefore = {
			title: copy.title,
			doc: JSON.stringify(pages.get(me, copy.id, false).doc),
			db: schemaOf(copyDb),
		};

		// edit the template: title, body, database title and schema
		pages.update(me, tpl.id, { title: 'Blind22 C6 template edited' });
		save(tpl.id, [
			para(text('Blind22 C6 NEW template body')),
			{ type: 'database', attrs: { databaseId: dbId } },
		]);
		databases.rename(me, dbId, 'Blind22 C6 renamed DB');
		databases.addProp(me, dbId, { name: 'Later', type: 'text', config: {} });

		const copyAfter = pages.get(me, copy.id, false);
		expect(copyAfter.title).toBe(copyBefore.title);
		expect(JSON.stringify(copyAfter.doc)).toBe(copyBefore.doc);
		expect(schemaOf(copyDb)).toEqual(copyBefore.db);

		// edit the copy: the template keeps exactly what it had after the edits above
		const tplBefore = {
			title: pages.get(me, tpl.id, false).title,
			doc: JSON.stringify(pages.get(me, tpl.id, false).doc),
			db: schemaOf(dbId),
		};
		pages.update(me, copy.id, { title: 'Blind22 C6 copy edited' });
		save(copy.id, [para(text('Blind22 C6 copy body')), { type: 'database', attrs: { databaseId: copyDb } }]);
		databases.addProp(me, copyDb, { name: 'CopyOnly', type: 'text', config: {} });

		const tplAfter = pages.get(me, tpl.id, false);
		expect(tplAfter.title).toBe(tplBefore.title);
		expect(JSON.stringify(tplAfter.doc)).toBe(tplBefore.doc);
		expect(schemaOf(dbId)).toEqual(tplBefore.db);
	});
});

// ---- C7 ----------------------------------------------------------------------------------------------------
describe('C7 the copy is a page, not a template', () => {
	it('C7 the copy is not a template and is in the tree; two copies are independent and the template keeps its flag, blocks and shares', async () => {
		const { tpl, dbId } = templateWithDb('Blind22 C7 template');
		save(tpl.id, [para(text('Blind22 C7 body')), { type: 'database', attrs: { databaseId: dbId } }]);
		shares.put('page', me, tpl.id, { username: 'neina', permission: 'view' });
		pages.setTemplate(me, tpl.id, true);
		const tplBefore = JSON.stringify(pages.get(me, tpl.id, false).doc);

		const one = (await fromTemplate(me, tpl.id, { parentId: null })).json.page!;
		const two = (await fromTemplate(me, tpl.id, { parentId: null })).json.page!;
		expect(one.id).not.toBe(two.id);
		expect(one.title).toBe(two.title);
		for (const copy of [one, two]) {
			expect(copy.isTemplate).toBe(false);
			expect(pages.get(me, copy.id, false).isTemplate).toBe(false);
			expect(pages.tree(me).map((n) => n.id)).toContain(copy.id);
		}

		const tplAfter = pages.get(me, tpl.id, false);
		expect(tplAfter.isTemplate).toBe(true);
		expect(pages.tree(me).map((n) => n.id)).not.toContain(tpl.id);
		expect(JSON.stringify(tplAfter.doc)).toBe(tplBefore);
		expect(shares.list('page', me, tpl.id)).toHaveLength(1);

		// independent: trashing one copy leaves the other
		expect((await delPage(me, one.id)).status).toBe(200);
		expect(() => pages.get(me, one.id, false)).toThrow();
		expect((await fromTemplate(me, tpl.id, { parentId: null })).status).toBe(201);
		expect(pages.get(me, two.id, false).isTemplate).toBe(false);
	});
});

// ---- C8 ----------------------------------------------------------------------------------------------------
describe('C8 templates stay searchable', () => {
	it('C8 findByTitle, /api/pages/find and the full-text search all return a template by title and body', async () => {
		const tpl = page('Blind22 C8 Searchable template');
		save(tpl.id, [para(text('blind22c8needle body only'))]);
		pages.setTemplate(me, tpl.id, true);

		expect(pages.findByTitle(me, 'Blind22 C8 Searchable').map((h) => h.id)).toContain(tpl.id);

		const res = await findGet(
			event(me, '', undefined, 'http://localhost/api/pages/find?q=Blind22%20C8%20Searchable'),
		);
		const find = (await res.json()) as Reply;
		expect(find.hits?.map((h) => h.id)).toContain(tpl.id);

		const byTitle = search(me, 'Blind22 C8 Searchable');
		expect(byTitle.find((h) => h.id === tpl.id)).toMatchObject({
			kind: 'page',
			title: 'Blind22 C8 Searchable template',
			archived: false,
		});
		const byBody = search(me, 'blind22c8needle');
		expect(byBody.map((h) => h.id)).toContain(tpl.id);
		expect(byBody.find((h) => h.id === tpl.id)?.snippet).toContain('blind22c8needle');

		// still searchable after a reload-style re-read, and an archived template leaves the live results
		expect(search(me, 'blind22c8needle').map((h) => h.id)).toContain(tpl.id);
		pages.archive(me, tpl.id);
		expect(search(me, 'blind22c8needle').map((h) => h.id)).not.toContain(tpl.id);
	});
});

// ---- C9 ----------------------------------------------------------------------------------------------------
describe('C9 undo', () => {
	it('C9 the flag toast Undo sets the flag back, both ways, through the journal', async () => {
		const p = page('Blind22 C9 flag');

		const on = await setFlag(me, p.id, { on: true });
		const onUndo = on.json.undo!;
		expect(onUndo.label).toBe('Make template');
		expect(flagOf(p.id)).toBe(1);
		const u1 = await undo(me, onUndo.id);
		expect(u1.status).toBe(200);
		expect(u1.json.label).toBe('Make template');
		expect(flagOf(p.id)).toBe(0);
		expect(pages.tree(me).map((n) => n.id)).toContain(p.id);

		const off = await setFlag(me, p.id, { on: true });
		expect(off.status).toBe(200);
		expect(flagOf(p.id)).toBe(1);
		const cleared = await setFlag(me, p.id, { on: false });
		expect(cleared.json.undo?.label).toBe('Stop being a template');
		expect((await undo(me, cleared.json.undo!.id)).status).toBe(200);
		expect(flagOf(p.id)).toBe(1); // cleared
	});

	it('C9 from-template writes no journal row and its Undo is a plain DELETE to Trash', async () => {
		const { tpl } = templateWithDb('Blind22 C9 template');
		pages.setTemplate(me, tpl.id, true);
		const before = undoCount();

		const r = await fromTemplate(me, tpl.id, { parentId: null });
		expect(r.status).toBe(201);
		const copy = r.json.page!;
		expect(undoCount()).toBe(before); // no undo_actions row for the copy

		expect((await delPage(me, copy.id)).status).toBe(200);
		expect(undoCount()).toBe(before); // the toast Undo path is journal-free too
		expect(() => pages.get(me, copy.id, false)).toThrow();
		expect(rows<{ id: string }>('SELECT id FROM pages WHERE id = ? AND deleted_at IS NOT NULL', copy.id)).toHaveLength(1); // prettier-ignore
	});
});
