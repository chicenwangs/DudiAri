// Card 27 (D-V4-43, D-V4-49, O-1 item 7, DESIGN §2.11): Markdown -> a page tree. The `marked` lexer is already a
// dependency; no new package. One root page (file name) is always created under `Put under`, every `#` heading is
// one child page of that root (siblings only), `##`/`###` become headings inside the child, and text before the
// first `#` is the root's body. `[[Title]]` links resolve after every page exists; unsafe links become text.
import { Lexer, lexer, type Token, type Tokens } from 'marked';
import { txImmediate } from './db';
import { bad } from './http';
import * as pages from './repo/pages';
import { cutTitle as cut, docBytes, SAFE_HREF } from '$lib/page-rules';

export const MAX_BYTES = 1_000_000;
const TONES: Record<string, string> = {
	note: 'grey',
	tip: 'blue',
	info: 'blue',
	warning: 'yellow',
	caution: 'yellow',
	danger: 'red',
};
const CALLOUT_EMOJI = '💡';

type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Mark[];
	content?: unknown[];
};
type Doc = { type: 'doc'; content: unknown[] };
type Wiki = Node & { type: 'mdLink'; attrs: { title: string } };

export type ImportPage = { title: string; depth: 0 | 1; doc: Doc };
export type Parsed = { pages: [ImportPage, ...ImportPage[]]; count: number; empty: boolean };
export type Preview = {
	count: number;
	empty: boolean;
	pages: { title: string; depth: number }[];
	links: { connect: number; text: number };
};

const textNode = (text: string, marks: Mark[] = []): Node => ({
	type: 'text',
	text,
	...(marks.length ? { marks } : {}),
});
const para = (text: string): Node => ({ type: 'paragraph', content: [textNode(text)] });

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** drop raw HTML markup, keep its text (no {@html} anywhere near the importer) */
function stripHtml(s: string): string {
	// no tag starts after the last ">": looking for one from every "<" there would take minutes
	const end = s.lastIndexOf('>') + 1;
	return (
		s.slice(0, end).replace(/<(?![a-z][a-z0-9+.-]*:\/\/|mailto:)(?=[a-z/!?])[^>]*>/gi, ' ') + s.slice(end)
	)
		.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => {
			if (e[0] === '#') {
				const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
				// an out-of-range or surrogate code point stays the literal text (String.fromCodePoint would throw)
				if (!Number.isInteger(n) || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return m;
				return String.fromCodePoint(n);
			}
			return ENTITIES[e.toLowerCase()] ?? m;
		})
		.replace(/\s+/g, ' ')
		.trim();
}

/** split text into text / [[wiki title]] / soft-break nodes, carrying any surrounding marks */
function pushText(out: Node[], text: string, marks: Mark[], keepTrailingBreak = false) {
	const line = keepTrailingBreak ? text : text.replace(/\r?\n$/, '');
	line.split(/\r?\n/).forEach((part, i) => {
		if (i) out.push({ type: 'hardBreak' });
		let at = 0;
		for (const m of part.matchAll(/\[\[([^[\]]+)\]\]/g)) {
			const before = part.slice(at, m.index);
			if (before) out.push(textNode(before, marks));
			const title = (m[1] ?? '').trim();
			if (title) out.push({ type: 'mdLink', attrs: { title }, ...(marks.length ? { marks } : {}) });
			else out.push(textNode(m[0], marks));
			at = (m.index ?? 0) + m[0].length;
		}
		const rest = part.slice(at);
		if (rest) out.push(textNode(rest, marks));
	});
}

