// Page ⋯ Duplicate (BREAKDOWN PR 17, DESIGN §2.6, O-3, D-V4-23) and New from template (card 22, D-V4-34).
// One transaction: the new page, its blocks with new ids, page_links rebuilt from the doc, and database blocks
// copied as schema only (properties + views, no records). No child pages, shares, pins or comments; no journal
// row - Undo trashes the copy through DELETE /api/pages/:id.
import { txImmediate } from '../db';
import * as pages from './pages';
import * as databases from './databases';
import * as attachments from '../attachments';
import { level, need } from './shares';
import { bad, notFound } from '../http';
import type { PageDTO } from '$lib/types';

type Node = { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

/** D-V4-23: only images the duplicator owns survive a copy; a foreign file would be a broken node */
function stripImages(n: unknown, keep: Set<string>): void {
	const node = n as Node;
	if (!node?.content) return;
	node.content = node.content.filter((c) => {
		const child = c as Node;
		if (child?.type !== 'image') return true;
		const id = /att_[0-9a-z]{16}/.exec(String(child.attrs?.src ?? ''))?.[0];
		return !!id && keep.has(id);
	});
	for (const c of node.content) stripImages(c, keep);
}

function databaseIds(n: unknown, out = new Set<string>()): Set<string> {
	const node = n as Node;
	if (node?.type === 'database' && typeof node.attrs?.databaseId === 'string') out.add(node.attrs.databaseId);
	for (const c of node?.content ?? []) databaseIds(c, out);
	return out;
}

function useDatabases(n: unknown, ids: Map<string, string>): void {
	const node = n as Node;
	if (node?.type === 'database') {
		const old = node.attrs?.databaseId;
		const copy = typeof old === 'string' ? ids.get(old) : undefined;
		if (copy) node.attrs = { ...node.attrs, databaseId: copy };
	}
	for (const c of node?.content ?? []) useDatabases(c, ids);
}

/** ≤ 300 code points (the SQLite CHECK) and ≤ 300 UTF-16 units (patchSchema's max), never splitting an emoji */
function cutTitle(s: string): string {
	let out = '';
	for (const c of s) {
		if (out.length + c.length > 300) break;
		out += c;
	}
	return out;
}

/**
 * Copy `sourceId` into the viewer's account: a new page, its blocks, links and database schema.
 * `below` puts it directly below the source under the source's parent (a page I own); otherwise it
 * goes under `parentId` (null = my root) at the end.
 */
function copyOf(
	ownerId: string,
	viewerId: string,
	sourceId: string,
	o: {
		title: (sourceTitle: string) => string;
		below: boolean;
		parentId: string | null;
		templateOnly?: boolean;
	},
): PageDTO {
	return txImmediate(() => {
		const src = pages.get(ownerId, sourceId, false, viewerId);
		// hidden in the UI; the API refuses them too (no archived pages, no database records copied as pages)
		if (src.archived) bad('Restore the page first.', 'archived');
		if (databases.isRecordPage(sourceId)) bad("A database record's page can't be copied.", 'record_page');
		if (o.templateOnly && !src.isTemplate) bad("That page isn't a template.", 'not_template');
		const parentId = o.below ? src.parentId : o.parentId;
		const doc = structuredClone(src.doc) as unknown as Node & { type: 'doc'; content: unknown[] };
		const atts = [...new Set(JSON.stringify(doc).match(/att_[0-9a-z]{16}/g) ?? [])];
		stripImages(doc, attachments.ownedBy(viewerId, atts));
		// D-V4-47: the cover travels only when the duplicator owns the file (else the copy would show a broken banner)
		const cover =
			src.coverAttachmentId &&
			attachments.ownedBy(viewerId, [src.coverAttachmentId]).has(src.coverAttachmentId)
				? src.coverAttachmentId
				: null;
		const copy = pages.create(viewerId, { parentId, title: cutTitle(o.title(src.title)) });
		const ids = new Map<string, string>();
		for (const old of databaseIds(doc)) ids.set(old, databases.copySchema(viewerId, old, copy.id));
		useDatabases(doc, ids);
		const patch = { icon: src.icon, doc, coverAttachmentId: cover };
		// #851: what the source holds is copied as it is, old non-pictures too
		const page = pages.update(viewerId, copy.id, patch, viewerId, pages.imagesIn(src.doc));
		if (o.below) {
			// SQL siblings, not tree(): a template is hidden from the tree but still has a position (card 22 review)
			const sibs = pages.siblingIds(viewerId, parentId).filter((x) => x !== copy.id);
			const i = sibs.indexOf(sourceId);
			pages.move(viewerId, copy.id, parentId, i >= 0 ? (sibs[i + 1] ?? null) : null);
		}
		return page;
	});
}

/**
 * Copy the page `sourceId` into the viewer's own account as "Copy of <title>".
 * Same parent and directly below the source when it is mine; a shared page's copy goes to my root.
 */
export function duplicate(viewerId: string, sourceId: string): PageDTO {
	const access = level('page', viewerId, sourceId) ?? notFound();
	return copyOf(access.ownerId, viewerId, sourceId, {
		title: (t) => `Copy of ${t || 'Untitled'}`,
		below: access.ownerId === viewerId,
		parentId: null,
	});
}

/** card 22 (D-V4-34, O-3): a page made from one of my templates - `Untitled <template name>`, under the chosen
 *  parent (null = my root), never a template itself. Same copy as Duplicate: blocks, icon, links, schema only. */
export function createFromTemplate(viewerId: string, templateId: string, parentId: string | null): PageDTO {
	const ownerId = need('page', viewerId, templateId, 'owner');
	return copyOf(ownerId, viewerId, templateId, {
		title: (t) => `Untitled ${t}`.trim(),
		below: false,
		parentId,
		templateOnly: true,
	});
}
