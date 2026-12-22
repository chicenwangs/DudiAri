// The save line: one writer per open page, saves in call order, and a lost reply is not a conflict.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveLine } from '../../src/lib/client/page-saves';

type Doc = { type: 'doc'; content: unknown[] };
const text = (t: string): Doc => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
});

/** next PATCH: 'e500' = 500, not stored · 'lost' = stored, no reply · 'drop' = not stored, no reply */
let plan: ('ok' | 'e500' | 'lost' | 'drop')[];
let server: {
	revision: number;
	title: string;
	icon: string | null;
	coverAttachmentId: string | null;
	doc: Doc;
};
/** one page id per test: the lines of a page share state */
let pageId: string;
let pages = 0;
let log: { method: string; body?: Record<string, unknown> }[];
let inFlight: number;
let maxInFlight: number;

const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
async function fakeFetch(_url: string, init: RequestInit): Promise<Response> {
	const method = init.method ?? 'GET';
	const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
	log.push({ method, body });
	if (method === 'GET') return reply(200, { page: structuredClone(server) });
	maxInFlight = Math.max(maxInFlight, ++inFlight);
	await new Promise((r) => setTimeout(r, 5));
	inFlight--;
	const what = plan.shift() ?? 'ok';
	if (what === 'e500') return reply(500, { error: { code: 'boom', message: 'boom' } });
	if (what === 'drop') throw new TypeError('network');
	const { revision, ...fields } = body!;
	delete fields.editSession;
	if (revision !== server.revision) return reply(409, { error: { code: 'conflict', message: 'changed' } });
	Object.assign(server, fields, { revision: server.revision + 1 });
	if (what === 'lost') throw new TypeError('network');
	return reply(200, { page: structuredClone(server) });
}
/** someone else's write */
const other = (title: string) => Object.assign(server, { title, revision: server.revision + 1 });
const patches = () => log.filter((l) => l.method === 'PATCH');
/** a save line for the page as the server has it now */
function lineOf(over: Partial<typeof server> = {}) {
	const p = { id: pageId, ...structuredClone(server), ...over };
	return saveLine(p);
}

beforeEach(() => {
	plan = [];
	server = { revision: 1, title: 'Start', icon: null, coverAttachmentId: null, doc: text('start') };
	pageId = `pg_${++pages}`;
	log = [];
	inFlight = maxInFlight = 0;
	vi.stubGlobal('fetch', fakeFetch);
});
afterEach(() => vi.unstubAllGlobals());

