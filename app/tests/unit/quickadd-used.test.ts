// 4.2 Add: which characters the parser understood (`used`) and words kept as text (`keep`).
import { describe, expect, it } from 'vitest';
import { parseQuickAdd, type QAContext } from '../../src/lib/quickadd';
import corpus from './quickadd-corpus.json';

const ctx: QAContext = { today: '2026-11-06', nowMinutes: 15 * 60 };
const p = (t: string, over: Partial<QAContext> = {}) => parseQuickAdd(t, { ...ctx, ...over });
const marked = (t: string, over: Partial<QAContext> = {}) =>
	p(t, over).used.map((u) => [t.slice(u.from, u.to), u.field]);
/** the typed text without the used characters, tidied the way a title is */
const without = (t: string, used: { from: number; to: number }[]) => {
	let out = '';
	let at = 0;
	for (const u of used) {
		out += t.slice(at, u.from);
		at = u.to;
	}
	return (out + t.slice(at))
		.split(/\s+/)
		.filter(Boolean)
		.join(' ')
		.replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, '')
		.trim();
};

describe('used', () => {
	it('points at the typed words, with commas, double spaces, emoji and typos', () => {
		expect(marked('  🎂🎂 cake,  tommorow, at 8pm  /hobby')).toEqual([
			['tommorow,', 'day'],
			['at', 'time'],
			['8pm', 'time'],
			['/hobby', 'type'],
		]);
		expect(p('  🎂🎂 cake,  tommorow, at 8pm  /hobby').title).toBe('🎂🎂 cake');
	});
	it('names every field', () => {
		expect(marked('swim every mon until 16 nov 7am for 1h /both /remind 1d 2h')).toEqual([
			['every', 'repeat'],
			['mon', 'repeat'],
			['until', 'repeat'],
			['16', 'repeat'],
			['nov', 'repeat'],
			['7am', 'time'],
			['for', 'time'],
			['1h', 'time'],
			['/both', 'on'],
			['/remind', 'remind'],
			['1d', 'remind'],
			['2h', 'remind'],
		]);
		expect(marked('on mon 16 nov all day party')).toEqual([
			['on', 'day'],
			['mon', 'day'],
			['16', 'day'],
			['nov', 'day'],
			['all', 'time'],
			['day', 'time'],
		]);
		expect(p('party all day /cal').allDay).toBe(true);
	});
	it('the title is what is left, for every recorded input', () => {
		for (const text of corpus) {
			const r = p(text);
			let end = 0;
			for (const u of r.used) {
				expect(u.from, text).toBeGreaterThanOrEqual(end);
				expect(text.slice(u.from, u.to), text).toMatch(/^\S+$/);
				end = u.to;
			}
			expect(without(text, r.used), text).toBe(r.title);
		}
	});
});

describe('keep', () => {
	const movie = 'Watch Friday the 13th';
	it('a kept word stays in the title and fills nothing', () => {
		expect(p(movie).title).not.toBe(movie);
		const r = p(movie, { keep: [movie.indexOf('Friday'), movie.indexOf('13th')] });
		expect(r).toMatchObject({ title: movie, dateSet: false, used: [] });
	});
	it('the other words are still read', () => {
		const text = 'call at tmr 6pm /hobby';
		const r = p(text, { keep: [text.indexOf('tmr'), text.indexOf('/hobby')] });
		expect(r).toMatchObject({ title: 'call at tmr /hobby', time: '18:00', dateSet: false, typeSet: false });
		expect(r.problems).toEqual([]);
	});
	it('a start that is no word is ignored', () => {
		expect(p('gym tmr 6pm', { keep: [2, 99] })).toEqual(p('gym tmr 6pm'));
	});
});
