// A record's title is written from two places (table cell, record page): a rename is refused only when the
// title itself changed since the writer saw it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, dump, newUser } from './undo-harness';
import * as dbs from '../../src/lib/server/repo/databases';
import * as pages from '../../src/lib/server/repo/pages';
import { saveLine } from '../../src/lib/client/page-saves';

let user: App.SafeUser;
beforeEach(() => {
	freshDb();
	user = newUser('jeremy');
});
afterEach(() => vi.unstubAllGlobals());

const doc = (t: string) => ({
	type: 'doc' as const,
	content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
});

function table() {
	const me = user.id;
	const { id } = dbs.create(me, { pageId: null, title: 'W' });
	const name = dbs.get(me, id).props[0]!.id;
	const note = dbs.addProp(me, id, { name: 'Note', type: 'text', config: {} }).id;
	const rec = dbs.addRecord(me, id, { [name]: 'Bench' }).id;
	const page = dbs.recordPage(me, rec);
	return { name, note, rec, page };
}
type T = ReturnType<typeof table>;
const row = (t: T) => dbs.getRecord(user.id, t.rec).row;
const titles = (t: T) => [row(t).values[t.name], pages.get(user.id, t.page, false).title];
const pageRev = (t: T) => pages.get(user.id, t.page, false).revision;

const cell = (t: T, values: Record<string, unknown>, more: Record<string, unknown> = {}) =>
	call(user, 'PATCH /api/database-records/[id]', { params: { id: t.rec }, body: { values, ...more } });
const pagePatch = (id: string, body: Record<string, unknown>) =>
	call(user, 'PATCH /api/pages/[id]', { params: { id }, body });
const undo = (id: string) => call(user, 'POST /api/undo', { body: { id } });

describe('rename in the table', () => {
	const rename = (t: T, to: string, was: string, revision: number) =>
		cell(t, { [t.name]: to }, { revision, titleWas: was });

	it('a change of another cell or of the page text does not refuse it; twice in a row', async () => {
		const t = table();
		const revision = row(t).revision!;
		await cell(t, { [t.note]: 'elsewhere' }, { revision });
		await pagePatch(t.page, { doc: doc('elsewhere'), revision: pageRev(t) });
		expect((await rename(t, 'Squat', 'Bench', revision)).status).toBe(200);
		expect((await rename(t, 'Row', 'Squat', revision)).status).toBe(200);
		expect(titles(t)).toEqual(['Row', 'Row']);
		expect(row(t).values[t.note]).toBe('elsewhere');
	});

	it('is refused when the title changed since, and writes nothing', async () => {
		const t = table();
		const revision = row(t).revision!;
		await pagePatch(t.page, { title: 'Theirs', revision: pageRev(t), titleWas: 'Bench' });
		const before = dump();
		expect((await rename(t, 'Mine', 'Bench', revision)).status).toBe(409);
		expect(dump()).toEqual(before);
	});

	it('a lost reply then Retry is saved; the same without titleWas (old tab) still compares revisions', async () => {
		const t = table();
		const revision = row(t).revision!;
		expect((await rename(t, 'Squat', 'Bench', revision)).status).toBe(200);
		const retry = await rename(t, 'Squat', 'Bench', revision);
		expect([retry.status, retry.body.revision]).toEqual([200, revision + 1]);
		expect((await cell(t, { [t.name]: 'Old' }, { revision })).status).toBe(409);
	});

	it('titleWas does not lift the revision check of a save that writes other cells too', async () => {
		const t = table();
		const revision = row(t).revision!;
		await cell(t, { [t.note]: 'theirs' }, { revision });
		const r = await cell(t, { [t.name]: 'Squat', [t.note]: 'mine' }, { revision, titleWas: 'Bench' });
		expect(r.status).toBe(409);
	});

	it('undo takes the name back on both sides', async () => {
		const t = table();
		const r = await rename(t, 'Squat', 'Bench', row(t).revision!);
		expect((await undo(r.undo!.id)).status).toBe(200);
		expect(titles(t)).toEqual(['Bench', 'Bench']);
	});
});

