import { describe, expect, it } from 'vitest';
import { BODY_MAX, putBack, regroup, restoreRows, ROWS_MAX, textToRows } from '../../src/lib/keep-rows';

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
	it('switches short lines in a browser without Intl.Segmenter', () => {
		const intl = Intl as { Segmenter?: typeof Intl.Segmenter };
		const Segmenter = intl.Segmenter;
		delete intl.Segmenter;
		try {
			expect(texts('a\nb')).toEqual(['a', 'b']);
		} finally {
			intl.Segmenter = Segmenter;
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
	/** restore b (and what was under it) at `at`; the ids in order afterwards */
	const restored = (l: ReturnType<typeof r>[], removed: ReturnType<typeof r>[], at: number) => {
		restoreRows(l, removed, at);
		return l.map((x) => x.id);
	};
	it('never lands inside the subtree of a sibling that got a child since', () => {
		const l = [r('p'), r('a', 'p'), r('a1', 'a')];
		expect(restored(l, [r('b', 'p')], 2)).toEqual(['p', 'a', 'a1', 'b']);
	});
	it('the same at the top level', () => {
		const l = [r('a'), r('a1', 'a'), r('a2', 'a1'), r('c')];
		expect(restored(l, [r('b')], 1)).toEqual(['a', 'a1', 'a2', 'b', 'c']);
	});
	it('the same when the parent was moved meanwhile', () => {
		const l = [r('x'), r('p'), r('a', 'p'), r('a1', 'a'), r('y')];
		expect(restored(l, [r('b', 'p')], 3)).toEqual(['x', 'p', 'a', 'a1', 'b', 'y']);
	});
	it('the same when the parent was indented meanwhile', () => {
		const l = [r('x'), r('p', 'x'), r('a', 'p'), r('a1', 'a'), r('y', 'x')];
		expect(restored(l, [r('b', 'p')], 3)).toEqual(['x', 'p', 'a', 'a1', 'b', 'y']);
	});
	it('never deeper than 4 levels: a parent indented meanwhile hands the row to its own parent', () => {
		const l = [r('w'), r('x', 'w'), r('y', 'x'), r('p', 'y')];
		const back = [r('b', 'p'), r('b1', 'b')];
		restoreRows(l, back, 4);
		expect(l.map((x) => [x.id, x.parentId])).toEqual([
			['w', null],
			['x', 'w'],
			['y', 'x'],
			['p', 'y'],
			['b', 'x'],
			['b1', 'b'],
		]);
	});
});

describe('regroup: a row belongs to the row it is shown under', () => {
	const r = (id: string, parentId: string | null = null) => ({ id, parentId });
	const parents = (l: { id: string; parentId: string | null }[]) => {
		regroup(l);
		return l.map((x) => x.parentId);
	};
	it('later siblings of a row that left the group go under it', () => {
		expect(parents([r('p'), r('c1'), r('c2', 'p'), r('c3', 'p')])).toEqual([null, null, 'c1', 'c1']);
	});
	it('deeper rows keep their level', () => {
		expect(parents([r('p'), r('c1'), r('x', 'c1'), r('c2', 'p'), r('y', 'c2')])).toEqual([
			null,
			null,
			'c1',
			'c1',
			'c2',
		]);
	});
	it('leaves a good list alone, also with an unknown parent', () => {
		expect(parents([r('p'), r('a', 'p'), r('b', 'a'), r('c', 'p'), r('q')])).toEqual([
			null,
			'p',
			'a',
			'p',
			null,
		]);
		expect(parents([r('a', 'gone'), r('b')])).toEqual([null, null]);
	});
});

describe('putBack: deleted rows into the note as it is now', () => {
	const r = (id: string, text = id) => ({ id, text, checked: false, parentId: null as string | null });
	const list = (...ids: string[]) => ({ type: 'checklist' as const, items: ids.map((x) => r(x)), body: '' });
	const ids = (x: unknown) => (x as { items: { id: string }[] }).items.map((i) => i.id);
	it('checklist: under the row it followed, the given note untouched', () => {
		const note = list('new', 'a', 'c');
		expect(ids(putBack(note, [r('b')], 'a', 1))).toEqual(['new', 'a', 'b', 'c']);
		expect(ids(note)).toEqual(['new', 'a', 'c']);
	});
	it('checklist: at the old place when that row is gone', () => {
		expect(ids(putBack(list('x', 'c'), [r('b')], 'a', 1))).toEqual(['x', 'b', 'c']);
	});
	it('plain text: lines at the old place, ticks kept', () => {
		const note = { type: 'text' as const, items: [], body: 'a\nc' };
		expect(putBack(note, [{ ...r('b'), checked: true }], 'a', 1)).toEqual({ items: [], body: 'a\n[x] b\nc' });
	});
	it('refuses past the limits', () => {
		const full = list(...Array.from({ length: ROWS_MAX }, (_, i) => `r${i}`));
		expect(putBack(full, [r('b')], undefined, 0)).toBe('rows');
		const long = { type: 'text' as const, items: [], body: 'x'.repeat(BODY_MAX) };
		expect(putBack(long, [r('b')], undefined, 0)).toBe('long');
	});
});

describe('putBack: a row the note already has', () => {
	const r = (id: string) => ({ id, text: id, checked: false, parentId: null as string | null });
	it('is not added twice', () => {
		const note = { type: 'checklist' as const, items: [r('a'), r('b')], body: '' };
		expect(putBack(note, [r('b'), r('c')], 'a', 1)).toEqual({ items: [r('a'), r('c'), r('b')], body: '' });
		expect(putBack(note, [r('b')], 'a', 1)).toEqual({ items: [r('a'), r('b')], body: '' });
	});
});
