// What a page may hold. One set of rules for the editor, the importer, the title box and the server.
import { NODE_ID } from './block-ids';

/** link targets: web, mail, uploaded files */
export const SAFE_HREF = /^(https?:\/\/|mailto:|\/api\/attachments\/att_[0-9a-z]+$)/i;
const SAFE_REL = /^(noopener|noreferrer|nofollow)( (noopener|noreferrer|nofollow))*$/;
type LinkAttrs = { href?: unknown; target?: unknown; rel?: unknown; class?: unknown };
export const safeTarget = (t: unknown) => (t ?? null) === null || t === '_blank';
export const safeRel = (r: unknown) => (r ?? null) === null || SAFE_REL.test(String(r));
/** no rel=opener (tabnabbing), no class (a.pl = same-tab nav) */
export const linkOk = (a: LinkAttrs) =>
	SAFE_HREF.test(String(a.href ?? '')) &&
	safeTarget(a.target) &&
	safeRel(a.rel) &&
	(a.class ?? null) === null;

/** image blocks show uploaded files only */
export const IMAGE_SRC = /^\/api\/attachments\/att_[0-9a-z]+$/;
/** the stored form of a pasted picture address, or null when it is not one of this site's files */
export function ownImageSrc(src: string | null, origin: string): string | null {
	if (!src) return null;
	const path = src.startsWith(`${origin}/`) ? src.slice(origin.length) : src;
	return IMAGE_SRC.test(path) ? path : null;
}

export const HEADING_LEVELS = [1, 2, 3];

export const MAX_TITLE = 300; // code points, as zod and SQLite count
export const cutTitle = (s: string) => Array.from(s).slice(0, MAX_TITLE).join('');
/** title box: over the limit, what was just typed (left of the caret) goes, never the end */
export function clampTitle(value: string, caret: number): [string, number] {
	const over = Array.from(value).length - MAX_TITLE;
	if (over <= 0) return [value, caret];
	const head = Array.from(value.slice(0, caret)).slice(0, -over).join('');
	return [cutTitle(head + value.slice(caret)), head.length];
}

export const MAX_DOC_BYTES = 1_000_000;
const onlyId = (k: string, v: unknown) =>
	k === 'id' && (v === null || (typeof v === 'string' && NODE_ID.test(v)));
/** a page's size as its owner knows it: the block ids the editor adds do not count */
export const docBytes = (doc: unknown): number =>
	JSON.stringify(doc, (k, v: unknown) => {
		if (onlyId(k, v)) return undefined;
		if (k === 'attrs' && v && Object.entries(v).every(([a, b]) => onlyId(a, b))) return undefined;
		return v;
	}).length;

const MAX_REQUEST_BYTES = 1_048_576;
/** a page save carries the ids and up to 3 bytes a character, so a full page needs more room */
const MAX_PAGE_REQUEST_BYTES = 4 * MAX_REQUEST_BYTES;
const isPageSave = (method: string, path: string) =>
	method === 'PATCH' && /^\/api\/pages\/pg_[0-9a-z]+$/.test(path);
export const requestLimit = (method: string, path: string): number =>
	isPageSave(method, path) ? MAX_PAGE_REQUEST_BYTES : MAX_REQUEST_BYTES;
export const PAGE_TOO_BIG = 'This page is too big to save (1 MB max). Split it.';
export const PAGE_TOO_DEEP =
	'This page is nested too deep (about 20 lists max). Unnest some lists or split it, then save again.';
export const PAGE_TOO_MANY_BLOCKS =
	'This page has more than 5,000 blocks. Split it into smaller pages, then save again.';
export const tooBigMessage = (method: string, path: string) =>
	isPageSave(method, path) ? PAGE_TOO_BIG : 'Request too large';
