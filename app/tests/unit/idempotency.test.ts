// #843, #577/#308: X-Idempotency-Key deduplicates replayed mutations after a lost reply (no DB migration).
import { describe, expect, it } from 'vitest';
import { json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { api } from '../../src/lib/server/http';
import { lookupIdempotency } from '../../src/lib/server/idempotency';

function makeEvent(opts: { userId?: string; method?: string; path?: string; key?: string }): RequestEvent {
	const headers = new Headers();
	if (opts.key) headers.set('x-idempotency-key', opts.key);
	const url = new URL(`http://localhost${opts.path ?? '/api/quickadd'}`);
	return {
		request: new Request(url, { method: opts.method ?? 'POST', headers }),
		url,
		locals: { user: opts.userId ? { id: opts.userId } : null },
	} as unknown as RequestEvent;
}

describe('API idempotency via X-Idempotency-Key', () => {
	it('runs a mutating handler once and replays the committed response for the same user and key', async () => {
		let runs = 0;
		const handler = api(async () => {
			runs++;
			return json({ created: runs }, { status: 201 });
		});

		const key = `op_${Date.now()}_a`;
		const r1 = await handler(makeEvent({ userId: 'u1', key }));
		const r2 = await handler(makeEvent({ userId: 'u1', key }));
		expect(r1.status).toBe(201);
		expect(r2.status).toBe(201);
		expect(await r1.json()).toEqual({ created: 1 });
		expect(await r2.json()).toEqual({ created: 1 });
		expect(runs).toBe(1);

		// different user with same key runs independently
		const r3 = await handler(makeEvent({ userId: 'u2', key }));
		expect(await r3.json()).toEqual({ created: 2 });
		expect(runs).toBe(2);
	});

	it('does not cache error responses so a transient failure can be retried', async () => {
		let runs = 0;
		const handler = api(async () => {
			runs++;
			if (runs === 1) return json({ error: { code: 'internal', message: 'boom' } }, { status: 500 });
			return json({ ok: true }, { status: 200 });
		});

		const key = `op_${Date.now()}_err`;
		const r1 = await handler(makeEvent({ userId: 'u1', key }));
		expect(r1.status).toBe(500);
		const r2 = await handler(makeEvent({ userId: 'u1', key }));
		expect(r2.status).toBe(200);
		expect(runs).toBe(2);
	});

	it('lookupIdempotency returns committed or in-flight result scoped to user and path (#801)', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const handler = api(async () => {
			await gate;
			return json({ pageIds: ['pg_1'], rootId: 'pg_1', count: 1 }, { status: 200 });
		});

		const key = `imp_${Date.now()}_lookup`;
		expect(await lookupIdempotency('u1', 'POST', '/api/pages/import', key)).toBeNull();

		const inflightReq = handler(makeEvent({ userId: 'u1', path: '/api/pages/import', key }));
		const lookupP = lookupIdempotency('u1', 'POST', '/api/pages/import', key);
		// other user never sees u1's entry
		expect(await lookupIdempotency('u2', 'POST', '/api/pages/import', key)).toBeNull();
		// wrong key format returns null
		expect(await lookupIdempotency('u1', 'POST', '/api/pages/import', 'bad key!')).toBeNull();

		release();
		await inflightReq;
		const hit = await lookupP;
		expect(hit?.status).toBe(200);
		expect(JSON.parse(hit!.body)).toEqual({ pageIds: ['pg_1'], rootId: 'pg_1', count: 1 });
		// cached lookup also succeeds after completion
		const hit2 = await lookupIdempotency('u1', 'POST', '/api/pages/import', key);
		expect(JSON.parse(hit2!.body)).toEqual({ pageIds: ['pg_1'], rootId: 'pg_1', count: 1 });
	});
});