function inline(tokens: Token[] | undefined, marks: Mark[] = []): Node[] {
	const out: Node[] = [];
	const list = tokens ?? [];
	for (let idx = 0; idx < list.length; idx++) {
		const t = list[idx];
		if (!t) continue;
		// keep a trailing line break when the very next token is visible inline content (e.g. `**a**\n**b**` or `a\n**b**`)
		const next = list[idx + 1];
		const nextHtml = next?.type === 'html' ? (next as Tokens.HTML).text.trim() : '';
		const keepBreak =
			!!next &&
			next.type !== 'space' &&
			next.type !== 'checkbox' &&
			next.type !== 'br' &&
			!(next.type === 'html' && (/^<br\s*\/?>$/i.test(nextHtml) || /^<!--[\s\S]*-->$/.test(nextHtml)));
		switch (t.type) {
			case 'text':
			case 'escape':
				pushText(out, (t as Tokens.Text).text ?? '', marks, keepBreak);
				break;
			case 'strong':
				out.push(...inline((t as Tokens.Strong).tokens, [...marks, { type: 'bold' }]));
				break;
			case 'em':
				out.push(...inline((t as Tokens.Em).tokens, [...marks, { type: 'italic' }]));
				break;
			case 'del':
				out.push(...inline((t as Tokens.Del).tokens, [...marks, { type: 'strike' }]));
				break;
			case 'codespan': {
				// a code span is code: a [[title]] inside it must never become a page link
				const code = (t as Tokens.Codespan).text;
				if (code) out.push(textNode(code, [...marks, { type: 'code' }]));
				break;
			}
			case 'br':
				out.push({ type: 'hardBreak' });
				break;
			case 'link': {
				const l = t as Tokens.Link;
				const link: Mark = { type: 'link', attrs: { href: l.href, ...(l.title ? { title: l.title } : {}) } };
				// an unsafe href never fails the import: the label stays as plain text (C6)
				out.push(...inline(l.tokens, SAFE_HREF.test(l.href) ? [...marks, link] : marks));
				break;
			}
			case 'image': {
				// never an image node: an image from a file stays a link to its URL
				const im = t as Tokens.Image;
				const label = im.text?.trim() || im.href;
				if (label) {
					const link: Mark = { type: 'link', attrs: { href: im.href } };
					pushText(out, label, SAFE_HREF.test(im.href) ? [...marks, link] : marks);
				}
				break;
			}
			case 'html': {
				if (/^<br\s*\/?>$/i.test((t as Tokens.HTML).text.trim())) {
					out.push({ type: 'hardBreak' });
					break;
				}
				const text = stripHtml((t as Tokens.HTML).text);
				if (text) pushText(out, text, marks);
				break;
			}
			case 'checkbox':
			case 'space':
				break;
			default: {
				const text = (t as { text?: string }).text;
				if (typeof text === 'string' && text) pushText(out, text, marks);
			}
		}
	}
	return out;
}

/** inline content of a token that may itself carry inline children (a tight list item's text) */
const itemInline = (t: Token): Node[] => {
	const nested = (t as { tokens?: Token[] }).tokens;
	return inline(nested?.length ? nested : [t]);
};

