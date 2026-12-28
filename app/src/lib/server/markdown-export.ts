// Card 28 (D-V4-44, D-V4-49, D-V4-24, DESIGN §2.6): page -> Markdown. Read-only: the export builds the whole
// file in memory and never writes a row, a journal entry, a toast, the revision, the search index or last_opened_at.
import { asText } from '$lib/dbvalues';
import { ApiFail } from './http';
import { EMPTY, ONE, PAGE, readBlocks, TAG_MARKS, TOC } from './markdown-import';
import * as dbs from './repo/databases';
import * as pages from './repo/pages';
import { level, needDb } from './repo/shares';
import type { DatabaseDTO, PageDTO } from '$lib/types';

export type ExportFile = { name: string; body: string; hasColumns?: boolean };

type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Mark[];
	content?: Node[];
};

/** card 27's tone map in the other direction (D-V4-49: the export writes the same four keywords) */
const TONE_KEYWORD: Record<string, string> = {
	grey: 'note',
	blue: 'tip',
	yellow: 'warning',
	red: 'danger',
};

/** a file name from a title: illegal characters replaced, empty title -> Untitled.md (C2) */
export function exportName(title: string): string {
	const clean = Array.from(title)
		.map((c) => (c >= ' ' && !'\\/:*?"<>|'.includes(c) ? c : '-'))
		.join('')
		.replace(/\s+/g, ' ')
		.trim();
	return `${clean || 'Untitled'}.md`;
}

// Each line is written the plain way first, read back with the importer, and written a safer way only when it
// would read differently: plain, then with backslashes, then word for word in <md-x> tags (always exact).
const isList = (type: string) => type === 'bulletList' || type === 'orderedList' || type === 'taskList';
/** outermost first */
const ORDER = ['link', 'strike', 'bold', 'italic', 'code']; // underline exports as plain text (D-V4-44)
const TAGS = Object.fromEntries(Object.entries(TAG_MARKS).map(([tag, type]) => [type, tag]));
/** past this, a line with punctuation skips the plain try: unmatched brackets make reading it slow */
const PLAIN_MAX = 2000;
/** words that no spelling can change: not worth reading back */
const PLAIN = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} ,'!?]*(?<=[\p{L}\p{M}\p{N},'!?])$/u;

type Way = 'plain' | 'escaped' | 'exact';
type Inline = { way: Way; cell?: boolean; oneLine?: boolean };

const num = (c: string) => `&#${c.codePointAt(0)};`;
/** every character Markdown or HTML could read as something else, as a number; single spaces between words stay */
const exactAttr = (s: string) =>
	s.replace(/[^A-Za-z0-9\u0080-\u{10ffff} ]|(?<![A-Za-z0-9]) | (?![A-Za-z0-9])|[^\S ]/gu, num);
/** the same for text, where marked reads `&#38;` as "&amp;": an ampersand takes a backslash instead */
const exactText = (s: string) => exactAttr(s).replaceAll('&#38;', '\\&');

