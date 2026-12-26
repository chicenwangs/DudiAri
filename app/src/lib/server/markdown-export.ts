// Card 28 (D-V4-44, D-V4-49, D-V4-24, DESIGN §2.6): page -> Markdown. Read-only: the export builds the whole
// file in memory and never writes a row, a journal entry, a toast, the revision, the search index or last_opened_at.
import { asText } from '$lib/dbvalues';
import { ApiFail } from './http';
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

const codeSpan = (text: string) => {
	const flat = text.replace(/\r?\n/g, ' ');
	const ticks = flat.includes('`') ? '``' : '`';
	return `${ticks}${flat}${ticks}`;
};

function marked(text: string, marks: Mark[] = []): string {
	let out = text;
	for (const m of marks) {
		if (m.type === 'code') out = codeSpan(out);
		else if (m.type === 'bold') out = `**${out}**`;
		else if (m.type === 'italic') out = `*${out}*`;
		else if (m.type === 'strike') out = `~~${out}~~`;
		else if (m.type === 'link' && typeof m.attrs?.href === 'string') out = `[${out}](${m.attrs.href})`;
		// underline exports as plain text (D-V4-44); an unknown mark is ignored
	}
	return out;
}

/** unknown nodes degrade to their plain text, never to JSON (BREAKDOWN line 137) */
function plainText(nodes: Node[] | undefined): string {
	return (nodes ?? []).map((n) => (n.type === 'text' ? (n.text ?? '') : plainText(n.content))).join('');
}

function cell(text: string): string {
	return text.replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|').trim();
}

function inline(nodes: Node[] | undefined, page: PageDTO): string {
	return (nodes ?? [])
		.map((n) => {
			if (n.type === 'text') return marked(n.text ?? '', n.marks ?? []);
			if (n.type === 'hardBreak') return '  \n';
			if (n.type === 'pageLink') {
				const id = String(n.attrs?.pageId ?? '');
				const t = page.links[id];
				// a target the viewer cannot open is never named: "Unavailable page", not its hidden title
				return t ? `[[${t.title || 'Untitled'}]]` : 'Unavailable page';
			}
			if (n.type === 'image') return `![${cell(String(n.attrs?.alt ?? ''))}](${String(n.attrs?.src ?? '')})`;
			return inline(n.content, page);
		})
		.join('');
}

/** a list (bullet, ordered or task) at `depth`; nested lists are indented four spaces */
function list(node: Node, page: PageDTO, depth = 0): string {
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
			const body = item.content ?? [];
			const first = body[0];
			const head =
				first && first.type === 'paragraph'
					? inline(first.content, page)
					: first && first.type !== 'bulletList' && first.type !== 'orderedList' && first.type !== 'taskList'
						? plainText([first])
						: '';
			const lines = [`${pad}${marker} ${head}`.trimEnd()];
			for (const child of body.slice(first && first.type === 'paragraph' ? 1 : 0)) {
				if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList')
					lines.push(list(child, page, depth + 1));
				else lines.push(`${pad}    ${plainText([child])}`.trimEnd());
			}
			return lines.join('\n');
		})
		.join('\n');
}