function listNodes(t: Tokens.List): Node[] {
	const make = (items: Tokens.ListItem[], task: boolean): Node => {
		const content = items.map((it) => {
			const body = itemBlocks(it);
			return task
				? { type: 'taskItem', attrs: { checked: !!it.checked }, content: body }
				: { type: 'listItem', content: body };
		});
		if (task) return { type: 'taskList', content };
		const start = typeof t.start === 'number' && t.start !== 1 ? { attrs: { start: t.start } } : {};
		return { type: t.ordered ? 'orderedList' : 'bulletList', ...start, content };
	};
	// a mixed list keeps its checked state: consecutive items with the same task flag form their own list
	const runs: { task: boolean; items: Tokens.ListItem[] }[] = [];
	for (const it of t.items) {
		const last = runs[runs.length - 1];
		if (last && last.task === !!it.task) last.items.push(it);
		else runs.push({ task: !!it.task, items: [it] });
	}
	return runs.map((r) => make(r.items, r.task));
}
function itemBlocks(it: Tokens.ListItem): Node[] {
	const out: Node[] = [];
	for (const t of it.tokens) {
		if (t.type === 'checkbox' || t.type === 'space' || t.type === 'def') continue;
		if (t.type === 'list') out.push(...listNodes(t as Tokens.List));
		else if (t.type === 'paragraph') {
			const n = inline((t as Tokens.Paragraph).tokens);
			out.push(n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' });
		} else if (t.type === 'text' || t.type === 'escape') {
			const n = itemInline(t);
			out.push(n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' });
		} else out.push(...blocks([t]));
	}
	// the editor wants a list item to start with a paragraph
	return out[0]?.type === 'paragraph' ? out : [{ type: 'paragraph' }, ...out];
}

function tableNode(t: Tokens.Table): Node {
	const cell = (c: Tokens.TableCell, header: boolean): Node => {
		const n = inline(c.tokens);
		return {
			type: header ? 'tableHeader' : 'tableCell',
			content: [n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' }],
		};
	};
	return {
		type: 'table',
		content: [
			{ type: 'tableRow', content: t.header.map((c) => cell(c, true)) },
			...t.rows.map((r) => ({ type: 'tableRow', content: r.map((c) => cell(c, false)) })),
		],
	};
}

/** Obsidian callouts (D-V4-49) and `<details>` -> toggle; anything else in a quote stays a quote */
function quoteNode(t: Tokens.Blockquote): Node {
	const first = t.tokens[0];
	if (first?.type === 'paragraph') {
		const lines = (first as Tokens.Paragraph).text.split(/\r?\n/);
		const m = (lines[0] ?? '').match(/^\[!(\w+)\](.*)$/i);
		const tone = m ? TONES[(m[1] ?? '').toLowerCase()] : undefined;
		if (tone) {
			// the marker line goes; its optional title stays as the callout's first line (no text is lost)
			const rest = [m?.[2] ?? '', ...lines.slice(1)].join('\n').trim();
			const body = [...(rest ? (lexer(rest) as Token[]) : []), ...t.tokens.slice(1)];
			const content = blocks(body);
			return {
				type: 'callout',
				attrs: { tone, emoji: CALLOUT_EMOJI },
				content: content.length ? content : [{ type: 'paragraph' }],
			};
		}
	}
	const content = blocks(t.tokens);
	return { type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] };
}

/** a `<details>` open token: its summary and the raw text up to the matching `</details>` (marked may put the
 *  whole block in one HTML token when no blank line follows the summary — that body must not be lost) */
function detailsParts(html: string): {
	open: boolean;
	summary: Node[];
	inner: string;
	tail: string;
	closed: boolean;
} | null {
	const m = html.match(/<details\b([^<>]*)>/i);
	if (!m) return null;
	const after = html.slice((m.index ?? 0) + m[0].length);
	// the summary's end is looked for once, not again from every <summary>
	const s = after.match(/<summary\b[^<>]*>/i);
	const from = s ? after.slice((s.index ?? 0) + s[0].length) : '';
	const end = from.match(/<\/summary>/i);
	const summaryRaw = end ? from.slice(0, end.index ?? 0) : '';
	const rest = end ? from.slice((end.index ?? 0) + end[0].length) : after;
	const close = rest.match(/<\/details\s*>/i);
	// one line of inline text: "1. Install" or "# 1 rule" is a title, not a list or a heading
	const summary = inline(new Lexer().inlineTokens(summaryRaw.trim()));
	return {
		open: /\bopen\b/i.test(m[1] ?? ''),
		summary,
		inner: close ? rest.slice(0, close.index ?? 0) : rest,
		tail: close ? rest.slice((close.index ?? 0) + close[0].length) : '',
		closed: !!close,
	};
}

/** characters one import may still read twice */
let reread = 0;

/** `toggles` = how many toggles this is in; deeper than 20 the text stays, without a toggle of its own */
function blocks(tokens: Token[], toggles = 0): Node[] {
	const out: Node[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (!t) continue;
		switch (t.type) {
			case 'paragraph': {
				const n = inline((t as Tokens.Paragraph).tokens);
				out.push(n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' });
				break;
			}
			case 'heading': {
				const h = t as Tokens.Heading;
				const n = inline(h.tokens);
				out.push({
					type: 'heading',
					attrs: { level: Math.min(Math.max(h.depth, 1), 3) },
					...(n.length ? { content: n } : {}),
				});
				break;
			}
			case 'list':
				out.push(...listNodes(t as Tokens.List));
				break;
			case 'blockquote':
				out.push(quoteNode(t as Tokens.Blockquote));
				break;
			case 'code': {
				const c = t as Tokens.Code;
				const code = c.text.replace(/\n$/, '');
				out.push({
					type: 'codeBlock',
					...(c.lang ? { attrs: { language: c.lang } } : {}),
					content: code ? [textNode(code)] : [],
				});
				break;
			}
			case 'hr':
				out.push({ type: 'horizontalRule' });
				break;
			case 'table':
				out.push(tableNode(t as Tokens.Table));
				break;
			case 'html': {
				let html = (t as Tokens.HTML).text;
				for (;;) {
					const parts = toggles < 20 ? detailsParts(html) : null;
					if (!parts) {
						const text = stripHtml(html);
						if (text) out.push(para(text));
						break;
					}
					const body: Token[] = [...(lexer(parts.inner) as Token[])];
					let tail = parts.tail;
					if (!parts.closed) {
						let j = i + 1;
						for (; j < tokens.length; j++) {
							const tk = tokens[j];
							if (!tk) break;
							const text = tk.type === 'html' ? (tk as Tokens.HTML).text : '';
							const close = text.match(/<\/details\s*>/i);
							if (close) {
								const head = text.slice(0, close.index ?? 0);
								if (head.trim()) body.push({ type: 'html', raw: head, text: head } as Token);
								tail = text.slice((close.index ?? 0) + close[0].length);
								break;
							}
							body.push(tk);
						}
						i = j < tokens.length ? j : tokens.length;
					}
					out.push({
						type: 'toggle',
						attrs: { open: parts.open },
						content: [
							parts.summary.length ? { type: 'paragraph', content: parts.summary } : { type: 'paragraph' },
							...blocks(body, toggles + 1),
						],
					});
					// content after </details> in the same HTML token (marked keeps the block together until a blank line)
					if (!tail.trim()) break;
					html = tail;
					if (/^\s*<details\b/i.test(tail)) continue; // the next toggle: nothing to read as Markdown first
					// other text is read again as Markdown, toggles in it too: a file made for it would never end
					reread -= tail.length;
					if (reread > 0) {
						out.push(...blocks(lexer(tail) as Token[], toggles));
						break;
					}
					toggles = 20;
				}
				break;
			}
			default: {
				const text = (t as { text?: string }).text;
				if (typeof text === 'string' && text.trim()) out.push(para(text.trim()));
			}
		}
	}
	return out;
}

/** the inline tokens' plain text: a heading title shows `Bold`, not `**Bold**` (decoration is not part of a title) */
function plainInline(tokens: Token[] | undefined): string {
	return (tokens ?? [])
		.map((t) => {
			const text = (t as { text?: string }).text;
			if (typeof text === 'string') return text;
			const nested = (t as { tokens?: Token[] }).tokens;
			return nested ? plainInline(nested) : '';
		})
		.join('');
}

/** split the flat token list into the root body and one section per `#` heading (a `#` inside `<details>` stays inside) */
function split(source: string): { root: Token[]; sections: { title: string; tokens: Token[] }[] } {
	const tokens = lexer(source) as Token[];
	const root: Token[] = [];
	const sections: { title: string; tokens: Token[] }[] = [];
	let inDetails = false;
	for (const t of tokens) {
		const html = t.type === 'html' ? (t as Tokens.HTML).text : '';
		if (!inDetails && /<details\b/i.test(html)) inDetails = true;
		const last = sections[sections.length - 1];
		const bucket = last ? last.tokens : root;
		if (!inDetails && t.type === 'heading' && (t as Tokens.Heading).depth === 1) {
			const h = t as Tokens.Heading;
			sections.push({ title: cut((plainInline(h.tokens) || h.text).trim()), tokens: [] });
		} else bucket.push(t);
		if (inDetails && /<\/details\s*>/i.test(html)) inDetails = false;
	}
	return { root, sections };
}

/** file name -> root title: no `.md`, trimmed, 300 characters, `Imported page` when empty (D-V4-43) */
export function rootTitle(fileName: string): string {
	return cut(fileName.replace(/\.md$/i, '').trim()) || 'Imported page';
}

export function parseMarkdown(fileName: string, source: string): Parsed {
	reread = 50_000_000;
	const { root, sections } = split(source.replace(/^\uFEFF/, '')); // Notepad/Word exports may start with a BOM
	const title = rootTitle(fileName);
	const list: [ImportPage, ...ImportPage[]] = [
		{ title, depth: 0, doc: { type: 'doc', content: blocks(root) } },
		...sections.map((s) => ({
			title: s.title,
			depth: 1 as const,
			doc: { type: 'doc' as const, content: blocks(s.tokens) },
		})),
	];
	// zero content = no section and nothing the parser can turn into a block in the root
	const first = list[0];
	const empty = sections.length === 0 && first.doc.content.length === 0;
	return { pages: list, count: empty ? 0 : list.length, empty };
}

function walkWiki(docs: Doc[]): string[] {
	const out: string[] = [];
	const walk = (nodes: unknown[]) => {
		for (const raw of nodes) {
			const n = raw as Node;
			if (n.type === 'mdLink') out.push(String(n.attrs?.title ?? ''));
			if (Array.isArray(n.content)) walk(n.content);
		}
	};
	for (const d of docs) walk(d.content);
	return out;
}

// the id shape newId('pg') makes: 19 characters, so a [[Title]] measured as a pageLink is never underestimated
const PLACEHOLDER = 'pg_0000000000000000';

/** the document as it will be stored: every [[Title]] counted as the larger of its pageLink node (resolved) and
 *  its literal text (unresolved). Over-estimating is safe; under-estimating would let the save refuse later (C7). */
function asStored(nodes: unknown[]): void {
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i] as Wiki;
		if (n?.type === 'mdLink') {
			const title = String(n.attrs?.title ?? '');
			const marks = n.marks?.length ? { marks: n.marks } : {};
			const link = { type: 'pageLink', attrs: { pageId: PLACEHOLDER }, ...marks };
			const text = { type: 'text', text: `[[${title}]]`, ...marks };
			nodes[i] = JSON.stringify(link).length >= JSON.stringify(text).length ? link : text;
			continue;
		}
		if (n && Array.isArray(n.content)) asStored(n.content);
	}
}
function stored(doc: Doc): Doc {
	const copy = JSON.parse(JSON.stringify(doc)) as Doc;
	asStored(copy.content);
	return copy;
}

function checkPage(p: ImportPage): void {
	// the normal save's caps are enforced here, in plain words, before anything is written
	if (p.doc.content.length > pages.MAX_BLOCKS)
		bad(
			`The page "${p.title || 'Imported page'}" has ${p.doc.content.length} blocks. The most one page can hold is ${pages.MAX_BLOCKS}. Split the Markdown file.`,
			'too_many_blocks',
		);
	const doc = stored(p.doc);
	if (docBytes(doc) > pages.MAX_DOC_BYTES)
		bad(
			`The page "${p.title || 'Imported page'}" is too big to import (over 1 MB). Split the Markdown file.`,
			'too_large',
		);
	try {
		pages.checkDoc(doc);
	} catch (e) {
		bad(
			`The page "${p.title || 'Imported page'}" has content this importer cannot save: ${e instanceof Error ? e.message : 'bad content'}`,
			'bad_content',
		);
	}
}

/** the Undo DELETE takes at most this many ids; a file that would create more pages is refused in the preview */
export const MAX_PAGES = 500;

function checkCount(parsed: Parsed): void {
	if (parsed.count > MAX_PAGES)
		bad(
			`This file would create ${parsed.count} pages. The most you can import at once is ${MAX_PAGES}.`,
			'too_many_pages',
		);
}

function previewOf(ownerId: string, parsed: Parsed): Preview {
	const docs = parsed.pages.map((p) => p.doc);
	const titles = walkWiki(docs);
	const planned = new Set(parsed.pages.map((p) => p.title));
	const existing = pages.idsByTitle(ownerId, titles);
	let connect = 0;
	let text = 0;
	for (const title of titles) {
		if (existing.has(title) || planned.has(title)) connect++;
		else text++;
	}
	return {
		count: parsed.count,
		empty: parsed.empty,
		pages: parsed.pages.map((p) => ({ title: p.title, depth: p.depth })),
		links: { connect, text },
	};
}

export function previewMarkdown(ownerId: string, fileName: string, source: string): Preview {
	const parsed = parseMarkdown(fileName, source);
	if (parsed.empty) return { count: 0, empty: true, pages: [], links: { connect: 0, text: 0 } };
	checkCount(parsed);
	for (const p of parsed.pages) checkPage(p);
	return previewOf(ownerId, parsed);
}

function resolve(nodes: unknown[], map: Map<string, string>): void {
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i] as Wiki;
		if (n?.type === 'mdLink') {
			const title = String(n.attrs?.title ?? '');
			const id = map.get(title);
			const marks = n.marks?.length ? { marks: n.marks } : {};
			nodes[i] = id
				? { type: 'pageLink', attrs: { pageId: id }, ...marks }
				: { type: 'text', text: `[[${title}]]`, ...marks };
			continue;
		}
		if (n && Array.isArray(n.content)) resolve(n.content, map);
	}
}

