// Records what the parser answers for a large list of inputs, taken before positions / `keep` and the file split.
// The record must not change: only `used`, `allDay` and `fullTitle` (new fields) are left out of it.
import { describe, expect, it } from 'vitest';
import { ghostHint, parseQuickAdd, withTarget, type QAContext } from '../../src/lib/quickadd';
import taken from './quickadd-corpus.json';

const base: QAContext = { today: '2026-11-06', nowMinutes: 15 * 60 };
const types = [
	{ key: 'T1', slug: 'bills', name: 'Bills', isDefault: false },
	{ key: 'T2', slug: 'remind', name: 'Remind', isDefault: true },
];
const contexts: Record<string, Partial<QAContext>> = {
	plain: {},
	slot: { slot: { date: '2026-11-09', start: 780, end: 870 } },
	monthDay: { slot: { date: '2026-11-20', start: 0, end: 0, day: true } },
	screenDay: { day: '2026-11-12' },
	prefs: { qaTarget: 'calendar', blockMin: 30, region: 'us', types },
};

const days = ['', 'tmr', 'fri', 'next week mon', 'on the 20th', '16 nov', 'in 3 days', 'tommorow,'];
const times = ['', '6pm', 'at 7:30 pm', '6-8pm', '9pm to 3am', 'all day', '6pm for 90m', 'between 6 and 8pm'];
const extras = ['', '/hobby', '/calendar', '/both', '/planner', '/remind 1d 2h', 'every week', '/nope'];
const combos: string[] = [];
for (const [a, d] of days.entries())
	for (const [b, t] of times.entries())
		for (const [c, x] of extras.entries()) {
			// a spread of the 512 combinations, with every pair of values present
			if ((a + b + c) % 3) continue;
			const bits = ['gym', d, t, x].filter(Boolean);
			combos.push(((a + c) % 2 ? [...bits.slice(1), bits[0]] : bits).join(' '));
		}
const odd = [
	'',
	'   ',
	'  gym   fri  6pm  ',
	'party 🎉 tmr, 8pm',
	'🎂 cake 16 nov /cal',
	'gym every mon and wed 6pm until 16 nov',
	'gym every 2 weeks 6pm for 6 weeks',
	'math weekly until May',
	'swim daily for 10 days 7am',
	'every mon,wed,fri yoga 7am',
	'every nonsense thing 3pm',
	'until fri x 3pm',
	'mon, 16 Nov: party 8pm',
	'"tomorrow" review (fri)',
	'Watch Friday the 13th',
	'call mum at 6 p.m. on fri',
	'x /remind2h 3pm /',
	'from 9 to 5pm work tmr',
	'B'.repeat(310) + ' tmr 3pm',
];

describe('parser record', () => {
	const inputs = [...new Set([...taken, ...combos, ...odd])];
	it('covers at least 300 inputs', () => expect(inputs.length).toBeGreaterThanOrEqual(300));
	it('answers as before', async () => {
		const lines: string[] = [];
		for (const [name, over] of Object.entries(contexts))
			for (const text of inputs) {
				const ctx = { ...base, ...over };
				const r: Record<string, unknown> = { ...parseQuickAdd(text, ctx) };
				delete r.used;
				delete r.fullTitle;
				delete r.allDay;
				lines.push(
					`${name} ${JSON.stringify(text)} ${JSON.stringify(r, (_, v) => (v === null || v === false || (Array.isArray(v) && !v.length) ? undefined : v))}`,
				);
			}
		for (const text of inputs) {
			const p = parseQuickAdd(text, base);
			lines.push(
				`ui ${JSON.stringify([text, ghostHint(text, p), withTarget(text, 'both'), withTarget(text, 'planner')])}`,
			);
		}
		await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./__snapshots__/quickadd-record.txt');
	});
});
