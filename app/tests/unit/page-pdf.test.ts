// 4.3: Save a page as PDF — print options parsing, safe link/image checks, non-trashed readable sub-page loading,
// database snapshots, and no side-effect on last_opened_at.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import { handle } from '../../src/lib/server/db';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import * as dbs from '../../src/lib/server/repo/databases';
import * as shares from '../../src/lib/server/repo/shares';
import {
	loadPrintablePages,
	parsePrintOptions,
	printPageCss,
	safePrintHref,
	safePrintImage,
} from '../../src/lib/server/page-print';

const doc = (...nodes: unknown[]) => ({ type: 'doc' as const, content: nodes });
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

let me: string;
let other: string;

beforeEach(() => {
	freshDb();
	const mk = (u: string) =>
		usersRepo.createWithCalendar({ username: u, displayName: u, passwordHash: 'x', role: 'member' }).id;
	me = mk('jeremy');
	other = mk('neina');
});

describe('4.3 · page-print helpers', () => {
	it('parses default and explicit print options safely', () => {
		expect(parsePrintOptions(new URLSearchParams())).toEqual({
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: false,
		});
		expect(parsePrintOptions(new URLSearchParams('paper=letter&title=0&toggles=0&subpages=1'))).toEqual({
			paper: 'letter',
			title: false,
			toggles: false,
			subpages: true,
		});
		expect(parsePrintOptions(new URLSearchParams('paper=LETTER&title=1&toggles=1&subpages=0'))).toEqual({
			paper: 'letter',
			title: true,
			toggles: true,
			subpages: false,
		});
		expect(parsePrintOptions(new URLSearchParams('paper=bogus'))).toEqual({
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: false,
		});
	});

	it('generates @page CSS matching A4 or Letter portrait', () => {
		expect(printPageCss('a4')).toContain('@page');
		expect(printPageCss('a4')).toContain('A4 portrait');
		expect(printPageCss('letter')).toContain('@page');
		expect(printPageCss('letter')).toContain('letter portrait');
	});

	it('allows only safe hrefs and uploaded image attachment URLs', () => {
		expect(safePrintHref('https://example.com/a')).toBe('https://example.com/a');
		expect(safePrintHref('http://example.com')).toBe('http://example.com');
		expect(safePrintHref('mailto:test@example.com')).toBe('mailto:test@example.com');
		expect(safePrintHref('/api/attachments/att_abc123')).toBe('/api/attachments/att_abc123');
		expect(safePrintHref('javascript:alert(1)')).toBeNull();
		expect(safePrintHref('data:text/html,<script>alert(1)</script>')).toBeNull();

		expect(safePrintImage('/api/attachments/att_abc123')).toBe('/api/attachments/att_abc123');
		expect(safePrintImage('https://evil.example/track.png')).toBeNull();
		expect(safePrintImage('javascript:alert(1)')).toBeNull();
	});

	it('loads only root when subpages is false, and never writes last_opened_at', () => {
		const root = pages.create(me, { parentId: null, title: 'Root' });
		const child = pages.create(me, { parentId: root.id, title: 'Child' });
		pages.update(me, root.id, { doc: doc(p('Root body')) });
		pages.update(me, child.id, { doc: doc(p('Child body')) });

		const before = (
			handle().sqlite.prepare('SELECT last_opened_at AS t FROM pages WHERE id = ?').get(root.id) as {
				t: string | null;
			}
		).t;

		const res = loadPrintablePages(me, root.id, me, {
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: false,
		});
		expect(res.pages.map((x) => x.id)).toEqual([root.id]);

		const after = (
			handle().sqlite.prepare('SELECT last_opened_at AS t FROM pages WHERE id = ?').get(root.id) as {
				t: string | null;
			}
		).t;
		expect(after).toBe(before);
	});

	it('loads non-trashed readable descendants in order and excludes trashed or unreadable pages', () => {
		const root = pages.create(me, { parentId: null, title: 'Root' });
		const readable = pages.create(me, { parentId: root.id, title: 'Readable child' });
		const grandchild = pages.create(me, { parentId: readable.id, title: 'Grandchild' });
		const privateChild = pages.create(me, { parentId: root.id, title: 'Secret child' });
		const trashedChild = pages.create(me, { parentId: root.id, title: 'Trashed child' });
		pages.trash(me, trashedChild.id);

		// Owner sees Root, Readable, Grandchild, Secret (not Trashed)
		const ownerRes = loadPrintablePages(me, root.id, me, {
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: true,
		});
		expect(ownerRes.pages.map((x) => x.id)).toEqual([root.id, readable.id, grandchild.id, privateChild.id]);

		// Share Root + Readable + Grandchild with `other`, NOT Secret child
		shares.put('page', me, root.id, { username: 'neina', permission: 'view' });
		shares.put('page', me, readable.id, { username: 'neina', permission: 'view' });
		shares.put('page', me, grandchild.id, { username: 'neina', permission: 'view' });

		const otherRes = loadPrintablePages(me, root.id, other, {
			paper: 'letter',
			title: false,
			toggles: false,
			subpages: true,
		});
		expect(otherRes.pages.map((x) => x.id)).toEqual([root.id, readable.id, grandchild.id]);
		expect(otherRes.pages.some((x) => x.id === privateChild.id)).toBe(false);
		expect(otherRes.pages.some((x) => x.id === trashedChild.id)).toBe(false);
	});

	it('includes database snapshots only when viewer has read access', () => {
		const dbRec = dbs.create(me, { pageId: null, title: 'Meal list' });
		const dbFull = dbs.get(me, dbRec.id);
		const titleProp = dbFull.props.find((pr) => pr.type === 'title')!;
		dbs.addRecord(me, dbRec.id, { [titleProp.id]: 'Chicken thighs' });

		const root = pages.create(me, { parentId: null, title: 'Weekly plan' });
		pages.update(me, root.id, {
			doc: doc({ type: 'database', attrs: { databaseId: dbRec.id } }),
		});

		const ownerRes = loadPrintablePages(me, root.id, me, {
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: false,
		});
		expect(ownerRes.dbs[dbRec.id]?.title).toBe('Meal list');
		expect(ownerRes.dbs[dbRec.id]?.rows.length).toBe(1);

		// Viewer has access to page but NOT the embedded database
		shares.put('page', me, root.id, { username: 'neina', permission: 'view' });
		const otherRes = loadPrintablePages(me, root.id, other, {
			paper: 'a4',
			title: true,
			toggles: true,
			subpages: false,
		});
		expect(otherRes.dbs[dbRec.id]).toBeNull();
	});
});