function escapeText(s: string, cell: boolean): string {
	const out = s
		.replace(/[\\`*_~[\]<>]/g, '\\$&')
		.replace(/&(?=#)/g, '\\&')
		.replace(/:(?=\/\/)/g, '\\:')
		.replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\\.`)
		.replace(/@/g, '\\@');
	return cell ? out.replace(/\|/g, '\\|') : out;
}

/** a paragraph's line that starts like a list, a quote, a heading or a rule */
const escapeStarts = (s: string) =>
	s
		.replace(/^( {0,3})([#>+=|-]|\*(?=\s|$))/gm, '$1\\$2')
		.replace(/^( {0,3}\d{1,9})([.)])(?=\s|$)/gm, '$1\\$2');

function codeSpan(text: string, cell: boolean): string {
	let flat = text.replace(/\r?\n/g, ' ');
	if (cell) flat = flat.replace(/\|/g, '\\|');
	const ticks = '`'.repeat(Math.max(0, ...(flat.match(/`+/g) ?? []).map((r) => r.length)) + 1);
	const pad = /^`|`$|^ .*[^ ].* $/.test(flat) ? ' ' : '';
	return `${ticks}${pad}${flat}${pad}${ticks}`;
}

const address = (href: string) =>
	/[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;

function tag(m: Mark, open: boolean, o: Inline): string {
	const link = m.type === 'link';
	const href = String(m.attrs?.href ?? '');
	const title = typeof m.attrs?.title === 'string' ? m.attrs.title : '';
	if (o.way === 'exact') {
		if (!open) return `</${TAGS[m.type]}>`;
		if (!link) return `<${TAGS[m.type]}>`;
		return `<a href="${exactAttr(href)}"${title ? ` title="${exactAttr(title)}"` : ''}>`;
	}
	if (m.type === 'bold') return '**';
	if (m.type === 'italic') return '*';
	if (m.type === 'strike') return '~~';
	if (!link) return ''; // code is written with its text
	if (open) return '[';
	const quoted = title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : '';
	const out = `${address(href)}${quoted}`;
	return `](${o.cell ? out.replace(/\|/g, '\\|') : out})`;
}

/** the marks of a node, outermost first; a mark nobody knows is ignored */
const marksOf = (n: Node): Mark[] =>
	ORDER.flatMap((type) =>
		(n.marks ?? []).filter((m) => m.type === type && (type !== 'link' || typeof m.attrs?.href === 'string')),
	);
const sameMark = (a: Mark, b: Mark) =>
	a.type === b.type && a.attrs?.href === b.attrs?.href && a.attrs?.title === b.attrs?.title;

const isCode = (n: Node | undefined) => !!n?.marks?.some((m) => m.type === 'code');
const isSpace = (n: Node | undefined) => n?.type === 'text' && !isCode(n) && !n.text?.trim();
const shared = (marks: Mark[], n: Node | undefined) =>
	marks.filter((m) => n?.marks?.some((x) => sameMark(m, x)));

/** a line without what nobody sees and Markdown cannot say plainly: spaces and breaks at its ends, and spaces at
 *  the ends of a bold, italic or link run. A space keeps only the marks that it and both its neighbours have. */
export function trimLine(nodes: Node[]): Node[] {
	const rows: Node[][] = [[]];
	for (const n of nodes) {
		const row = rows[rows.length - 1] as Node[];
		// underline is not written, so two runs that differ only in it are one
		const marks = (n.marks ?? []).filter((m) => m.type !== 'underline');
		if (n.type === 'hardBreak') rows.push([]);
		else if (n.type !== 'text' || isCode(n)) row.push(n.marks ? { ...n, marks } : n);
		else
			for (const text of (n.text ?? '').split(/(\s+)/)) {
				const last = row[row.length - 1];
				if (!text) continue;
				if (isSpace(last) && !text.trim())
					row[row.length - 1] = {
						...last,
						text: (last?.text ?? '') + text,
						marks: shared(marks, last),
					} as Node;
				else row.push({ type: 'text', text, marks });
			}
	}
	const out = rows.map((row) => {
		if (isSpace(row[row.length - 1])) row.pop();
		if (row[0]?.text === ' ' && isSpace(row[0])) row.shift();
		const line: Node[] = [];
		row.forEach((n, i) => {
			const marks = isSpace(n) ? shared(shared(n.marks ?? [], row[i - 1]), row[i + 1]) : (n.marks ?? []);
			const last = line[line.length - 1];
			const same = last?.type === 'text' && n.type === 'text' && last.marks?.length === marks.length;
			if (same && !isCode(n) && shared(marks, last).length === marks.length)
				line[line.length - 1] = { ...last, text: (last.text ?? '') + (n.text ?? '') };
			else line.push(n.type === 'text' ? { ...n, marks } : n);
		});
		return line;
	});
	while (out.length && !out[out.length - 1]?.length) out.pop();
	return out.flatMap((row, i) => (i ? [{ type: 'hardBreak' }, ...row] : row));
}

/** every line of the page trimmed, so an empty-looking one is treated as empty everywhere */
const trimmed = (n: Node): Node =>
	!n.content
		? n
		: {
				...n,
				content:
					n.type === 'paragraph' || n.type === 'heading' ? trimLine(n.content) : n.content.map(trimmed),
			};

/** unknown nodes degrade to their plain text, never to JSON (BREAKDOWN line 137) */
function plainText(nodes: Node[] | undefined): string {
	return (nodes ?? []).map((n) => (n.type === 'text' ? (n.text ?? '') : plainText(n.content))).join('');
}

/** text, line breaks and page links; a mark stays open over its neighbours */
function spell(nodes: Node[], page: PageDTO, o: Inline): string {
	let out = '';
	let open: Mark[] = [];
	const exact = o.way === 'exact';
	const to = (want: Mark[]) => {
		let keep = 0;
		while (keep < open.length && keep < want.length && sameMark(open[keep] as Mark, want[keep] as Mark))
			keep++;
		for (let i = open.length - 1; i >= keep; i--) out += tag(open[i] as Mark, false, o);
		for (let i = keep; i < want.length; i++) out += tag(want[i] as Mark, true, o);
		open = want;
	};
	nodes.forEach((n, i) => {
		if (n.type === 'hardBreak') {
			// a mark that goes on after the break stays open over it
			const after = nodes[i + 1];
			const next = after ? marksOf(after) : [];
			to(open.filter((m) => next.some((x) => sameMark(m, x))));
			out += exact || o.oneLine ? '<br>' : '  \n';
			return;
		}
		const marks = marksOf(n);
		const code = marks.some((m) => m.type === 'code');
		to(marks.filter((m) => m.type !== 'code' || exact));
		if (n.type === 'image') {
			out += image(n);
			return;
		}
		if (n.type === 'pageLink') {
			const t = page.links[String(n.attrs?.pageId ?? '')];
			// a target the viewer cannot open is never named: "Unavailable page", not its hidden title
			const title = t ? t.title || 'Untitled' : null;
			if (title === null) out += 'Unavailable page';
			else if (exact) out += `<md-w>${exactText(title)}</md-w>`;
			else
				out += `[[${o.way === 'escaped' ? escapeText(title, !!o.cell) : o.cell ? title.replace(/\|/g, '\\|') : title}]]`;
			return;
		}
		const text = n.text ?? '';
		if (exact) out += exactText(text);
		else if (code) out += codeSpan(text, !!o.cell);
		else if (o.way === 'escaped') out += escapeText(text, !!o.cell);
		else out += o.cell ? text.replace(/\|/g, '\\|') : text;
	});
	to([]);
	return exact ? `<md-x>${out}</md-x>` : out;
}

/** what the importer should read for these nodes, and what it did read, in one comparable form */
function seen(nodes: Node[], page: PageDTO | null): string {
	const out: { t: string; v: string; m: string }[] = [];
	for (const n of nodes) {
		let t = n.type;
		let v = n.text ?? '';
		if (t === 'mdLink') v = String(n.attrs?.title ?? '');
		if (t === 'pageLink') {
			const target = page?.links[String(n.attrs?.pageId ?? '')];
			t = target ? 'mdLink' : 'text';
			v = target ? target.title || 'Untitled' : 'Unavailable page';
		}
		const m =
			t === 'hardBreak'
				? ''
				: JSON.stringify(marksOf(n).map((x) => [x.type, x.attrs?.href ?? '', x.attrs?.title || '']));
		const last = out[out.length - 1];
		if (t === 'text' && last?.t === 'text' && last.m === m) last.v += v;
		else if (t !== 'text' || v) out.push({ t, v, m });
	}
	return JSON.stringify(out);
}

/** the shortest spelling of a line that the importer reads back as `nodes`. `around` puts the line where it will
 *  stand (in a list, a quote, a table); `find` picks the line out of what was read. */
function line(
	nodes: Node[],
	page: PageDTO,
	o: Omit<Inline, 'way'>,
	around: (s: string) => string,
	find: (read: Node[]) => Node[] | undefined,
	starts = false,
	reject: RegExp | null = null,
): string {
	if (!nodes.length) return '';
	const only = nodes.length === 1 ? nodes[0] : null;
	if (only?.type === 'text' && !only.marks?.length && PLAIN.test(only.text ?? '')) return only.text ?? '';
	// a picture inside a line is nothing the editor makes: written plain
	if (nodes.some((n) => n.type === 'image')) return spell(nodes, page, { ...o, way: 'plain' });
	const want = seen(nodes, page);
	const size = nodes.reduce((a, n) => a + (n.text?.length ?? 0), 0);
	const risky = size > PLAIN_MAX && nodes.some((n) => /[^\p{L}\p{N}\s.,]/u.test(n.text ?? ''));
	// a space or a break at either end is lost once something follows the line
	const loose = [nodes[0], nodes[nodes.length - 1]].some(
		(n, i) => n?.type === 'hardBreak' || (i ? /\s$/ : /^\s/).test(n?.text ?? ''),
	);
	const ways = loose ? [] : risky ? (['escaped'] as const) : (['plain', 'escaped'] as const);
	for (const way of ways) {
		let out = spell(nodes, page, { ...o, way });
		if (way === 'escaped' && starts) out = escapeStarts(out);
		// a line opening with "<" can open an HTML block that swallows what follows it, and a toggle's tags count
		// even behind a backslash
		if (/^\s*<|<\/?(details|summary)/i.test(out) || reject?.test(out)) continue;
		// inside a list even a bare marker on a later line starts a new list
		if (/\n[ \t]*([*+-]|\d{1,9}[.)])(\s|$)/.test(out)) continue;
		const got = find(readBlocks(around(out)) as Node[]);
		if (got && seen(got, null) === want) return out;
	}
	return spell(nodes, page, { ...o, way: 'exact' });
}

const firstLine = (read: Node[]) => (read.length === 1 ? (read[0]?.content ?? []) : undefined);

/** a paragraph where it stands: the first line starts with `prefix` (`- `, `> `, nothing), the rest with `next` */
function paragraph(
	nodes: Node[],
	page: PageDTO,
	prefix = '',
	next = '',
	reject: RegExp | null = null,
): string {
	const around = (s: string) => prefix + s.replace(/\n/g, `\n${next}`);
	return line(
		nodes,
		page,
		{},
		around,
		(read) => {
			let n: Node | undefined = read.length === 1 ? read[0] : undefined;
			while (n && n.type !== 'paragraph') n = n.content?.length === 1 ? n.content[0] : undefined;
			return n ? (n.content ?? []) : undefined;
		},
		true,
		reject,
	);
}

const heading = (nodes: Node[], page: PageDTO, level: number): string => {
	const marks = `${'#'.repeat(level)} `;
	const out = line(nodes, page, { oneLine: true }, (s) => marks + s, firstLine);
	return `${marks}${out}`.trimEnd();
};

/** a title or a database name */
const words = (text: string): Node[] => (text ? [{ type: 'text', text }] : []);

/** one line of a table: `cell` reads it back as a one-cell table */
const cellLine = (nodes: Node[], page: PageDTO) =>
	line(
		nodes,
		page,
		{ cell: true, oneLine: true },
		(s) => `| ${s} |\n| --- |`,
		(read) =>
			read[0]?.content?.[0]?.content?.[0]?.content?.[0] &&
			(read[0].content[0].content[0].content[0].content ?? []),
	);

/** indent every line but the empty ones */
const indent = (text: string, pad: string) => text.replace(/^(?=.)/gm, pad);

function list(node: Node, page: PageDTO, dbOf: DbOf): string {
	const task = node.type === 'taskList';
	const ordered = node.type === 'orderedList';
	const start = ordered && typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
	return (node.content ?? [])
		.map((item, i) => {
			const marker = task
				? `- [${item.attrs?.checked === true ? 'x' : ' '}]`
				: ordered
					? `${start + i}.`
					: '-';
			// where the item's own blocks line up: after "- " (a checkbox is part of the text) or "12. "
			const column = ordered ? marker.length + 1 : 2;
			const body = item.content ?? [];
			const first = body[0]?.type === 'paragraph' ? body[0] : null;
			let out = first ? paragraph(first.content ?? [], page, `${marker} `, ' '.repeat(column)) : '';
			// an empty item is just its marker; with more under it, it needs a stand-in line
			if (first && !out && body.length > 1) out = EMPTY;
			out = indent(out, ' '.repeat(column)).slice(column);
			out = `${marker} ${out}`.trimEnd();
			let before = first;
			for (const child of body.slice(first ? 1 : 0)) {
				const text = block(child, page, dbOf, true);
				if (!text) continue;
				const nested = isList(child.type);
				// a list may follow its line directly, unless Markdown would read it as more of that line
				const tight =
					nested &&
					before?.type === 'paragraph' &&
					!!child.content?.[0]?.content?.[0]?.content?.length &&
					(child.type !== 'orderedList' || (child.attrs?.start ?? 1) === 1);
				const gap = before && isList(before.type) && nested ? '\n\n<!-- -->\n\n' : tight ? '\n' : '\n\n';
				const pad = ' '.repeat(nested ? Math.max(4, column) : column);
				out += gap.replace(/<!-- -->/, `${' '.repeat(column)}<!-- -->`) + indent(text, pad);
				before = child;
			}
			return out;
		})
		.join('\n');
}

/** inside a cell, a whole block is kept on one line; only our importer unfolds it */
const fold = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\|/g, '&#124;').replace(/\n/g, '<br>');

function table(node: Node, page: PageDTO, dbOf: DbOf): string {
	const rows = (node.content ?? []).filter((r) => r.type === 'tableRow');
	const width = Math.max(0, ...rows.map((r) => (r.content ?? []).length));
	if (!width) return '';
	const out = rows.map((r, y) => {
		const cells = (r.content ?? []).map((c) => {
			const header = c.type === 'tableHeader';
			const set: Record<string, unknown> = header === (y === 0) ? {} : { th: header };
			const { colspan = 1, rowspan = 1, colwidth, align } = c.attrs ?? {};
			if (colspan !== 1) set.colspan = colspan;
			if (rowspan !== 1) set.rowspan = rowspan;
			if (colwidth) set.colwidth = colwidth;
			if (align) set.align = align;
			const inner = c.content ?? [];
			const one = inner.length === 1 && inner[0]?.type === 'paragraph';
			if (one && !Object.keys(set).length) return cellLine(inner[0]?.content ?? [], page);
			const a = Object.keys(set).length ? ` a="${encodeURIComponent(JSON.stringify(set))}"` : '';
			return `<md-cell${a}></md-cell>${fold(blocks(inner, page, dbOf))}`;
		});
		while (cells.length < width) cells.push('<md-none></md-none>');
		return `| ${cells.join(' | ')} |`;
	});
	out.splice(1, 0, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
	return out.join('\n');
}

function databaseSnapshot(id: string, page: PageDTO, dbOf: DbOf): string {
	const d = dbOf(id);
	if (!d) return 'Database unavailable.';
	const title = d.props.find((p) => p.type === 'title');
	// every property in position order, title first (D-V4-44)
	const props = title ? [title, ...d.props.filter((p) => p.id !== title.id)] : d.props;
	const row = (values: string[]) => {
		const cells = values.map((v) => {
			const lines = v.trim().split(/\r?\n/);
			const nodes = lines.flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...words(l)]);
			return cellLine(nodes, page);
		});
		return `| ${cells.join(' | ')} |`;
	};
	const lines = [
		heading(words(d.title || 'Untitled database'), page, 2),
		row(props.map((p) => p.name)),
		`| ${props.map(() => '---').join(' | ')} |`,
		...d.rows.map((r) => row(props.map((p) => asText(p.type, r.values[p.id] ?? null, p.config)))),
	];
	if (d.rows.length < d.total) lines.push('', `Showing ${d.rows.length} of ${d.total}`);
	return lines.join('\n');
}

type DbOf = (dbId: string) => DatabaseDTO | null;

/** a picture: `![alt](src)` when that reads back the same, else with the words spelled as numbers */
function image(n: Node): string {
	const src = String(n.attrs?.src ?? '');
	const alt = String(n.attrs?.alt ?? '');
	const title = typeof n.attrs?.title === 'string' ? n.attrs.title : '';
	const write = (a: string, t: string) => `![${a}](${address(src)}${t ? ` "${t}"` : ''})`;
	const plain = write(alt, title);
	const got = alt.length + title.length <= PLAIN_MAX ? (readBlocks(plain) as Node[]) : [];
	const a = got[0]?.attrs;
	if (got.length === 1 && got[0]?.type === 'image' && a?.alt === alt && (a?.title ?? '') === title)
		return plain;
	return write(exactAttr(alt), exactAttr(title));
}

/** a quote, or a callout when `head` is its keyword line. The first line of text is read where it stands:
 *  "===" under the keyword would make it a heading, and "[!" opening a plain quote would make it a callout. */
function quoted(nodes: Node[], page: PageDTO, dbOf: DbOf, head: string): string {
	const first = nodes[0]?.type === 'paragraph' ? nodes[0] : null;
	// "[!word]" opening a plain quote would make it a callout
	const callout = head ? null : /^\[!\w+\]/;
	const start = first ? paragraph(first.content ?? [], page, `${head}> `, '> ', callout) || EMPTY : '';
	const rest = blocks(nodes.slice(first ? 1 : 0), page, dbOf, true);
	// only a line of text may stand right under the keyword
	const body = [start, rest].filter(Boolean).join('\n\n');
	const text = head && !first ? `\n${body}` : body;
	const lines = text.replace(/^/gm, '> ').replace(/^> $/gm, '>');
	return head ? `${head}${lines}` : lines || '>';
}

/** `nested` = in a list or a quote, where Markdown turns a code line's leading tabs into spaces: they are
 *  also noted after the language, and the importer puts them back */
function codeBlock(n: Node, nested: boolean): string {
	const lang = typeof n.attrs?.language === 'string' ? n.attrs.language : '';
	const code = plainText(n.content);
	// #574: the fence must be longer than any backtick run inside the code
	const runs = code.match(/`+/g) ?? [];
	const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
	const leads = code.split('\n').map((l) => /^[ \t]*/.exec(l)?.[0] ?? '');
	const note =
		nested && leads.some((l) => l.includes('\t'))
			? ` md-ws=${encodeURIComponent(JSON.stringify(leads))}`
			: '';
	return `${fence}${lang}${note}\n${code}\n${fence}`;
}

function block(n: Node, page: PageDTO, dbOf: DbOf, nested = false): string {
	switch (n.type) {
		case 'paragraph':
			return paragraph(n.content ?? [], page) || EMPTY;
		case 'heading':
			return heading(n.content ?? [], page, Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 3));
		case 'bulletList':
		case 'orderedList':
		case 'taskList':
			return list(n, page, dbOf);
		case 'blockquote':
			return quoted(n.content ?? [], page, dbOf, '');
		case 'codeBlock':
			return codeBlock(n, nested);
		case 'horizontalRule':
			return '---';
		case 'table':
			return table(n, page, dbOf);
		case 'image':
			return image(n);
		case 'callout': {
			const keyword = TONE_KEYWORD[String(n.attrs?.tone ?? 'yellow')] ?? 'warning';
			const emoji = typeof n.attrs?.emoji === 'string' ? n.attrs.emoji : '💡';
			const own =
				emoji === '💡'
					? ''
					: ` <!--md:e=${encodeURIComponent(JSON.stringify({ e: emoji })).replace(/-/g, '%2D')}-->`;
			return quoted(n.content ?? [], page, dbOf, `> [!${keyword}]${own}\n`);
		}
		case 'toggle': {
			const summary = line(
				n.content?.[0]?.content ?? [],
				page,
				{ oneLine: true },
				(s) => `<details>\n<summary>${s}</summary>\n</details>`,
				(read) => (read.length === 1 ? (read[0]?.content?.[0]?.content ?? []) : undefined),
			);
			const rest = n.content?.slice(1) ?? [];
			const body = blocks(rest, page, dbOf, nested);
			// a toggle exports closed: its open state is not represented (D-V4-44)
			const end = body && rest[rest.length - 1]?.type !== 'paragraph' ? '\n\n' : '\n';
			return `<details>\n<summary>${summary}</summary>${body ? `\n\n${body}` : ''}${end}</details>`;
		}
		case 'database':
			return databaseSnapshot(String(n.attrs?.databaseId ?? ''), page, dbOf);
		case 'toc':
			return TOC;
		default: {
			const text = n.type === 'text' ? (n.text ?? '') : plainText(n.content);
			return text.trim() ? text : '';
		}
	}
}

function blocks(nodes: Node[] | undefined, page: PageDTO, dbOf: DbOf, nested = false): string {
	let out = '';
	let before = '';
	for (const n of nodes ?? []) {
		const text = block(n, page, dbOf, nested);
		if (!text) continue;
		// two lists in a row would read as one
		if (out) out += isList(before) && isList(n.type) ? '\n\n<!-- -->\n\n' : '\n\n';
		out += text;
		before = n.type;
	}
	return out;
}

/** a level 1 heading anywhere at the top of the body would read as a new page */
const hasTitleHeading = (page: PageDTO) =>
	(page.doc.content as Node[])
		.flatMap((n) => (n.type === 'columns' ? (n.content ?? []).flatMap((c) => c.content ?? []) : [n]))
		.some((n) => n.type === 'heading' && Number(n.attrs?.level ?? 1) === 1);

function body(page: PageDTO, dbOf: DbOf): string {
	// columns are written one after the other, in reading order
	const nodes = (page.doc.content as Node[])
		.flatMap((n) => (n.type === 'columns' ? (n.content ?? []).flatMap((c) => c.content ?? []) : [n]))
		.map(trimmed);
	const only = nodes.length === 1 ? nodes[0] : null;
	if (only?.type === 'paragraph' && !only.content?.length) return ''; // an empty page is an empty file
	return blocks(nodes, page, dbOf);
}

/** the page body (no title line: the file name carries it, D-V4-44) */
export function pageToMarkdown(page: PageDTO, dbOf: DbOf): string {
	const out = body(page, dbOf);
	return hasTitleHeading(page) ? `${ONE}\n\n${out}` : out;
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

const hasColumnsNode = (nodes: unknown[] | undefined): boolean =>
	(nodes ?? []).some((n) => !!n && typeof n === 'object' && (n as { type?: unknown }).type === 'columns');

/** one page -> one file */
export function exportPage(ownerId: string, id: string, viewer: string): ExportFile {
	const page = pages.get(ownerId, id, false, viewer); // no last_opened_at write (C6)
	return {
		name: exportName(page.title),
		body: pageToMarkdown(page, dbReader(viewer)),
		hasColumns: hasColumnsNode(page.doc.content),
	};
}

/** the page + every descendant the viewer can open, one file. The source body comes before the first `#` (the file
 *  name carries its title, D-V4-44), then one `#` section per accessible child, parent before child — so the file
 *  imports back as the same root + children for one level (a deeper level flattens: card 27 makes every `#` a sibling). */
export function exportSubtree(ownerId: string, id: string, viewer: string): ExportFile {
	const dbOf = dbReader(viewer);
	const root = pages.get(ownerId, id, false, viewer);
	const children = pages
		.descendants(ownerId, id)
		.filter((childId) => level('page', viewer, childId)) // a descendant the viewer cannot open is left out
		.map((childId) => pages.get(ownerId, childId, false, viewer));
	// with a level 1 heading in any body, the page titles are marked so only they start a page
	const marked = [root, ...children].some(hasTitleHeading);
	const section = (page: PageDTO) => {
		const title = heading(words(page.title || 'Untitled'), page, 1);
		const text = body(page, dbOf);
		return `${title}${marked ? ` ${PAGE}` : ''}${text ? `\n\n${text}` : ''}`;
	};
	const parts = [body(root, dbOf), ...children.map(section)]; // no `# source title`: the file name carries it
	if (marked) parts.unshift(ONE);
	return {
		name: exportName(root.title),
		body: `${parts.filter(Boolean).join('\n\n')}\n`,
		hasColumns: [root, ...children].some((c) => hasColumnsNode(c.doc.content)),
	};
}
