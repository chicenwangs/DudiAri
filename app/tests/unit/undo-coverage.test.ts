// Every route and form action that changes data has an undo entry, or a written reason why not.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, entries, newUser, routes, type Reply } from './undo-harness';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as dbs from '../../src/lib/server/repo/databases';
import * as items from '../../src/lib/server/repo/items';
import * as itemtypes from '../../src/lib/server/repo/itemtypes';
import * as keep from '../../src/lib/server/repo/keep';
import * as pages from '../../src/lib/server/repo/pages';
import * as reminders from '../../src/lib/server/reminders';
import { todoSourceId } from '../../src/lib/block-ids';

type Act = () => Promise<Reply>;
interface Scenario {
	/** sets up the data, returns the one user action */
	setup: () => Act;
	/** true = undo must put every app table back as it was */
	playback: boolean;
}
/** new in this change: entry + playback */
const needed = (setup: () => Act): Scenario => ({ setup, playback: true });
/** made an entry before: only the entry is checked */
const existing = (setup: () => Act): Scenario => ({ setup, playback: false });

let user: App.SafeUser;
let me: string;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
	me = user.id;
});

const DAY = '2030-01-15';
const AT = '2030-01-10T01:00:00Z';
const item = (over: Record<string, unknown> = {}) =>
	items.create(me, items.itemCreateSchema.parse({ title: 'Quiz', date: DAY, time: '10:00', ...over }));
const block = () =>
	blocks.create(me, blocks.blockCreateSchema.parse({ label: 'Study', startAt: '2030-01-15T02:00:00Z' }));
const note = (over: keep.NoteInput = {}) => keep.create(me, { title: 'Note', body: 'text', ...over });
/** what the note editor sends on every save: all fields, changed or not */
const editorSave = (n: keep.NoteDTO, over: keep.NoteInput) => ({
	type: n.type,
	title: n.title,
	body: n.body,
	color: n.color,
	pinned: n.pinned,
	items: n.items,
	labels: n.labels,
	binders: n.binders,
	images: [],
	...over,
});
const page = (title = 'Page', parentId: string | null = null) => pages.create(me, { parentId, title });
const todoDoc = {
	type: 'doc' as const,
	content: [
		{
			type: 'taskList',
			content: [
				{
					type: 'taskItem',
					attrs: { checked: false, id: 'abcd1234' },
					content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Buy milk' }] }],
				},
			],
		},
	],
};
/** a parent page with a subpage, a header pin and a to-do reminder */
function richPage() {
	const p = page('Parent');
	page('Child', p.id);
	pages.update(me, p.id, { doc: todoDoc });
	pages.setPins(me, [p.id]);
	reminders.add(me, 'page_todo', todoSourceId(p.id, 'abcd1234'), { at: AT });
	return p;
}
const reminder = () => reminders.add(me, 'planner_item', item().id, { offset: '1d' });
const done = (id: string) => on('POST /api/reminders/[id]', id, { action: 'done' });
const ICS = [
	'BEGIN:VCALENDAR',
	'BEGIN:VEVENT',
	'UID:one@test',
	'SUMMARY:Lecture',
	'DTSTART:20300115T020000Z',
	'END:VEVENT',
	'END:VCALENDAR',
].join('\r\n');
const dbRecord = () => {
	const d = dbs.create(me, { pageId: null, title: 'Table' });
	return dbs.addRecord(me, d.id);
};
/** a table with a choice column that one record, and the view's sort and filter, use */
function dbTable() {
	const { id } = dbs.create(me, { pageId: null, title: 'Table' });
	const d = dbs.get(me, id);
	const options = [{ id: 'o0', label: 'To do', color: 'work' }];
	const status = dbs.addProp(me, id, { name: 'Status', type: 'select', config: { options } }).id;
	const name = d.props[0]!.id;
	const rec = dbs.addRecord(me, id, { [name]: 'Row', [status]: 'o0' }).id;
	const config = {
		sort: { prop: status, dir: 'asc' as const },
		filters: [{ prop: status, op: 'is', value: 'o0' }],
	};
	dbs.patchView(me, d.viewId, { config });
	return { id, name, status, rec, view: d.viewId };
}
const act =
	(key: string, o: Parameters<typeof call>[2] = {}) =>
	() =>
		call(user, key, o);
