// 4.1.1 page content (#775 #712 #713 #807 #839 #851 #853): only what can be saved gets in, old pages still open.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { duplicate } from '../../src/lib/server/repo/duplicate';
import { parseMarkdown } from '../../src/lib/server/markdown-import';
import { cleanName } from '../../src/lib/server/attachments';
import { apiFetch } from '../../src/lib/client/api';

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id; // prettier-ignore
});
afterEach(() => vi.unstubAllGlobals());

const page = () => pages.create(me, pages.createSchema.parse({ title: 'P' }));
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });
const text = (t: string) => ({ type: 'text', text: t });
/** rows as an older version stored them */
const store = (pageId: string, ...nodes: { type: string }[]) =>
	nodes.forEach((n, i) =>
		handle()
			.sqlite.prepare(
				`INSERT INTO page_blocks (id, page_id, block_type, position, content_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, '2026-01-01', '2026-01-01', ?)`,
			) // prettier-ignore
			.run(`pbl_old${i}`, pageId, n.type, i, JSON.stringify(n), me),
	);
const file = (id: string, name: string) =>
	handle()
		.sqlite.prepare(
			`INSERT INTO attachments (id, owner_id, storage_key, original_name, mime_type, byte_size, status, created_at) VALUES (?, ?, ?, ?, 'x/x', 1, 'ready', '2026-01-01')`,
		) // prettier-ignore
		.run(id, me, id, name);
const image = (id: string) => ({ type: 'image', attrs: { src: `/api/attachments/${id}`, alt: 'a' } });

describe('#775 import and old pages', () => {
	it('an imported toggle without a title and an empty code fence hold no empty text', () => {
		const p = parseMarkdown('t.md', '<details>\nbody\n</details>\n\n<details><summary></summary>\n\nx\n\n</details>\n\n```\n\n```\n'); // prettier-ignore
		expect(JSON.stringify(p.pages[0].doc)).not.toContain('"text":""');
	});

	it('a stored page with an empty text and a level 5 heading is healed when read, and saves', () => {
		const a = page();
		store(
			a.id,
			{ type: 'toggle', attrs: { open: false }, content: [{ type: 'paragraph', content: [text('')] }, { type: 'paragraph', content: [text('body')] }] } as never, // prettier-ignore
			{ type: 'heading', attrs: { level: 5 }, content: [text('five')] } as never,
		);
		const got = pages.get(me, a.id).doc;
		expect(JSON.stringify(got)).not.toContain('"text":""');
		expect((got.content[1] as { attrs: { level: number } }).attrs.level).toBe(3);
		expect(() => pages.update(me, a.id, { doc: got })).not.toThrow();
	});
});

describe('#839 heading levels', () => {
	it('the server takes levels 1 to 3 only', () => {
		const a = page();
		for (const level of [0, 4, 6, '2'])
			expect(() => pages.update(me, a.id, { doc: doc({ type: 'heading', attrs: { level } }) })).toThrow();
		for (const level of [1, 2, 3])
			pages.update(me, a.id, { doc: doc({ type: 'heading', attrs: { level } }) });
	});
});

describe('#712 size', () => {
	const blocks = (len: number) =>
		Array.from({ length: 5000 }, (_, i) => ({
			type: 'paragraph',
			attrs: { id: i.toString(36).padStart(8, '0') },
			content: [{ ...text('a'.repeat(len)) }],
		}));

	it('block ids do not count against the 1 MB of a page', () => {
		const a = page();
		const d = doc(...blocks(140));
		expect(JSON.stringify(d).length).toBeGreaterThan(pages.MAX_DOC_BYTES);
		expect(() => pages.update(me, a.id, { doc: d })).not.toThrow();
	});

	it('a page over 1 MB without the ids is still refused', () => {
		const a = page();
		expect(() => pages.update(me, a.id, { doc: doc(...blocks(200)) })).toThrow(/too big/);
		const stuffed = doc({ type: 'paragraph', id: 'x'.repeat(pages.MAX_DOC_BYTES), content: [text('a')] });
		expect(() => pages.update(me, a.id, { doc: stuffed })).toThrow(/too big/);
	});
});

describe('#713 too big to send', () => {
	it('is refused before sending, with the real reason', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal('navigator', { onLine: true });
		const big = { doc: doc({ type: 'paragraph', content: [text('漢'.repeat(1_500_000))] }) };
		await expect(apiFetch('PATCH', '/api/pages/pg_abc', big)).rejects.toMatchObject({
			status: 413,
			code: 'too_large',
			message: expect.stringMatching(/too big/),
		});
		await expect(apiFetch('POST', '/api/keep', { body: 'a'.repeat(1_100_000) })).rejects.toMatchObject({
			status: 413,
		});
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe('#851 image blocks', () => {
	const PDF = 'att_00000000000pdf00';
	const PNG = 'att_00000000000png00';
	beforeEach(() => {
		file(PDF, 'a.pdf');
		file(PNG, 'a.png');
	});

	it('take pictures only', () => {
		const a = page();
		expect(() => pages.update(me, a.id, { doc: doc(image(PDF)) })).toThrow(/PNG, JPG, GIF or WebP/);
		pages.update(me, a.id, { doc: doc(image(PNG)) });
	});

	it('an old page with a wrong one can still be saved and duplicated, but gains no new one', () => {
		const a = page();
		store(a.id, image(PDF));
		pages.update(me, a.id, { doc: doc(image(PDF), { type: 'paragraph', content: [text('more')] }) });
		expect(() => duplicate(me, a.id)).not.toThrow();
		file('att_0000000000pdf200', 'b.pdf');
		expect(() => pages.update(me, a.id, { doc: doc(image(PDF), image('att_0000000000pdf200')) })).toThrow();
	});
});

describe('#853 long file names', () => {
	it('what is cut is the middle, the ending stays', () => {
		const out = cleanName('a'.repeat(197) + '.jpeg');
		expect([...out].length).toBeLessThanOrEqual(200);
		expect(out.startsWith('aaaa')).toBe(true);
		expect(out.endsWith('.jpeg')).toBe(true);
		const emoji = cleanName('😀'.repeat(300) + '.png');
		expect(emoji.endsWith('.png')).toBe(true);
		expect(emoji.isWellFormed()).toBe(true);
	});
});
