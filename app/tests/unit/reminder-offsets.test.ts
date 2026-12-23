// 4.2: reminder offsets are free: whole min / h / d / w from 0 ("at start") to 4 weeks. No migration.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { call, newUser } from './undo-harness';
import { handle } from '../../src/lib/server/db';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as rem from '../../src/lib/server/reminders';
import { tick } from '../../src/lib/server/jobs';
import {
	canonicalOffset,
	offsetLabel,
	parseOffset,
	ruleLabel,
	OFFSETS,
	OFFSET_LABEL,
} from '../../src/lib/remind';
import { parseQuickAdd, slashOptions } from '../../src/lib/quickadd';
import { addDraft } from '../../src/lib/add-draft';

let user: App.SafeUser;
let me: string;
const NOW = Date.parse('2026-11-13T02:00:00Z'); // Fri 10:00 KL
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	user = newUser('jeremy');
	me = user.id;
});
const item = (over: Record<string, unknown> = {}) =>
	items.create(
		me,
		items.itemCreateSchema.parse({ title: 'Quiz', date: '2026-11-20', time: '10:00', ...over }),
	);
const block = (over: Record<string, unknown> = {}) =>
	blocks.create(
		me,
		blocks.blockCreateSchema.parse({
			label: 'Gym',
			startAt: '2026-11-20T02:00:00Z',
			endAt: '2026-11-20T03:00:00Z',
			...over,
		}),
	);
const add = (id: string, offset: string, src: rem.Source = 'planner_item', now = NOW) =>
	rem.add(me, src, id, { offset }, now);
const dues = (id: string, src: rem.Source = 'planner_item') => rem.list(me, src, id).map((r) => r.dueAt);
const open = () =>
	(
		handle()
			.sqlite.prepare(`SELECT due_at FROM reminders WHERE status = 'scheduled' ORDER BY due_at`)
			.all() as { due_at: string }[]
	).map((r) => r.due_at);

describe('offset words', () => {
	it.each([
		['0min', '0min', 'At start'],
		['at start', '0min', 'At start'],
		['0h', '0min', 'At start'],
		['1min', '1min', '1 min before'],
		['15min', '15min', '15 min before'],
		['60min', '1h', '1 hour before'],
		['90min', '90min', '90 min before'],
		['2h', '2h', '2 hours before'],
		['24h', '1d', '1 day before'],
		['2d', '2d', '2 days before'],
		['7d', '1w', '1 week before'],
		['4w', '4w', '4 weeks before'],
		['40320min', '4w', '4 weeks before'],
	])('%s', (typed, canonical, label) => {
		expect(canonicalOffset(typed)).toBe(canonical);
		expect(offsetLabel(typed)).toBe(label);
	});
	it.each(['5w', '29d', '673h', '40321min', '-1h', '1.5h', '1m', 'h', '', 'at', '1 h'])('%j is none', (s) => {
		expect(parseOffset(s)).toBeNull();
	});
	it('the rule of a saved reminder, as the item shows it', () => {
		expect(['0 minute', '15 minute', '1 day', '2 hour', '90 minute'].map(ruleLabel)).toEqual([
			'At start',
			'15 minutes before',
			'1 day before',
			'2 hours before',
			'90 minutes before',
		]);
	});
	it('the six old forms keep their exact labels', () => {
		expect(OFFSETS.map((o) => OFFSET_LABEL[o])).toEqual([
			'1 week before',
			'3 days before',
			'2 days before',
			'1 day before',
			'2 hours before',
			'15 min before',
		]);
	});
});