const on = (key: string, id: string, body?: unknown) => act(key, { params: { id }, body });
const savePage = (fields: object) => {
	const p = page();
	return on('PATCH /api/pages/[id]', p.id, { ...fields, revision: p.revision });
};

const TEXT = 'typing: the editor has its own undo';
const FOREVER = 'permanent delete: asks first and says it cannot be undone';
const ACCESS = 'access and accounts: Ctrl+Z must never bring access back';
const SETTING = 'setting: the same control sets it back';
const PUSH = 'push subscription of this device: the same switch sets it back';
const OWN_TOAST = 'its own message Undo moves the made pages to Trash (D-V4-23); not a Ctrl+Z step';
const TOAST_ITSELF = 'this is the Undo of the message itself';

const TABLE: Record<string, Scenario | string> = {
	// ---------- planner ----------
	'POST /api/items': existing(() => act('POST /api/items', { body: { title: 'A', date: DAY } })),
	'PATCH /api/items/[id]': existing(() => on('PATCH /api/items/[id]', item().id, { title: 'B' })),
	'DELETE /api/items/[id]': existing(() => on('DELETE /api/items/[id]', item().id)),
	'POST /api/items/[id]/cycle': existing(() => on('POST /api/items/[id]/cycle', item().id)),
	'POST /api/items/[id]/duplicate': existing(() =>
		on('POST /api/items/[id]/duplicate', item().id, { date: '2030-01-16' }),
	),
	'POST /api/items/[id]/skip': existing(() => {
		const i = item({ rrule: 'FREQ=DAILY' });
		return on('POST /api/items/[id]/skip', `${i.id}@2030-01-16`);
	}),
	'POST /api/items/[id]/show': needed(() => on('POST /api/items/[id]/show', item().id, { on: 'planner' })),
	'POST /api/items/move-all': existing(() => {
		item({ date: '2020-01-01' });
		return act('POST /api/items/move-all');
	}),
	'POST /api/quickadd': existing(() => act('POST /api/quickadd', { body: { text: 'call mum /calendar' } })),
	'POST /api/blocks': existing(() =>
		act('POST /api/blocks', { body: { label: 'B', startAt: '2030-01-15T02:00:00Z' } }),
	),
	'PATCH /api/blocks/[id]': existing(() => on('PATCH /api/blocks/[id]', block().id, { label: 'C' })),
	'DELETE /api/blocks/[id]': existing(() => on('DELETE /api/blocks/[id]', block().id)),
	'POST /api/blocks/[id]/cycle': existing(() => on('POST /api/blocks/[id]/cycle', block().id)),
	'POST /api/blocks/[id]/duplicate': existing(() =>
		on('POST /api/blocks/[id]/duplicate', block().id, { startAt: '2030-01-16T02:00:00Z' }),
	),
	'POST /api/trash/[batch]/restore': needed(() => {
		const i = item();
		item({ title: 'step', parentId: i.id });
		blocks.create(me, blocks.blockCreateSchema.parse({ itemId: i.id, startAt: '2030-01-15T02:00:00Z' }));
		const { batch } = items.softDelete(me, i.id);
		return act('POST /api/trash/[batch]/restore', { params: { batch } });
	}),
	'ACTION /trash?restore': needed(() => {
		const { batch } = items.softDelete(me, item().id);
		return act('ACTION /trash?restore', { form: { batch } });
	}),
	'POST /api/item-types': needed(() => act('POST /api/item-types', { body: { name: 'Gym', bg: '#123456' } })),
	'POST /api/item-types/presets': needed(() =>
		act('POST /api/item-types/presets', { body: { slug: 'class' } }),
	),
	'POST /api/item-types/reorder': needed(() => {
		const ids = itemtypes.list(me).map((t) => t.id);
		return act('POST /api/item-types/reorder', { body: { ids: ids.reverse() } });
	}),
	'PATCH /api/item-types/[id]': needed(() => {
		const t = itemtypes.create(me, { name: 'Gym', bg: '#123456' });
		return on('PATCH /api/item-types/[id]', t.id, { name: 'Run', bg: '#654321' });
	}),
	'PATCH /api/item-types/[id] #default': needed(() => {
		const t = itemtypes.create(me, { name: 'Gym', bg: '#123456' });
		return on('PATCH /api/item-types/[id]', t.id, { isDefault: true });
	}),
	'DELETE /api/item-types/[id]': existing(() => {
		const t = itemtypes.create(me, { name: 'Gym', bg: '#123456' });
		return on('DELETE /api/item-types/[id]', t.id, { moveTo: null });
	}),

	// ---------- reminders ----------
	'POST /api/reminders': needed(() => {
		const i = item();
		return act('POST /api/reminders', { body: { source: 'planner_item', sourceId: i.id, offset: '1d' } });
	}),
	'DELETE /api/reminders/[id]': needed(() => on('DELETE /api/reminders/[id]', reminder().id)),
	'POST /api/reminders/[id]': needed(() => done(reminder().id)),
	'POST /api/reminders/[id] #done block': needed(() =>
		done(reminders.add(me, 'planner_block', block().id, { offset: '1d' }).id),
	),
	'POST /api/reminders/[id] #done note': needed(() =>
		done(reminders.add(me, 'keep_note', note().id, { at: AT }).id),
	),
	'POST /api/reminders/[id] #done page to-do': needed(() => {
		const p = page();
		pages.update(me, p.id, { doc: todoDoc });
		return done(reminders.add(me, 'page_todo', todoSourceId(p.id, 'abcd1234'), { at: AT }).id);
	}),
	'POST /api/reminders/[id] #done record': needed(() =>
		done(reminders.add(me, 'database_record', dbRecord().id, { at: AT }).id),
	),
	'POST /api/reminders/[id] #done repeating': needed(() => {
		const i = item({ rrule: 'FREQ=DAILY' });
		return done(reminders.add(me, 'planner_item', i.id, { offset: '1d' }).id);
	}),
	'POST /api/reminders/[id] #snooze10': needed(() =>
		on('POST /api/reminders/[id]', reminder().id, { action: 'snooze10' }),
	),
	'POST /api/reminders/[id] #tomorrow': needed(() =>
		on('POST /api/reminders/[id]', reminder().id, { action: 'tomorrow' }),
	),

	// ---------- keep ----------
	'POST /api/keep/labels': needed(() => act('POST /api/keep/labels', { body: { name: 'home' } })),
	'PATCH /api/keep/labels/[id]': needed(() =>
		on('PATCH /api/keep/labels/[id]', keep.createLabel(me, 'home').id, { name: 'work' }),
	),
	'DELETE /api/keep/labels/[id]': needed(() => {
		const a = keep.createLabel(me, 'a').id;
		const b = keep.createLabel(me, 'b').id;
		note({ labels: [a, b] });
		note({ labels: [a] });
		return on('DELETE /api/keep/labels/[id]', a);
	}),
	'POST /api/keep/binders': needed(() => act('POST /api/keep/binders', { body: { name: 'Box' } })),
	'PATCH /api/keep/binders/[id]': needed(() =>
		on('PATCH /api/keep/binders/[id]', keep.createBinder(me, 'Box').id, { name: 'Bin' }),
	),
	'DELETE /api/keep/binders/[id]': needed(() => {
		keep.createBinder(me, 'first');
		const b = keep.createBinder(me, 'Box').id;
		keep.createBinder(me, 'last');
		note({ binders: [b] });
		note({ binders: [b] });
		return on('DELETE /api/keep/binders/[id]', b);
	}),
	'POST /api/keep/binders/reorder': needed(() => {
		const ids = [keep.createBinder(me, 'a').id, keep.createBinder(me, 'b').id];
		return act('POST /api/keep/binders/reorder', { body: { ids: ids.reverse() } });
	}),
	'POST /api/keep/notes': needed(() => {
		const l = keep.createLabel(me, 'home').id;
		const b = keep.createBinder(me, 'Box').id;
		return act('POST /api/keep/notes', {
			body: {
				type: 'checklist',
				title: 'List',
				labels: [l],
				binders: [b],
				items: [{ text: 'milk', checked: false, parentId: null }],
			},
		});
	}),
	'PATCH /api/keep/notes/[id]': existing(() =>
		on('PATCH /api/keep/notes/[id]', note().id, { archived: true }),
	),
	'PATCH /api/keep/notes/[id] #colour': needed(() =>
		on('PATCH /api/keep/notes/[id]', note().id, { color: keep.NOTE_COLORS[0] }),
	),
	'PATCH /api/keep/notes/[id] #labels': needed(() => {
		const a = keep.createLabel(me, 'a').id;
		const b = keep.createLabel(me, 'b').id;
		return on('PATCH /api/keep/notes/[id]', note({ labels: [a] }).id, { labels: [b] });
	}),
	'PATCH /api/keep/notes/[id] #binders': needed(() => {
		const a = keep.createBinder(me, 'a').id;
		const b = keep.createBinder(me, 'b').id;
		const n = note({ binders: [a] }).id;
		note({ binders: [a] });
		return on('PATCH /api/keep/notes/[id]', n, { binders: [b] });
	}),
	'PATCH /api/keep/notes/[id] #labels in the editor save': needed(() => {
		const l = keep.createLabel(me, 'a').id;
		const n = keep.create(me, { title: 'Note', body: 'text' });
		return on('PATCH /api/keep/notes/[id]', n.id, editorSave(n, { labels: [l] }));
	}),
	'PATCH /api/keep/notes/[id] #text': needed(() => {
		const n = keep.create(me, { title: 'Note', body: 'text' });
		return on('PATCH /api/keep/notes/[id]', n.id, editorSave(n, { body: 'text more' }));
	}),
	'DELETE /api/keep/notes/[id]': FOREVER,
	'POST /api/keep/notes/[id]/duplicate': needed(() => {
		const l = keep.createLabel(me, 'home').id;
		return on('POST /api/keep/notes/[id]/duplicate', note({ labels: [l] }).id);
	}),
	'POST /api/keep/notes/[id]/page': needed(() => {
		const l = keep.createLabel(me, 'home').id;
		const b = keep.createBinder(me, 'Box').id;
		return on(
			'POST /api/keep/notes/[id]/page',
			note({ labels: [l], binders: [b], color: keep.NOTE_COLORS[0] }).id,
		);
	}),
	'POST /api/keep/notes/[id]/plan': needed(() => {
		const l = keep.createLabel(me, 'home').id;
		return on('POST /api/keep/notes/[id]/plan', note({ labels: [l], color: keep.NOTE_COLORS[1] }).id, {
			date: '2030-01-20',
			startTime: '10:00',
			endTime: '10:30',
			showOn: 'both',
			remind: 'at_start',
		});
	}),
	'POST /api/keep/notes/[id]/move': needed(() => {
		const low = note().id;
		const high = note().id;
		return on('POST /api/keep/notes/[id]/move', low, { before: high });
	}),
	'POST /api/keep/notes/[id]/move #binder': needed(() => {
		const b = keep.createBinder(me, 'Box').id;
		const low = note({ binders: [b] }).id;
		const high = note({ binders: [b] }).id;
		return on('POST /api/keep/notes/[id]/move', low, { before: high, binder: b });
	}),
	'POST /api/keep/notes/bulk': needed(() => {
		const ids = [note({ pinned: true }).id, note().id, note().id];
		return act('POST /api/keep/notes/bulk', { body: { ids, archived: true } });
	}),

	// ---------- pages ----------
	'POST /api/pages': needed(() => act('POST /api/pages', { body: { title: 'New' } })),
	'PATCH /api/pages/[id]': existing(() => savePage({ title: 'Renamed' })),
	'PATCH /api/pages/[id] #icon': existing(() => savePage({ icon: '*' })),
	'PATCH /api/pages/[id] #text': TEXT,
	'DELETE /api/pages/[id]': needed(() => on('DELETE /api/pages/[id]', richPage().id)),
	'POST /api/pages/[id]/archive': existing(() => on('POST /api/pages/[id]/archive', page().id)),
	'POST /api/pages/[id]/restore': needed(() => {
		const p = richPage();
		pages.archive(me, p.id);
		return on('POST /api/pages/[id]/restore', p.id);
	}),
	'POST /api/pages/trash/[batch]/restore': needed(() => {
		const { batch } = pages.trash(me, richPage().id);
		return act('POST /api/pages/trash/[batch]/restore', { params: { batch } });
	}),
	'POST /api/pages/[id]/move': existing(() => {
		const parent = page('Parent');
		return on('POST /api/pages/[id]/move', page().id, { parentId: parent.id });
	}),
	'POST /api/pages/[id]/template': existing(() =>
		on('POST /api/pages/[id]/template', page().id, { on: true }),
	),
	'POST /api/pages/[id]/from-template': needed(() => {
		const p = page('Tpl');
		pages.update(me, p.id, { doc: todoDoc });
		pages.setTemplate(me, p.id, true);
		return on('POST /api/pages/[id]/from-template', p.id, {});
	}),
	'PUT /api/page-shortcuts': needed(() => {
		const a = page('a').id;
		const b = page('b').id;
		pages.setPins(me, [a, b]); // the two swap places
		return act('PUT /api/page-shortcuts', { body: { ids: [b, a] } });
	}),
	'POST /api/pages/[id]/from-template #with database': needed(() => {
		const p = page('Tpl');
		const { id } = dbs.create(me, { pageId: p.id, title: 'Table' });
		pages.update(me, p.id, {
			doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: id } }] },
		});
		pages.setTemplate(me, p.id, true);
		return on('POST /api/pages/[id]/from-template', p.id, {});
	}),
	'POST /api/databases': needed(() => act('POST /api/databases', { body: { title: 'New' } })),
	'PATCH /api/databases/[id]': needed(() =>
		on('PATCH /api/databases/[id]', dbTable().id, { title: 'Renamed' }),
	),
	'POST /api/databases/[id]/properties': needed(() =>
		on('POST /api/databases/[id]/properties', dbTable().id, { name: 'kg', type: 'number' }),
	),
	'POST /api/databases/[id]/records': needed(() => {
		const t = dbTable();
		return on('POST /api/databases/[id]/records', t.id, { values: { [t.name]: 'Second' } });
	}),
	'POST /api/databases/[id]/views': needed(() =>
		on('POST /api/databases/[id]/views', dbTable().id, { name: 'Board', type: 'board' }),
	),
	'PATCH /api/database-properties/[id]': needed(() =>
		on('PATCH /api/database-properties/[id]', dbTable().status, { name: 'State', position: 7 }),
	),
	'DELETE /api/database-properties/[id]': needed(() =>
		act('DELETE /api/database-properties/[id]', { params: { id: dbTable().status }, query: '?confirm=1' }),
	),
	'PATCH /api/database-records/[id]': needed(() => {
		const t = dbTable();
		dbs.recordPage(me, t.rec);
		return on('PATCH /api/database-records/[id]', t.rec, { values: { [t.name]: 'Other', [t.status]: null } });
	}),
	'POST /api/database-records/[id]/page': needed(() =>
		on('POST /api/database-records/[id]/page', dbTable().rec),
	),
	'PATCH /api/database-views/[id]': needed(() =>
		on('PATCH /api/database-views/[id]', dbTable().view, { name: 'Mine', config: { conj: 'or' } }),
	),
	'DELETE /api/database-views/[id]': needed(() => {
		const t = dbTable();
		dbs.addView(me, t.id, 'Second');
		return on('DELETE /api/database-views/[id]', t.view);
	}),
	'POST /api/pages/[id]/duplicate': OWN_TOAST,
	'POST /api/pages/import': OWN_TOAST,
	'DELETE /api/pages/import': TOAST_ITSELF,
	'POST /api/pages/starter': OWN_TOAST,
	'DELETE /api/pages/starter': TOAST_ITSELF,

	// ---------- databases ----------
	'DELETE /api/database-records/[id]': existing(() => on('DELETE /api/database-records/[id]', dbRecord().id)),

	// ---------- no entry ----------
	'POST /api/undo': 'undo itself',
	'POST /api/attachments': 'upload: a file nobody uses is cleaned up',
	'PATCH /api/me/prefs': SETTING,
	'POST /api/push': PUSH,
	'DELETE /api/push': PUSH,
	'POST /api/push/test': 'sends a test message, changes no user data',
	'POST /api/shares/[kind]/[id]': ACCESS,
	'DELETE /api/shares/[kind]/[id]': ACCESS,
	'ACTION /login?default': ACCESS,
	'ACTION /logout?default': ACCESS,
	'ACTION /setup?default': ACCESS,
	'ACTION /signup?default': ACCESS,
	'ACTION /settings/account?importV1': 'one-time import of the old v1 notes, from its own button',
	'ACTION /settings/account?profile': SETTING,
	'ACTION /settings/account?password': ACCESS,
	'ACTION /settings/calendar-feed?create': ACCESS,
	'ACTION /settings/calendar-feed?rotate': ACCESS,
	'ACTION /settings/calendar-feed?off': ACCESS,
	'ACTION /settings/import?default': existing(() =>
		act('ACTION /settings/import?default', {
			form: { ics: 'import', file: new File([ICS], 'a.ics') },
		}),
	),
	'ACTION /settings/import?default #v1 files':
		'admin re-reads the v1 seed files: adds or updates by their own ids, run on purpose',
	'ACTION /settings/sessions?revoke': ACCESS,
	'ACTION /settings/sessions?others': ACCESS,
	'ACTION /settings/sharing?make': ACCESS,
	'ACTION /settings/sharing?cancel': ACCESS,
	'ACTION /settings/sharing?redeem': ACCESS,
	'ACTION /settings/sharing?remove': ACCESS,
	'ACTION /settings/sharing?leave': ACCESS,
	'ACTION /settings/sharing?overlap': SETTING,
	'ACTION /settings/users?mode': ACCESS,
	'ACTION /settings/users?invite': ACCESS,
	'ACTION /settings/users?disable': ACCESS,
	'ACTION /settings/users?revoke': ACCESS,
};

