// Pages (FEATURES §6, DESIGN §5–6, ADR-002/003). Owner-scoped. A page = metadata row + one page_blocks row per
// top-level editor node. Save = replace the page's blocks in one transaction (ADR-003 fallback: no stable block ids
// needed), then rebuild page_links + the search index in the same transaction.
import { z } from 'zod';
import { handle, txImmediate } from '../db';
import { newId } from '../crypto';
import { ApiFail, bad, notFound } from '../http';
import * as fts from '../search';
import * as attachments from '../attachments';
import { accessOf, level } from './shares';
import { recalcOwner, hasOpenTodoReminders, pageTodoReminders, syncPageTodos } from '../reminders';
import { undoable, type Target, type UndoRef } from '../undo';
import { NODE_ID } from '$lib/block-ids';
import {
	docBytes,
	HEADING_LEVELS,
	IMAGE_SRC,
	MAX_DOC_BYTES,
	PAGE_TOO_BIG,
	PAGE_TOO_DEEP,
	PAGE_TOO_MANY_BLOCKS,
	SAFE_HREF,
	safeRel,
	safeTarget,
} from '$lib/page-rules';
import { nowUtcIso } from '$lib/time';
import type { PageDTO, PageNode, BacklinkDTO } from '$lib/types';

export const MAX_PINS = 3;
export const TRASH_DAYS = 30; // D-18
export const SUGGEST_DAYS = 90; // PG-1b
/** card 27 (Markdown import) measures each page against the same cap a normal save enforces */
export { MAX_DOC_BYTES };
/** the most direct blocks under `doc` and `column` one page may hold */
export const MAX_BLOCKS = 5000;

const db = () => handle().sqlite;
type Row = { id: string; owner_id: string; parent_page_id: string | null; title: string; icon: string | null; cover_attachment_id: string | null; is_template: number; position: number; archived_at: string | null; archived_batch: string | null; last_opened_at: string | null; deleted_at: string | null; deleted_batch: string | null; created_at: string; updated_at: string; revision: number }; // prettier-ignore

const row = (ownerId: string, id: string): Row | undefined =>
	db().prepare(`SELECT * FROM pages WHERE id = ? AND owner_id = ?`).get(id, ownerId) as Row | undefined;
/** live (not trashed) page of mine, archived ones included: links + graph must still open them */
const own = (ownerId: string, id: string): Row => {
	const r = row(ownerId, id);
	if (!r || r.deleted_at) notFound();
	return r as Row;
};

/** live (non-trashed) page count for an owner, excluding database record pages (Settings › Features confirmation) */
export function countLive(ownerId: string): number {
	return (
		db()
			.prepare(
				`SELECT count(*) AS c FROM pages WHERE owner_id = ? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM database_records r WHERE r.page_id = pages.id)`,
			)
			.get(ownerId) as { c: number }
	).c;
}

/** sidebar tree: live, not archived, never a template (card 22, D-V4-34) */
export function tree(ownerId: string): PageNode[] {
	return (
		db()
			.prepare(`SELECT id, parent_page_id, title, icon FROM pages WHERE owner_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND is_template = 0 AND NOT EXISTS (SELECT 1 FROM database_records r WHERE r.page_id = pages.id) ORDER BY position`)
			.all(ownerId) as { id: string; parent_page_id: string | null; title: string; icon: string | null }[]
	).map((r) => ({ id: r.id, parentId: r.parent_page_id, title: r.title, icon: r.icon })); // prettier-ignore
}

/** card 22: my live templates, for New page ▾ / Add sheet › Page (never in the tree or Recents).
 *  A database record's page can never be a template, so the picker leaves those out too. */
export function listTemplates(ownerId: string): { id: string; title: string; icon: string | null }[] {
	return db()
		.prepare(`SELECT id, title, icon FROM pages WHERE owner_id = ? AND is_template = 1 AND deleted_at IS NULL AND archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM database_records r WHERE r.page_id = pages.id) ORDER BY position`)
		.all(ownerId) as { id: string; title: string; icon: string | null }[]; // prettier-ignore
}

/** live siblings under a parent in position order, templates included (a copy sits directly below its source
 *  even when the sidebar hides the source, card 22 review). */
export function siblingIds(ownerId: string, parentId: string | null): string[] {
	return (
		db()
			.prepare(`SELECT id FROM pages WHERE owner_id = ? AND parent_page_id IS ? AND deleted_at IS NULL ORDER BY position`)
			.all(ownerId, parentId) as { id: string }[]
	).map((r) => r.id); // prettier-ignore
}

/** last opened live pages (phone All pages · Recent, and the `[[` picker with n = 10, DESIGN §2.4).
 * `exclude` leaves one page out: the picker never offers the page being edited (D-V4-56). */
export function recent(
	ownerId: string,
	n = 5,
	exclude: string | null = null,
): { id: string; title: string; icon: string | null; parent: string | null; lastOpenedAt: string }[] {
	return db()
		.prepare(`SELECT p.id, p.title, p.icon, par.title AS parent, p.last_opened_at AS lastOpenedAt FROM pages p LEFT JOIN pages par ON par.id = p.parent_page_id AND par.deleted_at IS NULL WHERE p.owner_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.is_template = 0 AND p.last_opened_at IS NOT NULL AND p.id != ? AND NOT EXISTS (SELECT 1 FROM database_records r WHERE r.page_id = p.id) ORDER BY p.last_opened_at DESC LIMIT ?`)
		.all(ownerId, exclude ?? '', n) as { id: string; title: string; icon: string | null; parent: string | null; lastOpenedAt: string }[]; // prettier-ignore
}

