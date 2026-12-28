// Hardening: files that could stall the server, and what stays on a device when another account signs in.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { RequestEvent } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import { parseMarkdown } from '../../src/lib/server/markdown-import';
import { parseIcs } from '../../src/lib/server/ics-import';
import { api } from '../../src/lib/server/http';
import { setTabUser } from '../../src/lib/client/api';
import { claimQueue } from '../../src/lib/client/offline';
import { dropShares, hasShare, takeShare } from '../../src/lib/client/share';

const seconds = (run: () => unknown) => {
	const t = performance.now();
	run();
	return (performance.now() - t) / 1000;
};
const toggles = (nodes: unknown[]) => (nodes as { type: string }[]).filter((n) => n.type === 'toggle').length;

describe('a file made to stall the server', () => {
	const MB = 1_000_000;
	it.each([
		['many "<" in raw HTML', `<div>\n${'<'.repeat(MB)}`],
		['toggles opened and never closed', '<details>\n\nx\n\n'.repeat(8000)],
		['toggles inside one comment', `<details></details>\n${'<!--<details></details>'.repeat(20_000)}`],
		['toggles inside one pre', `<details></details>\n${'<pre><details></details>'.repeat(20_000)}`],
		['toggle tags without an end', '<details '.repeat(MB / 9)],
		['summaries without an end', `<details>${'<summary>'.repeat(MB / 9)}`],
		['an end before many summaries', `<details></summary>${'<summary>'.repeat(MB / 9)}`],
	])('Markdown: %s', (_name, md) => {
		expect(seconds(() => parseMarkdown('a.md', md))).toBeLessThan(3);
	});
	it('Markdown: many toggles directly after each other, all kept', () => {
		let n = 0;
		const md = '<details><summary>T</summary>x</details>'.repeat(5000);
		expect(seconds(() => (n = toggles(parseMarkdown('a.md', md).pages[0].doc.content)))).toBeLessThan(2);
		expect(n).toBe(5000);
	});
	it('calendar: endless nesting, and the event after it is still read', () => {
		const event = 'BEGIN:VEVENT\nUID:1\nSUMMARY:Dentist\nDTSTART:20310105T090000Z\nEND:VEVENT\n';
		const ics = `BEGIN:VCALENDAR\n${'BEGIN:A\n'.repeat(25_000)}${'END:B\n'.repeat(25_000)}${event}END:VCALENDAR`;
		let events = 0;
		expect(seconds(() => (events = parseIcs(ics, 'UTC').events.length))).toBeLessThan(1);
		expect(events).toBe(1);
	});
});

