// Card 27 (D-V4-43, D-V4-49, O-1 item 7, DESIGN §2.11): Markdown -> a page tree. The `marked` lexer is already a
// dependency; no new package. One root page (file name) is always created under `Put under`, every `#` heading is
// one child page of that root (siblings only), `##`/`###` become headings inside the child, and text before the
// first `#` is the root's body. `[[Title]]` links resolve after every page exists; unsafe links become text.
import { Lexer, lexer, type Token, type Tokens } from 'marked';
import { txImmediate } from './db';
import { bad } from './http';
import * as pages from './repo/pages';
import { cutTitle as cut, docBytes, IMAGE_SRC, SAFE_HREF } from '$lib/page-rules';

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
	/** a page with the top page's title exists, archived and template ones too: this makes a second tree */
	rootExists?: boolean;
};

// Our export writes what Markdown cannot say as private tags and comments; other apps drop them, text stays.
export const ONE = '<!--md:h1-->'; // first line: `#` headings are headings, only marked ones start a page
export const PAGE = '<!--md:page-->';
export const EMPTY = '<!--md:p-->';
export const TOC = '<!--md:toc-->';
/** tags that carry a mark inside <md-x>, where text is read as written (no [[links]], no Markdown) */
export const TAG_MARKS: Record<string, string> = {
	strong: 'bold',
	em: 'italic',
	del: 'strike',
	'md-c': 'code',
	a: 'link',
};
const refs = (s: string) =>
	s.replace(/&#(\d{1,7});/g, (m, n: string) => (Number(n) > 0x10ffff ? m : String.fromCodePoint(Number(n))));
const attr = (tag: string, name: string): string | null => {
	const m = tag.match(new RegExp(` ${name}="([^"<>]*)"`));
	return m ? refs(m[1] ?? '') : null;
};
/** a JSON value kept in a marker comment or tag; anything broken is nothing */
function kept(s: string | undefined | null): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(decodeURIComponent(s ?? ''));
		return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function keptList(s: string | undefined): string[] {
	try {
		const v: unknown = JSON.parse(decodeURIComponent(s ?? ''));
		return Array.isArray(v) ? v.map(String) : [];
	} catch {
		return [];
	}
}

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
function pushText(out: Node[], text: string, marks: Mark[]) {
	text.split(/\r?\n/).forEach((part, i) => {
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
	let exact = false; // inside <md-x>
	let open: (Mark | null)[] = [];
	let wiki: string | null = null; // inside <md-w>: a page link's title
	for (const [i, t] of (tokens ?? []).entries()) {
		if (t.type === 'html') {
			const tag = (t as Tokens.HTML).text.trim();
			const [, close, name = ''] = tag.match(/^<(\/?)([a-z][a-z-]*)/i) ?? [];
			if (name === 'md-x') {
				exact = !close;
				open = [];
				wiki = null;
				continue;
			}
			if (exact && name === 'md-w') {
				if (!close) wiki = '';
				else if (wiki !== null) {
					const m = [...marks, ...open.filter((x) => !!x)];
					out.push({ type: 'mdLink', attrs: { title: wiki }, ...(m.length ? { marks: m } : {}) });
					wiki = null;
				}
				continue;
			}
			const type = exact ? TAG_MARKS[name] : undefined;
			if (type) {
				if (close) open.pop();
				// there are five marks: a file that opens thousands must not copy them all onto every word
				else if (open.length >= 8) continue;
				else if (type !== 'link') open.push({ type });
				else {
					const href = attr(tag, 'href') ?? '';
					const title = attr(tag, 'title');
					open.push(SAFE_HREF.test(href) ? { type, attrs: { href, ...(title ? { title } : {}) } } : null);
				}
				continue;
			}
		}
		if (exact && (t.type === 'text' || t.type === 'escape')) {
			const text = (t as Tokens.Text).text;
			if (wiki !== null) wiki += text;
			else if (text) out.push(textNode(text, [...marks, ...open.filter((x) => !!x)]));
			continue;
		}
		if (exact && t.type === 'br') continue;
		if (exact && t.type === 'html' && /^<br\s*\/?>$/i.test((t as Tokens.HTML).text.trim())) {
			out.push({ type: 'hardBreak' });
			continue;
		}
		switch (t.type) {
			case 'text':
			case 'escape': {
				const text = (t as Tokens.Text).text ?? '';
				// the last line's own end, or one a <br> follows, is no break; any other is, also next to a mark
				const next = tokens?.[i + 1];
				const drop = !next || /^<br\s*\/?>/i.test(next.raw);
				pushText(out, drop ? text.replace(/\r?\n$/, '') : text, marks);
				break;
			}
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
	// neighbouring text with the same marks is one piece of text, as the editor holds it
	const joined: Node[] = [];
	const same: string[] = [];
	out.forEach((n) => {
		const key = n.type === 'text' ? JSON.stringify(n.marks ?? []) : '';
		const last = joined[joined.length - 1];
		if (key && last?.type === 'text' && same[same.length - 1] === key) last.text += n.text ?? '';
		else {
			joined.push(n);
			same.push(key);
		}
	});
	return joined;
}

function listNodes(t: Tokens.List, depth: number): Node[] {
	// marked wants text after a checkbox: a bare `- [ ]` is an empty to-do all the same
	for (const it of t.items) {
		const bare = !it.task && it.tokens[0]?.raw.match(/^\[([ xX])\]\s*$/);
		if (!bare) continue;
		it.task = true;
		it.checked = bare[1] !== ' ';
		it.tokens = it.tokens.slice(1);
	}
	const make = (items: Tokens.ListItem[], task: boolean): Node => {
		const content = items.map((it) => {
			const body = itemBlocks(it, depth);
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
/** an item's blocks are read together (a toggle's tags are separate tokens); a tight item's bare text is a paragraph */
function itemBlocks(it: Tokens.ListItem, depth: number): Node[] {
	const tokens = it.tokens
		.filter((t) => t.type !== 'checkbox')
		.map((t) =>
			t.type === 'text' || t.type === 'escape'
				? ({ type: 'paragraph', raw: t.raw, tokens: (t as Tokens.Text).tokens ?? [t] } as unknown as Token)
				: t,
		);
	const out = blocks(tokens, depth);
	// the editor wants a list item to start with a paragraph
	return out[0]?.type === 'paragraph' ? out : [{ type: 'paragraph' }, ...out];
}

/** a cell our export wrote as blocks (or with settings a Markdown table has no room for) */
const CELL = /^<md-cell(?: a="([^"<>]*)")?><\/md-cell>/;
const cellText = (s: string) =>
	s.replaceAll('<br>', '\n').replaceAll('&lt;', '<').replaceAll('&#124;', '|').replaceAll('&amp;', '&');

function tableNode(t: Tokens.Table, depth: number): Node {
	const cell = (c: Tokens.TableCell, header: boolean): Node | null => {
		if (c.text === '<md-none></md-none>') return null; // fills a row that is shorter than the table
		const m = depth < 20 ? c.text.match(CELL) : null;
		if (m) {
			const set = kept(m[1]);
			const attrs: Record<string, unknown> = {};
			// bounded: the editor lays a table out as width x height, so a huge span would hang the page
			const span = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100;
			for (const k of ['colspan', 'rowspan']) if (span(set[k])) attrs[k] = set[k];
			const w = set.colwidth;
			if (Array.isArray(w) && w.length <= 100 && w.every((v) => Number.isInteger(v) && v >= 0 && v <= 10_000))
				attrs.colwidth = w;
			if (['left', 'center', 'right'].includes(set.align as string)) attrs.align = set.align;
			const content = blocks(lexer(cellText(c.text.slice(m[0].length))) as Token[], depth + 1);
			return {
				type: (set.th ?? header) ? 'tableHeader' : 'tableCell',
				...(Object.keys(attrs).length ? { attrs } : {}),
				content: content.length ? content : [{ type: 'paragraph' }],
			};
		}
		const n = inline(c.tokens);
		return {
			type: header ? 'tableHeader' : 'tableCell',
			content: [n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' }],
		};
	};
	const row = (cells: Tokens.TableCell[], header: boolean) => ({
		type: 'tableRow',
		content: cells.map((c) => cell(c, header)).filter((c) => c !== null),
	});
	return { type: 'table', content: [row(t.header, true), ...t.rows.map((r) => row(r, false))] };
}

/** Obsidian callouts (D-V4-49) and `<details>` -> toggle; anything else in a quote stays a quote */
function quoteNode(t: Tokens.Blockquote, depth: number): Node {
	const first = t.tokens[0];
	if (first?.type === 'paragraph') {
		const lines = (first as Tokens.Paragraph).text.split(/\r?\n/);
		const m = (lines[0] ?? '').match(/^\[!(\w+)\](.*)$/i);
		const tone = m ? TONES[(m[1] ?? '').toLowerCase()] : undefined;
		if (tone) {
			// the marker line goes; its optional title stays as the callout's first line (no text is lost)
			let title = m?.[2] ?? '';
			const own = title.match(/^ <!--md:e=([^ <>]*)-->$/);
			if (own) title = '';
			const rest = [title, ...lines.slice(1)].join('\n').trim();
			const body = [...(rest ? (lexer(rest) as Token[]) : []), ...t.tokens.slice(1)];
			const content = blocks(body, depth);
			const emoji = kept(own?.[1]).e;
			return {
				type: 'callout',
				attrs: { tone, emoji: typeof emoji === 'string' && emoji.length <= 32 ? emoji : CALLOUT_EMOJI },
				content: content.length ? content : [{ type: 'paragraph' }],
			};
		}
	}
	const content = blocks(t.tokens, depth);
	return { type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] };
}

/** the toggle tags of a text, not those in comments. Read as far as asked; the end of an unclosed `<!--`
 *  is looked for once, and in all toggles together not longer than `reread` allows. */
function* detailsTags(html: string) {
	const re = /<!--|<(\/?)details\b[^<>]*>/gi;
	let closes = reread > 0;
	for (let m = re.exec(html); m; m = re.exec(html)) {
		if (m[0] !== '<!--') yield m;
		else if (closes) {
			const end = html.indexOf('-->', m.index + 4);
			if (end < 0) {
				closes = false;
				reread -= html.length - m.index;
			} else re.lastIndex = end + 3;
		}
	}
}

/** where the toggle that is `depth` deep ends in this text; else how deep the text leaves us */
function detailsEnd(html: string, depth: number): { depth: number; at: number; end: number } {
	for (const m of detailsTags(html)) {
		depth += m[1] ? -1 : 1;
		if (m[1] && depth <= 0) return { depth: 0, at: m.index, end: m.index + m[0].length };
	}
	return { depth, at: -1, end: -1 };
}

/** a `<details>` open token: its summary and the raw text up to the matching `</details>` (marked may put the
 *  whole block in one HTML token when no blank line follows the summary — that body must not be lost) */
function detailsParts(html: string): {
	open: boolean;
	summary: Node[];
	inner: string;
	tail: string;
	closed: boolean;
	depth: number;
} | null {
	const m = html.match(/<details\b([^<>]*)>/i);
	if (!m) return null;
	const after = html.slice((m.index ?? 0) + m[0].length);
	// a title stands before any other toggle tag: a file of toggles without one is not searched to its end each time
	const next = after.search(/<\/?details\b/i);
	const head = next < 0 ? after : after.slice(0, next);
	const s = head.match(/<summary\b[^<>]*>/i);
	let from = s ? head.slice((s.index ?? 0) + s[0].length) : '';
	let end = from.match(/<\/summary>/i);
	if (s && !end && reread > 0) {
		// the title itself may name a toggle tag: it goes on to its end tag, unless another title starts first
		from = after.slice((s.index ?? 0) + s[0].length);
		const tag = from.match(/<(\/?)summary\b[^<>]*>/i);
		if (tag?.[1]) end = tag;
		else if (!tag) reread -= from.length;
	}
	const summaryRaw = end ? from.slice(0, end.index ?? 0) : '';
	const rest =
		s && end ? after.slice((s.index ?? 0) + s[0].length + (end.index ?? 0) + end[0].length) : after;
	const close = detailsEnd(rest, 1);
	const closed = close.at >= 0;
	// one line of inline text: "1. Install" or "# 1 rule" is a title, not a list or a heading
	const summary = inline(new Lexer().inlineTokens(summaryRaw.trim()));
	return {
		open: /\bopen\b/i.test(m[1] ?? ''),
		summary,
		inner: closed ? rest.slice(0, close.at) : rest,
		tail: closed ? rest.slice(close.end) : '',
		closed,
		depth: close.depth,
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
				const image = ownImage(t);
				if (image) {
					out.push(image);
					break;
				}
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
				out.push(...listNodes(t as Tokens.List, toggles));
				break;
			case 'blockquote':
				out.push(quoteNode(t as Tokens.Blockquote, toggles));
				break;
			case 'code': {
				const c = t as Tokens.Code;
				// marked has taken the closing fence's line break: the rest belongs to the code
				let code = c.text;
				let language = c.lang ?? '';
				// our export's note of the whitespace each line starts with
				const note = language.match(/(^| )md-ws=(\S+)$/);
				if (note) {
					language = language.slice(0, note.index);
					const leads = keptList(note[2]);
					code = code
						.split('\n')
						.map((l, n) => (/^[ \t]*$/.test(leads[n] ?? '-') ? leads[n] + l.replace(/^[ \t]*/, '') : l))
						.join('\n');
				}
				out.push({
					type: 'codeBlock',
					...(language ? { attrs: { language } } : {}),
					content: code ? [textNode(code)] : [],
				});
				break;
			}
			case 'hr':
				out.push({ type: 'horizontalRule' });
				break;
			case 'table':
				out.push(tableNode(t as Tokens.Table, toggles));
				break;
			case 'html': {
				let html = (t as Tokens.HTML).text;
				const mark = html.trim();
				if (mark === EMPTY) {
					out.push({ type: 'paragraph' });
					break;
				}
				if (mark === TOC) {
					out.push({ type: 'toc' });
					break;
				}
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
						let depth = parts.depth;
						for (; j < tokens.length; j++) {
							const tk = tokens[j];
							if (!tk) break;
							if (tk.type === 'html') {
								const text = (tk as Tokens.HTML).text;
								const close = detailsEnd(text, depth);
								if (close.at >= 0) {
									const head = text.slice(0, close.at);
									if (head.trim()) body.push({ type: 'html', raw: head, text: head } as Token);
									tail = text.slice(close.end);
									break;
								}
								depth = close.depth;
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

/** a picture this app stores, alone on its line, is an image block again; any other picture stays a link */
function ownImage(t: Token): Node | null {
	const only = (t as { tokens?: Token[] }).tokens;
	const im = only?.length === 1 ? (only[0] as Tokens.Image) : null;
	if (im?.type !== 'image' || !IMAGE_SRC.test(im.href) || !im.text.trim()) return null;
	const title = im.title ? refs(im.title) : null;
	return { type: 'image', attrs: { src: im.href, alt: refs(im.text), ...(title ? { title } : {}) } };
}

/** a heading title is the words alone, read the way the body is read */
const words = (nodes: Node[]): string =>
	nodes
		.map((n) =>
			n.type === 'mdLink' ? `[[${String(n.attrs?.title)}]]` : n.type === 'hardBreak' ? ' ' : (n.text ?? ''),
		)
		.join('');

/** split the flat token list into the root body and one section per `#` heading (a `#` inside `<details>` stays inside) */
function split(source: string): { root: Token[]; sections: { title: string; tokens: Token[] }[] } {
	const tokens = lexer(source) as Token[];
	const root: Token[] = [];
	const sections: { title: string; tokens: Token[] }[] = [];
	const marked = tokens[0]?.type === 'html' && (tokens[0] as Tokens.HTML).text.trim() === ONE;
	let depth = 0; // toggles open
	for (const t of marked ? tokens.slice(1) : tokens) {
		const last = sections[sections.length - 1];
		const bucket = last ? last.tokens : root;
		if (
			depth === 0 &&
			t.type === 'heading' &&
			(t as Tokens.Heading).depth === 1 &&
			(!marked || (t as Tokens.Heading).text.endsWith(PAGE))
		) {
			const h = t as Tokens.Heading;
			const tokens = marked ? h.tokens.slice(0, -1) : h.tokens;
			sections.push({ title: cut(words(inline(tokens)).trim()), tokens: [] });
		} else bucket.push(t);
		if (t.type === 'html')
			for (const m of detailsTags((t as Tokens.HTML).text)) depth = Math.max(0, depth + (m[1] ? -1 : 1));
	}
	return { root, sections };
}

/** file name -> root title: no `.md`, trimmed, 300 characters, `Imported page` when empty (D-V4-43) */
export function rootTitle(fileName: string): string {
	return cut(fileName.replace(/\.md$/i, '').trim()) || 'Imported page';
}

/** the export reads its own lines back with the importer's eyes, and picks a safer spelling when they differ */
export function readBlocks(source: string): unknown[] {
	reread = 50_000_000;
	return blocks(lexer(source) as Token[]);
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
	const root = parsed.pages[0].title;
	const existing = pages.idsByTitle(ownerId, [...titles, root]);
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
		rootExists: existing.has(root),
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
