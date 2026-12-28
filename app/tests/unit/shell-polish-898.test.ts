// PR #898 (milestone 4.4): #792, #558, #557, #552 unit tests (failing-first).
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as items from '../../src/lib/server/repo/items';
import * as keys from '../../src/lib/server/repo/sharekeys';
import * as grants from '../../src/lib/server/repo/grants';
import * as shares from '../../src/lib/server/repo/shares';
import * as pages from '../../src/lib/server/repo/pages';
import { getCalendar } from '../../src/lib/server/calendar';
import { passwordSchema } from '../../src/lib/server/auth';
import { parseIcs, previewFor } from '../../src/lib/server/ics-import';

const DAY = '2026-12-25';
const NEXT = '2026-12-26';

function mkUser(username: string, displayName: string, role: 'admin' | 'member' = 'member') {
	return usersRepo.createWithCalendar({ username, displayName, passwordHash: 'x', role });
}

beforeEach(() => {
	freshDb();
});

describe('#792 re-redeeming a calendar code after Hide + Leave', () => {
	it('revives the grant as Shown (inOverlap = true) so partner items appear again', () => {
		const owner = mkUser('owner', 'Owner Alice');
		const viewer = usersRepo.safe(mkUser('viewer', 'Viewer Bob'));
		items.create(
			owner.id,
			items.itemCreateSchema.parse({ title: 'Visible Exam', type: 'Exam', date: DAY, time: '10:00' }),
		);

		const code1 = keys.create(owner.id, { types: ['Exam'], hiddenAs: 'busy', expiry: '7d' }).code;
		const r1 = keys.redeem(viewer.id, code1);
		expect(r1.ok).toBe(true);
		if (!r1.ok) return;

		expect(grants.received(viewer.id).find((g) => g.id === r1.grantId)?.inOverlap).toBe(true);
		expect(getCalendar(viewer, DAY, NEXT).items.some((i) => i.theirs && i.title === 'Visible Exam')).toBe(
			true,
		);

		// Hide then Leave
		expect(grants.setInOverlap(viewer.id, r1.grantId, false)).toBe(true);
		expect(grants.received(viewer.id).find((g) => g.id === r1.grantId)?.inOverlap).toBe(false);
		expect(getCalendar(viewer, DAY, NEXT).items.some((i) => i.theirs)).toBe(false);
		expect(grants.leave(viewer.id, r1.grantId)).toBe(true);

		// Redeem fresh code from same owner
		const code2 = keys.create(owner.id, { types: ['Exam'], hiddenAs: 'busy', expiry: '7d' }).code;
		const r2 = keys.redeem(viewer.id, code2);
		expect(r2.ok).toBe(true);
		if (!r2.ok) return;

		const revived = grants.received(viewer.id).find((g) => g.id === r2.grantId);
		expect(revived?.inOverlap).toBe(true);
		expect(getCalendar(viewer, DAY, NEXT).items.some((i) => i.theirs && i.title === 'Visible Exam')).toBe(
			true,
		);
	});
});

describe('#558 the share window offers people I already share with', () => {
	it('knows shares and calendars both ways, nobody else, never who has it already', () => {
		const me = mkUser('alice', 'Alice');
		const bob = mkUser('bob', 'Bob');
		const cat = mkUser('cat', 'Cat');
		const dan = mkUser('dan', 'Dan');
		mkUser('eve', 'Eve'); // no tie to me: her name stays hers
		const page = pages.create(me.id, { parentId: null, title: 'A' });
		const other = pages.create(me.id, { parentId: null, title: 'B' });
		const names = () => shares.people('page', me.id, page.id).map((p) => p.username);
		expect(names()).toEqual([]);
		shares.put('page', me.id, other.id, { username: 'bob', permission: 'view' });
		const cats = pages.create(cat.id, { parentId: null, title: 'C' });
		shares.put('page', cat.id, cats.id, { username: 'alice', permission: 'view' });
		const code = keys.create(dan.id, { types: ['Exam'], hiddenAs: 'busy', expiry: '7d' }).code;
		expect(keys.redeem(me.id, code).ok).toBe(true);
		expect(shares.people('page', me.id, page.id)).toEqual([
			{ username: 'bob', name: 'Bob' },
			{ username: 'cat', name: 'Cat' },
			{ username: 'dan', name: 'Dan' },
		]);
		shares.put('page', me.id, page.id, { username: 'cat', permission: 'view' });
		usersRepo.disable(dan.id);
		expect(names()).toEqual(['bob']);
		expect(() => shares.people('page', bob.id, page.id)).toThrow();
	});
});

describe('#552 SHELL-22 stronger weak-password checks', () => {
	it('rejects common words with digit suffixes and repeated characters', () => {
		expect(passwordSchema.safeParse('password1234').success).toBe(false);
		expect(passwordSchema.safeParse('Password2026!').success).toBe(false);
		expect(passwordSchema.safeParse('qwerty1234').success).toBe(false);
		expect(passwordSchema.safeParse('aaaaaaaaaa').success).toBe(false);
		expect(passwordSchema.safeParse('1234567890').success).toBe(false);
		expect(passwordSchema.safeParse('correct horse battery').success).toBe(true);
		expect(passwordSchema.safeParse('maple-river-84').success).toBe(true);
	});
});

describe('#552 SHELL-15 ICS non-calendar rejection and event preview sample', () => {
	it('rejects text that does not contain BEGIN:VCALENDAR', () => {
		expect(() => parseIcs('not a calendar', 'UTC')).toThrow(/does not look like a calendar/i);
	});

	it('includes up to 5 preview sample events with title, date, and time', () => {
		const me = mkUser('importer', 'Importer');
		const events = Array.from({ length: 7 }, (_, i) =>
			[
				'BEGIN:VEVENT',
				`UID:ev-${i}@test`,
				`SUMMARY:Event ${i + 1}`,
				`DTSTART:2026120${i + 1}T090000Z`,
				'END:VEVENT',
			].join('\r\n'),
		);
		const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
		const preview = previewFor(me.id, parseIcs(ics, 'UTC')) as {
			events: number;
			sample?: { title: string; date: string; time: string | null }[];
		};
		expect(preview.events).toBe(7);
		expect(preview.sample).toHaveLength(5);
		expect(preview.sample?.[0]).toEqual({ title: 'Event 1', date: '2026-12-01', time: '09:00' });
	});
});