/** ids of a page and everything under it (live rows) */
function subtree(ownerId: string, id: string): string[] {
	return (
		db()
			.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN t ON p.parent_page_id = t.id WHERE p.owner_id = ? AND p.deleted_at IS NULL) SELECT id FROM t`)
			.all(id, ownerId) as { id: string }[]
	).map((r) => r.id); // prettier-ignore
}

/** card 28 (Markdown export): live descendants of a page, depth-first in sibling position order (parent before child).
 *  A database record page is not a page to export, so it is left out exactly like `tree` */
export function descendants(ownerId: string, id: string): string[] {
	const kids = db().prepare(`SELECT id FROM pages WHERE owner_id = ? AND parent_page_id = ? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM database_records r WHERE r.page_id = pages.id) ORDER BY position`); // prettier-ignore
	const out: string[] = [];
	const walk = (parent: string) => {
		for (const r of kids.all(ownerId, parent) as { id: string }[]) {
			out.push(r.id);
			walk(r.id);
		}
	};
	walk(id);
	return out;
}

/** card 28: the descendants the viewer can open (the export label asks whether there are any; D-V4-44) */
export function exportDescendants(ownerId: string, id: string, viewer: string): string[] {
	return descendants(ownerId, id).filter((p) => !!level('page', viewer, p));
}

// ---------- read ----------
type Stored = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: unknown[]; content?: Stored[] }; // prettier-ignore
const NEEDS_BLOCK = ['blockquote', 'callout', 'column', 'tableCell', 'tableHeader'];
const NEEDS_PARAGRAPH_FIRST = ['listItem', 'taskItem', 'toggle'];
/** #775 #839: older versions stored empty texts, empty containers and headings under H3, which the editor cannot hold */
function heal(n: Stored): Stored {
	if (n.type === 'heading' && n.attrs && Number(n.attrs.level) > 3) n.attrs.level = 3;
	if (n.content) n.content = n.content.filter((c) => c.type !== 'text' || c.text !== '').map(heal);
	const type = n.type ?? '';
	if (
		(NEEDS_BLOCK.includes(type) && !n.content?.length) ||
		(NEEDS_PARAGRAPH_FIRST.includes(type) && n.content?.[0]?.type !== 'paragraph')
	)
		n.content = [{ type: 'paragraph' }, ...(n.content ?? [])];
	return n;
}

/** #851: an old Image block whose file is not a picture is read as a File block, what the editor inserts for a file.
 *  Only a file this page already makes readable to its viewers: no other name is ever shown. */
function filesAsLinks(pageId: string, doc: Stored): void {
	const ids = [...imagesIn(doc)];
	if (!ids.length) return;
	const rows = db().prepare(`SELECT a.id, a.original_name AS name FROM attachments a JOIN attachment_refs r ON r.attachment_id = a.id AND r.source_type = 'page_block' AND r.source_id = ? WHERE a.status = 'ready' AND a.deleted_at IS NULL AND a.id IN (${ids.map(() => '?').join(',')})`).all(pageId, ...ids) as { id: string; name: string }[]; // prettier-ignore
	const files = new Map(rows.filter((f) => !attachments.isInlineName(f.name)).map((f) => [f.id, f.name]));
	const walk = (n: Stored): Stored => {
		const id = n.type === 'image' ? String(n.attrs?.src).replace('/api/attachments/', '') : '';
		const name = files.get(id);
		if (name !== undefined) {
			const link = { type: 'link', attrs: { href: `/api/attachments/${id}`, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } }; // prettier-ignore
			return {
				type: 'paragraph',
				...(n.attrs?.id ? { attrs: { id: n.attrs.id } } : {}),
				content: [{ type: 'text', text: `📎 ${name}`, marks: [link] }],
			};
		}
		if (n.content) n.content = n.content.map(walk);
		return n;
	};
	walk(doc);
}

/** viewer = who is looking (default: the owner). A shared viewer only sees crumbs + link titles they could open. */
export function get(ownerId: string, id: string, opened = true, viewer = ownerId): PageDTO {
	const r = own(ownerId, id);
	const sees = (p: string) => viewer === ownerId || !!accessOf('page', viewer, p);
	if (opened && viewer === ownerId)
		db().prepare(`UPDATE pages SET last_opened_at = ? WHERE id = ?`).run(nowUtcIso(), id);
	const blocks = db().prepare(`SELECT content_json FROM page_blocks WHERE page_id = ? ORDER BY position`).all(id) as { content_json: string }[]; // prettier-ignore
	const doc = {
		type: 'doc' as const,
		content: blocks.map((b) => heal(JSON.parse(b.content_json) as Stored)) as unknown[],
	};
	filesAsLinks(id, doc as Stored);
	// breadcrumbs: parents up to the root
	const crumbs: { id: string; title: string }[] = [];
	for (let p = r.parent_page_id, n = 0; p && n < 50; n++) {
		const pr = row(ownerId, p);
		if (!pr || pr.deleted_at || !sees(pr.id)) break;
		crumbs.unshift({ id: pr.id, title: pr.title });
		p = pr.parent_page_id;
	}
	// titles for internal links, resolved now (renames show at once). Unknown / inaccessible / trashed = unavailable.
	// card 17 fix: a link the viewer can open resolves by its real title even when someone else owns it (a copy of a
	// page shared with me keeps its link to the source), never an id the viewer cannot open.
	const targets = linksIn(doc);
	const links: PageDTO['links'] = {};
	for (const t of targets) {
		const a = level('page', viewer, t);
		const tr = a ? row(a.ownerId, t) : undefined;
		links[t] = tr && !tr.deleted_at ? { title: tr.title, icon: tr.icon, archived: !!tr.archived_at } : null;
	}
	return {
		id: r.id,
		parentId: r.parent_page_id && sees(r.parent_page_id) ? r.parent_page_id : null,
		title: r.title,
		icon: r.icon,
		coverAttachmentId: r.cover_attachment_id,
		isTemplate: !!r.is_template,
		archived: !!r.archived_at,
		revision: r.revision,
		updatedAt: r.updated_at,
		createdAt: r.created_at,
		doc,
		crumbs,
		links,
		pinned: !!db().prepare(`SELECT 1 FROM page_shortcuts WHERE user_id = ? AND page_id = ?`).get(viewer, id),
		access: accessOf('page', viewer, id) ?? 'view',
	};
}

// ---------- doc validation (DESIGN §6: only known schemas) ----------
const NODES: Record<string, string[]> = {
	doc: [],
	paragraph: ['textAlign'],
	heading: ['level', 'textAlign'],
	bulletList: [],
	orderedList: ['start', 'type'],
	listItem: [],
	taskList: [],
	taskItem: ['checked'],
	horizontalRule: [],
	blockquote: [],
	codeBlock: ['language'],
	hardBreak: [],
	table: [],
	tableRow: [],
	tableCell: ['colspan', 'rowspan', 'colwidth', 'align'],
	tableHeader: ['colspan', 'rowspan', 'colwidth', 'align'],
	image: ['src', 'alt', 'title', 'width', 'height'],
	pageLink: ['pageId'],
	database: ['databaseId'],
	callout: ['emoji', 'tone'],
	toggle: ['open'],
	columns: [],
	column: [],
	toc: [],
	text: [],
};
const MARKS: Record<string, string[]> = {
	bold: [],
	italic: [],
	underline: [],
	strike: [],
	code: [],
	link: ['href', 'target', 'rel', 'class', 'title'],
};
function check(n: unknown, depth: number, parentType = '', count = { blocks: 0 }): void {
	if (depth > 40) bad(PAGE_TOO_DEEP);
	if (!n || typeof n !== 'object' || Array.isArray(n)) bad('bad block');
	const node = n as { type?: unknown; attrs?: Record<string, unknown>; content?: unknown; marks?: unknown; text?: unknown };
	const allowed = typeof node.type === 'string' && Object.hasOwn(NODES, node.type) ? NODES[node.type] : undefined;
	if (!allowed) bad(`unknown block type: ${String(node.type).slice(0, 30)}`);
	if (parentType === 'doc' || parentType === 'column') {
		count.blocks++;
		if (count.blocks > MAX_BLOCKS) bad(PAGE_TOO_MANY_BLOCKS);
	}
	for (const [k, v] of Object.entries(node.attrs ?? {})) {
		// card 30 (D-V4-46): a compact block id on any block (top-level and task items); page TODO ids fit max 40
		if (k === 'id') {
			if (v !== null && (typeof v !== 'string' || !NODE_ID.test(v))) bad('bad block id');
			continue;
		}
		if (!allowed?.includes(k)) bad(`unknown attribute ${k}`);
		if (v !== null && !['string', 'number', 'boolean'].includes(typeof v) && !(k === 'colwidth' && Array.isArray(v))) bad('bad attribute');
	}
	if (node.type === 'image') {
		const { src, alt } = node.attrs ?? {};
		if (typeof src !== 'string' || !IMAGE_SRC.test(src)) bad('Images must be uploaded files.');
		if (typeof alt !== 'string' || !alt.trim()) bad('Images need alt text.', 'alt_required');
	}
	if (node.type === 'pageLink' && !/^pg_[0-9a-z]+$/.test(String(node.attrs?.pageId ?? ''))) bad('bad page link');
	if (node.type === 'database' && !/^pdb_[0-9a-z]+$/.test(String(node.attrs?.databaseId ?? ''))) bad('bad database'); // the viewer's browser fetches /api/databases/<id>
	if (node.type === 'heading') {
		const level = node.attrs?.level;
		if (level !== undefined && !HEADING_LEVELS.includes(level as number)) bad('bad heading level');
	}
	// card 18: a callout is four tones + one emoji, a toggle's open state is a boolean, a TOC carries no attrs
	if (node.type === 'callout') {
		const { emoji, tone } = node.attrs ?? {};
		if (emoji !== undefined && typeof emoji !== 'string') bad('bad callout');
		if (tone !== undefined && !['grey', 'blue', 'yellow', 'red'].includes(String(tone))) bad('bad callout');
	}
	if (node.type === 'toggle' && node.attrs && 'open' in node.attrs && typeof node.attrs.open !== 'boolean') bad('bad toggle');
	if (node.type === 'columns') {
		if (depth !== 1 || parentType !== 'doc') bad('Columns can only be at the top level of a page.');
		if (!Array.isArray(node.content) || node.content.length < 2 || node.content.length > 3)
			bad('Columns must have 2 or 3 columns.');
		for (const c of node.content as unknown[]) {
			if (!c || typeof c !== 'object' || Array.isArray(c) || (c as { type?: unknown }).type !== 'column')
				bad('Columns may only contain column blocks.');
		}
	}
	if (node.type === 'column' && parentType !== 'columns') bad('Column must be inside columns.');
	if (node.type === 'text' && typeof node.text !== 'string') bad('bad text');
	if (node.marks !== undefined) {
		if (!Array.isArray(node.marks)) bad('bad marks');
		for (const m of node.marks as { type?: string; attrs?: Record<string, unknown> }[]) {
			const mt = m && typeof m === 'object' && !Array.isArray(m) && typeof m.type === 'string' ? m.type : '';
			const ma = Object.hasOwn(MARKS, mt) ? MARKS[mt] : undefined;
			if (!ma) bad(`unknown mark: ${String(m?.type).slice(0, 20)}`);
			for (const k of Object.keys(m.attrs ?? {})) if (!ma?.includes(k)) bad(`unknown attribute ${k}`);
			if (m.type === 'link') {
				if (!SAFE_HREF.test(String(m.attrs?.href ?? ''))) bad('Links must start with http(s):// or mailto:.', 'bad_link');
				// stored values beat the editor's defaults
				const { target, rel, class: cls } = m.attrs ?? {};
				if (!safeTarget(target) || !safeRel(rel) || (cls ?? null) !== null) bad('bad link');
			}
		}
	}
	if (node.content !== undefined) {
		if (!Array.isArray(node.content)) bad('bad content');
		for (const c of node.content as unknown[]) check(c, depth + 1, String(node.type), count);
	}
} // prettier-ignore

function linksIn(n: unknown, out = new Set<string>()): Set<string> {
	if (!n || typeof n !== 'object') return out;
	const node = n as { type?: string; attrs?: { pageId?: string }; content?: unknown[] };
	if (node.type === 'pageLink' && node.attrs?.pageId) out.add(node.attrs.pageId);
	for (const c of node.content ?? []) linksIn(c, out);
	return out;
}

/** #851: the file ids shown by image blocks */
function imagesIn(n: unknown, out = new Set<string>()): Set<string> {
	const node = n as { type?: string; attrs?: { src?: unknown }; content?: unknown[] } | null;
	if (node?.type === 'image') out.add(String(node.attrs?.src).replace('/api/attachments/', ''));
	for (const c of node?.content ?? []) imagesIn(c, out);
	return out;
}

/** #851: a new image block must show a picture. One the stored page already has stays, so old pages can be saved.
 *  Only files the actor could attach are judged: another person's id answers the same whatever it is. */
function checkImages(pageId: string, doc: unknown, actor: string): void {
	const added = [...imagesIn(doc)];
	if (!added.length) return;
	const rows = db().prepare(`SELECT content_json FROM page_blocks WHERE page_id = ?`).all(pageId) as { content_json: string }[]; // prettier-ignore
	const stored = imagesIn({ content: rows.map((r) => JSON.parse(r.content_json) as unknown) });
	const file = db().prepare(`SELECT original_name AS name FROM attachments WHERE id = ? AND (owner_id = ? OR id IN (SELECT attachment_id FROM attachment_refs WHERE source_type = 'page_block' AND source_id = ?))`); // prettier-ignore
	for (const a of added) {
		if (stored.has(a)) continue;
		const f = file.get(a, actor, pageId) as { name: string } | undefined;
		if (f && !attachments.isInlineName(f.name)) bad('Images must be PNG, JPG, GIF or WebP.', 'bad_image');
	}
}

/** card 27: a produced document is checked before anything is written, the same way a normal save checks it */
export const checkDoc = (doc: unknown): void => check(doc, 0);

// ---------- write ----------
export const createSchema = z
	.object({ parentId: z.string().max(40).nullable().default(null), title: z.string().max(300).default('') })
	.strict();
export const patchSchema = z
	.object({
		title: z.string().max(300),
		icon: z.string().max(8).nullable(),
		/** card 31: an attachment id (inline image) or null to remove the cover */
		coverAttachmentId: z.string().max(40).nullable(),
		doc: z
			.object({
				type: z.literal('doc'),
				content: z.array(z.unknown()).max(MAX_BLOCKS, PAGE_TOO_MANY_BLOCKS),
			})
			.passthrough(),
		/** the editor that wrote `doc` can hold columns: an older one shows such a page empty (see `hasColumns`) */
		columns: z.literal(true),
		/** optimistic lock (409 on mismatch, DESIGN §18) */
		revision: z.number().int(),
		/** the title a rename was based on (checked for record pages, which the table renames too) */
		titleWas: z.string().max(10_000),
		/** #575: client focus-session id so pauses while typing a title coalesce into one undo entry */
		editSession: z.string().max(64),
	})
	.partial()
	.strict();

/** the stored page holds columns, which an editor from before 4.3 would show, and save, as nothing */
export const hasColumns = (id: string): boolean =>
	!!db().prepare(`SELECT 1 FROM page_blocks WHERE page_id = ? AND block_type = 'columns' LIMIT 1`).get(id);

const maxChildPos = (ownerId: string, parentId: string | null) =>
	((db().prepare(`SELECT max(position) AS m FROM pages WHERE owner_id = ? AND parent_page_id IS ?`).get(ownerId, parentId) as { m: number | null }).m ?? 0) + 1; // prettier-ignore

export function reindex(ownerId: string, id: string) {
	const r = row(ownerId, id);
	if (!r || r.deleted_at) {
		fts.unindex('page', id);
		return;
	}
	const blocks = db().prepare(`SELECT content_json FROM page_blocks WHERE page_id = ? ORDER BY position`).all(id) as { content_json: string }[]; // prettier-ignore
	fts.index(
		ownerId,
		'page',
		id,
		r.title,
		blocks.map((b) => fts.textOf(JSON.parse(b.content_json))).join(' '),
		!!r.archived_at,
	);
}

export function create(ownerId: string, p: z.infer<typeof createSchema>): PageDTO {
	return txImmediate(() => {
		if (p.parentId) {
			const par = own(ownerId, p.parentId);
			if (par.archived_at) bad('Restore the parent page first.');
		}
		const id = newId('pg');
		const now = nowUtcIso();
		db()
			.prepare(`INSERT INTO pages (id, owner_id, parent_page_id, title, position, created_at, updated_at, created_by, updated_by, last_opened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.run(id, ownerId, p.parentId, p.title, maxChildPos(ownerId, p.parentId), now, now, ownerId, ownerId, now); // prettier-ignore
		reindex(ownerId, id);
		return get(ownerId, id, false);
	});
}

