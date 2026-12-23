// Card 27 (D-V4-43, D-V4-49, O-1 item 7, DESIGN §2.11): Markdown -> a page tree. The `marked` lexer is already a
// dependency; no new package. One root page (file name) is always created under `Put under`, every `#` heading is
// one child page of that root (siblings only), `##`/`###` become headings inside the child, and text before the
// first `#` is the root's body. `[[Title]]` links resolve after every page exists; unsafe links become text.
import { Lexer, lexer, type Token, type Tokens } from 'marked';
import { txImmediate } from './db';
import { bad } from './http';
import * as pages from './repo/pages';

export const MAX_BYTES = 1_000_000;
const MAX_TITLE = 300;
const SAFE_HREF = /^(https?:\/\/|mailto:|\/api\/attachments\/att_[0-9a-z]+$)/i;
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
type CharRun = { ch: string; escaped: boolean };

export type ImportPage = { title: string; depth: 0 | 1; doc: Doc };
export type Parsed = { pages: [ImportPage, ...ImportPage[]]; count: number; empty: boolean };
export type Preview = {
	count: number;
	empty: boolean;
	pages: { title: string; depth: number }[];
	links: { connect: number; text: number };
};

const cut = (s: string) => Array.from(s).slice(0, MAX_TITLE).join('');
const textNode = (text: string, marks: Mark[] = []): Node => ({
	type: 'text',
	text,
	...(marks.length ? { marks } : {}),
});
const para = (text: string): Node => ({ type: 'paragraph', content: [textNode(text)] });

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** drop raw HTML markup, keep its text (no {@html} anywhere near the importer) */
function stripHtml(s: string): string {
	return s
		.replace(/<!--[\s\S]*?-->/g, ' ')
		.replace(/<[^>]*>/g, ' ')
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

/** push plain text (with soft breaks turned into hardBreak) carrying any surrounding marks */
function pushPlain(out: Node[], text: string, marks: Mark[]) {
	if (!text) return;
	const parts = text.split(/\r?\n/);
	parts.forEach((part, i) => {
		if (i) out.push({ type: 'hardBreak' });
		if (part) out.push(textNode(part, marks));
	});
}

const ESC_OPEN = '\uE000';
const ESC_CLOSE = '\uE001';

/** scan a contiguous run of text/escape tokens for unescaped `[[Title]]` wiki links (#814, #846).
 *  Escaped `\[` / `\]` never open or close a wiki link, while escaped chars inside `[[...]]` stay literal text. */
function pushTextRun(out: Node[], chunks: { text: string; escaped: boolean }[], marks: Mark[]) {
	// Fast path 1: no unescaped `[` at all (avoids per-char work on large 1 MB files)
	if (!chunks.some((c) => !c.escaped && c.text.includes('['))) {
		const joined = chunks
			.map((c) => c.text.replaceAll(ESC_OPEN, '[').replaceAll(ESC_CLOSE, ']'))
			.join('')
			.replace(/\r?\n$/, '');
		if (joined) pushPlain(out, joined, marks);
		return;
	}
	// Fast path 2: single unescaped text chunk with no sentinel chars (e.g. 20,000 [[A]] links)
	const only = chunks[0];
	if (
		chunks.length === 1 &&
		only &&
		!only.escaped &&
		!only.text.includes(ESC_OPEN) &&
		!only.text.includes(ESC_CLOSE)
	) {
		const line = only.text.replace(/\r?\n$/, '');
		let at = 0;
		for (const m of line.matchAll(/\[\[([^[\]\r\n]+)\]\]/g)) {
			const before = line.slice(at, m.index);
			if (before) pushPlain(out, before, marks);
			const title = (m[1] ?? '').trim();
			if (title) out.push({ type: 'mdLink', attrs: { title }, ...(marks.length ? { marks } : {}) });
			else pushPlain(out, m[0], marks);
			at = (m.index ?? 0) + m[0].length;
		}
		const rest = line.slice(at);
		if (rest) pushPlain(out, rest, marks);
		return;
	}
	const chars: CharRun[] = [];
	for (const c of chunks) {
		for (const ch of c.text) {
			if (ch === ESC_OPEN) chars.push({ ch: '[', escaped: true });
			else if (ch === ESC_CLOSE) chars.push({ ch: ']', escaped: true });
			else chars.push({ ch, escaped: c.escaped });
		}
	}
	// drop a single trailing newline at the end of a run (matching marked's line terminator)
	if (chars[chars.length - 1]?.ch === '\n') {
		chars.pop();
		if (chars[chars.length - 1]?.ch === '\r') chars.pop();
	}
	let buf = '';
	const flush = () => {
		if (buf) {
			pushPlain(out, buf, marks);
			buf = '';
		}
	};
	let i = 0;
	while (i < chars.length) {
		const a = chars[i];
		if (!a) break;
		const b = chars[i + 1];
		if (a.ch === '[' && !a.escaped && b?.ch === '[' && !b.escaped) {
			let j = i + 2;
			let found = -1;
			while (j + 1 < chars.length) {
				const c = chars[j];
				const d = chars[j + 1];
				if (!c || !d || c.ch === '\n' || c.ch === '\r') break;
				if (c.ch === ']' && !c.escaped && d.ch === ']' && !d.escaped) {
					found = j;
					break;
				}
				j++;
			}
			if (found !== -1) {
				const rawTitle = chars
					.slice(i + 2, found)
					.map((x) => x.ch)
					.join('');
				const title = rawTitle.trim();
				if (title) {
					flush();
					out.push({ type: 'mdLink', attrs: { title }, ...(marks.length ? { marks } : {}) });
				} else {
					buf += `[[${rawTitle}]]`;
				}
				i = found + 2;
				continue;
			}
		}
		buf += a.ch;
		i++;
	}
	flush();
}

/** extract the raw `[label]` text from a link token so `\[` / `\]` stay distinguishable after marked's link unescape */
function rawLinkLabel(raw: string): string | null {
	if (!raw.startsWith('[')) return null;
	let depth = 1;
	for (let i = 1; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '\\') {
			i++;
			continue;
		}
		if (ch === '[') depth++;
		else if (ch === ']') {
			depth--;
			if (depth === 0) return raw.slice(1, i);
		}
	}
	return null;
}

