// Planner view bugs of 4.2 (docs/v4.2/ADD-SHEET.md step 4): digest counts, two reminder checks at once, Region.
import { beforeEach, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as blocks from '../../src/lib/server/repo/blocks';
import { digestCounts, digestText } from '../../src/lib/server/digest';
import * as rem from '../../src/lib/server/reminders';
import { tick } from '../../src/lib/server/jobs';
import { presetsForDate } from '../../src/lib/rrule';

const D = '2026-11-13';
let me: App.SafeUser;
const safe = (id: string) => usersRepo.safe(usersRepo.byId(id) as usersRepo.UserRow);
const item = (input: Record<string, unknown>) => items.create(me.id, items.itemCreateSchema.parse(input));
const block = (input: Record<string, unknown>) => blocks.create(me.id, blocks.blockCreateSchema.parse(input));

beforeEach(() => {
	freshDb({ JOBS_ENABLED: 'false' });
	me = safe(usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id); // prettier-ignore
});

it('#766 the digest leaves out done blocks and blocks of hidden types, own or their item’s', () => {
	usersRepo.setPrefs(me.id, { hiddenTypes: ['Work'] });
	me = safe(me.id);
	const at = (h: string) => `${D}T${h}:00:00Z`; // KL is +8
	block({ label: 'open', startAt: at('04') });
	const done = block({ label: 'done', startAt: at('01') });
	blocks.patch(me.id, done.id, blocks.blockPatchSchema.parse({ status: 'done' }));
	block({ label: 'hidden', startAt: at('02'), type: 'Work' });
	const linked = item({ title: 'hidden item', date: '2026-11-20', type: 'Work' });
	block({ itemId: linked.id, startAt: at('03') });
	expect(digestCounts(me, D)).toEqual({ items: 0, blocks: 1, first: 12 * 60 });
	expect(digestText(me, D)).toBe('1 block · first 12:00');
});

it('two reminder checks at once send each reminder once', async () => {
	const i = item({ title: 'Once', date: '2026-11-20', time: '10:00' });
	rem.add(me.id, 'planner_item', i.id, { offset: '10min' }, Date.parse('2026-11-19T00:00:00Z'));
	const now = Date.parse('2026-11-20T01:55:00Z');
	const [a, b] = await Promise.all([tick(now), tick(now)]);
	expect(a + b).toBe(1);
	expect(rem.inbox(me.id).map((r) => r.title)).toEqual(['Once']);
	expect(rem.inbox(me.id)).toEqual([]);
});

it('"Yearly on" follows Region', () => {
	const yearly = (us?: boolean) => presetsForDate('2026-12-02', us).find((p) => p.value === 'FREQ=YEARLY')?.label; // prettier-ignore
	expect(yearly()).toBe('Yearly on 2 Dec');
	expect(yearly(false)).toBe('Yearly on 2 Dec');
	expect(yearly(true)).toBe('Yearly on Dec 2');
});
