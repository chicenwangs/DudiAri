// #733: splitting a shared text into a Keep title and body never drops any of it
import { describe, expect, it } from 'vitest';
import { shareSeed } from '../../src/lib/client/share';

describe('shareSeed', () => {
	it('short texts split as before: subject or first line = title, the rest = body', () => {
		expect(shareSeed('', 'one\ntwo\nthree')).toEqual({ title: 'one', body: 'two\nthree', cut: false });
		expect(shareSeed('Page', 'Page\nhttps://x.dev')).toEqual({ title: 'Page', body: 'https://x.dev', cut: false }); // prettier-ignore
		expect(shareSeed('Page', 'words', 'https://x.dev')).toEqual({ title: 'Page', body: 'words\nhttps://x.dev', cut: false }); // prettier-ignore
	});

	it('#733 a first line over 200 characters is cut at a space and the body keeps the whole text', () => {
		const text = 'word '.repeat(100).trim() + '\nlast line';
		const s = shareSeed('', text);
		expect(s.title).toBe('word '.repeat(40).trim());
		expect(s.body).toBe(text);
	});

	it('#733 the title never ends inside an emoji', () => {
		const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // 8 code units
		const text = 'a'.repeat(195) + family + 'tail';
		const s = shareSeed('', text);
		expect(s.title).toBe('a'.repeat(195));
		expect(s.body).toBe(text);
	});

	it('#733 a subject over 200 characters is kept whole in the body, before the text', () => {
		const subject = 's'.repeat(250);
		const s = shareSeed(subject, 'the text');
		expect(s.title).toBe('s'.repeat(200));
		expect(s.body).toBe(`${subject}\nthe text`);
		expect(shareSeed(subject, `${subject}\nmore`).body).toBe(`${subject}\nmore`);
	});

	it('over the note limit the body is cut at 20,000 and says so', () => {
		const s = shareSeed('t', 'x'.repeat(25_000));
		expect([s.body.length, s.cut]).toEqual([20_000, true]);
		expect(shareSeed('t', 'x'.repeat(20_000)).cut).toBe(false);
	});
});
