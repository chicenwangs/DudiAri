// The rules the editor, the importer and the server share.
import { describe, expect, it } from 'vitest';
import * as rules from '../../src/lib/page-rules';

describe('page rules', () => {
	it('links: web, mail and uploaded files only, with the editor attributes', () => {
		for (const href of ['https://a.b', 'HTTP://a.b', 'mailto:a@b.c', '/api/attachments/att_1a'])
			expect(rules.linkOk({ href }), href).toBe(true);
		for (const href of ['tel:1', '/about', '#top', 'ftp://a.b', 'javascript:alert(1)', 'a.html', '', null])
			expect(rules.linkOk({ href }), String(href)).toBe(false);
		const href = 'https://a.b';
		expect(rules.linkOk({ href, target: '_blank', rel: 'noopener noreferrer', class: null })).toBe(true);
		for (const extra of [{ target: '_self' }, { rel: 'author' }, { class: 'x' }])
			expect(rules.linkOk({ href, ...extra })).toBe(false);
	});

	it('pictures: uploaded files, an address of this site made relative', () => {
		const o = 'https://me.example';
		expect(rules.ownImageSrc('/api/attachments/att_1a', o)).toBe('/api/attachments/att_1a');
		expect(rules.ownImageSrc(`${o}/api/attachments/att_1a`, o)).toBe('/api/attachments/att_1a');
		for (const src of [
			'https://x.example/api/attachments/att_1a',
			'data:image/png;base64,AA',
			`${o}/a.png`,
			'a.png',
			'',
			null,
		])
			// prettier-ignore
			expect(rules.ownImageSrc(src, o), String(src)).toBeNull();
	});

	it('title: 300 code points; what was just typed is what gets cut', () => {
		const emoji = '😀'.repeat(151) + 'a';
		expect(rules.clampTitle(emoji, emoji.length)).toEqual([emoji, emoji.length]);
		const full = 'x'.repeat(300);
		expect(rules.clampTitle(full + 'y', 301)).toEqual([full, 300]);
		expect(rules.clampTitle('y' + full, 1)).toEqual([full, 0]);
		expect(rules.clampTitle('😀'.repeat(302), 604)).toEqual(['😀'.repeat(300), 600]);
	});

	it('size: ids are free, only a save of a page may be a bigger request', () => {
		const p = (attrs?: object) => ({ type: 'paragraph', ...(attrs ? { attrs } : {}) });
		expect(rules.docBytes(p({ id: 'abcd1234' }))).toBe(JSON.stringify(p()).length);
		expect(rules.docBytes(p({ id: null }))).toBe(JSON.stringify(p()).length);
		expect(rules.docBytes(p({ id: 'x'.repeat(50) }))).toBeGreaterThan(50);
		const big = rules.requestLimit('PATCH', '/api/pages/pg_1a');
		expect(big).toBeGreaterThan(rules.requestLimit('PATCH', '/api/keep/kn_1'));
		expect(rules.requestLimit('POST', '/api/pages/pg_1a')).toBe(1_048_576);
		expect(rules.requestLimit('PATCH', '/api/pages/pg_1a/move')).toBe(1_048_576);
	});
});