describe('server', () => {
	it('outside the range is refused with a plain sentence, on both routes', async () => {
		const i = item({ date: '2030-01-10' });
		const sentence = /isn't a reminder time\. Use "at start" or up to 4 weeks, like 15min, 2h or 1d\./;
		for (const offset of ['5w', '-1h', '99999999999min']) {
			const r = await call(user, 'POST /api/reminders', {
				body: { source: 'planner_item', sourceId: i.id, offset },
			});
			expect([r.status, r.body.error.message]).toEqual([400, expect.stringMatching(sentence)]);
		}
		const a = await call(user, 'POST /api/quickadd', {
			body: {
				add: {
					key: 'k1',
					title: 'x',
					date: '2030-01-10',
					on: 'calendar',
					type: null,
					reminders: [{ offset: '5w' }],
				},
			},
		});
		expect([a.status, a.body.error.message]).toEqual([400, expect.stringMatching(sentence)]);
		expect(open()).toEqual([]);
	});

	it('the same instant written two ways is one reminder', () => {
		const i = item();
		add(i.id, '60min');
		expect(() => add(i.id, '1h')).toThrow(/already a reminder/);
		add(i.id, '7d', 'planner_item', NOW - 86_400_000);
		expect(() => add(i.id, '1w', 'planner_item', NOW - 86_400_000)).toThrow(/already a reminder/);
		expect(rem.list(me, 'planner_item', i.id)).toHaveLength(2);
	});

	it('at start: a dated item, an all-day item (09:00) and a block', () => {
		const a = add(item().id, '0min');
		expect(a).toMatchObject({ dueAt: '2026-11-20T02:00:00Z', status: 'scheduled', offset: '0 minute' });
		expect(add(item({ time: null }).id, 'at start').dueAt).toBe('2026-11-20T01:00:00Z');
		expect(add(block().id, '0min', 'planner_block').dueAt).toBe('2026-11-20T02:00:00Z');
	});

	it('the card gets "90 minute" for a free offset', () => {
		expect(add(item().id, '90min').offset).toBe('90 minute');
	});

	it('at start follows a moved item and block, and fires then', async () => {
		const i = item();
		const b = block();
		add(i.id, '0min');
		add(b.id, '0min', 'planner_block');
		items.patch(me, i.id, { date: '2026-11-21' });
		blocks.patch(me, b.id, { startAt: '2026-11-22T02:00:00Z', endAt: '2026-11-22T03:00:00Z' });
		rem.recalcOwner(me, NOW);
		expect(dues(i.id)).toEqual(['2026-11-21T02:00:00Z']);
		expect(dues(b.id, 'planner_block')).toEqual(['2026-11-22T02:00:00Z']);
		await tick(Date.parse('2026-11-21T02:00:00Z'));
		expect(rem.list(me, 'planner_item', i.id)[0]?.status).toBe('sent');
	});

	it('the sender holds an at-start reminder whose source moved later', async () => {
		const i = item();
		add(i.id, '0min');
		handle().sqlite.prepare('UPDATE items SET date = ? WHERE id = ?').run('2026-11-25', i.id);
		await tick(Date.parse('2026-11-20T02:00:00Z'));
		expect(open()).toEqual(['2026-11-25T02:00:00Z']);
	});

	it.each(['planner_item', 'planner_block'] as const)(
		'at start on a repeating %s schedules the next one after it fires',
		async (src) => {
			const id =
				src === 'planner_item' ? item({ rrule: 'FREQ=DAILY' }).id : block({ rrule: 'FREQ=DAILY' }).id;
			add(id, '0min', src);
			expect(open()).toEqual(['2026-11-20T02:00:00Z']);
			await tick(Date.parse('2026-11-20T02:00:00Z'));
			expect(open()).toEqual(['2026-11-21T02:00:00Z']);
		},
	);

	it('a series that counts from completion keeps its at-start rule', () => {
		const i = item({ date: '2026-11-13', time: '10:30', rrule: 'FREQ=DAILY' });
		items.patch(me, i.id, { repeatFromCompletion: true });
		const r = add(i.id, '0min');
		handle().sqlite.prepare(`UPDATE reminders SET status = 'sent' WHERE id = ?`).run(r.id);
		items.patch(me, i.id, { status: 'done' });
		rem.recalcOwner(me, NOW);
		rem.afterCompletion(me, i.id, NOW);
		// the next date counts from the real completion day
		expect(open()).toEqual([`${items.getOwn(me, i.id)?.date}T02:30:00Z`]);
	});

	it('"this and following" copies an at-start rule to the new half', () => {
		const i = item({ rrule: 'FREQ=DAILY' });
		add(i.id, '0min');
		const next = item({ date: '2026-11-25', time: '11:00', rrule: 'FREQ=DAILY' });
		rem.splitSeries(me, i.id, next.id, NOW);
		expect(dues(next.id)).toEqual(['2026-11-25T03:00:00Z']);
	});

	it('Done on a repeating at-start reminder ticks that date; Undo and snooze work', () => {
		const i = item({ rrule: 'FREQ=DAILY' });
		const r = add(i.id, '0min');
		const done = rem.actWithUndo(me, r.id, 'done', Date.parse('2026-11-20T02:00:00Z'));
		expect(done.undo).toBeDefined();
		const snooze = add(item().id, '0min');
		expect(rem.act(me, snooze.id, 'snooze10', NOW)).toMatchObject({
			kind: 'absolute',
			dueAt: '2026-11-13T02:10:00Z',
		});
	});

	it('Undo takes an added at-start reminder back', async () => {
		const i = item({ date: '2030-01-10' });
		const r = await call(user, 'POST /api/reminders', {
			body: { source: 'planner_item', sourceId: i.id, offset: 'at start' },
		});
		expect(r.status).toBe(201);
		expect((await call(user, 'POST /api/undo', { body: { id: r.undo!.id } })).status).toBe(200);
		expect(open()).toEqual([]);
	});

	it('days and weeks stay fixed lengths across a clock change', () => {
		handle().sqlite.prepare('UPDATE users SET timezone = ? WHERE id = ?').run('Europe/London', me);
		// 2027-03-28: London moves 01:00 -> 02:00
		const i = item({ date: '2027-03-28', time: '10:00' }); // 09:00Z
		expect(add(i.id, '1d').dueAt).toBe('2027-03-27T09:00:00Z');
		expect(add(i.id, '1w').dueAt).toBe('2027-03-21T09:00:00Z');
		expect(add(i.id, '0min').dueAt).toBe('2027-03-28T09:00:00Z');
	});
});

