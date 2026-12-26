// Charter 14 Batch 1 API edge-case regressions (#2, #3, #4, #8, #10, #12a).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import { ApiFail } from '../../src/lib/server/http';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as reminders from '../../src/lib/server/reminders';
import { undo } from '../../src/lib/server/undo';
import { itemView } from '../../src/lib/server/itemview';
import { GET as DB_GET } from '../../src/routes/api/databases/[id]/+server';
import { POST as CYCLE_POST } from '../../src/routes/api/items/[id]/cycle/+server';
import { PATCH as PAGE_PATCH } from '../../src/routes/api/pages/[id]/+server';
import { POST as ITEM_POST } from '../../src/routes/api/items/+server';
import { POST as SHOW_POST } from '../../src/routes/api/items/[id]/show/+server';
import { POST as ATT_POST } from '../../src/routes/api/attachments/+server';
import { addDays, todayLocal } from '../../src/lib/time';

let user: App.SafeUser;

beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	user = usersRepo.safe(
		usersRepo.createWithCalendar({
			username: 'alice',
			displayName: 'Alice',
			passwordHash: 'x',
			role: 'member',
		}),
	);
});

afterEach(() => {
	vi.restoreAllMocks();
});

const ev = <T>(url: string, init: RequestInit = {}, params: Record<string, string> = {}) =>
	({
		params,
		locals: { user },
		url: new URL(url),
		request: new Request(url, init),
	}) as unknown as T;

describe('#2 GET /api/databases/[id] offset/limit validation', () => {
	it.each([
		'limit=-5',
		'offset=-1',
		'limit=0',
		'limit=2.9',
		'offset=1.5',
		'offset=Infinity',
		'limit=Infinity',
		'limit=abc',
		'offset=abc',
		'limit=1e2',
		'offset=99999999999999999999',
		'limit= 5',
	])('rejects ?%s with 400 bad_request', async (qs) => {
		const { id } = dbs.create(user.id, { pageId: null, title: 'DB' });
		const res = await DB_GET(
			ev<Parameters<typeof DB_GET>[0]>(`http://localhost/api/databases/${id}?${qs}`, {}, { id }),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe('bad_request');
	});

	it('paginates valid params and preserves defaults when omitted or empty', async () => {
		const { id } = dbs.create(user.id, { pageId: null, title: 'DB' });
		const d = dbs.get(user.id, id);
		const titleProp = d.props.find((p) => p.type === 'title')!.id;
		for (let i = 1; i <= 5; i++) {
			dbs.addRecord(user.id, id, { [titleProp]: `Row ${i}` });
		}

		const resPage = await DB_GET(
			ev<Parameters<typeof DB_GET>[0]>(`http://localhost/api/databases/${id}?offset=1&limit=2`, {}, { id }),
		);
		expect(resPage.status).toBe(200);
		const paged = (await resPage.json()) as { database: { rows: unknown[]; total: number } };
		expect(paged.database.total).toBe(5);
		expect(paged.database.rows).toHaveLength(2);

		const resDefault = await DB_GET(
			ev<Parameters<typeof DB_GET>[0]>(`http://localhost/api/databases/${id}`, {}, { id }),
		);
		expect(resDefault.status).toBe(200);
		expect(((await resDefault.json()) as { database: { rows: unknown[] } }).database.rows).toHaveLength(5);

		const resEmpty = await DB_GET(
			ev<Parameters<typeof DB_GET>[0]>(`http://localhost/api/databases/${id}?offset=&limit=`, {}, { id }),
		);
		expect(resEmpty.status).toBe(200);
		expect(((await resEmpty.json()) as { database: { rows: unknown[] } }).database.rows).toHaveLength(5);
	});
});

describe('#3 POST /api/items/[id]/cycle malformed JSON handling', () => {
	const mkSeries = () => {
		const base = items.create(
			user.id,
			items.itemCreateSchema.parse({
				title: 'Water plants',
				date: todayLocal(user.timezone),
				rrule: 'FREQ=DAILY',
			}),
		);
		return items.patch(user.id, base.id, { repeatFromCompletion: true, status: 'doing' });
	};

	it('rejects malformed JSON with 400 without ticking the series', async () => {
		const s = mkSeries();
		const res = await CYCLE_POST(
			ev<Parameters<typeof CYCLE_POST>[0]>(
				`http://localhost/api/items/${s.id}/cycle`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: `{"seenDate":"${s.date}`,
				},
				{ id: s.id },
			),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: { code: string; message: string } };
		expect(body.error.code).toBe('bad_request');
		expect(body.error.message).toBe('Body must be JSON');
		expect(items.mustOwn(user.id, s.id).date).toBe(s.date);
	});

	it('still ticks on empty or whitespace-only body', async () => {
		const s1 = mkSeries();
		const res1 = await CYCLE_POST(
			ev<Parameters<typeof CYCLE_POST>[0]>(
				`http://localhost/api/items/${s1.id}/cycle`,
				{ method: 'POST' },
				{ id: s1.id },
			),
		);
		expect(res1.status).toBe(200);
		expect(items.mustOwn(user.id, s1.id).date).not.toBe(s1.date);

		const s2 = mkSeries();
		const res2 = await CYCLE_POST(
			ev<Parameters<typeof CYCLE_POST>[0]>(
				`http://localhost/api/items/${s2.id}/cycle`,
				{ method: 'POST', body: '   \n\t ' },
				{ id: s2.id },
			),
		);
		expect(res2.status).toBe(200);
		expect(items.mustOwn(user.id, s2.id).date).not.toBe(s2.date);
	});

	it('accepts valid seenDate and detects stale completion', async () => {
		const s = mkSeries();
		const res1 = await CYCLE_POST(
			ev<Parameters<typeof CYCLE_POST>[0]>(
				`http://localhost/api/items/${s.id}/cycle`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ seenDate: s.date }),
				},
				{ id: s.id },
			),
		);
		expect(res1.status).toBe(200);
		const after1 = items.mustOwn(user.id, s.id).date;
		expect(after1).not.toBe(s.date);

		items.patch(user.id, s.id, { status: 'doing' });
		const res2 = await CYCLE_POST(
			ev<Parameters<typeof CYCLE_POST>[0]>(
				`http://localhost/api/items/${s.id}/cycle`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ seenDate: s.date }),
				},
				{ id: s.id },
			),
		);
		expect(res2.status).toBe(200);
		expect(((await res2.json()) as { stale?: boolean }).stale).toBe(true);
		expect(items.mustOwn(user.id, s.id).date).toBe(after1);
	});
});