describe('an ordinary file keeps its text', () => {
	const nodes = (md: string) => parseMarkdown('a.md', md).pages[0].doc.content;
	const T = '<details><summary>T</summary>x</details>\n';
	const toggle = nodes(T)[0];
	const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
	it.each([
		[
			'code after a toggle',
			`${T}\`\`\`\n<details></details>\nz\n\`\`\``,
			[toggle, { type: 'codeBlock', content: [{ type: 'text', text: '<details></details>\nz' }] }],
		],
		['text between toggles', `${T}between\n${T}after`, [toggle, text('between'), toggle, text('after')]],
		['a "<" inside a tag', '<div title="a<b">text</div>', [text('text')]],
		['a "<" in a comment', '<!-- if a<b then -->', []],
		['"<" and ">" as text', '<div>\na < b\n</div>', [text('a < b')]],
	])('%s', (_name, md, want) => {
		expect(nodes(md)).toEqual(want);
	});
	it('text right before the closing tag of a toggle with blank lines', () => {
		const all = JSON.stringify(nodes('<details>\n\none\n\n<div>two</div>three</details>four'));
		for (const word of ['one', 'two', 'three', 'four']) expect(all).toContain(word);
	});
	it('hundreds of toggles with a line between them stay toggles, and keep their links', () => {
		const one = (n: number) =>
			`<details><summary>Q${n}</summary>a</details>\nsee <https://a.example/${n}> ${'x'.repeat(60)}\n`;
		const got = nodes(Array.from({ length: 500 }, (_, n) => one(n)).join(''));
		expect(toggles(got)).toBe(500);
		expect(JSON.stringify(got).match(/a\.example\/\d+"/g)?.length).toBeGreaterThanOrEqual(500);
	});
	it('a Word tag is a tag', () => {
		expect(nodes('<div>in <st1:City>Rome</st1:City> now</div>')).toEqual([text('in Rome now')]);
	});
	it('an address in raw HTML is not a tag', () => {
		expect(nodes('<div>see <https://a.example/x></div>')).toEqual([text('see <https://a.example/x>')]);
	});
	it('code with a closing tag in a line after a toggle stays one line', () => {
		expect(nodes(`${T}close with \`</details>\` here`)).toHaveLength(2);
	});
});

describe('kept replies have a size limit', () => {
	it('the oldest go first, the newest still answers', async () => {
		let runs = 0;
		const big = 'x'.repeat(1_000_000);
		const handler = api(async () => json({ run: ++runs, big }));
		const ask = async (key: string) => {
			const url = new URL('http://localhost/api/pages/pg_1');
			const request = new Request(url, { method: 'PATCH', headers: { 'x-idempotency-key': key } });
			const e = { request, url, locals: { user: { id: 'u1' } } } as unknown as RequestEvent;
			return ((await (await handler(e)).json()) as { run: number }).run;
		};
		for (let i = 1; i <= 40; i++) await ask(`big_${i}`);
		expect(await ask('big_40')).toBe(40);
		expect(await ask('big_1')).toBe(41);
	});
});

describe('another account signs in on this device', () => {
	const kept = new Map<string, string>();
	const deleted: string[] = [];
	let shares: { id: string; title: string; text: string }[];
	beforeEach(() => {
		kept.clear();
		deleted.length = 0;
		shares = [{ id: 's1', title: '', text: 'private' }];
		const store = {
			getItem: (k: string) => kept.get(k) ?? null,
			setItem: (k: string, v: string) => void kept.set(k, v),
			removeItem: (k: string) => void kept.delete(k),
			key: () => null,
			length: 0,
		};
		vi.stubGlobal('localStorage', store);
		vi.stubGlobal('sessionStorage', { ...store, getItem: () => null });
		vi.stubGlobal('caches', { delete: async (n: string) => (deleted.push(n), true) });
		vi.stubGlobal('Capacitor', {
			Plugins: {
				ShareInbox: {
					pending: async () => ({ shares }),
					done: async ({ id }: { id: string }) => void (shares = shares.filter((s) => s.id !== id)),
				},
			},
		});
	});

	it('the offline copies of the account before it go', () => {
		setTabUser('anna');
		expect(claimQueue()).toBe(false);
		expect(claimQueue()).toBe(false);
		expect(deleted).toEqual([]);
		setTabUser('ben');
		expect(claimQueue()).toBe(true);
		expect(deleted).toEqual(['lt-data-v1']);
	});

	it('text shared before is dropped, never opened, also when both start at once', async () => {
		expect(await hasShare()).toBe(true);
		const drop = dropShares();
		expect(await takeShare()).toBeUndefined();
		expect(await drop).toBe(1);
		expect(shares).toEqual([]);
		shares = [{ id: 's2', title: '', text: 'new' }];
		expect((await takeShare())?.title).toBe('new');
	});

	it('the service worker treats the sign-up page like the sign-in page', () => {
		const line = /const toSignIn = .*/.exec(readFileSync('static/sw.js', 'utf8'))![0];
		const toSignIn = new Function(`${line} return toSignIn;`)() as (url: string) => boolean;
		expect(['/login', '/signup', '/signup/x', '/signups', '/notes'].map((p) => toSignIn(`http://a${p}`))).toEqual([true, true, true, false, false]); // prettier-ignore
	});
});