/** create the whole tree in one transaction; `pageIds` lists every created page so Undo can trash them in one batch */
export function importMarkdown(
	ownerId: string,
	fileName: string,
	source: string,
	parentId: string | null,
): { pageIds: string[]; rootId: string; count: number } {
	const parsed = parseMarkdown(fileName, source);
	if (parsed.empty) bad('No pages found — nothing to import', 'empty');
	checkCount(parsed);
	for (const p of parsed.pages) checkPage(p);
	// existing pages win title clashes (D-V4-43), so the lookup is taken before this import creates anything
	const existing = pages.idsByTitle(ownerId, walkWiki(parsed.pages.map((p) => p.doc)));
	return txImmediate(() => {
		const [root, ...children] = parsed.pages;
		const rootPage = pages.create(ownerId, { parentId, title: root.title });
		const pageIds = [rootPage.id];
		const madeChildren: { id: string; page: ImportPage }[] = [];
		for (const c of children) {
			const pg = pages.create(ownerId, { parentId: rootPage.id, title: c.title });
			pageIds.push(pg.id);
			madeChildren.push({ id: pg.id, page: c });
		}
		const map = new Map(existing);
		// the first page this import created with a title resolves the rest of that title's links
		if (!map.has(root.title)) map.set(root.title, rootPage.id);
		for (const m of madeChildren) if (!map.has(m.page.title)) map.set(m.page.title, m.id);
		for (const p of parsed.pages) resolve(p.doc.content, map);
		pages.update(ownerId, rootPage.id, { doc: root.doc });
		for (const m of madeChildren) pages.update(ownerId, m.id, { doc: m.page.doc });
		return { pageIds, rootId: rootPage.id, count: parsed.count };
	});
}
