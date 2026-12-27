// The item sheet's toast says what changed, and colours have names (PR 888 b).
import { describe, expect, it } from 'vitest';
import { changedText } from '../../src/lib/item-sheet';
import { colourName, defaultTypes, TYPE_PRESETS, TYPE_SWATCHES } from '../../src/lib/itemtypes';

const names = (key: string | null) => (key === 'Work' ? 'Work' : 'No type');

describe('changedText', () => {
	it('names the new repeat', () => {
		expect(changedText({ rrule: 'FREQ=DAILY' }, names)).toBe('Repeats daily');
		expect(changedText({ rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', scope: 'all' }, names)).toBe(
			'Repeats every weekday',
		);
		expect(changedText({ rrule: null }, names)).toBe('Does not repeat');
	});
	it('names the field', () => {
		expect(changedText({ title: 'x' }, names)).toBe('Renamed');
		expect(changedText({ date: '2026-12-03' }, names)).toBe('Date: Thu 3 Dec');
		expect(changedText({ date: null }, names)).toBe('Date removed');
		expect(changedText({ time: '14:00' }, names)).toBe('Time: 14:00');
		expect(changedText({ time: null }, names)).toBe('Time removed');
		expect(changedText({ endDate: '2026-12-04' }, names)).toBe('Last day: Fri 4 Dec');
		expect(changedText({ endDate: null }, names)).toBe('Last day removed');
		expect(changedText({ type: 'Work' }, names)).toBe('Type: Work');
		expect(changedText({ type: null }, names)).toBe('Type: No type');
		expect(changedText({ private: true }, names)).toBe('Kept secret');
		expect(changedText({ private: false }, names)).toBe('No longer secret');
		expect(changedText({ repeatFromCompletion: true }, names)).toBe('Next one counts from when you finish');
		expect(changedText({ repeatFromCompletion: false }, names)).toBe(
			'Next one counts from the scheduled date',
		);
	});
});

describe('colourName', () => {
	it('names every swatch, built-in and preset colour, each swatch differently', () => {
		const all = TYPE_SWATCHES.map(colourName);
		expect(new Set(all).size).toBe(TYPE_SWATCHES.length);
		for (const bg of [...TYPE_SWATCHES, ...defaultTypes().map((t) => t.bg), ...TYPE_PRESETS.map((t) => t.bg)])
			expect(colourName(bg)).not.toMatch(/#|Custom/);
		expect(colourName('#123456')).toBe('Custom colour');
	});
});