/** card 30: a save from a client that never learned block ids must not look like "every to-do was deleted" */
function hasAnyBlockId(n: unknown): boolean {
	if (!n || typeof n !== 'object') return false;
	const node = n as { attrs?: { id?: unknown }; content?: unknown[] };
	if (typeof node.attrs?.id === 'string' && NODE_ID.test(node.attrs.id)) return true;
	return (node.content ?? []).some(hasAnyBlockId);
}

/** card 30: the task items in a saved doc, keyed by block id -> checked */
function todoState(doc: { content?: unknown[] }): Map<string, boolean> {
	const out = new Map<string, boolean>();
	const walk = (n: unknown) => {
		if (!n || typeof n !== 'object') return;
		const node = n as { type?: string; attrs?: { id?: unknown; checked?: unknown }; content?: unknown[] };
		if (node.type === 'taskItem' && typeof node.attrs?.id === 'string')
			out.set(node.attrs.id, !!node.attrs.checked);
		for (const c of node.content ?? []) walk(c);
	};
	walk(doc);
	return out;
}

/** card 30: the saved top-level blocks as a doc, for the old tick state */
function savedTodoState(id: string): Map<string, boolean> {
	const rows = db().prepare(`SELECT content_json FROM page_blocks WHERE page_id = ? ORDER BY position`).all(id) as { content_json: string }[]; // prettier-ignore
	return todoState({ content: rows.map((r) => JSON.parse(r.content_json)) });
}

