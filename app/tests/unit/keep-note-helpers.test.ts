import { describe, expect, it } from 'vitest';
import {
	depthOfRow,
	groupedRows,
	hasChildRows,
	hasNoteContent,
	indentRows,
	isAllowedImageName,
	isRefusedStatus,
	isRowHidden,
	moveRows,
	resolveInitialNewNoteId,
	subtreeRange,
	toggleListValue,
	type ChecklistRow,
} from '../../src/lib/components/keep/keepNoteHelpers';

const row = (id: string, parentId: string | null = null, text = id): ChecklistRow => ({
	id,
	text,
	checked: false,
	parentId,
});

describe('keepNoteHelpers checklist tree', () => {
	it('computes depth, children, hidden state, and subtree ranges', () => {
		const items: ChecklistRow[] = [row('a'), row('b', 'a'), row('c', 'b'), row('d')];
		expect(depthOfRow(items, 0)).toBe(1);
		expect(depthOfRow(items, 1)).toBe(2);
		expect(depthOfRow(items, 2)).toBe(3);
		expect(hasChildRows(items, 'a')).toBe(true);
		expect(hasChildRows(items, 'c')).toBe(false);
		expect(subtreeRange(items, 0)).toEqual([0, 3]);
		expect(subtreeRange(items, 3)).toEqual([3, 4]);

		items[0]!.open = false;
		expect(isRowHidden(items, 0)).toBe(false);
		expect(isRowHidden(items, 1)).toBe(true);
		expect(isRowHidden(items, 2)).toBe(true);
		expect(isRowHidden(items, 3)).toBe(false);
	});

	it('indents up to 4 levels and outdents back cleanly', () => {
		const items = [row('a'), row('b'), row('c'), row('d'), row('e')];
		expect(indentRows(items, 0, 1)).toBe('noop');
		expect(indentRows(items, 1, 1)).toBe('moved');
		expect(items[1]!.parentId).toBe('a');
		expect(indentRows(items, 2, 1)).toBe('moved'); // skips child b, attaches to sibling a
		expect(items[2]!.parentId).toBe('a');

		const deep = [row('1'), row('2', '1'), row('3', '2'), row('4', '3'), row('5', '3')];
		expect(indentRows(deep, 4, 1)).toBe('max-depth');
		expect(indentRows(deep, 4, -1)).toBe('moved');
		expect(deep[4]!.parentId).toBe('2');
		expect(indentRows(deep, 0, -1)).toBe('noop');
	});

	it('moves sibling subtrees without breaking parent groups', () => {
		const items = [row('a'), row('a1', 'a'), row('b'), row('c')];
		expect(moveRows(items, 0, -1)).toBe(false);
		expect(moveRows(items, 0, 1)).toBe(true);
		expect(items.map((x) => x.id)).toEqual(['b', 'a', 'a1', 'c']);
		expect(moveRows(items, 2, 1)).toBe(false); // a1 has no next sibling
	});

	it('regroups copies without mutating input items', () => {
		const input = [row('a'), row('b'), row('a1', 'a')];
		const out = groupedRows(input);
		expect(out.map((x) => [x.id, x.parentId])).toEqual([
			['a', null],
			['b', null],
			['a1', 'b'],
		]);
		expect(input.map((x) => [x.id, x.parentId])).toEqual([
			['a', null],
			['b', null],
			['a1', 'a'],
		]);
	});
});

describe('keepNoteHelpers note utilities', () => {
	it('toggles values immutably', () => {
		expect(toggleListValue(['a'], 'b')).toEqual(['a', 'b']);
		expect(toggleListValue(['a', 'b'], 'a')).toEqual(['b']);
	});

	it('validates allowed image extensions case-insensitively', () => {
		expect(isAllowedImageName('photo.PNG')).toBe(true);
		expect(isAllowedImageName('clip.webp')).toBe(true);
		expect(isAllowedImageName('doc.pdf')).toBe(false);
		expect(isAllowedImageName('noext')).toBe(false);
	});

	it('detects note content and refused HTTP statuses', () => {
		expect(hasNoteContent({ title: ' ', body: '', items: [{ text: ' ' }], images: [] })).toBe(false);
		expect(hasNoteContent({ title: '', body: '', items: [{ text: 'buy milk' }], images: [] })).toBe(true);
		expect(isRefusedStatus(400)).toBe(true);
		expect(isRefusedStatus(409)).toBe(false);
		expect(isRefusedStatus(401)).toBe(false);
		expect(isRefusedStatus(429)).toBe(false);
		expect(isRefusedStatus(500)).toBe(false);
	});

	it('resolves initial new note ids deterministically', () => {
		expect(resolveInitialNewNoteId(true, 'kn_abc12345', 'seed1', () => 'unused')).toBe('kn_abc12345');
		expect(resolveInitialNewNoteId(false, 'kn_abc12345', 'seed1', () => 'unused')).toBe('kn_seed1');
		expect(
			resolveInitialNewNoteId(false, undefined, undefined, () => '12345678-90ab-cdef-1234-567890abcdef'),
		).toBe('kn_1234567890abcdef1234567890');
	});
});
