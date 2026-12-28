// 4.3: Save a page as PDF — print options parsing, @page CSS helper, safe URL checks, and read-only
// viewer-scoped loader for a page and optional non-trashed readable descendants.
import { IMAGE_SRC, SAFE_HREF } from '$lib/page-rules';
import { ApiFail } from './http';
import * as dbs from './repo/databases';
import * as pages from './repo/pages';
import { level, needDb } from './repo/shares';
import type { DatabaseDTO, PageDTO } from '$lib/types';

export type PaperSize = 'a4' | 'letter';

export type PrintOptions = {
	paper: PaperSize;
	title: boolean;
	toggles: boolean;
	subpages: boolean;
};

export type PrintDocNode = {
	type: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
	content?: PrintDocNode[];
};

export function parsePrintOptions(params: URLSearchParams): PrintOptions {
	const rawPaper = (params.get('paper') ?? '').toLowerCase();
	return {
		paper: rawPaper === 'letter' ? 'letter' : 'a4',
		title: params.get('title') !== '0',
		toggles: params.get('toggles') !== '0',
		subpages: params.get('subpages') === '1',
	};
}

/** Static @page rule for the chosen paper size (overrides app.css landscape default). */
export function printPageCss(paper: PaperSize): string {
	return `@page { size: ${paper === 'letter' ? 'letter' : 'A4'} portrait; margin: 14mm; }`;
}

export function safePrintHref(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const s = raw.trim();
	return SAFE_HREF.test(s) ? s : null;
}

export function safePrintImage(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const s = raw.trim();
	return IMAGE_SRC.test(s) ? s : null;
}

function collectDatabaseIds(nodes: PrintDocNode[] | undefined, out: Set<string>) {
	for (const n of nodes ?? []) {
		if (n.type === 'database' && typeof n.attrs?.databaseId === 'string') {
			out.add(n.attrs.databaseId);
		}
		if (n.content) collectDatabaseIds(n.content, out);
	}
}

/** Viewer-scoped DB snapshot loader matching markdown-export.ts (never leaks unreadable DBs). */
function readDatabase(viewer: string, dbId: string): DatabaseDTO | null {
	try {
		const owner = needDb(viewer, dbId);
		return dbs.get(owner, dbId, { limit: 500 });
	} catch (e) {
		if (e instanceof ApiFail && (e.status === 403 || e.status === 404)) return null;
		throw e;
	}
}

/** Load the root page (and optional non-trashed readable descendants in order) without writing last_opened_at. */
export function loadPrintablePages(
	ownerId: string,
	id: string,
	viewer: string,
	opts: PrintOptions,
): { pages: PageDTO[]; dbs: Record<string, DatabaseDTO | null> } {
	const root = pages.get(ownerId, id, false, viewer);
	const list: PageDTO[] = [root];

	if (opts.subpages) {
		for (const childId of pages.descendants(ownerId, id)) {
			if (!level('page', viewer, childId)) continue;
			list.push(pages.get(ownerId, childId, false, viewer));
		}
	}

	const dbIds = new Set<string>();
	for (const p of list) {
		collectDatabaseIds(p.doc.content as PrintDocNode[] | undefined, dbIds);
	}
	const dbMap: Record<string, DatabaseDTO | null> = {};
	for (const dbId of dbIds) {
		dbMap[dbId] = readDatabase(viewer, dbId);
	}
	return { pages: list, dbs: dbMap };
}