describe('typed, drafted', () => {
	const ctx = { today: '2026-11-13', nowMinutes: 600 };
	const p = (t: string) => parseQuickAdd(t, ctx);
	it.each([
		['/remind 1h', ['1h']],
		['/remind 30min', ['30min']],
		['/remind at start', ['0min']],
		['/remind 60min 1h', ['1h']],
		['/remind 1d at start', ['1d', '0min']],
		['/remind45min', ['45min']],
	])('%s', (words, reminders) => {
		const r = p(`gym tmr 6pm ${words}`);
		expect(r).toMatchObject({ ok: true, title: 'gym', time: '18:00', reminders });
	});
	it('"at" alone is not at start', () => {
		expect(p('gym /remind 1d at 6pm')).toMatchObject({ title: 'gym', time: '18:00', reminders: ['1d'] });
	});
	it('the help in the slash menu says so', () => {
		expect(slashOptions().find((o) => o.token === '/remind')?.hint).toBe('then 15min 1h 2d 1w or at start');
	});

	const prefs = { ...ctx, tz: 'Asia/Kuala_Lumpur', blockMin: 60, defaultReminder: '1d' };
	const d = (text: string, picks = {}) => addDraft(text, picks, undefined, prefs);
	it('the default reminder shows on calendar and both, never on planner', () => {
		expect(d('x 6pm').add.reminders).toEqual([]);
		expect(d('x 6pm', { on: 'calendar' }).add.reminders).toEqual([{ offset: '1d' }]);
		expect(d('x 6pm /both').add.reminders).toEqual([{ offset: '1d' }]);
		// typed and picked ones count everywhere
		expect(d('x 6pm /remind 2h').add.reminders).toEqual([{ offset: '2h' }]);
		expect(d('x 6pm', { reminders: [{ offset: '1d' }] }).add.reminders).toEqual([{ offset: '1d' }]);
	});
	it('picked offsets are one per instant, in one spelling, with a label', () => {
		const r = d('x 6pm', { reminders: [{ offset: '60min' }, { offset: '1h' }, { offset: '0h' }] });
		expect(r.add.reminders).toEqual([{ offset: '1h' }, { offset: '0min' }]);
		expect(r.shows.remind).toBe('1 hour before, At start');
	});
});