type SaveResult = {
	page: PageDTO;
	undo?: UndoRef;
	todoCancelled?: string[];
	/** the page's to-do reminders, sent when a save switched some back on */
	todoReminders?: ReturnType<typeof pageTodoReminders>;
};

/** actor = who saves (owner, or someone with an edit share) */
function save(
	ownerId: string,
	id: string,
	p: z.infer<typeof patchSchema>,
	actor = ownerId,
	journalTodo = true,
): SaveResult {
	if (p.doc) {
		check(p.doc, 0); // first: it bounds the depth docBytes walks
		if (docBytes(p.doc) > MAX_DOC_BYTES) bad(PAGE_TOO_BIG, 'too_large');
	}
	return txImmediate(() => {
		const cur = own(ownerId, id);
		if (p.revision !== undefined && p.revision !== cur.revision)
			throw new ApiFail(
				409,
				'conflict',
				'This page changed somewhere else. Your text is kept: copy it, then reload.',
			);
		const now = nowUtcIso();
		// card 30 C4/C5: only a current-client save with to-do reminders to settle needs the diff; a doc with no
		// block ids at all is a stale client, not "every to-do was deleted"
		const canDiff = !!p.doc && hasAnyBlockId(p.doc) && hasOpenTodoReminders(ownerId, id);
		const todoBefore = canDiff ? savedTodoState(id) : new Map<string, boolean>();
		// card 31: a cover is an inline image owned by the actor or already on this page; undefined = not touched
		let cover: { id: string; owner: string } | null | undefined;
		if (p.coverAttachmentId !== undefined) {
			if (p.coverAttachmentId === null) cover = null;
			else {
				const att = db()
					.prepare(`SELECT owner_id, status, deleted_at, original_name FROM attachments WHERE id = ?`)
					.get(p.coverAttachmentId) as
					{ owner_id: string; status: string; deleted_at: string | null; original_name: string } | undefined;
				if (!att) throw new ApiFail(404, 'not_found', 'Not found');
				if (att.status !== 'ready' || att.deleted_at) throw new ApiFail(404, 'not_found', 'Not found');
				// access first: a foreign non-image id must look exactly like a foreign image (404, never 400)
				const onPage = !!db()
					.prepare(
						`SELECT 1 FROM attachment_refs WHERE attachment_id = ? AND source_id = ? AND source_type IN ('page_block', 'page_cover') LIMIT 1`,
					)
					.get(p.coverAttachmentId, id);
				if (att.owner_id !== actor && !onPage) throw new ApiFail(404, 'not_found', 'Not found');
				if (!attachments.isInlineName(att.original_name))
					throw new ApiFail(400, 'bad_cover', 'Covers must be PNG, JPG, GIF or WebP.');
				cover = { id: p.coverAttachmentId, owner: att.owner_id };
			}
		}
		if (p.doc) {
			checkImages(id, p.doc, actor);
			db().prepare(`DELETE FROM page_blocks WHERE page_id = ?`).run(id);
			db().prepare(`DELETE FROM page_links WHERE source_page_id = ?`).run(id);
			const ins = db().prepare(`INSERT INTO page_blocks (id, page_id, block_type, position, content_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`); // prettier-ignore
			const link = db().prepare(`INSERT OR IGNORE INTO page_links (id, source_page_id, target_page_id, source_block_id, created_at) VALUES (?, ?, ?, ?, ?)`); // prettier-ignore
			(p.doc.content as { type: string }[]).forEach((node, i) => {
				const bid = newId('pbl');
				ins.run(bid, id, node.type, i, JSON.stringify(node), now, now, actor);
				// projection: only links to my own live pages (never reveals or stores anyone else's ids)
				for (const t of linksIn(node)) {
					if (t === id) continue;
					const tr = row(ownerId, t);
					if (tr && !tr.deleted_at) link.run(newId('plk'), id, t, bid, now);
				}
			});
			// files in the doc are referenced by the page: kept from GC, readable by whoever can read the page
			// whoever saves adds their own files and keeps every file this page already had (#179: the owner saving
			// keeps an editor's image). Never other people's files: a ref makes a file readable to everyone on the page.
			const had = new Set((db().prepare(`SELECT attachment_id AS a FROM attachment_refs WHERE source_type = 'page_block' AND source_id = ?`).all(id) as { a: string }[]).map((r) => r.a)); // prettier-ignore
			const ownedBy = db().prepare(`SELECT owner_id AS o FROM attachments WHERE id = ?`);
			const ownerOf = (a: string) => (ownedBy.get(a) as { o: string } | undefined)?.o ?? '';
			const atts = [...new Set(JSON.stringify(p.doc).match(/att_[0-9a-z]{16}/g) ?? [])].filter((a) => had.has(a) || ownerOf(a) === actor); // prettier-ignore
			attachments.syncRefs('page_block', id, ownerId, atts, atts.map(ownerOf));
		}
		if (cover !== undefined) {
			if (cover) attachments.syncRefs('page_cover', id, ownerId, [cover.id], [cover.owner]);
			else attachments.dropRefs('page_cover', id);
		}
		const set: string[] = ['updated_at = @now', 'updated_by = @me', 'revision = revision + 1'];
		if (p.title !== undefined) set.push('title = @title');
		if (p.icon !== undefined) set.push('icon = @icon');
		if (cover !== undefined) set.push('cover_attachment_id = @cover');
		db().prepare(`UPDATE pages SET ${set.join(', ')} WHERE id = @id`).run({ now, me: actor, title: p.title ?? null, icon: p.icon ?? null, cover: cover ? cover.id : null, id }); // prettier-ignore
		reindex(ownerId, id);
		// card 30 C4/C5: the saved doc decides which page to-do reminders survive
		const todo =
			canDiff && p.doc
				? syncPageTodos(ownerId, id, todoState(p.doc), todoBefore, actor, journalTodo)
				: { cancelled: [], restored: false };
		return {
			todoReminders: todo.restored && actor === ownerId ? pageTodoReminders(ownerId, id) : undefined,
			page: get(ownerId, id, false, actor),
			undo: todo.undo,
			todoCancelled: todo.cancelled.length ? todo.cancelled : undefined,
		};
	});
}