const scenarios = Object.entries(TABLE).filter((e): e is [string, Scenario] => typeof e[1] !== 'string');

describe('undo coverage', () => {
	it('an editor save that changes nothing makes no entry, though every field is sent', async () => {
		const n = keep.create(me, { title: 'Note', body: 'text' });
		const r = await on('PATCH /api/keep/notes/[id]', n.id, editorSave(n, {}))();
		expect([r.status, entries(me)]).toEqual([200, 0]);
	});

	it('the Month calendar switch makes no entry: the switch itself sets it back', async () => {
		const t = itemtypes.create(me, { name: 'Gym', bg: '#123456' });
		const r = await on('PATCH /api/item-types/[id]', t.id, { onCalendar: false })();
		expect([r.status, entries(me)]).toEqual([200, 0]);
	});

	it('every route and form action that changes data is in the table', () => {
		const listed = new Set(Object.keys(TABLE).map((k) => k.split(' #')[0]));
		const missing = [...routes.keys()].filter((k) => !listed.has(k));
		const gone = [...listed].filter((k) => !routes.has(k as string));
		expect(missing, 'no undo scenario and no reason: add the route to TABLE').toEqual([]);
		expect(gone, 'TABLE names a route that does not exist').toEqual([]);
	});

	it.each(scenarios)('%s makes one undo entry', async (_key, s) => {
		const run = s.setup();
		const before = dump();
		const n = entries(me);
		const r = await run();
		expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
		expect(entries(me) - n, 'new rows in undo_actions').toBe(1);
		const isForm = _key.startsWith('ACTION');
		if (!isForm) expect(r.undo).toEqual({ id: expect.any(String), label: expect.any(String) });
		if (!s.playback) return;
		expect(dump(), 'the action changed nothing').not.toEqual(before);
		const u = await call(user, 'POST /api/undo', { body: r.undo ? { id: r.undo.id } : {} });
		expect(u.status, JSON.stringify(u.body)).toBe(200);
		expect(dump()).toEqual(before);
	});
});
