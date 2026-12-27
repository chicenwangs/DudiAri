// PR 888 review 3: the offline queue, through the real queue and the real routes: lost answers, a slow device
// clock, edits of different scopes, and a date that moved or got a row of its own meanwhile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers';
import { call, newUser } from './undo-harness';
import {
	enqueueAction,
	flushQueue,
	hydrateOfflineQueue,
	pendingPatch,
	queued,
} from '../../src/lib/client/offline';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as calendars from '../../src/lib/server/repo/calendars';
import { addDays, localToUtc, utcToLocal } from '../../src/lib/time';

const TZ = 'Asia/Kuala_Lumpur';
const at = (date: string, hhmm: string) => localToUtc(date, hhmm, TZ);
const D1 = '2033-09-05';
const D2 = '2033-09-12';
const D3 = '2033-09-19';
const END = '2033-10-03';
const T0 = Date.parse('2033-09-01T00:00:00Z');
/** seconds after the series was made */
const sec = (s: number) => new Date(T0 + s * 1000).toISOString().slice(0, 19) + 'Z';
const clock = (s: number) => vi.setSystemTime(T0 + s * 1000);

let me: App.SafeUser;
const store = new Map<string, string>();
/** how many answers from now on get lost after the server did the work; a restart forgets the stored answers */
let lose = 0;
let restarted = false;
/** run while the next request is on its way */
let meanwhile: (() => void) | null = null;
/** the device's clock is this many seconds behind the server's */
let behind = 0;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	clock(0);
	freshDb({ JOBS_ENABLED: 'false' });
	me = newUser('jeremy');
	store.clear();
	lose = 0;
	restarted = false;
	meanwhile = null;
	behind = 0;
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
	});
	vi.stubGlobal('location', { href: '', pathname: '/today', search: '' });
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		const [, , kind, id] = decodeURIComponent(url).split('/');
		const headers = { ...(init.headers as Record<string, string>) };
		if (restarted) delete headers['x-idempotency-key'];
		const device = Date.now();
		vi.setSystemTime(device + behind * 1000);
		const r = await call(me, `${init.method} /api/${kind}/[id]`, {
			params: { id: id! },
			body: JSON.parse(String(init.body)),
			headers,
		});
		vi.setSystemTime(device);
		meanwhile?.();
		meanwhile = null;
		if (lose > 0) {
			lose--;
			throw new TypeError('Failed to fetch');
		}
		return new Response(JSON.stringify(r.body), { status: r.status });
	});
	return () => void vi.useRealTimers();
});

type Kind = 'items' | 'blocks';
const queue = (kind: Kind, id: string, payload: Record<string, unknown>, editedAt: number) => {
	const path = `/api/${kind}/${id}`;
	enqueueAction({ key: path, method: 'PATCH', path, payload, editedAt: sec(editedAt) });
};
const sync = async (s: number) => {
	clock(s - behind);
	await flushQueue();
};
const times = (date: string, from: string) => ({ startAt: at(date, from), endAt: at(date, '23:00') });

const series = (label = 'Class') =>
	blocks.create(
		me.id,
		blocks.blockCreateSchema.parse({ label, startAt: at(D1, '10:00'), endAt: at(D1, '23:00'), rrule: 'FREQ=WEEKLY' }), // prettier-ignore
	);
const itemSeries = (title = 'Gym') =>
	items.create(me.id, items.itemCreateSchema.parse({ title, date: D1, time: '10:00', rrule: 'FREQ=WEEKLY' })); // prettier-ignore
/** "2033-09-05 10:30 done" of every block of the first four weeks */
const shownBlocks = (label = 'Class') =>
	blocks
		.inRange(calendars.defaultFor(me.id).id, at(D1, '00:00'), at(END, '00:00'))
		.filter((b) => b.label === label)
		.map((b) => `${utcToLocal(b.startAt, TZ).date} ${utcToLocal(b.startAt, TZ).time} ${b.status}`)
		.sort();
const shownItems = (title = 'Gym') =>
	items
		.inRange(calendars.defaultFor(me.id).id, D1, END)
		.filter((i) => i.title === title)
		.map((i) => `${i.date} ${i.time} ${i.status}`)
		.sort();
const all4 = (a: string, b: string, c: string, d: string) => [
	`${D1} ${a}`,
	`${D2} ${b}`,
	`${D3} ${c}`,
	`2033-09-26 ${d}`,
];