/** guard escaped `\[` / `\]` inside a link label so `marked`'s outputLinkReplace does not confuse literal `[[...]]` with a page link */
function guardEscapedBrackets(label: string): string {
	let out = '';
	for (let i = 0; i < label.length; i++) {
		const ch = label[i];
		const next = label[i + 1];
		if (ch === '\\' && next !== undefined) {
			if (next === '[' || next === ']') {
				out += next === '[' ? ESC_OPEN : ESC_CLOSE;
			} else {
				out += ch + next;
			}
			i++;
		} else if (ch !== undefined) {
			out += ch;
		}
	}
	return out;
}

/** halve doubled backslashes directly before `|` emitted for table-cell code spans/blocks (#812, #813) */
const unescapeTableCodePipes = (s: string) =>
	s.replace(/((?:\\\\)+)\|/g, (_, bs: string) => '\\'.repeat(bs.length / 2) + '|');

function inline(tokens: Token[] | undefined, marks: Mark[] = [], inTable = false): Node[] {
	const out: Node[] = [];
	const list = tokens ?? [];
	let run: { text: string; escaped: boolean }[] = [];
	const flushRun = () => {
		if (run.length) {
			pushTextRun(out, run, marks);
			run = [];
		}
	};
	for (const t of list) {
		switch (t.type) {
			case 'text':
				run.push({ text: (t as Tokens.Text).text ?? '', escaped: false });
				break;
			case 'escape':
				run.push({ text: (t as Tokens.Escape).text ?? '', escaped: true });
				break;
			case 'strong':
				flushRun();
				out.push(...inline((t as Tokens.Strong).tokens, [...marks, { type: 'bold' }], inTable));
				break;
			case 'em':
				flushRun();
				out.push(...inline((t as Tokens.Em).tokens, [...marks, { type: 'italic' }], inTable));
				break;
			case 'del':
				flushRun();
				out.push(...inline((t as Tokens.Del).tokens, [...marks, { type: 'strike' }], inTable));
				break;
			case 'codespan': {
				flushRun();
				// a code span is code: a [[title]] inside it must never become a page link
				const rawCode = (t as Tokens.Codespan).text;
				const code = inTable ? unescapeTableCodePipes(rawCode) : rawCode;
				if (code) out.push(textNode(code, [...marks, { type: 'code' }]));
				break;
			}
			case 'br':
				flushRun();
				out.push({ type: 'hardBreak' });
				break;
			case 'link': {
				flushRun();
				const l = t as Tokens.Link;
				const link: Mark = { type: 'link', attrs: { href: l.href, ...(l.title ? { title: l.title } : {}) } };
				let labelTokens = l.tokens;
				if (l.raw?.startsWith('[') && (l.raw.includes('\\[') || l.raw.includes('\\]'))) {
					const rawLabel = rawLinkLabel(l.raw);
					if (
						rawLabel !== null &&
						!rawLabel.includes(ESC_OPEN) &&
						!rawLabel.includes(ESC_CLOSE) &&
						(rawLabel.includes('\\[') || rawLabel.includes('\\]'))
					) {
						labelTokens = Lexer.lexInline(guardEscapedBrackets(rawLabel)) as Token[];
					}
				}
				// an unsafe href never fails the import: the label stays as plain text (C6)
				out.push(...inline(labelTokens, SAFE_HREF.test(l.href) ? [...marks, link] : marks, inTable));
				break;
			}
			case 'image': {
				flushRun();
				// never an image node: an image from a file stays a link to its URL
				const im = t as Tokens.Image;
				const label = im.text?.trim() || im.href;
				if (label) {
					const link: Mark = { type: 'link', attrs: { href: im.href } };
					pushPlain(out, label, SAFE_HREF.test(im.href) ? [...marks, link] : marks);
				}
				break;
			}
			case 'html': {
				flushRun();
				if (/^<br\s*\/?>$/i.test((t as Tokens.HTML).text.trim())) {
					out.push({ type: 'hardBreak' });
					break;
				}
				const text = stripHtml((t as Tokens.HTML).text);
				if (text) pushPlain(out, text, marks);
				break;
			}
			case 'checkbox':
			case 'space':
				flushRun();
				break;
			default: {
				const text = (t as { text?: string }).text;
				if (typeof text === 'string' && text) run.push({ text, escaped: false });
			}
		}
	}
	flushRun();
	return out;
}

