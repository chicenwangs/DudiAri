import { describe, expect, it } from 'vitest';
import {
	computeMenuPos,
	formatFilterText,
	orderedPropIds,
	orderProps,
	quickPropBody,
	swappedCardProps,
} from '$lib/database/dbHelpers';
import type { DbProp } from '$lib/types';

const props: DbProp[] = [
	{ id: 't', name: 'Name', type: 'title', config: {} },
	{
		id: 's',
		name: 'Status',
		type: 'select',
		config: {
			options: [
				{ id: 'o1', label: 'To do', color: 'work' },
				{ id: 'o2', label: 'Done', color: 'hobby' },
			],
		},
	},
	{ id: 'c', name: 'Done?', type: 'checkbox', config: {} },
	{ id: 'n', name: 'Hours', type: 'number', config: {} },
];

describe('dbHelpers', () => {
	it('orders properties by saved order and keeps unknown ids at the end', () => {
		expect(orderedPropIds(props, ['n', 's'])).toEqual(['n', 's', 't', 'c']);
		expect(orderProps(props).map((p) => p.id)).toEqual(['t', 's', 'c', 'n']);
	});

	it('formats filter pill text for checkbox, select, no-value, and removed columns', () => {
		expect(formatFilterText({ prop: 'missing', op: 'is', value: 'x' }, props)).toBe('removed column');
		expect(formatFilterText({ prop: 'c', op: 'is', value: true }, props)).toBe('Done? is checked');
		expect(formatFilterText({ prop: 'c', op: 'is', value: false }, props)).toBe('Done? is unchecked');
		expect(formatFilterText({ prop: 's', op: 'is', value: 'o1' }, props)).toBe('Status is To do');
		expect(formatFilterText({ prop: 'n', op: 'is_empty' }, props)).toBe('Hours is empty');
	});

	it('swaps cardProps slots when picking the property already shown in the other slot', () => {
		expect(swappedCardProps(props, {}, 0, 'c')).toEqual(['c', 's']);
		expect(swappedCardProps(props, { cardProps: ['s', 'c'] }, 1, 'n')).toEqual(['s', 'n']);
		expect(swappedCardProps(props, { cardProps: ['s', 'c'] }, 1, '')).toEqual(['s']);
	});

	it('builds quick status and date column payloads', () => {
		let i = 0;
		expect(quickPropBody('date', () => `id${i++}`)).toEqual({ name: 'Date', type: 'date' });
		expect(quickPropBody('status', () => `id${i++}`)).toEqual({
			name: 'Status',
			type: 'select',
			config: {
				options: [
					{ id: 'id0', label: 'To do', color: 'work' },
					{ id: 'id1', label: 'Doing', color: 'hobby' },
					{ id: 'id2', label: 'Done', color: 'exam' },
				],
			},
		});
	});

	it('clamps and flips column menu popup positions within the viewport', () => {
		expect(
			computeMenuPos(
				{ left: 100, top: 80, bottom: 110 },
				{ width: 240, height: 200 },
				{ width: 1024, height: 768 },
			),
		).toEqual({ left: 100, top: 114, maxHeight: 752 });
		// flips above when near bottom
		expect(
			computeMenuPos(
				{ left: 900, top: 680, bottom: 710 },
				{ width: 240, height: 200 },
				{ width: 1024, height: 768 },
			),
		).toEqual({ left: 776, top: 476, maxHeight: 752 });
	});
});
