// #843, #577/#308: X-Idempotency-Key deduplicates replayed mutations after a lost reply (no DB migration).
import { describe, expect, it } from 'vitest';
import { json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { api } from '../../src/lib/server/http';

function makeEvent(opts: {
	userId?: string;
	method?: string;
	path?: string;
	key?: string;
}): RequestEvent {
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
});