describe('#4 PATCH /api/pages/[id] atomic title sync + undo', () => {
	const mkRecordPage = (initial = 'Old Title') => {
		const { id: dbId } = dbs.create(user.id, { pageId: null, title: 'DB' });
		const d = dbs.get(user.id, dbId);
		const titleProp = d.props.find((p) => p.type === 'title')!.id;
		const rec = dbs.addRecord(user.id, dbId, { [titleProp]: initial });
		const pageId = dbs.recordPage(user.id, rec.id);
		const titleVal = () =>
			dbs.get(user.id, dbId).rows.find((r) => r.id === rec.id)?.values[titleProp] ?? null;
		const recRev = () =>
			(
				handle().sqlite.prepare('SELECT revision FROM database_records WHERE id = ?').get(rec.id) as {
					revision: number;
				}
			).revision;
		return { dbId, recId: rec.id, pageId, titleVal, recRev };
	};

	it('updates and undoes linked DB title cell atomically on combined title + icon', async () => {
		const { pageId, titleVal } = mkRecordPage('Old Title');
		const revision = pages.get(user.id, pageId, false).revision;
		const res = await PAGE_PATCH(
			ev<Parameters<typeof PAGE_PATCH>[0]>(
				`http://localhost/api/pages/${pageId}`,
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ revision, icon: '📄', title: 'New Title' }),
				},
				{ id: pageId },
			),
		);
		expect(res.status).toBe(200);
		const payload = (await res.json()) as { undo: { id: string } };
		expect(pages.get(user.id, pageId, false).title).toBe('New Title');
		expect(pages.get(user.id, pageId, false).icon).toBe('📄');
		expect(titleVal()).toBe('New Title');

		undo(user.id, payload.undo.id);
		expect(pages.get(user.id, pageId, false).title).toBe('Old Title');
		expect(pages.get(user.id, pageId, false).icon).toBeNull();
		expect(titleVal()).toBe('Old Title');
	});

	it('updates and undoes linked DB title cell atomically on combined title + doc', async () => {
		const { pageId, titleVal } = mkRecordPage('Doc Old');
		const revision = pages.get(user.id, pageId, false).revision;
		const res = await PAGE_PATCH(
			ev<Parameters<typeof PAGE_PATCH>[0]>(
				`http://localhost/api/pages/${pageId}`,
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						revision,
						title: 'Doc New',
						doc: { type: 'doc', content: [{ type: 'paragraph' }] },
					}),
				},
				{ id: pageId },
			),
		);
		expect(res.status).toBe(200);
		const payload = (await res.json()) as { undo: { id: string } };
		expect(titleVal()).toBe('Doc New');

		undo(user.id, payload.undo.id);
		expect(pages.get(user.id, pageId, false).title).toBe('Doc Old');
		expect(titleVal()).toBe('Doc Old');
	});

	it('updates and undoes linked DB title cell atomically on combined title + coverAttachmentId', async () => {
		const { pageId, titleVal } = mkRecordPage('Cover Old');
		const revision = pages.get(user.id, pageId, false).revision;
		const res = await PAGE_PATCH(
			ev<Parameters<typeof PAGE_PATCH>[0]>(
				`http://localhost/api/pages/${pageId}`,
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ revision, title: 'Cover New', coverAttachmentId: null }),
				},
				{ id: pageId },
			),
		);
		expect(res.status).toBe(200);
		const payload = (await res.json()) as { undo: { id: string } };
		expect(titleVal()).toBe('Cover New');

		undo(user.id, payload.undo.id);
		expect(pages.get(user.id, pageId, false).title).toBe('Cover Old');
		expect(titleVal()).toBe('Cover Old');
	});

	it('syncs pure rename once inside transaction without extra revision bump', async () => {
		const { pageId, titleVal, recRev } = mkRecordPage('Alpha');
		const revBefore = recRev();
		const revision = pages.get(user.id, pageId, false).revision;
		const res = await PAGE_PATCH(
			ev<Parameters<typeof PAGE_PATCH>[0]>(
				`http://localhost/api/pages/${pageId}`,
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ revision, title: 'Beta' }),
				},
				{ id: pageId },
			),
		);
		expect(res.status).toBe(200);
		expect(titleVal()).toBe('Beta');
		expect(recRev()).toBe(revBefore + 1);
	});
});