function table(node: Node, page: PageDTO): string {
	const rows = (node.content ?? []).filter((r) => r.type === 'tableRow');
	if (!rows.length) return '';
	const out = rows.map((r) => {
		// #603: every paragraph of a cell is kept, one <br> apart (the importer reads <br> as a hard break)
		const cells = (r.content ?? []).map((c) =>
			cell((c.content ?? []).map((x) => inline(x.content, page)).join('<br>')),
		);
		return `| ${cells.join(' | ')} |`;
	});
	const width = Math.max(...rows.map((r) => (r.content ?? []).length));
	const head = out[0];
	if (!head) return '';
	out.splice(1, 0, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
	return out.join('\n');
}

function databaseSnapshot(id: string, dbOf: (dbId: string) => DatabaseDTO | null): string {
	const d = dbOf(id);
	if (!d) return 'Database unavailable.';
	const title = d.props.find((p) => p.type === 'title');
	// every property in position order, title first (D-V4-44)
	const props = title ? [title, ...d.props.filter((p) => p.id !== title.id)] : d.props;
	const names = props.map((p) => cell(p.name));
	const lines = [
		`## ${d.title || 'Untitled database'}`,
		`| ${names.join(' | ')} |`,
		`| ${props.map(() => '---').join(' | ')} |`,
		...d.rows.map((r) => {
			const cells = props.map((p) => cell(asText(p.type, r.values[p.id] ?? null, p.config)));
			return `| ${cells.join(' | ')} |`;
		}),
	];
	if (d.rows.length < d.total) lines.push('', `Showing ${d.rows.length} of ${d.total}`);
	return lines.join('\n');
}

function blocks(
	nodes: Node[] | undefined,
	page: PageDTO,
	dbOf: (dbId: string) => DatabaseDTO | null,
): string[] {
	const out: string[] = [];
	for (const n of nodes ?? []) {
		switch (n.type) {
			case 'paragraph': {
				const text = inline(n.content, page);
				// #637: a paragraph that starts with # (also after a line break) would re-import as a page boundary
				if (text.trim()) out.push(text.replace(/(^|\n)#/g, '$1\\#'));
				break;
			}
			case 'heading': {
				const level = Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 3);
				const text = inline(n.content, page);
				if (text.trim()) out.push(`${'#'.repeat(level)} ${text}`);
				break;
			}
			case 'bulletList':
			case 'orderedList':
			case 'taskList': {
				const text = list(n, page);
				if (text.trim()) out.push(text);
				break;
			}
			case 'blockquote': {
				const body = blocks(n.content, page, dbOf).join('\n\n');
				out.push(
					body
						? body
								.split('\n')
								.map((l) => `> ${l}`.trimEnd())
								.join('\n')
						: '>',
				);
				break;
			}
			case 'codeBlock': {
				const lang = typeof n.attrs?.language === 'string' ? n.attrs.language : '';
				const code = plainText(n.content);
				// #574: the fence must be longer than any backtick run inside the code
				const runs = code.match(/`+/g) ?? [];
				const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
				out.push(`${fence}${lang}\n${code}\n${fence}`);
				break;
			}
			case 'horizontalRule':
				out.push('---');
				break;
			case 'table': {
				const text = table(n, page);
				if (text) out.push(text);
				break;
			}
			case 'callout': {
				const keyword = TONE_KEYWORD[String(n.attrs?.tone ?? 'yellow')] ?? 'warning';
				const body = blocks(n.content, page, dbOf).join('\n\n');
				out.push(
					[`> [!${keyword}]`, ...body.split('\n').map((l) => `> ${l}`.trimEnd())].join('\n').trimEnd(),
				);
				break;
			}
			case 'toggle': {
				const summary = inline(n.content?.[0]?.content, page) || 'Details';
				const body = blocks(n.content?.slice(1), page, dbOf).join('\n\n');
				// a toggle exports closed: its open state is not represented (D-V4-44)
				out.push(`<details>\n<summary>${summary}</summary>${body ? `\n\n${body}` : ''}\n</details>`);
				break;
			}
			case 'database':
				out.push(databaseSnapshot(String(n.attrs?.databaseId ?? ''), dbOf));
				break;
			case 'columns': {
				for (const col of n.content ?? []) {
					if (col.type === 'column') out.push(...blocks(col.content, page, dbOf));
					else out.push(...blocks([col], page, dbOf));
				}
				break;
			}
			case 'column':
				out.push(...blocks(n.content, page, dbOf));
				break;
			case 'toc':
				break; // no content of its own
			default: {
				const text = n.type === 'text' ? (n.text ?? '') : plainText(n.content);
				if (text.trim()) out.push(text);
			}
		}
	}
	return out;
}

/** the page body (no title line: the file name carries it, D-V4-44) */
export function pageToMarkdown(page: PageDTO, dbOf: (dbId: string) => DatabaseDTO | null): string {
	return blocks(page.doc.content as Node[], page, dbOf).join('\n\n');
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
	const section = (page: PageDTO) => {
		const body = pageToMarkdown(page, dbOf);
		return `# ${page.title || 'Untitled'}${body ? `\n\n${body}` : ''}`;
	};
	const root = pages.get(ownerId, id, false, viewer);
	let hasColumns = hasColumnsNode(root.doc.content);
	const parts = [pageToMarkdown(root, dbOf)]; // no `# source title`: the file name carries it
	for (const childId of pages.descendants(ownerId, id)) {
		if (!level('page', viewer, childId)) continue; // a descendant the viewer cannot open is left out
		const child = pages.get(ownerId, childId, false, viewer);
		if (hasColumnsNode(child.doc.content)) hasColumns = true;
		parts.push(section(child));
	}
	return { name: exportName(root.title), body: `${parts.filter(Boolean).join('\n\n')}\n`, hasColumns };
}
