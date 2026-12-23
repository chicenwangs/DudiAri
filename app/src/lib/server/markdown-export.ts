// Card 28 (D-V4-44, D-V4-49, D-V4-24, DESIGN §2.6): page -> Markdown. Read-only: the export builds the whole
// file in memory and never writes a row, a journal entry, a toast, the revision, the search index or last_opened_at.
import { asText } from '$lib/dbvalues';
import { ApiFail } from './http';
import * as dbs from './repo/databases';
import * as pages from './repo/pages';
import { level, needDb } from './repo/shares';
import type { DatabaseDTO, PageDTO } from '$lib/types';

export type ExportFile = { name: string; body: string };

type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Mark[];
	content?: Node[];
};
type InlineOpts = { singleLine?: boolean; inTable?: boolean };
type BlockOut = { type: string; text: string };

/** card 27's tone map in the other direction (D-V4-49: the export writes the same four keywords) */
const TONE_KEYWORD: Record<string, string> = {
	grey: 'note',
	blue: 'tip',
	yellow: 'warning',
	red: 'danger',
};

const isListType = (type: string) => type === 'bulletList' || type === 'orderedList' || type === 'taskList';

/** a file name from a title: illegal characters replaced, empty title -> Untitled.md (C2) */
export function exportName(title: string): string {
	const clean = Array.from(title)
		.map((c) => (c >= ' ' && !'\\/:*?"<>|'.includes(c) ? c : '-'))
		.join('')
		.replace(/\s+/g, ' ')
		.trim();
	return `${clean || 'Untitled'}.md`;
}

/** CommonMark backslash escaping for plain text so literal syntax never changes meaning on re-import */
function escapeText(text: string, opts: { inTable?: boolean } = {}): string {
	let out = text
		.replace(/\\/g, '\\\\')
		.replace(/[*_~`[\]<]/g, '\\$&')
		.replace(/(https?|mailto):/gi, '$1\\:')
		.replace(/\bwww\./gi, (m) => m.slice(0, 3) + '\\.')
		.replace(/([^\s\\])@(?=[^\s]+\.[^\s]+)/g, '$1\\@');
	if (opts.inTable) out = out.replace(/\|/g, '\\|');
	return out;
}

/** escape Markdown characters inside a [[Title]] wiki link so titles with *, [, ], etc. resolve back */
function escapeWikiTitle(title: string, inTable = false): string {
	let out = title
		.replace(/\\/g, '\\\\')
		.replace(/[*_~`[\]<>]/g, '\\$&')
		.replace(/(https?|mailto):/gi, '$1\\:')
		.replace(/\bwww\./gi, (m) => m.slice(0, 3) + '\\.')
		.replace(/([^\s\\])@(?=[^\s]+\.[^\s]+)/g, '$1\\@');
	if (inTable) out = out.replace(/\|/g, '\\|');
	return out;
}

