// PATCH /api/pages/:id needs the revision it was based on: no writer may skip the optimistic lock.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { PATCH } from '../../src/routes/api/pages/[id]/+server';

let owner: App.SafeUser;
let id: string;
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	owner = usersRepo.safe(
		usersRepo.createWithCalendar({
			username: 'jeremy',
			displayName: 'jeremy',
			passwordHash: 'x',
			role: 'member',
		}),
	);
	id = pages.create(owner.id, { parentId: null, title: 'Lock' }).id;
});

const row = () => handle().sqlite.prepare('SELECT * FROM pages WHERE id = ?').get(id);
const patch = async (b: unknown) => {
	const url = `http://localhost/api/pages/${id}`;
	const res = await PATCH({
		params: { id },
		locals: { user: owner },
		url: new URL(url),
		request: new Request(url, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(b),
		}),
	} as unknown as Parameters<typeof PATCH>[0]);
	return res.status;
};

const fields = {
	title: { title: 'New' },
	doc: { doc: { type: 'doc', content: [{ type: 'paragraph' }] } },
	icon: { icon: '📄' },
	coverAttachmentId: { coverAttachmentId: null },
};

describe('PATCH page needs a revision', () => {
	it.each(Object.entries(fields))('%s without revision is 400 and changes nothing', async (_, body) => {
		const before = row();
		expect(await patch(body)).toBe(400);
		expect(row()).toEqual(before);
	});

	it.each(Object.entries(fields))(
		'%s with the current revision is 200, with an old one 409',
		async (_, body) => {
			const revision = pages.get(owner.id, id, false).revision;
			expect(await patch({ ...body, revision })).toBe(200);
			const after = row();
			expect(await patch({ ...body, revision })).toBe(409);
			expect(row()).toEqual(after);
		},
	);
});
