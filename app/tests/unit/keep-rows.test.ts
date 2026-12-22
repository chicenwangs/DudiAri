import { describe, expect, it } from 'vitest';
import { restoreRows, textToRows } from '../../src/lib/keep-rows';

const texts = (body: string) => textToRows(body).map((r) => r.text);

describe('textToRows (#681)', () => {
	it('one row per line, blank lines dropped, [x] = ticked', () => {
		expect(textToRows('a\n\n[x] b')).toEqual([
			{ text: 'a', checked: false },
			{ text: 'b', checked: true },
		]);
	});
	it('splits a long line at a space, losing nothing; every piece keeps the tick', () => {
		const line = 'word '.repeat(400);
		const rows = textToRows(`[x] ${line}`);
		expect(rows.every((r) => r.checked && r.text.length <= 1000 && r.text.endsWith(' '))).toBe(true);
		expect(rows.map((r) => r.text).join('')).toBe(line);
	});
	it('cuts at 1000 when there is no space', () => {
		expect(texts('a'.repeat(1500)).map((t) => t.length)).toEqual([1000, 500]);
	});
	it('never cuts inside an emoji, also a joined one', () => {
		for (const emoji of ['😀', '👨‍👩‍👧', '🇲🇾']) {
			const rows = texts('a'.repeat(999) + emoji + 'b');
			expect(rows).toEqual(['a'.repeat(999), emoji + 'b']);
		}
	});
	it('does not make a blank row out of a leading space', () => {
		expect(texts(' ' + 'a'.repeat(1200)).every((t) => t.trim())).toBe(true);
	});
});

describe('restoreRows (#760)', () => {
	const r = (id: string, parentId: string | null = null) => ({ id, parentId });
	const shape = (l: { id: string; parentId: string | null }[]) => l.map((x) => [x.id, x.parentId]);
	it('puts rows back at the old place', () => {
		const l = [r('a'), r('c')];
		restoreRows(l, [r('b')], 1);
		expect(l.map((x) => x.id)).toEqual(['a', 'b', 'c']);
	});
	it('a parent that is gone becomes none, without splitting another row from its children', () => {
		const l = [r('p'), r('k', 'p')];
		restoreRows(l, [r('b', 'old'), r('bb', 'b')], 1);
		expect(shape(l)).toEqual([
			['p', null],
			['k', 'p'],
			['b', null],
			['bb', 'b'],
		]);
	});
	it('stays under its parent when the parent moved', () => {
		const l = [r('a'), r('p')];
		restoreRows(l, [r('k', 'p')], 1);
		expect(shape(l)).toEqual([
			['a', null],
			['p', null],
			['k', 'p'],
		]);
	});
});