describe('#8 POST /api/items defaultReminder error handling', () => {
	it('swallows past ApiFail and still creates the item', async () => {
		usersRepo.setPrefs(user.id, { defaultReminder: '1d' });
		user = usersRepo.safe(usersRepo.byId(user.id)!);
		const yesterday = addDays(todayLocal(user.timezone), -2);
		const res = await ITEM_POST(
			ev<Parameters<typeof ITEM_POST>[0]>('http://localhost/api/items', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Past task', date: yesterday }),
			}),
		);
		expect(res.status).toBe(201);
	});

	it('surfaces non-past ApiFail instead of swallowing it', async () => {
		usersRepo.setPrefs(user.id, { defaultReminder: '1d' });
		user = usersRepo.safe(usersRepo.byId(user.id)!);
		vi.spyOn(reminders, 'add').mockImplementation(() => {
			throw new ApiFail(400, 'too_many', 'Too many reminders');
		});
		const tomorrow = addDays(todayLocal(user.timezone), 2);
		const res = await ITEM_POST(
			ev<Parameters<typeof ITEM_POST>[0]>('http://localhost/api/items', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Blocked task', date: tomorrow }),
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe('too_many');
	});

	it('rethrows unexpected DB/internal errors from reminders.add', async () => {
		usersRepo.setPrefs(user.id, { defaultReminder: '1d' });
		user = usersRepo.safe(usersRepo.byId(user.id)!);
		vi.spyOn(reminders, 'add').mockImplementation(() => {
			throw new Error('SQLITE_BUSY: database is locked');
		});
		const tomorrow = addDays(todayLocal(user.timezone), 2);
		await expect(
			ITEM_POST(
				ev<Parameters<typeof ITEM_POST>[0]>('http://localhost/api/items', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title: 'Busy task', date: tomorrow }),
				}),
			),
		).rejects.toThrow('SQLITE_BUSY');
	});
});

describe('#10 @YYYY-MM-DD rejected on non-repeating items', () => {
	it('returns 404 in itemView and POST /api/items/[id]/show', async () => {
		const single = items.create(
			user.id,
			items.itemCreateSchema.parse({ title: 'One-off', date: todayLocal(user.timezone) }),
		);
		const raw = `${single.id}@${todayLocal(user.timezone)}`;

		expect(() => itemView(user, raw)).toThrowError(ApiFail);
		try {
			itemView(user, raw);
		} catch (err) {
			expect((err as ApiFail).status).toBe(404);
		}

		const res = await SHOW_POST(
			ev<Parameters<typeof SHOW_POST>[0]>(
				`http://localhost/api/items/${encodeURIComponent(raw)}/show`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ on: 'planner' }),
				},
				{ id: raw },
			),
		);
		expect(res.status).toBe(404);
	});
});

describe('#12a POST /api/attachments content-length validation', () => {
	it.each(['abc', '-5', '1.5', '', '+5', '1e2', '99999999999999999999'])(
		'rejects invalid content-length %j with 400',
		async (len) => {
			const res = await ATT_POST(
				ev<Parameters<typeof ATT_POST>[0]>('http://localhost/api/attachments?name=test.png', {
					method: 'POST',
					headers: { 'content-type': 'image/png', 'content-length': len },
					body: new Uint8Array([1, 2, 3]),
				}),
			);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: { code: string } };
			expect(body.error.code).toBe('bad_request');
		},
	);
});