describe('rename on the record page', () => {
	const rename = (t: T, title: string, titleWas: string | undefined, revision: number) =>
		pagePatch(t.page, { title, titleWas, revision });

	it('is refused when the table renamed it since, and writes nothing', async () => {
		const t = table();
		const revision = pageRev(t);
		await cell(t, { [t.name]: 'Theirs' });
		const before = dump();
		expect((await rename(t, 'Mine', 'Bench', revision)).status).toBe(409);
		expect(dump()).toEqual(before);
	});

	it('a change of the other cells or of the page text does not refuse it; twice in a row', async () => {
		const t = table();
		const revision = pageRev(t);
		await cell(t, { [t.note]: 'elsewhere' });
		await pagePatch(t.page, { doc: doc('elsewhere'), revision });
		expect((await rename(t, 'Squat', 'Bench', revision)).status).toBe(200);
		expect((await rename(t, 'Row', 'Squat', revision)).status).toBe(200);
		expect(titles(t)).toEqual(['Row', 'Row']);
		expect(pages.get(user.id, t.page).doc).toMatchObject(doc('elsewhere'));
	});

	it('a lost reply then Retry is saved', async () => {
		const t = table();
		const revision = pageRev(t);
		expect((await rename(t, 'Squat', 'Bench', revision)).status).toBe(200);
		expect((await rename(t, 'Squat', 'Bench', revision)).status).toBe(200);
		expect(titles(t)).toEqual(['Squat', 'Squat']);
	});

	it('an old tab without titleWas works as before', async () => {
		const t = table();
		expect((await rename(t, 'Squat', undefined, pageRev(t))).status).toBe(200);
		expect((await rename(t, 'Row', undefined, pageRev(t) - 1)).status).toBe(409);
	});

	it('undo takes the name back on both sides', async () => {
		const t = table();
		const r = await rename(t, 'Squat', 'Bench', pageRev(t));
		expect((await undo(r.undo!.id)).status).toBe(200);
		expect(titles(t)).toEqual(['Bench', 'Bench']);
	});

	it('a page that is no record keeps the whole-page lock', async () => {
		const id = pages.create(user.id, { parentId: null, title: 'Plain' }).id;
		const revision = pages.get(user.id, id, false).revision;
		await pagePatch(id, { doc: doc('elsewhere'), revision });
		expect((await pagePatch(id, { title: 'Mine', titleWas: 'Plain', revision })).status).toBe(409);
	});

	it('the save line says which title it saw, and never claims text it has not seen', async () => {
		const t = table();
		const line = saveLine(pages.get(user.id, t.page));
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			const r = await pagePatch(t.page, JSON.parse(init.body as string) as Record<string, unknown>);
			return new Response(JSON.stringify(r.body), { status: r.status });
		});
		await pagePatch(t.page, { doc: doc('theirs'), revision: pageRev(t) });
		await line.save({ title: 'Squat' });
		await line.save({ title: 'Row' });
		await expect(line.save({ doc: doc('mine') })).rejects.toMatchObject({ status: 409 });
		expect(pages.get(user.id, t.page).doc).toMatchObject(doc('theirs'));
		await cell(t, { [t.name]: 'Theirs' });
		await expect(line.save({ title: 'Mine' })).rejects.toMatchObject({ status: 409 });
		expect(titles(t)).toEqual(['Theirs', 'Theirs']);
	});

	const route = (t: T) =>
		vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
			const r = init?.body
				? await pagePatch(t.page, JSON.parse(init.body as string) as Record<string, unknown>)
				: { status: 200, body: { page: pages.get(user.id, t.page) } };
			return new Response(JSON.stringify(r.body), { status: r.status });
		});

	it('a draft put back after signing in: its title is saved, its text never over newer text', async () => {
		const t = table();
		const was = pages.get(user.id, t.page);
		await pagePatch(t.page, { doc: doc('theirs'), revision: was.revision });
		const line = saveLine(pages.get(user.id, t.page));
		route(t);
		line.rebase({ revision: was.revision, titleWas: was.title, doc: doc('mine') });
		await line.save({ title: 'Squat' });
		await expect(line.save({ doc: doc('mine') })).rejects.toMatchObject({ status: 409 });
		expect(pages.get(user.id, t.page).doc).toMatchObject(doc('theirs'));
		expect(titles(t)).toEqual(['Squat', 'Squat']);
	});

	it('a text save does not claim a title it never showed', async () => {
		const t = table();
		const line = saveLine(pages.get(user.id, t.page));
		route(t);
		await cell(t, { [t.name]: 'Theirs' });
		await line.save({ doc: doc('mine') });
		await expect(line.save({ title: 'Bench 2' })).rejects.toMatchObject({ status: 409 });
		expect(titles(t)).toEqual(['Theirs', 'Theirs']);
		// a refresh shows the new title, and a rename from there is fine
		line.sync(pages.get(user.id, t.page));
		await line.save({ title: 'Ours' });
		expect(titles(t)).toEqual(['Ours', 'Ours']);
	});

	it('a draft of the title only: the text on screen is the current one, so typing on is saved', async () => {
		const t = table();
		const was = pages.get(user.id, t.page);
		await pagePatch(t.page, { doc: doc('theirs'), revision: was.revision });
		const line = saveLine(pages.get(user.id, t.page));
		route(t);
		line.rebase({ revision: was.revision, titleWas: was.title, title: 'Squat' });
		await line.save({ title: 'Squat' });
		await line.save({ doc: doc('theirs and mine') });
		expect(pages.get(user.id, t.page).doc).toMatchObject(doc('theirs and mine'));
	});

	it('text whose reply was lost, then a rename, then Retry: our own write is no conflict', async () => {
		const t = table();
		const line = saveLine(pages.get(user.id, t.page));
		route(t);
		const real = fetch;
		vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
			await real(url, init);
			throw new TypeError('Failed to fetch');
		});
		await expect(line.save({ doc: doc('mine') })).rejects.toBeTruthy();
		vi.stubGlobal('fetch', real);
		await line.save({ title: 'Squat' });
		await line.save({ doc: doc('mine') });
		await line.save({ doc: doc('mine, more') });
		expect(pages.get(user.id, t.page).doc).toMatchObject(doc('mine, more'));
		expect(titles(t)).toEqual(['Squat', 'Squat']);
	});
});
