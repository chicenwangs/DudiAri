// Card 18 (D-V4-24, DESIGN §2.3): callout, toggle and TOC as page block JSON — the server allow-list,
// the save round trip (tone / emoji / open), nested content validation and the search index.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { search, textOf } from '../../src/lib/server/search';

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'jeremy',
		displayName: 'jeremy',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const bullet = (...items: string[]) => ({
	type: 'bulletList',
	content: items.map((t) => ({ type: 'listItem', content: [p(t)] })),
});
const callout = (emoji: string, tone: string, ...content: unknown[]) => ({
	type: 'callout',
	attrs: { emoji, tone },
	content,
});
const toggle = (open: boolean, summary: string, ...body: unknown[]) => ({
	type: 'toggle',
	attrs: { open },
	content: [p(summary), ...body],
});
const toc = { type: 'toc' };
const doc = (...content: unknown[]) => ({ type: 'doc' as const, content });
const page = () => pages.create(me, pages.createSchema.parse({ title: 'Blocks', parentId: null }));

describe('v4 card 18: callout, toggle, toc', () => {
	it('C10 C12 a page with all three saves and loads with tone, emoji and open intact', () => {
		const a = page();
		const d = doc(
			callout('💡', 'yellow', p('Lights'), bullet('One', 'Two')),
			toggle(true, 'More', p('Inside'), bullet('Deep')),
			toc,
			p('after'),
		);
		pages.update(me, a.id, { doc: d });
		expect(pages.get(me, a.id).doc).toEqual(d);
		const again = JSON.stringify(pages.get(me, a.id).doc);
		expect(again).toContain('"emoji":"💡"');
		expect(again).toContain('"tone":"yellow"');
		expect(again).toContain('"open":true');
	});

	it('C10 a closed toggle keeps open:false; all four tones are accepted', () => {
		const a = page();
		for (const tone of ['grey', 'blue', 'yellow', 'red']) {
			const d = doc(toggle(false, 'Shut'), callout('🎯', tone, p(tone)));
			pages.update(me, a.id, { doc: d });
			expect(pages.get(me, a.id).doc).toEqual(d);
		}
	});

	it('C10 unknown node types and unknown attrs are refused, inside a callout or toggle too', () => {
		const a = page();
		expect(() => pages.update(me, a.id, { doc: doc({ type: 'iframe' }) })).toThrow(/unknown block type/);
		expect(() => pages.update(me, a.id, { doc: doc(callout('💡', 'yellow', { type: 'iframe' })) })).toThrow(
			/unknown block type/,
		);
		expect(() => pages.update(me, a.id, { doc: doc(toggle(false, 's', { type: 'widget' })) })).toThrow(
			/unknown block type/,
		);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'callout', attrs: { emoji: '💡', tone: 'yellow', size: 2 }, content: [p('x')] }),
			}),
		).toThrow(/unknown attribute size/);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'toggle', attrs: { open: true, colour: 'red' }, content: [p('s')] }),
			}),
		).toThrow(/unknown attribute colour/);
		expect(() => pages.update(me, a.id, { doc: doc({ type: 'toc', attrs: { level: 2 } }) })).toThrow(
			/unknown attribute level/,
		);
	});

	it('C10 a toggle open attr must be boolean and a callout tone one of the four', () => {
		const a = page();
		expect(() =>
			pages.update(me, a.id, { doc: doc({ type: 'toggle', attrs: { open: 'yes' }, content: [p('s')] }) }),
		).toThrow(/bad toggle/);
		expect(() => pages.update(me, a.id, { doc: doc(callout('💡', 'green', p('x'))) })).toThrow(/bad callout/);
	});

	it('C10 heading, paragraph and list content inside a callout or toggle is checked like top level', () => {
		const a = page();
		// the same unsafe link that is refused at top level is refused inside both boxes
		const link = {
			type: 'paragraph',
			content: [
				{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
			],
		};
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'callout', attrs: { emoji: '💡', tone: 'blue' }, content: [link] }),
			}),
		).toThrow(/http/);
		expect(() =>
			pages.update(me, a.id, {
				doc: doc({ type: 'toggle', attrs: { open: false }, content: [p('s'), link] }),
			}),
		).toThrow(/http/);
		// and a heading + list inside them is fine
		const d = doc(
			{ type: 'callout', attrs: { emoji: '💡', tone: 'grey' }, content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heads' }] }] },
			{ type: 'toggle', attrs: { open: false }, content: [p('s'), { type: 'orderedList', content: [{ type: 'listItem', content: [p('one')] }] }] },
		); // prettier-ignore
		pages.update(me, a.id, { doc: d });
		expect(pages.get(me, a.id).doc).toEqual(d);
	});

	it('C11 a word typed only in a callout or a closed toggle is indexed and found', () => {
		const a = page();
		const d = doc(
			p('intro'),
			callout('💡', 'yellow', p('saffron only here')),
			toggle(false, 'Hidden things', p('cardamom inside')),
		);
		pages.update(me, a.id, { doc: d });
		expect(search(me, 'saffron').map((h) => h.id)).toEqual([a.id]);
		expect(search(me, 'cardamom').map((h) => h.id)).toEqual([a.id]);
		expect(textOf(d.content[1])).toBe('saffron only here');
		expect(textOf(d.content[2])).toBe('Hidden things cardamom inside');
	});

	it('C11 textOf still reads plain text, image alt/title and nested lists', () => {
		expect(textOf(doc(p('one'), bullet('two', 'three')))).toBe('one two three');
		expect(textOf({ type: 'image', attrs: { alt: 'a cat' } })).toBe('a cat');
		expect(textOf({ type: 'image', attrs: { title: 'sunset' } })).toBe('sunset');
		expect(textOf({ type: 'image', attrs: { alt: 'a cat', title: 'on mat' } })).toBe('a cat on mat');
		expect(textOf({ type: 'image', attrs: { alt: '', title: 'only title' } })).toBe('only title');
		expect(textOf({ type: 'image', attrs: {} })).toBe('');
	});
});
