// PR 888 review 2: a change of one date made offline loses only against a newer change of that date or of the
// series itself, not against another date having got a row of its own, or having been deleted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, newUser } from './undo-harness';
import { enqueueAction, flushQueue, queued } from '../../src/lib/client/offline';
import { savedId } from '../../src/lib/item-sheet';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as calendars from '../../src/lib/server/repo/calendars';
import { localToUtc, utcToLocal } from '../../src/lib/time';

const TZ = 'Asia/Kuala_Lumpur';
const at = (date: string, hhmm: string) => localToUtc(date, hhmm, TZ);
const D1 = '2033-09-05';
const D2 = '2033-09-12';
const D3 = '2033-09-19';
/** made, typed offline, sent: seconds apart */
const MADE = '2033-09-01T00:00:00Z';
const TYPED = '2033-09-01T00:00:10Z';
const OTHER = '2033-09-01T00:00:15Z';
const LATER = '2033-09-01T00:00:16Z';
const SENT = '2033-09-01T00:00:20Z';
const clock = (iso: string) => vi.setSystemTime(new Date(iso));

let me: App.SafeUser;
const store = new Map<string, string>();
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	clock(MADE);
	freshDb({ JOBS_ENABLED: 'false' });
	me = newUser('jeremy');
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
	});
	vi.stubGlobal('location', { href: '', pathname: '/today', search: '' });
	// the queue sends to the real routes
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		const [, , kind, id] = decodeURIComponent(url).split('/');
		const r = await call(me, `${init.method} /api/${kind}/[id]`, {
			params: { id: id! },
			body: JSON.parse(String(init.body)),
		}).catch((e: { status?: number }) => ({ status: e.status ?? 500, body: {} }));
		return new Response(JSON.stringify(r.body), { status: r.status });
	});
	return () => void vi.useRealTimers();
});

const series = () =>
	blocks.create(
		me.id,
		blocks.blockCreateSchema.parse({ label: 'Class', startAt: at(D1, '10:00'), endAt: at(D1, '11:00'), rrule: 'FREQ=WEEKLY' }), // prettier-ignore
	);
const itemSeries = () =>
	items.create(me.id, items.itemCreateSchema.parse({ title: 'Gym', date: D1, time: '10:00', rrule: 'FREQ=WEEKLY' })); // prettier-ignore
/** "Monday 05 10:30 done" of every block of those three weeks */
const shownBlocks = () =>
	blocks
		.inRange(calendars.defaultFor(me.id).id, at(D1, '00:00'), at('2033-09-26', '00:00'))
		.map((b) => `${utcToLocal(b.startAt, TZ).date} ${utcToLocal(b.startAt, TZ).time} ${b.status}`);
const shownItems = () =>
	items
		.inRange(calendars.defaultFor(me.id).id, D1, '2033-09-26')
		.map((i) => `${i.date} ${i.time} ${i.status}`)
		.sort();
const queue = (kind: 'items' | 'blocks', id: string, payload: Record<string, unknown>, editedAt = TYPED) => {
	const path = `/api/${kind}/${id}`;
	enqueueAction({ key: path, method: 'PATCH', path, payload, editedAt });
};
const sync = async (now = SENT) => {
	clock(now);
	await flushQueue();
	expect(queued()).toBe(0);
};
const times = (date: string, from: string, to = '12:00') => ({
	startAt: at(date, from),
	endAt: at(date, to),
});

