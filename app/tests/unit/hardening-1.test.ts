import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { handle as hook } from '../../src/hooks.server';
import { handle as db } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import { GET as inboxGet } from '../../src/routes/api/reminders/inbox/+server';
import { freshDb } from './helpers';

describe('hardening: request handling', () => {
	it('answers 400 to an address that cannot be decoded', async () => {
		const resolve = vi.fn();
		for (const path of ['/pages/%E0%A4%A', '/%', '/api/items/%ff', '/healthz%C0']) {
			const event = { url: new URL(`http://localhost${path}`) } as unknown as RequestEvent;
			const res = await hook({ event, resolve });
			expect(res.status, path).toBe(400);
		}
		expect(resolve).not.toHaveBeenCalled();
	});
});

describe('hardening: in-app reminders', () => {
	let me: string;
	beforeEach(() => {
		freshDb();
		me = usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id; // prettier-ignore
		db().sqlite.prepare(`INSERT INTO reminders (id, owner_id, source_type, source_id, rule_kind, due_at, status, sent_at, created_at, updated_at) VALUES ('rem_1', ?, 'planner_item', 'x', 'absolute', '2026-01-01T00:00:00Z', 'sent', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(me); // prettier-ignore
	});
	const seen = () => (db().sqlite.prepare(`SELECT seen_at FROM reminders`).get() as { seen_at: string | null }).seen_at; // prettier-ignore
	async function poll(headers: Record<string, string>) {
		const url = 'http://localhost/api/reminders/inbox';
		const res = await inboxGet({
			locals: { user: { id: me } },
			url: new URL(url),
			request: new Request(url, { headers }),
		} as unknown as Parameters<typeof inboxGet>[0]);
		return ((await res.json()) as { reminders: unknown[] }).reminders.length;
	}

	it.each([
		['cross-site', 'navigate'],
		['cross-site', 'cors'],
		['same-site', 'cors'],
		['same-origin', 'navigate'],
		['none', 'navigate'],
	])('leaves the reminder unseen for %s %s', async (site, mode) => {
		expect(await poll({ 'sec-fetch-site': site, 'sec-fetch-mode': mode })).toBe(1);
		expect(seen()).toBeNull();
	});

	it.each([[{ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }], [{}]])(
		'marks it seen for the app and for clients without the header %#',
		async (headers) => {
			expect(await poll(headers as Record<string, string>)).toBe(1);
			expect(seen()).not.toBeNull();
		},
	);
});
