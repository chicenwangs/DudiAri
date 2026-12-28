// 4.3 Page columns (max 3): server validator, total block cap, heal, search indexing, and Markdown export order.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { docBytes, MAX_DOC_BYTES } from '../../src/lib/page-rules';
import { ApiFail } from '../../src/lib/server/http';
import { search } from '../../src/lib/server/search';
import { exportPage, exportSubtree, pageToMarkdown } from '../../src/lib/server/markdown-export';
import { PATCH } from '../../src/routes/api/pages/[id]/+server';
import type { PageDTO } from '../../src/lib/types';

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'Jeremy',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

const page = (title: string, parentId: string | null = null) =>
	pages.create(me, pages.createSchema.parse({ title, parentId }));
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (level: number, text: string) => ({
	type: 'heading',
	attrs: { level },
	content: [{ type: 'text', text }],
});
const col = (...content: unknown[]) => ({ type: 'column', content });
const cols = (...columns: unknown[]) => ({ type: 'columns', content: columns });
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });

describe('4.3 · Page columns server validation', () => {
	it('accepts and round-trips top-level 2- and 3-column nodes', () => {
		const a = page('Two cols');
		const d2 = doc(cols(col(h(3, 'Left'), p('One')), col(h(3, 'Right'), p('Two'))), p('After'));
		pages.update(me, a.id, { doc: d2 });
		expect(pages.get(me, a.id).doc).toEqual(d2);

		const b = page('Three cols');
		const d3 = doc(cols(col(p('Col 1')), col(p('Col 2')), col(p('Col 3'))));
		pages.update(me, b.id, { doc: d3 });
		expect(pages.get(me, b.id).doc).toEqual(d3);
	});

	it('rejects 0, 1, and 4 columns', () => {
		const a = page('Bad counts');
		expect(() => pages.update(me, a.id, { doc: doc(cols()) })).toThrow(/2 or 3 columns/i);
		expect(() => pages.update(me, a.id, { doc: doc(cols(col(p('only')))) })).toThrow(/2 or 3 columns/i);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc(cols(col(p('1')), col(p('2')), col(p('3')), col(p('4')))),
			}),
		).toThrow(/2 or 3 columns/i);
	});

	it('rejects non-column children inside columns and orphan column nodes', () => {
		const a = page('Bad structure');
		expect(() => pages.update(me, a.id, { doc: doc(cols(p('not a column'), col(p('ok')))) })).toThrow(
			/columns may only contain column blocks/i,
		);
		expect(() => pages.update(me, a.id, { doc: doc(col(p('orphan'))) })).toThrow(
			/column must be inside columns/i,
		);
	});

	it('rejects nested columns inside columns, toggles, callouts, blockquotes, and lists', () => {
		const a = page('No nesting');
		const inner = cols(col(p('x')), col(p('y')));
		expect(() => pages.update(me, a.id, { doc: doc(cols(col(inner), col(p('z')))) })).toThrow(/top level/i);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'toggle', attrs: { open: true }, content: [p('Summary'), inner] }),
			}),
		).toThrow(/top level/i);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'callout', attrs: { emoji: '💡', tone: 'yellow' }, content: [inner] }),
			}),
		).toThrow(/top level/i);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'blockquote', content: [inner] }),
			}),
		).toThrow(/top level/i);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'bulletList', content: [{ type: 'listItem', content: [inner] }] }),
			}),
		).toThrow(/top level/i);
	});

	it('counts nested blocks inside columns toward MAX_BLOCKS', () => {
		const a = page('Too many nested blocks');
		const many = Array.from({ length: 1700 }, (_, i) => p(`b${i}`));
		// 1 top-level columns node, 3 * 1700 = 5100 direct column blocks -> exceeds MAX_BLOCKS (5000)
		let err: unknown;
		try {
			pages.update(me, a.id, {
				doc: doc(cols(col(...many), col(...many), col(...many))),
			});
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(ApiFail);
		expect((err as ApiFail).status).toBe(400);
		expect((err as ApiFail).message).toMatch(/more than 5,000 blocks/);

		// Mixed direct doc + column blocks: exactly 5000 passes, 5001 fails with 400
		const half = Array.from({ length: 1250 }, (_, i) => p(`c${i}`));
		const top = Array.from({ length: 2499 }, (_, i) => p(`t${i}`));
		const exact = doc(cols(col(...half), col(...half)), ...top);
		expect(() => pages.update(me, a.id, { doc: exact })).not.toThrow();

		let mixedErr: unknown;
		try {
			pages.update(me, a.id, { doc: doc(cols(col(...half), col(...half)), ...top, p('extra')) });
		} catch (e) {
			mixedErr = e;
		}
		expect(mixedErr).toBeInstanceOf(ApiFail);
		expect((mixedErr as ApiFail).status).toBe(400);
		expect((mixedErr as ApiFail).message).toMatch(/more than 5,000 blocks/);
	});

	it('saves a 750x3 table (1 top-level block, >5000 nested nodes) cleanly', () => {
		const a = page('Large table');
		const cell = { type: 'tableCell', content: [{ type: 'paragraph' }] };
		const rows = Array.from({ length: 750 }, () => ({
			type: 'tableRow',
			content: [cell, cell, cell],
		}));
		const d = doc({ type: 'table', content: rows });
		expect(docBytes(d)).toBeLessThan(MAX_DOC_BYTES);
		expect(() => pages.update(me, a.id, { doc: d })).not.toThrow();
	});

	it('heals an empty column on read and indexes text inside columns for search', () => {
		const a = page('Meal plan');
		const now = new Date().toISOString();
		handle()
			.sqlite.prepare(
				`INSERT INTO page_blocks (id, page_id, block_type, position, content_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				'pbl_emptycoltest1',
				a.id,
				'columns',
				0,
				JSON.stringify(cols(col(), col(p('lentils')))),
				now,
				now,
				me,
			);
		const loaded = pages.get(me, a.id);
		const firstCol = (loaded.doc.content[0] as { content: { content?: unknown[] }[] }).content[0];
		expect(firstCol?.content).toEqual([{ type: 'paragraph' }]);

		const b = page('Indexed cols');
		pages.update(me, b.id, { doc: doc(cols(col(p('cardamom')), col(p('saffron')))) });
		expect(search(me, 'saffron').map((r) => r.id)).toContain(b.id);
	});
});

describe('4.3 · Page columns Markdown export', () => {
	it('exports blocks inside 2 and 3 columns in reading order without dropping anything', () => {
		const pg = page('Weekly meal plan');
		pages.update(me, pg.id, {
			doc: doc(
				p('Intro line'),
				cols(
					col(h(3, 'Mon - Tue'), {
						type: 'bulletList',
						content: [{ type: 'listItem', content: [p('Lemon chicken')] }],
					}),
					col(h(3, 'Wed - Thu'), {
						type: 'taskList',
						content: [{ type: 'taskItem', attrs: { checked: false }, content: [p('Buy lentils')] }],
					}),
					col(h(3, 'Fri - Sun'), p('Soup batch')),
				),
				p('Footer note'),
			),
		});
		const file = exportPage(me, pg.id, me);
		expect(file.hasColumns).toBe(true);
		const out = file.body;
		const positions = [
			out.indexOf('Intro line'),
			out.indexOf('### Mon - Tue'),
			out.indexOf('- Lemon chicken'),
			out.indexOf('### Wed - Thu'),
			out.indexOf('- [ ] Buy lentils'),
			out.indexOf('### Fri - Sun'),
			out.indexOf('Soup batch'),
			out.indexOf('Footer note'),
		];
		expect(positions.every((idx) => idx >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	it('reports hasColumns false without columns and true when a sub-page in subtree export has columns', () => {
		const parent = page('Parent');
		pages.update(me, parent.id, { doc: doc(p('plain')) });
		expect(exportPage(me, parent.id, me).hasColumns).toBe(false);

		const child = page('Child with cols', parent.id);
		pages.update(me, child.id, { doc: doc(cols(col(p('A')), col(p('B')))) });
		const tree = exportSubtree(me, parent.id, me);
		expect(tree.hasColumns).toBe(true);
		expect(tree.body.indexOf('A')).toBeLessThan(tree.body.indexOf('B'));

		const fake = {
			title: 'Direct',
			links: {},
			doc: doc(cols(col(p('first')), col(p('second')))),
		} as unknown as PageDTO;
		expect(pageToMarkdown(fake, () => null)).toBe('first\n\nsecond');
	});

	it('rejects Object.prototype keys in block and mark type lookups', () => {
		const pg = page('Proto guard');
		expect(() =>
			pages.update(me, pg.id, {
				doc: { type: 'doc', content: [{ type: 'toString', attrs: { x: 1 } }] } as never,
			}),
		).toThrow(/unknown block type/);
		expect(() =>
			pages.update(me, pg.id, {
				doc: { type: 'doc', content: [{ type: 'toString' }] } as never,
			}),
		).toThrow(/unknown block type/);
		expect(() =>
			pages.update(me, pg.id, {
				doc: {
					type: 'doc',
					content: [
						{
							type: 'paragraph',
							content: [{ type: 'text', text: 'hi', marks: [{ type: 'constructor', attrs: { x: 1 } }] }],
						},
					],
				} as never,
			}),
		).toThrow(/unknown mark/);
	});
});

describe('4.3 · a tab from before columns', () => {
	const send = async (id: string, body: Record<string, unknown>) => {
		const request = new Request(`http://x/api/pages/${id}`, { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }); // prettier-ignore
		return PATCH({
			params: { id },
			request,
			url: new URL(request.url),
			locals: { user: { id: me } },
		} as never);
	};
	it('cannot save over a page it shows as empty; the new editor can take the columns out', async () => {
		const a = page('Plan');
		const first = pages.update(me, a.id, { doc: doc(cols(col(p('Left')), col(p('Right')))) });
		const old = await send(a.id, { doc: doc(p('')), revision: first.revision });
		expect(old.status).toBe(409);
		expect(((await old.json()) as { error: { message: string } }).error.message).toContain('Reload');
		expect(JSON.stringify(pages.get(me, a.id).doc)).toContain('Left');
		expect((await send(a.id, { title: 'Plan B', revision: first.revision })).status).toBe(200);
		const now = pages.get(me, a.id).revision;
		expect((await send(a.id, { doc: doc(p('Left')), columns: true, revision: now })).status).toBe(200);
	});
	it('still saves pages without columns', async () => {
		const a = page('Plain');
		expect((await send(a.id, { doc: doc(p('x')), revision: a.revision })).status).toBe(200);
	});
	it('a page of many small pieces still saves', () => {
		const a = page('Big');
		const many = Array.from({ length: 300 }, () => ({ type: 'paragraph', content: Array.from({ length: 100 }, () => ({ type: 'text', text: 'a' })) })); // prettier-ignore
		expect(() => pages.update(me, a.id, { doc: doc(...many) })).not.toThrow();
	});
});
