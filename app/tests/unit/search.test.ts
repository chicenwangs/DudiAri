import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import { index, search, toMatch } from '../../src/lib/server/search';

let me: string;

beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({
		username: 'searchuser',
		displayName: 'Search User',
		passwordHash: 'x',
		role: 'member',
	}).id;
});

describe('FTS5 search combining marks', () => {
	it('toMatch keeps combining marks attached to base letters as single tokens', () => {
		expect(toMatch('كِتَاب')).toBe('"كِتَاب"*');
		expect(toMatch('שָׁלוֹם')).toBe('"שָׁלוֹם"*');
		expect(toMatch('नमस्ते')).toBe('"नमस्ते"*');
		expect(toMatch('cafe\u0301')).toBe('"cafe\u0301"*');
		expect(toMatch('cafe\u0301s')).toBe('"cafe\u0301s"*');
		expect(toMatch('---')).toBe('');
		expect(toMatch('')).toBe('');
	});

	it('matches NFD accented queries against NFC text and avoids false-positive splits', () => {
		index(me, 'note', 'n1', 'Cafés', 'best cafés in town');
		index(me, 'note', 'n2', 'كِتَاب', 'arabic book note');
		index(me, 'note', 'n3', 'كريم تاريخ ابراهيم', 'unrelated arabic words');
		index(me, 'note', 'n4', 'שָׁלוֹם', 'hebrew greeting');
		index(me, 'note', 'n5', 'नमस्ते', 'hindi greeting');

		expect(search(me, 'cafe\u0301s').map((h) => h.id)).toEqual(['n1']);
		expect(search(me, 'كِتَاب').map((h) => h.id)).toEqual(['n2']);
		expect(search(me, 'שָׁלוֹם').map((h) => h.id)).toEqual(['n4']);
		expect(search(me, 'नमस्ते').map((h) => h.id)).toEqual(['n5']);
		expect(search(me, '\u0301')).toEqual([]);
		expect(search(me, '---')).toEqual([]);
	});
});