describe('saveLine', () => {
	it('sends two saves one after the other, the second with the new revision', async () => {
		const line = lineOf();
		const [a, b] = await Promise.all([line.save({ title: 'A' }, 'es1'), line.save({ doc: text('B') })]);
		expect(maxInFlight).toBe(1);
		expect(patches().map((p) => p.body?.revision)).toEqual([1, 2]);
		expect(patches()[0]?.body?.editSession).toBe('es1');
		expect([a.page.revision, b.page.revision]).toEqual([2, 3]);
	});

	it('a failed save rejects and the next one still goes out', async () => {
		plan = ['e500'];
		const line = lineOf();
		const a = line.save({ title: 'A' });
		const b = line.save({ title: 'B' });
		await expect(a).rejects.toMatchObject({ status: 500 });
		await expect(b).resolves.toMatchObject({ page: { title: 'B', revision: 2 } });
	});

	it('lost reply: saving the same content again resolves without a second write', async () => {
		plan = ['lost'];
		const line = lineOf();
		await expect(line.save({ title: 'A' })).rejects.toMatchObject({ status: 0 });
		await expect(line.save({ title: 'A' })).resolves.toMatchObject({ page: { title: 'A', revision: 2 } });
		expect(server.revision).toBe(2);
		await expect(line.save({ doc: text('after') })).resolves.toMatchObject({ page: { revision: 3 } });
	});

	it('lost reply: saving different content afterwards works', async () => {
		plan = ['lost'];
		const line = lineOf();
		await expect(line.save({ doc: text('one') })).rejects.toMatchObject({ status: 0 });
		await expect(line.save({ doc: text('two') })).resolves.toMatchObject({ page: { revision: 3 } });
		expect(server.doc).toEqual(text('two'));
	});

	it('lost reply, then another write on top (two ahead): still 409, server untouched', async () => {
		plan = ['lost'];
		const line = lineOf();
		await expect(line.save({ title: 'A' })).rejects.toMatchObject({ status: 0 });
		other('Theirs');
		await expect(line.save({ title: 'A2' })).rejects.toMatchObject({ status: 409 });
		expect(server).toMatchObject({ title: 'Theirs', revision: 3 });
	});

	it('unanswered save not stored, one ahead with other content: still 409, server untouched', async () => {
		plan = ['drop'];
		const line = lineOf();
		await expect(line.save({ title: 'A' })).rejects.toMatchObject({ status: 0 });
		other('Theirs');
		await expect(line.save({ title: 'A' })).rejects.toMatchObject({ status: 409 });
		expect(server).toMatchObject({ title: 'Theirs', revision: 2 });
	});

	it('a line that never saves leaves nothing behind (the server makes one per page view)', () => {
		const set = vi.spyOn(Map.prototype, 'set');
		lineOf();
		const kept = set.mock.calls.filter(([key]) => key === pageId);
		set.mockRestore();
		expect(kept).toEqual([]);
	});

	it('a plain 409 with nothing unanswered rejects with no GET', async () => {
		const line = lineOf();
		other('Theirs');
		await expect(line.save({ title: 'A' })).rejects.toMatchObject({ status: 409 });
		expect(log.map((l) => l.method)).toEqual(['PATCH']);
	});

	it('unanswered save of an unchanged title, then another write: the text is a 409', async () => {
		plan = ['drop'];
		const line = lineOf();
		await expect(line.save({ title: 'Start' })).rejects.toMatchObject({ status: 0 });
		Object.assign(server, { doc: text('theirs'), revision: server.revision + 1 });
		await expect(line.save({ doc: text('mine') })).rejects.toMatchObject({ status: 409 });
		expect(server.doc).toEqual(text('theirs'));
	});

	it('two lines of one page: the text waits for the icon and both are saved', async () => {
		const first = lineOf();
		const second = lineOf();
		const both = Promise.all([first.save({ icon: 'x' }), second.save({ doc: text('B') })]);
		await expect(both).resolves.toHaveLength(2);
		expect(maxInFlight).toBe(1);
		expect(server).toMatchObject({ icon: 'x', doc: text('B'), revision: 3 });
	});

	it('two lines of one page: text based on older text is still a 409', async () => {
		const first = lineOf();
		const second = lineOf();
		const a = first.save({ doc: text('A') });
		const b = second.save({ doc: text('B') });
		await expect(a).resolves.toMatchObject({ page: { revision: 2 } });
		await expect(b).rejects.toMatchObject({ status: 409 });
		expect(server.doc).toEqual(text('A'));
	});

	it('sync: an undo at the same revision is known, so a lost reply after it is not a conflict', async () => {
		plan = ['ok', 'lost'];
		const line = lineOf();
		await line.save({ icon: 'x' });
		server.icon = null; // Undo puts it back without a new revision
		line.sync({ id: pageId, ...structuredClone(server) });
		await expect(line.save({ doc: text('mine') })).rejects.toMatchObject({ status: 0 });
		await expect(line.save({ doc: text('mine') })).resolves.toMatchObject({ page: { revision: 3 } });
	});

	it('sync: a page of a newer revision changes nothing, so stale text is still a 409', async () => {
		const line = lineOf();
		Object.assign(server, { doc: text('theirs'), revision: server.revision + 1 });
		line.sync({ id: pageId, ...structuredClone(server) });
		await expect(line.save({ doc: text('mine') })).rejects.toMatchObject({ status: 409 });
		expect(server.doc).toEqual(text('theirs'));
	});
});