export function update(
	ownerId: string,
	id: string,
	p: z.infer<typeof patchSchema>,
	actor = ownerId,
): PageDTO {
	// an internal caller cannot show the tick toast, so no reminder undo entry may be left behind
	return save(ownerId, id, p, actor, false).page;
}

/** card 30: a page save that also settles the page's to-do reminders (tick undo + chips) */
export function updateWithTodoReminders(
	ownerId: string,
	id: string,
	p: z.infer<typeof patchSchema>,
	actor = ownerId,
): SaveResult {
	return save(ownerId, id, p, actor);
}

/**
 * Card 31 (D-V4-22 special case): the cover is one journaled mutation over the pages row and its `page_cover` ref;
 * the undo keeps the page's current `revision` (withoutVolatile) so the open editor's next save is not a 409.
 */
export function setCover(
	ownerId: string,
	id: string,
	p: z.infer<typeof patchSchema> & { coverAttachmentId: string | null },
	actor = ownerId,
): { page: PageDTO; undo: UndoRef } {
	const prev = get(ownerId, id, false).coverAttachmentId;
	const oldRef = attachments.refId('page_cover', id);
	const targets: Target[] = [{ t: 'pages', id }];
	if (oldRef) targets.push({ t: 'attachment_refs', id: oldRef });
	const label = p.coverAttachmentId === null ? 'Cover removed' : prev ? 'Cover changed' : 'Cover set';
	const r = undoable(actor, label, targets, () => {
		const page = update(ownerId, id, p, actor);
		const newRef = attachments.refId('page_cover', id);
		return {
			result: page,
			created: newRef && newRef !== oldRef ? [{ t: 'attachment_refs' as const, id: newRef }] : [],
		};
	});
	return { page: r.result, undo: r.undo };
}

