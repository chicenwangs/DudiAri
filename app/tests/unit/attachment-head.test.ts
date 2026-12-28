// HEAD says how a file would be served (#686): the same gate and the same headers as GET.
import { beforeEach, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { newUser } from './undo-harness';
import { HEAD } from '../../src/routes/api/attachments/[id]/+server';
import * as attachments from '../../src/lib/server/attachments';

beforeEach(() => void freshDb());
const head = async (user: App.SafeUser, id: string) =>
	(await HEAD({ params: { id }, locals: { user } } as unknown as Parameters<typeof HEAD>[0])).status;
const upload = (owner: string, name: string, text: string) =>
	attachments.save(owner, new Blob([text]).stream(), name, null);

it('only for someone who may read the file, and text is never served as a page', async () => {
	const me = newUser('jeremy');
	const other = newUser('partner');
	const f = await upload(me.id, 'a.txt', '<script>alert(1)</script>');
	expect(await head(me, f.id)).toBe(200);
	expect(await head(other, f.id)).toBe(404);
	await expect(upload(me.id, 'a.html', '<p>')).rejects.toThrow(/isn't allowed/);
	await expect(upload(me.id, 'a.svg', '<svg/>')).rejects.toThrow(/isn't allowed/);
});
