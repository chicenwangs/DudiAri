import { describe, expect, it } from 'vitest';
import { cutChars, firstInitial } from '../../src/lib/text';

const hasLoneSurrogate = (s: string) =>
	/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe('text helpers', () => {
	it('firstInitial keeps emoji, handles accents, trims spaces, and handles empty strings', () => {
		expect(firstInitial('🚀Ada')).toBe('🚀');
		expect(firstInitial('  🚀Ada')).toBe('🚀');
		expect(firstInitial('élan')).toBe('É');
		expect(firstInitial('ada')).toBe('A');
		expect(firstInitial('  grace')).toBe('G');
		expect(firstInitial('')).toBe('');
		expect(firstInitial('   ')).toBe('');
	});

	it('cutChars truncates by Unicode code points without splitting surrogate pairs', () => {
		expect(cutChars('a🚀b🚀c', 2)).toBe('a🚀');
		expect(cutChars('a🚀b🚀c', 4)).toBe('a🚀b🚀');
		expect(cutChars('🚀'.repeat(250), 200)).toBe('🚀'.repeat(200));
		expect(hasLoneSurrogate(cutChars('🚀'.repeat(250), 200))).toBe(false);
		expect(Array.from(cutChars('🚀'.repeat(250), 200))).toHaveLength(200);
		expect(cutChars('abcdef', 0)).toBe('');
		expect(cutChars('abcdef', -3)).toBe('');
		expect(cutChars('abc', 10)).toBe('abc');
	});
});