/** move under a new parent (null = root), placed above `before` or at the end. No self-parent, no move under a descendant. */
export function move(
	ownerId: string,
	id: string,
	parentId: string | null,
	before: string | null = null,
): void {
	txImmediate(() => {
		own(ownerId, id);
		if (parentId) {
			if (subtree(ownerId, id).includes(parentId))
				bad("A page can't go inside itself or its own subpages.", 'cycle');
			if (own(ownerId, parentId).archived_at) bad('Restore that page first.');
		}
		let pos: number;
		if (before) {
			const b = own(ownerId, before);
			if (b.parent_page_id !== parentId) bad('before must be a sibling');
			const prev = (db().prepare(`SELECT max(position) AS p FROM pages WHERE owner_id = ? AND parent_page_id IS ? AND position < ? AND id <> ?`).get(ownerId, parentId, b.position, id) as { p: number | null }).p; // prettier-ignore
			pos = prev === null ? b.position - 1 : (prev + b.position) / 2;
		} else pos = maxChildPos(ownerId, parentId);
		db()
			.prepare(`UPDATE pages SET parent_page_id = ?, position = ?, updated_at = ? WHERE id = ?`)
			.run(parentId, pos, nowUtcIso(), id);
	});
}

/** card 22 (D-V4-34): flip the template flag. Archived pages and database record pages are refused (the row is
 *  hidden there too, like Duplicate); turning one on removes its header pins (say so in the toast). The journal
 *  restores the flag only (D-V4-23 precedent for pins), `revision` is not bumped so open editors keep saving. */
export function setTemplate(ownerId: string, id: string, on: boolean): { unpinned: number } {
	return txImmediate(() => {
		const r = own(ownerId, id);
		if (r.archived_at) bad('Restore the page first.', 'archived');
		if (db().prepare(`SELECT 1 FROM database_records WHERE page_id = ?`).get(id))
			bad("A database record's page can't be a template.", 'record_page');
		db().prepare(`UPDATE pages SET is_template = ?, updated_at = ? WHERE id = ?`).run(on ? 1 : 0, nowUtcIso(), id); // prettier-ignore
		const unpinned = on ? db().prepare(`DELETE FROM page_shortcuts WHERE page_id = ?`).run(id).changes : 0;
		return { unpinned };
	});
}

/** rows touched by archive/trash of a page (for the undo journal): it + live subpages */
export const subtreeTargets = (ownerId: string, id: string) =>
	subtree(ownerId, id).map((p) => ({ t: 'pages' as const, id: p }));

/** archive a page + all subpages (one batch). Pins for them go, the graph keeps them. */
export function archive(ownerId: string, id: string): { count: number; unpinned: number } {
	return txImmediate(() => {
		const r = own(ownerId, id);
		if (r.archived_at) return { count: 0, unpinned: 0 };
		const ids = subtree(ownerId, id).filter((p) => !row(ownerId, p)?.archived_at);
		const batch = newId('arc');
		const now = nowUtcIso();
		const q = ids.map(() => '?').join(',');
		db()
			.prepare(`UPDATE pages SET archived_at = ?, archived_batch = ?, updated_at = ? WHERE id IN (${q})`)
			.run(now, batch, now, ...ids);
		const unpinned = db()
			.prepare(`DELETE FROM page_shortcuts WHERE page_id IN (${q})`)
			.run(...ids).changes;
		for (const p of ids) reindex(ownerId, p);
		return { count: ids.length, unpinned };
	});
}

/** `id` and the pages under it that went in the same Archive or Trash batch: never upward (#719) */
function sameBatch(ownerId: string, id: string, col: 'archived_batch' | 'deleted_batch'): string[] {
	const live = col === 'archived_batch' ? 'AND p.deleted_at IS NULL' : '';
	return (
		db()
			.prepare(
				`WITH RECURSIVE t(id, batch) AS (
					SELECT id, ${col} FROM pages WHERE id = ? AND owner_id = ? AND ${col} IS NOT NULL
					UNION ALL
					SELECT p.id, p.${col} FROM pages p JOIN t ON p.parent_page_id = t.id AND p.${col} = t.batch
					WHERE p.owner_id = ? ${live}
				) SELECT id FROM t`,
			)
			.all(id, ownerId, ownerId) as { id: string }[]
	).map((x) => x.id);
}

/** restore an archived page (+ the subpages archived with it). Back to its old parent, or root if that is gone/archived. */
export function restoreArchived(ownerId: string, id: string): number {
	return txImmediate(() => {
		const r = own(ownerId, id);
		if (!r.archived_batch) return 0;
		const ids = sameBatch(ownerId, id, 'archived_batch');
		const now = nowUtcIso();
		for (const p of ids) db().prepare(`UPDATE pages SET archived_at = NULL, archived_batch = NULL, updated_at = ? WHERE id = ?`).run(now, p);
		const par = r.parent_page_id ? row(ownerId, r.parent_page_id) : undefined;
		if (r.parent_page_id && (!par || par.deleted_at || par.archived_at))
			db().prepare(`UPDATE pages SET parent_page_id = NULL, position = ? WHERE id = ?`).run(maxChildPos(ownerId, null), id);
		for (const p of ids) reindex(ownerId, p);
		return ids.length;
	});
} // prettier-ignore

/** Trash (D-18): page + subpages, restorable 30 days, then gone. Never one ambiguous click: the UI confirms.
 *  Card 26 (D-V4-42): one or several roots go in one batch (a starter tap may create more than one page). */
