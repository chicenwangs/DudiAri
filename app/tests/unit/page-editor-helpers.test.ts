import { describe, expect, it } from 'vitest';
import {
	buildSlashItems,
	clampPopoverPos,
	dropGapAt,
	dropLineTop,
	fileExtension,
	filterSlashItems,
	isAllowedLinkHref,
	stripLinks,
	validateUploadFile,
} from '$lib/editor/pageEditorHelpers';

describe('pageEditorHelpers', () => {
	const blocks = [
		{ i: 0, top: 0, h: 40, label: 'First' },
		{ i: 1, top: 44, h: 60, label: 'Second' },
		{ i: 2, top: 108, h: 20, label: 'Third' },
	];

	it('computes drop gap and drop line position', () => {
		expect(dropGapAt(blocks, 10)).toBe(0);
		expect(dropGapAt(blocks, 25)).toBe(1);
		expect(dropGapAt(blocks, 90)).toBe(2);
		expect(dropGapAt(blocks, 200)).toBe(3);

		expect(dropLineTop(blocks, 0)).toBe(0);
		expect(dropLineTop(blocks, 1)).toBe(43);
		expect(dropLineTop(blocks, 3)).toBe(127);
		expect(dropLineTop([], 0)).toBe(0);
	});

	it('clamps popover coordinates inside viewport margins', () => {
		expect(clampPopoverPos(200, 100, 340, 360, 1280, 720)).toEqual({ x: 200, y: 106 });
		expect(clampPopoverPos(-50, 700, 340, 360, 1280, 720)).toEqual({ x: 8, y: 360 });
		expect(clampPopoverPos(1200, 50, 340, 360, 1280, 720)).toEqual({ x: 940, y: 56 });
	});

	it('strips only matching pageLink nodes recursively', () => {
		const doc = [
			{
				type: 'paragraph',
				content: [
					{ type: 'pageLink', attrs: { pageId: 'drop-me' } },
					{ type: 'text', text: ' ' },
					{ type: 'pageLink', attrs: { pageId: 'keep-me' } },
				],
			},
			{
				type: 'toggle',
				content: [
					{
						type: 'paragraph',
						content: [{ type: 'pageLink', attrs: { pageId: 'drop-me' } }],
					},
				],
			},
		];
		const res = stripLinks(doc, 'drop-me');
		expect(res.changed).toBe(true);
		expect(res.content).toEqual([
			{
				type: 'paragraph',
				content: [
					{ type: 'text', text: ' ' },
					{ type: 'pageLink', attrs: { pageId: 'keep-me' } },
				],
			},
			{
				type: 'toggle',
				content: [{ type: 'paragraph', content: [] }],
			},
		]);
		expect(stripLinks(res.content, 'drop-me').changed).toBe(false);
	});

	it('validates allowed link protocols and upload files', () => {
		expect(isAllowedLinkHref('https://example.com')).toBe(true);
		expect(isAllowedLinkHref('http://example.com')).toBe(true);
		expect(isAllowedLinkHref('mailto:a@b.com')).toBe(true);
		expect(isAllowedLinkHref('javascript:alert(1)')).toBe(false);

		expect(fileExtension('photo.PNG')).toBe('png');
		expect(fileExtension('noext')).toBe('');

		const lim = { maxBytes: 2 * 1048576, inlineTypes: ['png', 'jpg'], types: ['png', 'jpg', 'pdf'] };
		expect(validateUploadFile({ name: 'pic.png', size: 100 }, 'image', lim)).toBeNull();
		expect(validateUploadFile({ name: 'big.png', size: 3 * 1048576 }, 'image', lim)).toBe(
			'big.png is too big (max 2 MB).',
		);
		expect(validateUploadFile({ name: 'doc.pdf', size: 100 }, 'image', lim)).toBe(
			'doc.pdf: pictures only (PNG, JPG, GIF or WebP).',
		);
		expect(validateUploadFile({ name: 'run.exe', size: 100 }, 'file', lim)).toBe(
			"run.exe: this file type isn't allowed.",
		);
	});

	it('builds and filters slash items by title and keys', () => {
		const items = buildSlashItems({ addDatabase: () => {}, pickFile: () => {} });
		expect(items.length).toBe(18);
		expect(filterSlashItems(items, 'toc').map((i) => i.title)).toEqual(['Table of contents']);
		expect(filterSlashItems(items, 'heading').length).toBe(3);
	});
});