describe('a queued edit is stamped after our own earlier one, never over someone else', () => {
	const two = (s: string) => {
		queue('blocks', `${s}@${D2}`, { ...times(D2, '10:30'), scope: 'all' }, 10);
		queue('blocks', `${s}@${D3}`, { ...times(D3, '09:00'), scope: 'all' }, 11);
	};

	it.each([false, true])(
		'lost answer, another device changes the series, sent again (restart: %s)',
		async (r) => {
			const s = series();
			two(s.id);
			lose = 1;
			await sync(20);
			clock(7200);
			blocks.patch(me.id, s.id, { startAt: at(D1, '15:00') });
			restarted = r;
			await sync(7300);
			expect(queued()).toBe(0);
			expect(shownBlocks().map((x) => x.slice(11, 16))).toEqual(['15:00', '15:00', '15:00', '15:00']);
		},
	);

	it('lost answer, nobody else: both are saved', async () => {
		const s = series();
		two(s.id);
		lose = 1;
		await sync(20);
		await sync(50);
		expect(queued()).toBe(0);
		expect(shownBlocks()).toEqual(all4('09:00 todo', '09:00 todo', '09:00 todo', '09:00 todo'));
	});

	it.each(['all', 'this'])(
		'a first edit (%s) changed again after one of another date: nothing is lost',
		async (first) => {
			// prettier-ignore
			const s = series();
			queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: first }, 10);
			queue('blocks', `${s.id}@${D3}`, { ...times(D3, '09:00'), scope: 'this' }, 11);
			queue('blocks', `${s.id}@${D2}`, { ...times(D2, '11:00'), scope: 'all' }, 12);
			await sync(20);
			expect(queued()).toBe(0);
			expect(shownBlocks()).toEqual(
				first === 'all'
					? all4('11:00 todo', '11:00 todo', '09:00 todo', '11:00 todo')
					: all4('11:00 todo', '10:30 todo', '09:00 todo', '11:00 todo'),
			);
		},
	);

	it('a device clock 2 s behind the server', async () => {
		behind = 2;
		const s = series();
		two(s.id);
		await sync(14);
		expect(shownBlocks()).toEqual(all4('09:00 todo', '09:00 todo', '09:00 todo', '09:00 todo'));
	});

	it.each(['all', 'this'])(
		'an edit (%s) of the same date made while the first is on its way',
		async (scope) => {
			const s = series();
			queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope }, 10);
			meanwhile = () => queue('blocks', `${s.id}@${D2}`, { ...times(D2, '12:00'), scope }, 21);
			await sync(20);
			expect(queued()).toBe(0);
			expect(shownBlocks()[1]).toBe(`${D2} 12:00 todo`);
		},
	);
});

describe('edits of different scope are not one edit', () => {
	it('all items, then a tick of that date: one date is done', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' }, 10);
		queue('blocks', `${s.id}@${D2}`, { status: 'done' }, 11);
		expect(queued()).toBe(2);
		expect(pendingPatch(`/api/blocks/${s.id}@${D2}`)).toMatchObject({
			...times(D2, '10:30'),
			status: 'done',
		});
		await sync(20);
		expect(shownBlocks()).toEqual(all4('10:30 todo', '10:30 done', '10:30 todo', '10:30 todo'));
	});

	it('all items, then this item on that date: the series change stays', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' }, 10);
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '08:00'), scope: 'this' }, 11);
		await sync(20);
		expect(shownBlocks()).toEqual(all4('10:30 todo', '08:00 todo', '10:30 todo', '10:30 todo'));
	});

	it.each(['all', 'following'])('this item, then %s from the same date', async (scope) => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '08:00'), scope: 'this' }, 10);
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '12:00'), scope }, 11);
		await sync(20);
		expect(shownBlocks()).toEqual(
			all4(scope === 'all' ? '12:00 todo' : '10:00 todo', '08:00 todo', '12:00 todo', '12:00 todo'),
		);
	});

	it('items: all items, then a tick and this item on that date', async () => {
		const s = itemSeries();
		queue('items', `${s.id}@${D2}`, { time: '10:30', scope: 'all' }, 10);
		queue('items', `${s.id}@${D2}`, { status: 'done' }, 11);
		await sync(20);
		expect(shownItems()).toEqual(all4('10:30 todo', '10:30 done', '10:30 todo', '10:30 todo'));
	});

	it.each(['all', 'following'])('items: this item, then %s from the same date', async (scope) => {
		const s = itemSeries();
		queue('items', `${s.id}@${D2}`, { time: '08:00', scope: 'this' }, 10);
		queue('items', `${s.id}@${D2}`, { time: '12:00', scope }, 11);
		await sync(20);
		expect(shownItems()).toEqual(
			all4(scope === 'all' ? '12:00 todo' : '10:00 todo', '08:00 todo', '12:00 todo', '12:00 todo'),
		);
	});

	it('this item twice around another date: the later values are on that date', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '08:00'), scope: 'this' }, 10);
		queue('blocks', `${s.id}@${D3}`, { ...times(D3, '09:00'), scope: 'this' }, 11);
		queue('blocks', `${s.id}@${D2}`, { status: 'done' }, 12);
		await sync(20);
		expect(shownBlocks()).toEqual(all4('10:00 todo', '08:00 done', '09:00 todo', '10:00 todo'));
	});
});