export function trash(ownerId: string, root: string | string[]): { batch: string; count: number } {
	return txImmediate(() => {
		const roots = Array.isArray(root) ? root : [root];
		const ids = [
			...new Set(
				roots.flatMap((r) => {
					own(ownerId, r);
					return subtree(ownerId, r);
				}),
			),
		];
		if (!ids.length) notFound();
		const batch = newId('del');
		const now = nowUtcIso();
		const q = ids.map(() => '?').join(',');
		db()
			.prepare(`UPDATE pages SET deleted_at = ?, deleted_batch = ?, updated_at = ? WHERE id IN (${q})`)
			.run(now, batch, now, ...ids);
		db()
			.prepare(`DELETE FROM page_shortcuts WHERE page_id IN (${q})`)
			.run(...ids);
		for (const p of ids) fts.unindex('page', p);
		// card 30 C6: page_todo reminders follow sourceInfo(...).live (trashed = cancelled, archived keeps firing)
		recalcOwner(ownerId);
		return { batch, count: ids.length };
	});
}
/** inside a transaction. A page whose parent is still gone moves to `fallback` (or the top) */
function untrash(ownerId: string, ids: string[], fallback: string | null = null): number {
	// #180: all back first, then re-home only those whose parent is still gone (rows come in any order)
	for (const id of ids) db().prepare(`UPDATE pages SET deleted_at = NULL, deleted_batch = NULL WHERE id = ?`).run(id); // prettier-ignore
	const back = new Set(ids);
	for (const id of ids) {
		const p = row(ownerId, id) as Row;
		if (!p.parent_page_id) continue;
		const par = row(ownerId, p.parent_page_id);
		// an archived page stays under its archived parent, or restoring from Archive would find the tree flat
		if (par && !par.deleted_at && (p.archived_at || !par.archived_at || back.has(par.id))) continue;
		const to = fallback ? row(ownerId, fallback) : undefined;
		if (to && !to.deleted_at && (p.archived_at || !to.archived_at))
			db().prepare(`UPDATE pages SET parent_page_id = ?, position = ? WHERE id = ?`).run(to.id, maxChildPos(ownerId, to.id), id); // prettier-ignore
		else db().prepare(`UPDATE pages SET parent_page_id = NULL WHERE id = ?`).run(id);
	}
	for (const id of ids) reindex(ownerId, id);
	// card 30: a restored page's to-do reminders that are still ahead come back on
	recalcOwner(ownerId);
	return ids.length;
}
export function restoreTrashed(ownerId: string, batch: string): number {
	return txImmediate(() => {
		const ids = (db().prepare(`SELECT id FROM pages WHERE owner_id = ? AND deleted_batch = ?`).all(ownerId, batch) as { id: string }[]).map((x) => x.id); // prettier-ignore
		if (!ids.length) notFound();
		return untrash(ownerId, ids);
	});
}
/** #674: what restoreOneTrashed brings back, for the undo journal */
export const pageInTrashTargets = (ownerId: string, id: string): Target[] =>
	sameBatch(ownerId, id, 'deleted_batch').map((p) => ({ t: 'pages' as const, id: p }));
/** #674: one page out of Trash with the subpages trashed along with it; the rest of the batch stays */
export function restoreOneTrashed(ownerId: string, id: string, fallback: string): void {
	txImmediate(() => untrash(ownerId, sameBatch(ownerId, id, 'deleted_batch'), fallback));
}
export function trashed(ownerId: string) {
	return db()
		.prepare(`SELECT deleted_batch AS batch, min(deleted_at) AS deletedAt, count(*) AS count, (SELECT title FROM pages q WHERE q.deleted_batch = p.deleted_batch AND (q.parent_page_id IS NULL OR q.parent_page_id NOT IN (SELECT id FROM pages r WHERE r.deleted_batch = p.deleted_batch)) LIMIT 1) AS title FROM pages p WHERE owner_id = ? AND deleted_at IS NOT NULL GROUP BY deleted_batch ORDER BY deletedAt DESC`)
		.all(ownerId) as { batch: string; deletedAt: string; count: number; title: string }[]; // prettier-ignore
}
export function purgeTrash(now: number = Date.now()): void {
	const cut = nowUtcIso(now - TRASH_DAYS * 86_400_000);
	// all or nothing: a stop halfway must not leave a note or page without its files and search entry
	txImmediate(() => {
		const ids = db()
			.prepare(`SELECT id, owner_id FROM pages WHERE deleted_at IS NOT NULL AND deleted_at < ?`)
			.all(cut) as { id: string; owner_id: string }[];
		for (const r of ids) {
			fts.unindex('page', r.id);
			attachments.dropRefs('page_block', r.id);
			attachments.dropRefs('page_cover', r.id);
			db()
				.prepare(
					`DELETE FROM reminders WHERE owner_id = ? AND source_type = 'page_todo' AND substr(source_id, 1, ?) = ?`,
				)
				.run(r.owner_id, r.id.length + 1, `${r.id}:`);
			db()
				.prepare(
					`DELETE FROM reminders WHERE owner_id = ? AND source_type = 'database_record' AND source_id IN (SELECT rec.id FROM database_records rec JOIN page_databases d ON d.id = rec.database_id WHERE d.page_id = ?)`,
				)
				.run(r.owner_id, r.id);
		}
		db().prepare(`DELETE FROM pages WHERE deleted_at IS NOT NULL AND deleted_at < ?`).run(cut);
	});
}

/** Archive view: every archived page + "was in" path + link count; suggestions = live pages not opened in 90+ days */
export function archived(ownerId: string) {
	const rows = db()
		.prepare(`SELECT p.id, p.title, p.archived_at AS archivedAt, p.last_opened_at AS lastOpenedAt, p.parent_page_id AS parentId, (SELECT count(DISTINCT l.source_page_id) FROM page_links l JOIN pages s ON s.id = l.source_page_id WHERE l.target_page_id = p.id AND s.owner_id = p.owner_id AND s.deleted_at IS NULL) AS links FROM pages p WHERE p.owner_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NOT NULL ORDER BY p.archived_at DESC`)
		.all(ownerId) as { id: string; title: string; archivedAt: string; lastOpenedAt: string | null; parentId: string | null; links: number }[]; // prettier-ignore
	return rows.map((r) => ({ ...r, wasIn: r.parentId ? (row(ownerId, r.parentId)?.title ?? '') : '' }));
}
export function suggestions(ownerId: string, now: number = Date.now()) {
	return db()
		.prepare(`SELECT id, title, COALESCE(last_opened_at, created_at) AS lastOpenedAt FROM pages WHERE owner_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND COALESCE(last_opened_at, created_at) < ? ORDER BY lastOpenedAt LIMIT 50`)
		.all(ownerId, nowUtcIso(now - SUGGEST_DAYS * 86_400_000)) as { id: string; title: string; lastOpenedAt: string }[]; // prettier-ignore
}