/** inline content of a token that may itself carry inline children (a tight list item's text) */
const itemInline = (t: Token): Node[] => {
	const nested = (t as { tokens?: Token[] }).tokens;
	return inline(nested?.length ? nested : [t]);
};

/** detect a marker-only `- [ ]` / `- [x]` empty task item that `marked` leaves with `task: false` (#832) */
function emptyTaskState(it: Tokens.ListItem): boolean | null {
	if (it.task) return null;
	const first = it.tokens.find((t) => t.type !== 'space' && t.type !== 'def');
	if (!first || (first.type !== 'text' && first.type !== 'paragraph')) return null;
	const m = first.raw.match(/^\[([ xX])\](?:[ \t]*\r?\n|[ \t]*$)/);
	if (!m) return null;
	// escaped `\[ \]` stays a regular bullet item with literal text
	const inner = (first as { tokens?: Token[] }).tokens;
	if (inner && inner[0]?.type === 'escape') return null;
	return (m[1] ?? '').toLowerCase() === 'x';
}

function listNodes(t: Tokens.List, inTable = false): Node[] {
	const make = (entries: { it: Tokens.ListItem; emptyChecked: boolean | null }[], task: boolean): Node => {
		const content = entries.map(({ it, emptyChecked }) => {
			const checked = emptyChecked !== null ? emptyChecked : !!it.checked;
			const body = itemBlocks(it, emptyChecked !== null, inTable);
			return task
				? { type: 'taskItem', attrs: { checked }, content: body }
				: { type: 'listItem', content: body };
		});
		if (task) return { type: 'taskList', content };
		const start = typeof t.start === 'number' && t.start !== 1 ? { attrs: { start: t.start } } : {};
		return { type: t.ordered ? 'orderedList' : 'bulletList', ...start, content };
	};
	// a mixed list keeps its checked state: consecutive items with the same task flag form their own list
	const runs: { task: boolean; entries: { it: Tokens.ListItem; emptyChecked: boolean | null }[] }[] = [];
	for (const it of t.items) {
		const emptyChecked = emptyTaskState(it);
		const isTask = !!it.task || emptyChecked !== null;
		const last = runs[runs.length - 1];
		if (last && last.task === isTask) last.entries.push({ it, emptyChecked });
		else runs.push({ task: isTask, entries: [{ it, emptyChecked }] });
	}
	return runs.map((r) => make(r.entries, r.task));
}
function itemBlocks(it: Tokens.ListItem, stripEmptyCheckbox = false, inTable = false): Node[] {
	const out: Node[] = [];
	let stripped = !stripEmptyCheckbox;
	for (const t of it.tokens) {
		if (t.type === 'checkbox' || t.type === 'space' || t.type === 'def') continue;
		if (!stripped && (t.type === 'text' || t.type === 'paragraph')) {
			stripped = true;
			out.push({ type: 'paragraph' });
			continue;
		}
		if (t.type === 'list') out.push(...listNodes(t as Tokens.List, inTable));
		else if (t.type === 'paragraph') {
			const n = inline((t as Tokens.Paragraph).tokens, [], inTable);
			out.push(n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' });
		} else if (t.type === 'text' || t.type === 'escape') {
			const n = itemInline(t);
			out.push(n.length ? { type: 'paragraph', content: n } : { type: 'paragraph' });
		} else out.push(...blocks([t], inTable));
	}
	return out.length ? out : [{ type: 'paragraph' }];
}

/** reconstruct raw Markdown for a table cell, converting unescaped `<br>` tokens back to newlines (#723, #786) */
function cellRawWithBreaks(tokens: Token[] | undefined): string {
	return (tokens ?? [])
		.map((t) => {
			if (t.type === 'html' && /^<br\s*\/?>$/i.test((t as Tokens.HTML).text.trim())) return '\n';
			if (t.type === 'br') return '\n';
			if (t.type === 'codespan' && /^(?:```|~~~)/.test(t.raw ?? '') && /<br\s*\/?>/i.test(t.raw ?? '')) {
				return (t.raw ?? '').replace(/<br\s*\/?>/gi, '\n');
			}
			return t.raw ?? '';
		})
		.join('');
}

function tableNode(t: Tokens.Table): Node {
	const cell = (c: Tokens.TableCell, header: boolean): Node => {
		const rawMd = cellRawWithBreaks(c.tokens);
		// #723, #786: parse cell contents as blocks only when it contains block-level Markdown (keeping #603 single-paragraph <br>)
		if (rawMd.trim()) {
			const parsed = (lexer(rawMd) as Token[]).filter((tk) => tk.type !== 'space');
			const firstParsed = parsed[0];
			if (parsed.length > 1 || (parsed.length === 1 && firstParsed && firstParsed.type !== 'paragraph')) {
				const body = blocks(parsed, true);
				return {
					type: header ? 'tableHeader' : 'tableCell',
					content: body.length ? body : [{ type: 'paragraph' }],
				};
			}
		}
		const n = inline(c.tokens, [], true);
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
function quoteNode(t: Tokens.Blockquote, inTable = false): Node {
	const first = t.tokens[0];
	if (first?.type === 'paragraph') {
		const lines = (first as Tokens.Paragraph).text.split(/\r?\n/);
		const m = (lines[0] ?? '').match(/^\[!(\w+)\](.*)$/i);
		const tone = m ? TONES[(m[1] ?? '').toLowerCase()] : undefined;
		if (tone) {
			// the marker line goes; its optional title stays as the callout's first line (no text is lost)
			const rest = [m?.[2] ?? '', ...lines.slice(1)].join('\n').trim();
			const body = [...(rest ? (lexer(rest) as Token[]) : []), ...t.tokens.slice(1)];
			const content = blocks(body, inTable);
			return {
				type: 'callout',
				attrs: { tone, emoji: CALLOUT_EMOJI },
				content: content.length ? content : [{ type: 'paragraph' }],
			};
		}
	}
	return { type: 'blockquote', content: blocks(t.tokens, inTable) };
}

/** scan `<details>` / `</details>` tags in `html`, ignoring HTML comments, returning updated depth and close offsets (#785) */
function scanDetailsTags(
	html: string,
	startDepth: number,
): { depth: number; closeIndex: number; closeEnd: number } {
	const masked = html.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
	const re = /<(\/?)details\b[^>]*>/gi;
	let depth = startDepth;
	for (const m of masked.matchAll(re)) {
		if (m[1] === '/') {
			depth--;
			if (depth === 0) {
				const idx = m.index ?? 0;
				return { depth: 0, closeIndex: idx, closeEnd: idx + m[0].length };
			}
		} else {
			depth++;
		}
	}
	return { depth, closeIndex: -1, closeEnd: -1 };
}

/** a `<details>` open token: its summary and the raw text up to the matching `</details>` (depth-aware for nested toggles, #785) */
function detailsParts(html: string): {
	open: boolean;
	summary: Node[];
	inner: string;
	tail: string;
	closed: boolean;
	depth: number;
} | null {
	const m = html.match(/<details\b([^>]*)>/i);
	if (!m) return null;
	const after = html.slice((m.index ?? 0) + m[0].length);
	const s = after.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
	const summaryRaw = s ? (s[1] ?? '') : '';
	const rest = s ? after.slice((s.index ?? 0) + s[0].length) : after;
	const scan = scanDetailsTags(rest, 1);
	const summaryTokens = summaryRaw ? (lexer(summaryRaw) as Token[]) : [];
	const summary = summaryTokens.flatMap((t) =>
		t.type === 'paragraph' ? inline((t as Tokens.Paragraph).tokens) : [],
	);
	return {
		open: /\bopen\b/i.test(m[1] ?? ''),
		// #817: empty summary stays empty (no empty text node)
		summary,
		inner: scan.closeIndex >= 0 ? rest.slice(0, scan.closeIndex) : rest,
		tail: scan.closeIndex >= 0 ? rest.slice(scan.closeEnd) : '',
		closed: scan.closeIndex >= 0,
		depth: scan.depth,
	};
}

function blocks(tokens: Token[], inTable = false): Node[] {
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
				out.push(...listNodes(t as Tokens.List, inTable));
				break;
			case 'blockquote':
				out.push(quoteNode(t as Tokens.Blockquote, inTable));
				break;
			case 'code': {
				const c = t as Tokens.Code;
				const text = inTable && c.text ? unescapeTableCodePipes(c.text.replace(/\\\|/g, '|')) : c.text;
				// #790: marked already strips the closing fence newline; preserve every real trailing newline in c.text
				out.push({
					type: 'codeBlock',
					...(c.lang ? { attrs: { language: c.lang } } : {}),
					content: text ? [textNode(text)] : [],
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
				const parts = detailsParts((t as Tokens.HTML).text);
				if (parts) {
					const body: Token[] = [...(lexer(parts.inner) as Token[])];
					let tail = parts.tail;
					if (!parts.closed) {
						let depth = parts.depth;
						let j = i + 1;
						for (; j < tokens.length; j++) {
							const tk = tokens[j];
							if (!tk) break;
							if (tk.type === 'html') {
								const htmlText = (tk as Tokens.HTML).text;
								const scan = scanDetailsTags(htmlText, depth);
								if (scan.closeIndex >= 0) {
									const before = htmlText.slice(0, scan.closeIndex);
									if (before.trim()) body.push({ ...tk, text: before, raw: before } as Tokens.HTML);
									tail = htmlText.slice(scan.closeEnd);
									break;
								}
								depth = scan.depth;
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
							...blocks(body, inTable),
						],
					});
					// content after </details> in the same HTML token (marked keeps the block together until a blank line)
					if (tail.trim()) out.push(...blocks(lexer(tail) as Token[], inTable));
				} else {
					const text = stripHtml((t as Tokens.HTML).text);
					if (text) out.push(para(text));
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

/** strip HTML comments and tags repeatedly until no tag pattern remains (#809 hardening) */
function stripHtmlTagsStable(s: string): string {
	let prev: string;
	let cur = s;
	do {
		prev = cur;
		cur = cur.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, '');
	} while (cur !== prev);
	return cur;
}

/** the inline tokens' plain text: a heading title shows `Bold`, not `**Bold**`, and raw HTML tags are stripped (#809 hardening) */
function plainInline(tokens: Token[] | undefined): string {
	return (tokens ?? [])
		.map((t) => {
			if (t.type === 'html') {
				const raw = (t as Tokens.HTML).text;
				if (/^<br\s*\/?>$/i.test(raw.trim())) return ' ';
				return stripHtml(raw);
			}
			// recurse into nested tokens (links, emphasis, etc.) before falling back to t.text so embedded HTML is stripped
			const nested = (t as { tokens?: Token[] }).tokens;
			if (nested?.length) return plainInline(nested);
			const text = (t as { text?: string }).text;
			return typeof text === 'string' ? text : '';
		})
		.join('');
}

/** split the flat token list into the root body and one section per `#` heading (a `#` inside `<details>` stays inside) */
function split(source: string): { root: Token[]; sections: { title: string; tokens: Token[] }[] } {
	const tokens = lexer(source) as Token[];
	const root: Token[] = [];
	const sections: { title: string; tokens: Token[] }[] = [];
	let detailsDepth = 0;
	for (const t of tokens) {
		const html = t.type === 'html' ? (t as Tokens.HTML).text : '';
		const last = sections[sections.length - 1];
		const bucket = last ? last.tokens : root;
		if (detailsDepth === 0 && t.type === 'heading' && (t as Tokens.Heading).depth === 1) {
			const h = t as Tokens.Heading;
			const rawTitle = h.tokens?.length ? plainInline(h.tokens) : stripHtml(h.text);
			sections.push({ title: cut(stripHtmlTagsStable(rawTitle).trim()), tokens: [] });
		} else {
			bucket.push(t);
		}
		if (html) {
			const unCommented = html.replace(/<!--[\s\S]*?-->/g, '');
			const opens = (unCommented.match(/<details\b[^>]*>/gi) ?? []).length;
			const closes = (unCommented.match(/<\/details\s*>/gi) ?? []).length;
			detailsDepth = Math.max(0, detailsDepth + opens - closes);
		}
	}
	return { root, sections };
}

/** file name -> root title: no `.md`, trimmed, 300 characters, `Imported page` when empty (D-V4-43) */
export function rootTitle(fileName: string): string {
	return cut(fileName.replace(/\.md$/i, '').trim()) || 'Imported page';
}

export function parseMarkdown(fileName: string, source: string): Parsed {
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
	if (JSON.stringify(doc).length > pages.MAX_DOC_BYTES)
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