describe('blocks: two dates of one series changed offline', () => {
	it.each([
		['times', (d: string) => times(d, '10:30'), (d: string) => `${d} 10:30 todo`],
		['ticks', () => ({ status: 'done' as const }), (d: string) => `${d} 10:00 done`],
		['moves to another day', (d: string) => times(`${d.slice(0, 8)}${+d.slice(8) + 1}`.replace(/-(\d)$/, '-0$1'), '10:00', '11:00'), (d: string) => `${d.slice(0, 8)}${String(+d.slice(8) + 1).padStart(2, '0')} 10:00 todo`], // prettier-ignore
	])('%s: both are saved', async (_n, change, want) => {
		const s = series();
		queue('blocks', `${s.id}@${D1}`, { ...change(D1), scope: 'this' });
		queue('blocks', `${s.id}@${D2}`, { ...change(D2), scope: 'this' });
		await sync();
		expect(shownBlocks()).toEqual([want(D1), want(D2), `${D3} 10:00 todo`]);
	});

	it('a date deleted meanwhile does not stop a change of another date', async () => {
		const s = series();
		clock(OTHER);
		blocks.softDelete(me.id, `${s.id}@${D1}`, 'this');
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'this' });
		await sync();
		expect(shownBlocks()).toEqual([`${D2} 10:30 todo`, `${D3} 10:00 todo`]);
	});

	it('this date, then all items on another: both are saved', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D1}`, { status: 'done' });
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' });
		await sync();
		expect(shownBlocks()).toEqual([`${D1} 10:00 done`, `${D2} 10:30 todo`, `${D3} 10:30 todo`]);
	});

	it('all items, then this date on another: both are saved', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' });
		queue('blocks', `${s.id}@${D3}`, { ...times(D3, '09:00'), scope: 'this' }, '2033-09-01T00:00:11Z');
		await sync();
		expect(shownBlocks()).toEqual([`${D1} 10:30 todo`, `${D2} 10:30 todo`, `${D3} 09:00 todo`]);
	});

	it('a newer change of the series on the server wins over the older offline ones', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' });
		queue('blocks', `${s.id}@${D3}`, { ...times(D3, '09:00'), scope: 'this' }, '2033-09-01T00:00:11Z');
		clock(OTHER);
		blocks.patch(me.id, s.id, { label: 'Moved class' });
		await sync();
		expect(shownBlocks()).toEqual([`${D1} 10:00 todo`, `${D2} 10:00 todo`, `${D3} 10:00 todo`]);
	});

	it('a newer change of that date on the server wins', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'this' });
		clock(OTHER);
		blocks.patch(me.id, `${s.id}@${D2}`, { ...times(D2, '08:00'), scope: 'this' });
		await sync();
		expect(shownBlocks()).toEqual([`${D1} 10:00 todo`, `${D2} 08:00 todo`, `${D3} 10:00 todo`]);
	});

	it('the same change sent twice does nothing twice', async () => {
		const s = series();
		for (const now of [SENT, LATER]) {
			queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'this' });
			await sync(now);
		}
		expect(shownBlocks()).toEqual([`${D1} 10:00 todo`, `${D2} 10:30 todo`, `${D3} 10:00 todo`]);
	});
});

describe('items: two dates of one series changed offline', () => {
	it.each([
		['times', () => ({ time: '10:30', scope: 'this' }), (d: string) => `${d} 10:30 todo`],
		['ticks', () => ({ status: 'done' }), (d: string) => `${d} 10:00 done`],
		['moves to another day', (d: string) => ({ date: d.replace(/\d\d$/, (x) => String(+x + 1).padStart(2, '0')), scope: 'this' }), (d: string) => `${d.replace(/\d\d$/, (x) => String(+x + 1).padStart(2, '0'))} 10:00 todo`], // prettier-ignore
	])('%s: both are saved', async (_n, change, want) => {
		const s = itemSeries();
		queue('items', `${s.id}@${D1}`, change(D1));
		queue('items', `${s.id}@${D2}`, change(D2));
		await sync();
		expect(shownItems()).toEqual([want(D1), want(D2), `${D3} 10:00 todo`]);
	});

	it('ticks of two dates of a series that was started: both are saved', async () => {
		const s = itemSeries();
		items.patch(me.id, s.id, { status: 'doing', scope: 'all' });
		queue('items', `${s.id}@${D1}`, { status: 'done' });
		queue('items', `${s.id}@${D2}`, { status: 'done' });
		await sync();
		expect(shownItems().filter((x) => x.endsWith('done'))).toEqual([`${D1} 10:00 done`, `${D2} 10:00 done`]);
	});

	it('a date skipped meanwhile does not stop a change of another date', async () => {
		const s = itemSeries();
		clock(OTHER);
		items.skip(me.id, `${s.id}@${D1}`);
		queue('items', `${s.id}@${D2}`, { time: '10:30', scope: 'this' });
		await sync();
		expect(shownItems()).toEqual([`${D2} 10:30 todo`, `${D3} 10:00 todo`]);
	});

	it('this date, then all items on another, and the other way round: both are saved', async () => {
		for (const allFirst of [false, true]) {
			clock(MADE);
			const s = itemSeries();
			const one = [`${s.id}@${D1}`, { title: 'Swim', scope: 'this' }] as const;
			const all = [`${s.id}@${D2}`, { time: '10:30', scope: 'all' }] as const;
			const [a, b] = allFirst ? [all, one] : [one, all];
			queue('items', a[0], a[1]);
			queue('items', b[0], b[1], '2033-09-01T00:00:11Z');
			await sync();
			const rows = items
				.inRange(calendars.defaultFor(me.id).id, D1, '2033-09-26')
				.map((i) => `${i.date} ${i.title} ${i.time}`);
			// "all" changes the time of the series; the date with a row of its own keeps its own
			expect(rows.sort(), `all first: ${allFirst}`).toEqual([
				// made after "all items", the date takes the series' new time
				`${D1} Swim ${allFirst ? '10:30' : '10:00'}`,
				`${D2} Gym 10:30`,
				`${D3} Gym 10:30`,
			]);
			items.softDelete(me.id, s.id, 'all');
			for (const r of items.inRange(calendars.defaultFor(me.id).id, D1, '2033-09-26'))
				items.softDelete(me.id, r.id);
		}
	});

	it('a newer change of the series on the server wins, also over "all items"', async () => {
		const s = itemSeries();
		queue('items', `${s.id}@${D2}`, { time: '10:30', scope: 'all' });
		queue('items', `${s.id}@${D3}`, { time: '09:00', scope: 'this' }, '2033-09-01T00:00:11Z');
		clock(OTHER);
		items.patch(me.id, s.id, { title: 'Gym 2', scope: 'all' });
		await sync();
		expect(shownItems()).toEqual([`${D1} 10:00 todo`, `${D2} 10:00 todo`, `${D3} 10:00 todo`]);
	});

	it.each([
		['one date', (id: string) => `${id}@${D2}`, { time: '10:30', scope: 'this' }],
		['one date ticked', (id: string) => `${id}@${D2}`, { status: 'done' }],
		['the first date, named by the series', (id: string) => id, { time: '10:30', scope: 'this' }],
		['a tick named by the series', (id: string) => id, { status: 'done' }],
	])('%s: the same change sent twice does nothing twice', async (_n, id, payload) => {
		const s = itemSeries();
		for (const now of [SENT, LATER]) {
			queue('items', id(s.id), payload);
			await sync(now);
		}
		expect(shownItems()).toHaveLength(3);
	});
});

describe('the time the sheet shows after a save', () => {
	const s = { id: 'blk_a', rrule: 'FREQ=WEEKLY' };
	const one = { id: 'blk_b', rrule: null };
	it('one row: itself, or the new row a date got', () => {
		expect(savedId(one, 'blk_b', at(D2, '10:00'), TZ)).toBe('blk_b');
		expect(savedId(one, `blk_a@${D2}`, undefined, TZ)).toBe('blk_b');
	});
	it('a series: the local day the sent start is on, else the date that was sent', () => {
		expect(savedId(s, `blk_a@${D2}`, at('2033-09-11', '00:15'), TZ)).toBe('blk_a@2033-09-11');
		expect(savedId(s, `blk_a@${D2}`, undefined, TZ)).toBe(`blk_a@${D2}`);
		expect(savedId({ ...s, id: 'blk_c' }, `blk_a@${D2}`, at(D3, '10:00'), TZ)).toBe(`blk_c@${D3}`);
		expect(savedId(s, 'blk_a', undefined, TZ)).toBe('blk_a');
	});
});