/** link picker / Ctrl+K: my live pages whose title matches (archived ones marked); card 16 adds the icon */
export function findByTitle(ownerId: string, q: string, limit = 10) {
	const like = `%${q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
	return db()
		.prepare(`SELECT id, title, icon, archived_at IS NOT NULL AS archived FROM pages WHERE owner_id = ? AND deleted_at IS NULL AND title LIKE ? ESCAPE '\\' ORDER BY archived_at IS NOT NULL, last_opened_at DESC LIMIT ?`)
		.all(ownerId, like, limit) as { id: string; title: string; icon: string | null; archived: number }[]; // prettier-ignore
}

/** card 27 (Markdown import): exact-title lookup of my live (not trashed) pages for `[[Title]]`; the oldest row
 *  wins a duplicate title, and a trashed page is no target (the link would 404). A Map, not an object: a title
 *  like `constructor` must never read Object.prototype. */
export function idsByTitle(ownerId: string, titles: string[]): Map<string, string> {
	const q = db().prepare(`SELECT id FROM pages WHERE owner_id = ? AND deleted_at IS NULL AND title = ? ORDER BY created_at, id LIMIT 1`); // prettier-ignore
	const out = new Map<string, string>();
	for (const t of new Set(titles)) {
		const r = q.get(ownerId, t) as { id: string } | undefined;
		if (r) out.set(t, r.id);
	}
	return out;
}

/** plain text of a linking block for the panel (card 20, D-V4-32): a link to this page stands for its title so
 * the client can bold it; every other link stays empty, so no other page's title ever leaks. */
function snippetOf(n: unknown, targetId: string, targetTitle: string): string {
	if (!n || typeof n !== 'object') return '';
	const node = n as {
		type?: string;
		text?: string;
		attrs?: { pageId?: string; alt?: string };
		content?: unknown[];
	};
	const text =
		node.type === 'pageLink'
			? node.attrs?.pageId === targetId
				? targetTitle
				: ''
			: (node.text ?? node.attrs?.alt ?? '');
	return [text, ...(node.content ?? []).map((c) => snippetOf(c, targetId, targetTitle))]
		.filter(Boolean)
		.join(' ');
}

/** "Linked from (n)" (FEATURES PG-BACKLINKS, DESIGN §2.5, card 20, D-V4-32): one row per source page,
 * newest link first, the first linking block of that save as the snippet. A source the viewer cannot open
 * is dropped completely (no title, icon, snippet or count), so a share never reveals a private page. */
export function backlinks(ownerId: string, id: string, viewer = ownerId): BacklinkDTO[] {
	const target = own(ownerId, id);
	const rows = db()
		.prepare(`SELECT l.source_page_id AS id, p.title, p.icon, p.archived_at, b.content_json FROM page_links l JOIN pages p ON p.id = l.source_page_id LEFT JOIN page_blocks b ON b.id = l.source_block_id WHERE l.target_page_id = ? AND p.owner_id = ? AND p.deleted_at IS NULL ORDER BY l.created_at DESC, b.position ASC`)
		.all(id, ownerId) as { id: string; title: string; icon: string | null; archived_at: string | null; content_json: string | null }[]; // prettier-ignore
	const out: BacklinkDTO[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		if (seen.has(r.id)) continue;
		if (!level('page', viewer, r.id)) continue;
		seen.add(r.id);
		out.push({
			id: r.id,
			title: r.title,
			icon: r.icon,
			archived: !!r.archived_at,
			snippet: r.content_json
				? snippetOf(JSON.parse(r.content_json), id, target.title).replace(/\s+/g, ' ').trim()
				: '',
		});
	}
	return out;
}

// ---------- pins (FEATURES §2, D-20: title = page title) ----------
export function pins(userId: string): { id: string; title: string }[] {
	return db()
		.prepare(`SELECT p.id, p.title FROM page_shortcuts s JOIN pages p ON p.id = s.page_id WHERE s.user_id = ? AND p.owner_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.is_template = 0 ORDER BY s.slot`)
		.all(userId, userId) as { id: string; title: string }[]; // prettier-ignore
}
/** full list in order (PUT): delete + insert in one txn so slot swaps never clash */
export function setPins(userId: string, ids: string[]): void {
	if (ids.length > MAX_PINS) bad(`You can pin ${MAX_PINS} pages. Unpin one first.`, 'pin_cap');
	txImmediate(() => {
		for (const id of ids) {
			const row = own(userId, id);
			if (row.archived_at) bad('Archived pages cannot be pinned.');
			if (row.is_template) bad('Templates cannot be pinned.');
		}
		db().prepare(`DELETE FROM page_shortcuts WHERE user_id = ?`).run(userId);
		const now = nowUtcIso();
		[...new Set(ids)].forEach((id, i) => db().prepare(`INSERT INTO page_shortcuts (user_id, page_id, slot, created_at) VALUES (?, ?, ?, ?)`).run(userId, id, i, now)); // prettier-ignore
	});
}

// ---------- the rows an action touches, for the undo list ----------
const pageTargets = (ids: string[]): Target[] => ids.map((id) => ({ t: 'pages', id }));
const found = (t: Target['t'], sql: string, ...args: string[]): Target[] =>
	(
		db()
			.prepare(sql)
			.all(...args) as { id: string }[]
	).map((r) => ({ t, id: r.id }));

/** a page just made: the row and its file refs (blocks and links go with the row) */
export const createdTargets = (id: string): Target[] => [
	...pageTargets([id]),
	...found('attachment_refs', `SELECT id FROM attachment_refs WHERE source_id = ? AND source_type IN ('page_block', 'page_cover')`, id), // prettier-ignore
];

export const pinTargets = (userId: string): Target[] =>
	found('page_shortcuts', `SELECT user_id || ':' || page_id AS id FROM page_shortcuts WHERE user_id = ?`, userId); // prettier-ignore

/** Trash: page + subpages, their header pins and to-do reminders (both end with the page) */
export function trashTargets(ownerId: string, id: string): Target[] {
	own(ownerId, id);
	const ids = subtree(ownerId, id);
	return [
		...pageTargets(ids),
		...pinTargets(ownerId).filter((x) => ids.includes(x.id.split(':')[1] as string)),
		...ids.flatMap((p) => found('reminders', `SELECT id FROM reminders WHERE source_type = 'page_todo' AND source_id LIKE ? || ':%'`, p)), // prettier-ignore
	];
}
export const trashedTargets = (ownerId: string, batch: string): Target[] =>
	found('pages', `SELECT id FROM pages WHERE owner_id = ? AND deleted_batch = ?`, ownerId, batch);
export const archivedTargets = (ownerId: string, id: string): Target[] => {
	own(ownerId, id);
	return sameBatch(ownerId, id, 'archived_batch').map((p) => ({ t: 'pages' as const, id: p }));
};