describe('a date that all items moved: the next edit of it follows', () => {
	const next = addDays(D2, 1);
	it('blocks', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(next, '10:00'), scope: 'all' }, 10);
		queue('blocks', `${s.id}@${D2}`, { status: 'done' }, 11);
		await sync(20);
		expect(shownBlocks()).toContain(`${next} 10:00 done`);
		expect(shownBlocks().filter((x) => x.endsWith('done'))).toHaveLength(1);
	});
	it('items', async () => {
		const s = itemSeries();
		queue('items', `${s.id}@${D2}`, { date: next, scope: 'all' }, 10);
		queue('items', `${s.id}@${D2}`, { status: 'done' }, 11);
		await sync(20);
		expect(shownItems().filter((x) => x.endsWith('done'))).toEqual([`${next} 10:00 done`]);
	});
});

describe('tick a date, then change its Repeat (the sheet asks no scope): it follows the row of that date', () => {
	const rules = [{ rrule: 'FREQ=DAILY' }, { rrule: null }];
	it.each(rules)('items %j, as online', async (p) => {
		const on = itemSeries('On');
		const row = items.patch(me.id, `${on.id}@${D2}`, { status: 'done' });
		items.patch(me.id, row.id, items.itemPatchSchema.parse(p));
		const off = itemSeries('Off');
		queue('items', `${off.id}@${D2}`, { status: 'done' }, 10);
		queue('items', `${off.id}@${D2}`, p, 11);
		await sync(20);
		expect(queued()).toBe(0);
		expect(shownItems('Off')).toEqual(shownItems('On'));
		expect(shownItems('Off').length).toBe(p.rrule ? 24 : 4);
	});

	it.each(rules)('blocks %j, as online', async (p) => {
		const on = series('On');
		const row = blocks.patch(me.id, `${on.id}@${D2}`, { status: 'done' });
		blocks.patch(me.id, row.id, blocks.blockPatchSchema.parse(p));
		const off = series('Off');
		queue('blocks', `${off.id}@${D2}`, { status: 'done' }, 10);
		queue('blocks', `${off.id}@${D2}`, p, 11);
		await sync(20);
		expect(queued()).toBe(0);
		expect(shownBlocks('Off')).toEqual(shownBlocks('On'));
	});

	it('"All items" of that date still goes to the series', async () => {
		const s = itemSeries();
		queue('items', `${s.id}@${D2}`, { status: 'done' }, 10);
		queue('items', `${s.id}@${D2}`, { time: '08:00', scope: 'all' }, 11);
		await sync(20);
		expect(shownItems()).toEqual(all4('08:00 todo', '10:00 done', '08:00 todo', '08:00 todo'));
	});
});

describe('the first date has its own row already, "This item" is sent by the series id', () => {
	it('is saved, as online; sent again after a restart it does nothing twice', async () => {
		const s = itemSeries();
		items.patch(me.id, `${s.id}@${D1}`, { title: 'Swim', scope: 'this' });
		queue('items', s.id, { time: '07:00', scope: 'this' }, 10);
		lose = 1;
		await sync(20);
		restarted = true;
		await sync(30);
		expect(queued()).toBe(0);
		expect(shownItems()).toContain(`${D1} 07:00 todo`);
		expect(shownItems().filter((x) => x.startsWith(D1))).toHaveLength(1);
		expect(shownItems('Swim')).toEqual([`${D1} 10:00 todo`]);
	});
});