/** escape line-leading block markers and 4-space indents so plain paragraphs stay paragraphs (#637, #687) */
function escapeLineStarts(md: string): string {
	return md
		.split('\n')
		.map((line) => {
			if (line.startsWith('    ')) return '&#32;' + line.slice(1);
			if (line.startsWith('\t')) return '&#9;' + line.slice(1);
			return line
				.replace(/^([ ]{0,3})([#\-+>=|])/, '$1\\$2')
				.replace(/^([ ]{0,3}\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2')
				.replace(/^([ ]{0,3})\*(?=[ \t]|$)/, '$1\\*');
		})
		.join('\n');
}

/** escape a trailing ATX closing `#` sequence so headings ending in `#` keep it (#834) */
function escapeHeadingEnd(md: string): string {
	return md.replace(/(^|\s)(#+)(\s*)$/, '$1\\$2$3');
}

/** wrap an href in angle brackets when it contains whitespace, angle brackets, or unbalanced parentheses */
function formatHref(href: string): string {
	let depth = 0;
	let balanced = true;
	for (const ch of href) {
		if (ch === '(') depth++;
		else if (ch === ')') {
			depth--;
			if (depth < 0) {
				balanced = false;
				break;
			}
		}
	}
	if (depth !== 0) balanced = false;
	if (!balanced || /[\s<>]/.test(href)) return `<${href.replace(/[\\<>]/g, '\\$&')}>`;
	return href;
}

/** escape `|` inside table-cell code spans/blocks; odd backslash count survives `marked` splitCells without splitting */
const escapeTableCodePipes = (s: string) => s.replace(/(\\*)\|/g, (_, bs: string) => bs + bs + '\\|');

/** CommonMark code span: delimiter longer than any inner run, padded when touching backticks or symmetric spaces (#813) */
const codeSpan = (text: string, inTable = false) => {
	let flat = text.replace(/\r?\n/g, ' ');
	if (inTable) flat = escapeTableCodePipes(flat);
	const runs = flat.match(/`+/g) ?? [];
	const ticks = '`'.repeat(Math.max(1, ...runs.map((r) => r.length + 1)));
	const pad =
		flat.startsWith('`') ||
		flat.endsWith('`') ||
		(flat.startsWith(' ') && flat.endsWith(' ') && flat.trim().length > 0);
	return pad ? `${ticks} ${flat} ${ticks}` : `${ticks}${flat}${ticks}`;
};

/** keep emphasis/strike delimiters tight around non-whitespace text */
function wrapDelim(out: string, delim: string): string {
	const lead = out.match(/^[ \t]+/)?.[0] ?? '';
	const trail = out.match(/[ \t]+$/)?.[0] ?? '';
	const core = out.slice(lead.length, out.length - trail.length);
	if (!core) return out;
	return `${lead}${delim}${core}${delim}${trail}`;
}

/** wrap inline content in canonical mark order (italic -> bold -> strike -> link outermost) (#783, #816) */
function wrapMarks(content: string, marks: Mark[] = [], inTable = false): string {
	let out = content;
	const hasItalic = marks.some((m) => m.type === 'italic');
	const hasBold = marks.some((m) => m.type === 'bold');
	const hasStrike = marks.some((m) => m.type === 'strike');
	const linkMark = marks.find((m) => m.type === 'link' && typeof m.attrs?.href === 'string');
	if (hasItalic) out = wrapDelim(out, '*');
	if (hasBold) out = wrapDelim(out, '**');
	if (hasStrike) out = wrapDelim(out, '~~');
	if (linkMark && typeof linkMark.attrs?.href === 'string') {
		const lead = out.match(/^[ \t]+/)?.[0] ?? '';
		const trail = out.match(/[ \t]+$/)?.[0] ?? '';
		const core = out.slice(lead.length, out.length - trail.length);
		if (core) {
			const href = formatHref(linkMark.attrs.href);
			const rawTitle =
				typeof linkMark.attrs?.title === 'string' && linkMark.attrs.title
					? linkMark.attrs.title.replace(/["\\]/g, '\\$&')
					: '';
			const title = rawTitle ? ` "${inTable ? rawTitle.replace(/\|/g, '\\|') : rawTitle}"` : '';
			out = `${lead}[${core}](${inTable ? href.replace(/\|/g, '\\|') : href}${title})${trail}`;
		}
	}
	// underline exports as plain text (D-V4-44); an unknown mark is ignored
	return out;
}

function marked(text: string, marks: Mark[] = [], inTable = false): string {
	const hasCode = marks.some((m) => m.type === 'code');
	const base = hasCode ? codeSpan(text, inTable) : escapeText(text, { inTable });
	return wrapMarks(base, marks, inTable);
}

/** unknown nodes degrade to their plain text, never to JSON (BREAKDOWN line 137) */
function plainText(nodes: Node[] | undefined): string {
	return (nodes ?? []).map((n) => (n.type === 'text' ? (n.text ?? '') : plainText(n.content))).join('');
}

/** escape a raw database snapshot cell for a GFM table row (#812); inside an outer table cell, use HTML entities so pipes and newlines survive both passes */
function dbCell(text: string, inOuterTable = false): string {
	const parts = text
		.trim()
		.split(/\r?\n/)
		.map((part) => {
			const esc = escapeText(part, { inTable: !inOuterTable });
			return inOuterTable ? esc.replace(/\|/g, '&#124;') : esc;
		});
	return parts.join(inOuterTable ? '&#10;' : '<br>');
}

/** escape an image alt label inside `![alt](src)` */
function imgAlt(text: string, inTable = false): string {
	return escapeText(text.replace(/\r?\n/g, ' ').trim(), { inTable });
}

/** join adjacent inline pieces, inserting `<!-- -->` only when CommonMark delimiter merging/flanking would alter marks */
function joinInline(parts: string[]): string {
	let out = '';
	for (const part of parts) {
		if (!part) continue;
		if (
			out &&
			((out.endsWith('*') && part.startsWith('*')) ||
				(out.endsWith('~') && part.startsWith('~')) ||
				(/[\p{L}\p{N}]$/u.test(out) && /^(?:\*{1,3}|~~)[^\s\p{L}\p{N}]/u.test(part)) ||
				(/[^\s\p{L}\p{N}](?:\*{1,3}|~~)$/u.test(out) && /^[\p{L}\p{N}]/u.test(part)))
		) {
			out += '<!-- -->';
		}
		out += part;
	}
	return out;
}

function inline(nodes: Node[] | undefined, page: PageDTO, opts: InlineOpts = {}): string {
	const parts = (nodes ?? []).map((n) => {
		if (n.type === 'text') return marked(n.text ?? '', n.marks ?? [], opts.inTable);
		if (n.type === 'hardBreak') return opts.singleLine ? '<br>' : '  \n';
		if (n.type === 'pageLink') {
			const id = String(n.attrs?.pageId ?? '');
			const t = page.links[id];
			// a target the viewer cannot open is never named: "Unavailable page", not its hidden title
			const base = t ? `[[${escapeWikiTitle(t.title || 'Untitled', opts.inTable)}]]` : 'Unavailable page';
			return wrapMarks(base, n.marks, opts.inTable);
		}
		if (n.type === 'image')
			return `![${imgAlt(String(n.attrs?.alt ?? ''), opts.inTable)}](${formatHref(String(n.attrs?.src ?? ''))})`;
		return inline(n.content, page, opts);
	});
	return joinInline(parts);
}

/** join rendered blocks, inserting an HTML comment between consecutive lists so CommonMark keeps them separate (#784) */
function joinBlocks(items: BlockOut[]): string {
	let out = '';
	for (let i = 0; i < items.length; i++) {
		const cur = items[i];
		if (!cur) continue;
		if (i > 0) {
			const prev = items[i - 1];
			out += prev && isListType(prev.type) && isListType(cur.type) ? '\n\n<!-- -->\n\n' : '\n\n';
		}
		out += cur.text;
	}
	return out;
}

/** indent continuation lines of a block inside a list item by `pad` */
const indentBlock = (text: string, pad: string) =>
	text
		.split('\n')
		.map((l) => (l ? `${pad}${l}` : ''))
		.join('\n');

/** a list (bullet, ordered or task) at `depth`; nested lists are indented four spaces, continuation blocks by marker width */
function list(
	node: Node,
	page: PageDTO,
	dbOf: (dbId: string) => DatabaseDTO | null,
	depth = 0,
	opts: InlineOpts = {},
): string {
	const task = node.type === 'taskList';
	const ordered = node.type === 'orderedList';
	const start = ordered && typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
	const pad = '    '.repeat(depth);
	return (node.content ?? [])
		.map((item, i) => {
			const marker = task
				? `- [${item.attrs?.checked === true ? 'x' : ' '}]`
				: ordered
					? `${start + i}.`
					: '-';
			// CommonMark aligns continuation content after `- ` (2 spaces) or `1. ` (marker + 1 space)
			const contPad = pad + ' '.repeat(ordered ? marker.length + 1 : 2);
			const body = item.content ?? [];
			if (!body.length) return `${pad}${marker}`;

			const first = body[0];
			if (!first) return `${pad}${marker}`;
			const parts: string[] = [];
			let prevType: string;

			if (first.type === 'paragraph') {
				const head = escapeLineStarts(inline(first.content, page, opts));
				const headLines = head.split('\n');
				const firstRaw = headLines[0] ?? '';
				const firstLine = firstRaw ? `${pad}${marker} ${firstRaw}` : `${pad}${marker}`;
				const restLines = headLines.slice(1).map((l) => (l ? `${contPad}${l}` : ''));
				parts.push([firstLine, ...restLines].join('\n'));
				prevType = 'paragraph';

				for (const child of body.slice(1)) {
					if (isListType(child.type)) {
						const nested = list(child, page, dbOf, depth + 1, opts);
						if (isListType(prevType)) parts.push(`\n\n${contPad}<!-- -->\n\n${nested}`);
						else parts.push(`\n${nested}`);
						prevType = child.type;
					} else {
						const rendered = blocksWithTypes([child], page, dbOf, opts);
						for (const r of rendered) {
							parts.push(`\n\n${indentBlock(r.text, contPad)}`);
							prevType = r.type;
						}
					}
				}
			} else {
				// non-paragraph first child (e.g. callout, database, nested list): emit ONCE, never duplicate (#723, #782)
				const rendered = blocksWithTypes(body, page, dbOf, opts);
				if (!rendered.length) return `${pad}${marker}`;
				const firstRendered = rendered[0];
				if (!firstRendered) return `${pad}${marker}`;
				if (isListType(firstRendered.type)) {
					parts.push(`${pad}${marker}\n${list(first, page, dbOf, depth + 1, opts)}`);
				} else {
					const lines = firstRendered.text.split('\n');
					const firstLine = `${pad}${marker} ${lines[0] ?? ''}`.trimEnd();
					const rest = lines.slice(1).map((l) => (l ? `${contPad}${l}` : ''));
					parts.push([firstLine, ...rest].join('\n'));
				}
				prevType = firstRendered.type;
				for (const r of rendered.slice(1)) {
					const sep = isListType(prevType) && isListType(r.type) ? `\n\n${contPad}<!-- -->\n\n` : '\n\n';
					parts.push(`${sep}${indentBlock(r.text, contPad)}`);
					prevType = r.type;
				}
			}

			return parts.join('');
		})
		.join('\n');
}

function table(
	node: Node,
	page: PageDTO,
	dbOf: (dbId: string) => DatabaseDTO | null,
	opts: InlineOpts = {},
): string {
	const rows = (node.content ?? []).filter((r) => r.type === 'tableRow');
	if (!rows.length) return '';
	const cellOpts: InlineOpts = { singleLine: true, inTable: true };
	const sep = opts.inTable ? '\\|' : '|';
	const out = rows.map((r) => {
		const cells = (r.content ?? []).map((c) => {
			const children = c.content ?? [];
			const onlyParas = children.every((x) => x.type === 'paragraph');
			if (onlyParas) {
				// #603: every paragraph of a cell is kept, one <br> apart; #687: escape line-start block markers
				return children
					.map((x) => escapeLineStarts(inline(x.content, page, cellOpts)))
					.join(opts.inTable ? '&#10;' : '<br>')
					.trim();
			}
			// #723, #786: non-paragraph blocks inside a table cell keep their Markdown structure via <br>
			const rendered = blocksWithTypes(children, page, dbOf, { ...opts, inTable: true });
			return rendered
				.map((b) => b.text.replace(/\r?\n/g, '<br>'))
				.join('<br><br>')
				.trim();
		});
		const rowText = cells.map((cellText) => (opts.inTable ? cellText.replace(/\|/g, '&#124;') : cellText));
		return `${sep} ${rowText.join(` ${sep} `)} ${sep}`;
	});
	const width = Math.max(...rows.map((r) => (r.content ?? []).length));
	const head = out[0];
	if (!head) return '';
	out.splice(1, 0, `${sep} ${Array.from({ length: width }, () => '---').join(` ${sep} `)} ${sep}`);
	return out.join('\n');
}

function databaseSnapshot(
	id: string,
	dbOf: (dbId: string) => DatabaseDTO | null,
	inOuterTable = false,
): string {
	const d = dbOf(id);
	if (!d) return 'Database unavailable.';
	const title = d.props.find((p) => p.type === 'title');
	// every property in position order, title first (D-V4-44)
	const props = title ? [title, ...d.props.filter((p) => p.id !== title.id)] : d.props;
	const names = props.map((p) => dbCell(p.name, inOuterTable));
	const sep = inOuterTable ? '\\|' : '|';
	const lines = [
		`## ${escapeHeadingEnd(escapeText(d.title || 'Untitled database'))}`,
		`${sep} ${names.join(` ${sep} `)} ${sep}`,
		`${sep} ${props.map(() => '---').join(` ${sep} `)} ${sep}`,
		...d.rows.map((r) => {
			const cells = props.map((p) => dbCell(asText(p.type, r.values[p.id] ?? null, p.config), inOuterTable));
			return `${sep} ${cells.join(` ${sep} `)} ${sep}`;
		}),
	];
	if (d.rows.length < d.total) lines.push('', `Showing ${d.rows.length} of ${d.total}`);
	return lines.join('\n');
}

function blocksWithTypes(
	nodes: Node[] | undefined,
	page: PageDTO,
	dbOf: (dbId: string) => DatabaseDTO | null,
	opts: InlineOpts = {},
): BlockOut[] {
	const out: BlockOut[] = [];
	for (const n of nodes ?? []) {
		switch (n.type) {
			case 'paragraph': {
				const text = inline(n.content, page, opts);
				if (text.trim()) out.push({ type: 'paragraph', text: escapeLineStarts(text) });
				break;
			}
			case 'heading': {
				const level = Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 3);
				// #833: hardBreaks inside ATX headings emit <br>; #834: trailing # closing sequence is escaped
				const text = escapeHeadingEnd(inline(n.content, page, { ...opts, singleLine: true }));
				if (text.trim()) out.push({ type: 'heading', text: `${'#'.repeat(level)} ${text}` });
				break;
			}
			case 'bulletList':
			case 'orderedList':
			case 'taskList': {
				const text = list(n, page, dbOf, 0, opts);
				if (text.trim()) out.push({ type: n.type, text });
				break;
			}
			case 'blockquote': {
				const body = blocks(n.content, page, dbOf, opts);
				out.push({
					type: 'blockquote',
					text: body
						? body
								.split('\n')
								.map((l) => (l ? `> ${l}` : '>'))
								.join('\n')
						: '>',
				});
				break;
			}
			case 'codeBlock': {
				const lang = typeof n.attrs?.language === 'string' ? n.attrs.language : '';
				const rawCode = plainText(n.content);
				const code = opts.inTable ? escapeTableCodePipes(rawCode) : rawCode;
				// #574: the fence must be longer than any backtick run inside the code
				const runs = code.match(/`+/g) ?? [];
				const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
				out.push({ type: 'codeBlock', text: `${fence}${lang}\n${code}\n${fence}` });
				break;
			}
			case 'horizontalRule':
				out.push({ type: 'horizontalRule', text: '---' });
				break;
			case 'table': {
				const text = table(n, page, dbOf, opts);
				if (text) out.push({ type: 'table', text });
				break;
			}
			case 'image': {
				// #711: Tiptap images are block nodes (inline: false)
				const src = String(n.attrs?.src ?? '');
				if (src) {
					out.push({
						type: 'image',
						text: `![${imgAlt(String(n.attrs?.alt ?? ''), opts.inTable)}](${formatHref(src)})`,
					});
				}
				break;
			}
			case 'callout': {
				const keyword = TONE_KEYWORD[String(n.attrs?.tone ?? 'yellow')] ?? 'warning';
				const body = blocks(n.content, page, dbOf, opts);
				out.push({
					type: 'callout',
					text: [`> [!${keyword}]`, ...(body ? body.split('\n').map((l) => (l ? `> ${l}` : '>')) : [])].join(
						'\n',
					),
				});
				break;
			}
			case 'toggle': {
				// #817: keep an empty summary empty instead of substituting "Details"
				const summary = escapeLineStarts(
					inline(n.content?.[0]?.content, page, { ...opts, singleLine: true }),
				);
				const body = blocks(n.content?.slice(1), page, dbOf, opts);
				// a toggle exports closed: its open state is not represented (D-V4-44)
				out.push({
					type: 'toggle',
					text: `<details>\n<summary>${summary}</summary>${body ? `\n\n${body}` : ''}\n</details>`,
				});
				break;
			}
			case 'database':
				out.push({
					type: 'database',
					text: databaseSnapshot(String(n.attrs?.databaseId ?? ''), dbOf, !!opts.inTable),
				});
				break;
			case 'toc':
				break; // no content of its own
			default: {
				const text = n.type === 'text' ? (n.text ?? '') : plainText(n.content);
				if (text.trim()) out.push({ type: n.type, text });
			}
		}
	}
	return out;
}

function blocks(
	nodes: Node[] | undefined,
	page: PageDTO,
	dbOf: (dbId: string) => DatabaseDTO | null,
	opts: InlineOpts = {},
): string {
	return joinBlocks(blocksWithTypes(nodes, page, dbOf, opts));
}

/** the page body (no title line: the file name carries it, D-V4-44) */
export function pageToMarkdown(page: PageDTO, dbOf: (dbId: string) => DatabaseDTO | null): string {
	return blocks(page.doc.content as Node[], page, dbOf);
}

/** the db lookup runs with the viewer's own database access, never the owner's (C6: no hidden content).
 *  Only a refused/absent database is skipped; a real failure stays a failure so the route's JSON error applies. */
function dbReader(viewer: string): (dbId: string) => DatabaseDTO | null {
	return (dbId) => {
		try {
			const owner = needDb(viewer, dbId);
			return dbs.get(owner, dbId, { limit: 500 });
		} catch (e) {
			if (e instanceof ApiFail && (e.status === 403 || e.status === 404)) return null;
			throw e;
		}
	};
}

/** one page -> one file */
export function exportPage(ownerId: string, id: string, viewer: string): ExportFile {
	const page = pages.get(ownerId, id, false, viewer); // no last_opened_at write (C6)
	return { name: exportName(page.title), body: pageToMarkdown(page, dbReader(viewer)) };
}

/** the page + every descendant the viewer can open, one file. The source body comes before the first `#` (the file
 *  name carries its title, D-V4-44), then one `#` section per accessible child, parent before child — so the file
 *  imports back as the same root + children for one level (a deeper level flattens: card 27 makes every `#` a sibling). */
export function exportSubtree(ownerId: string, id: string, viewer: string): ExportFile {
	const dbOf = dbReader(viewer);
	const section = (page: PageDTO) => {
		const body = pageToMarkdown(page, dbOf);
		// #787: escape Markdown characters in child titles so they survive subtree round trips
		const title = escapeHeadingEnd(escapeText(page.title || 'Untitled'));
		return `# ${title}${body ? `\n\n${body}` : ''}`;
	};
	const root = pages.get(ownerId, id, false, viewer);
	const parts = [pageToMarkdown(root, dbOf)]; // no `# source title`: the file name carries it
	for (const childId of pages.descendants(ownerId, id)) {
		if (!level('page', viewer, childId)) continue; // a descendant the viewer cannot open is left out
		parts.push(section(pages.get(ownerId, childId, false, viewer)));
	}
	return { name: exportName(root.title), body: `${parts.filter(Boolean).join('\n\n')}\n` };
}
