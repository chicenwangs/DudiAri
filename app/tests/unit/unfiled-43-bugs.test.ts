// Unfiled 4.3 bugs: plain-language deep/5000-block errors, emoji title limit in dbvalues, markdown **a**\n**b** newline loss.
import { beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from './helpers';
import * as usersRepo from '../../src/lib/server/repo/users';
import * as pages from '../../src/lib/server/repo/pages';
import { parseMarkdown } from '../../src/lib/server/markdown-import';
import { checkValue } from '../../src/lib/dbvalues';
import { withQueueLock } from '../../src/lib/client/offline';
import { Editor, getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { joinBackward } from '@tiptap/pm/commands';
import { PageLink } from '../../src/lib/editor/extensions.svelte';

let me: string;
beforeEach(() => {
	freshDb();
	me = usersRepo.createWithCalendar({ username: 'jeremy', displayName: 'j', passwordHash: 'x', role: 'member' }).id; // prettier-ignore
});

const nestedLists = (depth: number): Record<string, unknown> => {
	let node: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'leaf' }] };
	for (let i = 0; i < depth; i++) {
		node = { type: 'bulletList', content: [{ type: 'listItem', content: [node] }] };
	}
	return node;
};

describe('unfiled 4.3 · deep-paste and 5000-block plain-language errors', () => {
	it('nesting deeper than 20 lists fails with plain-language advice', () => {
		const a = pages.create(me, { parentId: null, title: 'Deep' });
		let msg = '';
		try {
			pages.update(me, a.id, { doc: { type: 'doc', content: [nestedLists(21)] } });
		} catch (e) {
			msg = e instanceof Error ? e.message : String(e);
		}
		expect(msg).not.toBe('');
		expect(msg).not.toBe('Page is nested too deep.');
		expect(msg.toLowerCase()).toMatch(/20|list|unnest|flatten|split/);
	});

	it('more than 5000 top-level blocks fails with plain-language advice, not raw zod text', () => {
		const content = Array.from({ length: 5001 }, () => ({ type: 'paragraph' }));
		const res = pages.patchSchema.safeParse({ doc: { type: 'doc', content } });
		expect(res.success).toBe(false);
		const msg = res.success ? '' : (res.error.issues[0]?.message ?? '');
		expect(msg).not.toMatch(/expected array|too big|at most 5000 element/i);
		expect(msg).toMatch(/5000|5,000/);
		expect(msg.toLowerCase()).toMatch(/split|shorten|remove/);
	});
});

describe('unfiled 4.3 · database title limit counts code points, not UTF-16 units', () => {
	it('accepts 300 emoji and rejects 301', () => {
		expect(checkValue('title', '😀'.repeat(300))).toEqual({ ok: true, value: '😀'.repeat(300) });
		expect(checkValue('title', '😀'.repeat(301)).ok).toBe(false);
	});
});

describe('unfiled 4.3 · markdown import preserves separator in **a**\\n**b**', () => {
	it('does not collapse **a**\\n**b** into "ab" in a paragraph', () => {
		const p = parseMarkdown('t.md', '**a**\n**b**');
		const para = p.pages[0].doc.content[0] as { content?: { type: string; text?: string }[] };
		expect(para.content).toEqual([
			{ type: 'text', text: 'a', marks: [{ type: 'bold' }] },
			{ type: 'hardBreak' },
			{ type: 'text', text: 'b', marks: [{ type: 'bold' }] },
		]);
	});

	it('does not collapse a\\n**b** into "ab" in a paragraph', () => {
		const p = parseMarkdown('t.md', 'a\n**b**');
		const para = p.pages[0].doc.content[0] as { content?: { type: string; text?: string }[] };
		expect(para.content).toEqual([
			{ type: 'text', text: 'a' },
			{ type: 'hardBreak' },
			{ type: 'text', text: 'b', marks: [{ type: 'bold' }] },
		]);
	});

	it('does not collapse **a**\\n**b** into "ab" in a toggle summary title', () => {
		const p = parseMarkdown('t.md', '<details><summary>**a**\n**b**</summary>\n\nbody\n</details>');
		const toggle = p.pages[0].doc.content[0] as {
			type: string;
			content: { content?: { type: string; text?: string }[] }[];
		};
		expect(toggle.type).toBe('toggle');
		expect(toggle.content[0]?.content).toEqual([
			{ type: 'text', text: 'a', marks: [{ type: 'bold' }] },
			{ type: 'hardBreak' },
			{ type: 'text', text: 'b', marks: [{ type: 'bold' }] },
		]);
	});
	it('does not emit double hardBreak for a\\n<br>b', () => {
		const p = parseMarkdown('t.md', 'a\n<br>b');
		const para = p.pages[0].doc.content[0] as { content?: { type: string; text?: string }[] };
		expect(para.content).toEqual([
			{ type: 'text', text: 'a' },
			{ type: 'hardBreak' },
			{ type: 'text', text: 'b' },
		]);
	});
});

describe('unfiled 4.3 · Backspace below code block keeps page link title text', () => {
	const setup = () => {
		const titles = { pg_target1: { title: 'Linked Target', icon: null, archived: false } };
		const linkExt = PageLink.configure({ titles });
		const schema = getSchema([StarterKit, linkExt]);
		const plugin = linkExt.config.addProseMirrorPlugins!.call({
			name: 'pageLink',
			options: { titles },
			storage: { titles },
			editor: {} as Editor,
			type: schema.nodes.pageLink!,
			parent: undefined,
		})[0]!;
		const doc = schema.nodeFromJSON({
			type: 'doc',
			content: [
				{ type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1;' }] },
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'see ' },
						{ type: 'pageLink', attrs: { pageId: 'pg_target1' } },
					],
				},
			],
		});
		return { plugin, doc };
	};

	it('joinBackward into a codeBlock replaces a pageLink with its title text', () => {
		const { plugin, doc } = setup();
		const state = EditorState.create({
			doc,
			plugins: [plugin],
			selection: TextSelection.create(doc, doc.child(0).nodeSize + 1),
		});
		let next = state;
		expect(joinBackward(state, (tr) => (next = state.apply(tr)))).toBe(true);
		expect(next.doc.child(0).type.name).toBe('codeBlock');
		expect(next.doc.child(0).textContent).toBe('const x = 1;see Linked Target');
	});

	it('explicit range delete across codeBlock and pageLink does not resurrect the link text', () => {
		const { plugin, doc } = setup();
		const state = EditorState.create({ doc, plugins: [plugin] });
		const next = state.apply(state.tr.delete(5, doc.content.size - 1));
		expect(next.doc.textContent).not.toContain('Linked Target');
	});
});

describe('unfiled 4.3 · withQueueLock without navigator.locks', () => {
	it('serializes concurrent callbacks and releases on rejection', async () => {
		const order: string[] = [];
		let releaseFirst = () => {};
		const gate = new Promise<void>((r) => (releaseFirst = r));
		const p1 = withQueueLock(async () => {
			order.push('a-start');
			await gate;
			order.push('a-end');
			throw new Error('boom');
		});
		const p2 = withQueueLock(async () => {
			order.push('b-start');
			order.push('b-end');
			return 'ok';
		});
		await Promise.resolve();
		expect(order).toEqual(['a-start']);
		releaseFirst();
		await expect(p1).rejects.toThrow('boom');
		await expect(p2).resolves.toBe('ok');
		expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
	});
});