describe('storage written by 4.1.1', () => {
	it('an entry without opId loads, shows and is sent, with a new edit of the same date behind it', async () => {
		const s = series();
		const path = `/api/blocks/${s.id}@${D2}`;
		const old = { key: path, method: 'PATCH', path, payload: { ...times(D2, '10:30'), scope: 'all' }, editedAt: sec(10) }; // prettier-ignore
		store.set('lt_action_queue', JSON.stringify([old]));
		expect(pendingPatch(path)).toMatchObject({ scope: 'all' });
		queue('blocks', `${s.id}@${D2}`, { status: 'done' }, 11);
		await sync(20);
		expect(queued()).toBe(0);
		expect(shownBlocks()).toEqual(all4('10:30 todo', '10:30 done', '10:30 todo', '10:30 todo'));
	});

	it('two entries of one date are both restored from the durable copy', async () => {
		const s = series();
		queue('blocks', `${s.id}@${D2}`, { ...times(D2, '10:30'), scope: 'all' }, 10);
		queue('blocks', `${s.id}@${D2}`, { status: 'done' }, 11);
		const copy = store.get('lt_action_queue')!;
		const first = JSON.stringify([JSON.parse(copy)[0]]);
		vi.stubGlobal('Capacitor', {
			isNativePlatform: () => true,
			Plugins: {
				OfflineStore: {
					get: async ({ key }: { key: string }) => ({ value: key === 'lt_action_queue' ? copy : null }),
					set: async () => {},
					remove: async () => {},
				},
			},
		});
		store.set('lt_action_queue', first);
		await hydrateOfflineQueue();
		expect(queued()).toBe(2);
	});
});

// ---------- random: offline and sent later = the same edits made online one after the other ----------
/** mulberry32: the same seed, the same run */
const random = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

async function run(kind: Kind, seed: number) {
	const rand = random(seed);
	const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
	clock(0);
	freshDb({ JOBS_ENABLED: 'false' });
	me = newUser('jeremy');
	store.clear();
	lose = 0;
	behind = pick([0, 0, 2]);
	const make = (name: string) => (kind === 'blocks' ? series(name) : itemSeries(name));
	const on = make('On').id;
	const off = make('Off').id;
	const days = [D1, D2, D3];
	const dates = days.map((d) => ({ row: `${on}@${d}`, day: d, own: false }));
	/** left out: the date is in the new series of "following", or another one moved all days */
	let open = [0, 1, 2];
	const log: string[] = [];
	const count = 2 + Math.floor(rand() * 4);
	for (let k = 1; k <= count && open.length; k++) {
		const i = pick(open);
		const d = dates[i]!;
		const what = pick(['time', 'time', 'tick', 'day'] as const);
		const scope = what === 'tick' || d.own ? 'this' : pick(['this', 'following', 'all'] as const);
		const day = what === 'day' ? addDays(d.day, 1) : d.day;
		const hhmm = `${pick(['07', '08', '12', '15', '18'])}:00`;
		const payload: Record<string, unknown> =
			what === 'tick'
				? { status: pick(['done', 'todo']) }
				: kind === 'blocks'
					? { ...times(day, hhmm), scope }
					: what === 'day'
						? { date: day, scope }
						: { time: hhmm, scope };
		log.push(`${days[i]} ${JSON.stringify(payload)}`);
		// online
		clock(10 * k);
		const made =
			kind === 'blocks'
				? blocks.patch(me.id, d.row, blocks.blockPatchSchema.parse(payload))
				: items.patch(me.id, d.row, items.itemPatchSchema.parse(payload));
		if (made.id !== on && made.id !== d.row) {
			d.row = made.rrule ? `${made.id}@${day}` : made.id;
			d.own = !made.rrule;
		} else if (!d.own) d.row = `${on}@${day}`;
		if (scope === 'following') open = open.filter((j) => j <= i);
		if (scope !== 'this' && what === 'day') open = [i];
		d.day = day;
		// offline: the screen still shows the date it was made on
		queue(kind, `${off}@${days[i]}`, payload, 10 * k - behind);
		if (rand() < 0.3) {
			lose = 1;
			log.push('  (sent, answer lost)');
			await sync(10 * k + 5);
		}
	}
	for (const s of [1000, 1010]) await sync(s);
	const shown = kind === 'blocks' ? shownBlocks : shownItems;
	return {
		log: `${kind} seed ${seed}, clock ${behind}s behind\n${log.join('\n')}`,
		on: shown('On'),
		off: shown('Off'),
	};
}

describe.each(['blocks', 'items'] as const)('random offline edits of %s', (kind) => {
	it('end as the same edits made online', { timeout: 60_000 }, async () => {
		const wrong: string[] = [];
		for (let seed = 1; seed <= 120; seed++) {
			const r = await run(kind, seed);
			if (queued() || JSON.stringify(r.on) !== JSON.stringify(r.off))
				wrong.push(`${r.log}\n  online  ${r.on.join(' | ')}\n  offline ${r.off.join(' | ')}`);
		}
		expect(`${wrong.length} wrong\n${wrong.slice(0, 6).join('\n')}`).toBe('0 wrong\n');
	});
});
