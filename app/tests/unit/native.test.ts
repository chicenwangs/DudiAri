// /api/native (Android widgets + alarms): owner-local day, Today's order rules, hidden types, reminder kinds.
import { beforeEach, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import * as keep from '../../src/lib/server/repo/keep';
import * as rem from '../../src/lib/server/reminders';
import * as meta from '../../src/lib/server/repo/meta';
import { digestKey } from '../../src/lib/server/digest';
import { zIsoZ } from '../../src/lib/server/validate';
import { nativeSync } from '../../src/lib/server/native';

const NOW = Date.parse('2026-11-13T02:00:00Z'); // 10:00 KL, Fri 13 Nov
let user: App.SafeUser;
beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	user = usersRepo.safe(usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'J', passwordHash: 'x', role: 'admin' })); // prettier-ignore
});

it('rows = today in the owner timezone, sorted, hidden types dropped; notes; upcoming reminders', () => {
	// 07:00 KL = 23:00 UTC the day before: must land on the KL day, first
	blocks.create(user.id, blocks.blockCreateSchema.parse({ label: 'Gym', startAt: '2026-11-12T23:00:00Z', endAt: '2026-11-13T00:00:00Z' })); // prettier-ignore
	const quiz = items.create(user.id, items.itemCreateSchema.parse({ title: 'Quiz', date: '2026-11-13', time: '14:30', type: 'Exam' })); // prettier-ignore
	items.create(
		user.id,
		items.itemCreateSchema.parse({ title: 'Tomorrow', date: '2026-11-14', time: '09:00' }),
	);
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Secret', date: '2026-11-13', time: '12:00', type: 'Hobby' })); // prettier-ignore
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Buy milk', date: '2026-11-13' }));
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Final', date: '2026-11-20', type: 'Exam' }));
	keep.create(user.id, { type: 'checklist', title: 'Shop', items: [{ text: 'milk', checked: true }, { text: 'eggs' }] } as never); // prettier-ignore
	const r = rem.add(user.id, 'planner_item', quiz.id, { offset: '2h' }, NOW);

	const s = nativeSync({ ...user, hiddenTypes: ['Hobby'] }, NOW);
	expect(s.day).toBe('2026-11-13');
	expect(s.rows.map((x) => [x.time, x.title])).toEqual([
		['07:00', 'Gym'],
		['14:30', 'Quiz'],
	]);
	expect(s.rows[1]).toMatchObject({ kind: 'item', id: quiz.id, status: 'todo', endTime: '15:30' });
	expect(s.rows[1]?.bg).toMatch(/^#/);
	expect(s.notes[0]).toMatchObject({ title: 'Shop', text: '☑ milk\n☐ eggs', checklist: true });
	expect(s.todos.map((t) => t.title)).toEqual(['Buy milk']); // dated today, no time
	expect(s.days.map((d) => [d.label, d.count])).toEqual([['Today', 3], ['Tomorrow', 1], ['Sun 15', 0], ['Mon 16', 0], ['Tue 17', 0], ['Wed 18', 0], ['Thu 19', 0]]); // prettier-ignore
	expect(s.countdowns.map((c) => [c.title, c.days])).toEqual([
		['Quiz', 0],
		['Final', 7],
	]); // Exam counts down
	expect(s.theme.mode).toBe(user.themeMode);
	expect(s.reminders).toEqual([
		{
			id: r.id,
			title: 'Quiz',
			route: `/today?item=${quiz.id}`,
			dueAt: '2026-11-13T04:30:00Z',
			sourceType: 'planner_item',
			sourceId: quiz.id,
		},
	]);

	// #112: notification actions (snooze10, tomorrow, done)
	expect(rem.act(user.id, r.id, 'snooze10', NOW)).toMatchObject({
		id: r.id,
		status: 'scheduled',
		dueAt: '2026-11-13T02:10:00Z',
	});
	expect(rem.act(user.id, r.id, 'tomorrow', NOW)).toMatchObject({
		id: r.id,
		status: 'scheduled',
		dueAt: '2026-11-14T01:00:00Z', // 09:00 KL (UTC+8) = 01:00Z
	});
	expect(rem.act(user.id, r.id, 'done', NOW)).toBeNull();
	expect(nativeSync(user, NOW).rows.find((x) => x.id === quiz.id)?.status).toBe('done');

	usersRepo.setPrefs(user.id, { notifyPlanner: false } as never);
	expect(nativeSync(user, NOW).reminders).toEqual([]); // kind turned off = no alarm
});

it('C3 a counts-down type hidden in hiddenTypes still appears in countdowns', () => {
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Final', date: '2026-11-15', type: 'Exam' }));

	const s = nativeSync({ ...user, hiddenTypes: ['Exam'] }, NOW);

	expect(s.countdowns.map((c) => [c.title, c.days])).toEqual([['Final', 2]]); // ahead still uses getCalendar
	expect(s.days.find((d) => d.date === '2026-11-15')?.count).toBe(0); // the week widgets keep it hidden
});

it('Done on a repeating item reminder ticks that occurrence only (#112 + #72)', () => {
	const gym = items.create(user.id, items.itemCreateSchema.parse({ title: 'Gym', date: '2026-11-13', time: '18:00', rrule: 'FREQ=DAILY' })); // prettier-ignore
	const r = rem.add(user.id, 'planner_item', gym.id, { offset: '2h' }, NOW); // 16:00 KL today
	expect(rem.act(user.id, r.id, 'done', NOW)).toBeNull();
	const day = (d: string) => items.inRange(items.myCalendarIds(user.id)[0] as string, d, d.replace(/\d\d$/, (x) => String(Number(x) + 1).padStart(2, '0'))); // prettier-ignore
	expect(day('2026-11-13').map((x) => [x.title, x.status, x.rrule ?? null])).toEqual([['Gym', 'done', null]]); // detached, done
	expect(day('2026-11-14').map((x) => [x.title, x.status])).toEqual([['Gym', 'todo']]); // series keeps going
	expect(items.mustOwn(user.id, gym.id).status).toBe('todo');
});

it('C7 digest: the next local 07:30 instant and the text for that date; off or nothing on = null', () => {
	// card 12: /api/native feeds one exact alarm; the web push already marked a date -> no second notification
	const on = { ...user, digestTime: '07:30' };
	expect(nativeSync(on, NOW).digest).toBeNull(); // 10:00 KL: today's 07:30 passed, tomorrow is empty
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Tomorrow', date: '2026-11-14' }));
	const d = nativeSync(on, NOW).digest;
	expect(d).toEqual({ at: '2026-11-13T23:30:00Z', text: '1 item' }); // 07:30 KL
	expect(zIsoZ.parse(d?.at as string)).toBe(d?.at);
	expect(nativeSync({ ...on, digestTime: null }, NOW).digest).toBeNull();
	expect(nativeSync({ ...on, notifyPlanner: false }, NOW).digest).toBeNull();
	meta.set(digestKey(user.id, '2026-11-14'), 'x'); // the web push handled it (D-V4-13)
	expect(nativeSync(on, NOW).digest).toBeNull();
});

it('#741: a repeating row the widget ticks comes back done (its own row) on the next sync', () => {
	items.create(user.id, items.itemCreateSchema.parse({ title: 'Daily', date: '2026-11-12', time: '09:00', rrule: 'FREQ=DAILY' })); // prettier-ignore
	const before = nativeSync(user, NOW).rows[0]!;
	expect(before.id).toMatch(/@2026-11-13$/);
	items.patch(user.id, before.id, { status: 'done' });
	const after = nativeSync(user, NOW).rows;
	expect(after.map((r) => [r.title, r.status])).toEqual([['Daily', 'done']]);
	expect(after[0]!.id).not.toContain('@'); // so a second tap (undo) works too
});
