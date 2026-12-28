// Databases (FEATURES PG-DB/RECORDS/SORTFILTER, DESIGN §7, ADR-004). Rows, not JSON: props, records, values, views.
// Filtering/sorting runs in app code over the database's records (DESIGN §7 allows it for small DBs; capped).
import { z } from 'zod';
import { handle, txImmediate } from '../db';
import { newId } from '../crypto';
import { ApiFail, bad, notFound } from '../http';
import * as pages from './pages';
import { accessOf, needDb } from './shares';
import type { Target } from '../undo';
import {
	checkValue,
	compare,
	isEmptyValue,
	isValidFilter,
	matches,
	NO_VALUE_OPS,
	OPS,
	PROP_TYPES,
	type PropConfig,
	type PropType,
	type ViewConfig,
	uniqueOptions,
} from '$lib/dbvalues';
import { nowUtcIso } from '$lib/time';
import type { DatabaseDTO, DbProp, DbRow, DbView } from '$lib/types';

export const MAX_RECORDS = 5000; // shortcut: in-memory filter/sort over all records; add an indexed projection past this
export const MAX_PROPS = 50;
const db = () => handle().sqlite;
const now = () => nowUtcIso();

type DbRowRaw = { id: string; owner_id: string; page_id: string; title: string; revision: number };
type PropRaw = {
	id: string;
	database_id: string;
	name: string;
	property_type: PropType;
	config_json: string;
	position: number;
};

function own(ownerId: string, id: string): DbRowRaw {
	const r = db().prepare(`SELECT d.* FROM page_databases d JOIN pages p ON p.id = d.page_id WHERE d.id = ? AND d.owner_id = ? AND p.deleted_at IS NULL`).get(id, ownerId) as DbRowRaw | undefined; // prettier-ignore
	return r ?? notFound();
}
function propOf(ownerId: string, propId: string): PropRaw {
	const p = db().prepare(`SELECT pr.* FROM database_properties pr JOIN page_databases d ON d.id = pr.database_id WHERE pr.id = ? AND d.owner_id = ?`).get(propId, ownerId) as PropRaw | undefined; // prettier-ignore
	return p ?? notFound();
}
function recordOf(ownerId: string, recordId: string) {
	const r = db().prepare(`SELECT r.* FROM database_records r JOIN page_databases d ON d.id = r.database_id WHERE r.id = ? AND d.owner_id = ?`).get(recordId, ownerId) as { id: string; database_id: string; page_id: string | null; revision: number } | undefined; // prettier-ignore
	return r ?? notFound();
}
const props = (dbId: string): DbProp[] =>
	(db().prepare(`SELECT * FROM database_properties WHERE database_id = ? ORDER BY position`).all(dbId) as PropRaw[]).map((p) => ({ id: p.id, name: p.name, type: p.property_type, config: JSON.parse(p.config_json) as PropConfig })); // prettier-ignore
const views = (dbId: string): DbView[] =>
	(db().prepare(`SELECT * FROM database_views WHERE database_id = ? ORDER BY position`).all(dbId) as { id: string; name: string; view_type: DbView['type']; config_json: string }[]).map((v) => ({ id: v.id, name: v.name, type: v.view_type, config: JSON.parse(v.config_json) as ViewConfig })); // prettier-ignore
const maxPos = (sql: string, a: string) => ((db().prepare(sql).get(a) as { m: number | null }).m ?? 0) + 1;

// ---------- undo targets ----------
const found = (t: Target['t'], sql: string, ...args: string[]): Target[] =>
	(
		db()
			.prepare(sql)
			.all(...args) as { id: string }[]
	).map((r) => ({ t, id: r.id }));

export const createdTargets = (dbId: string): Target[] => [
	{ t: 'page_databases', id: dbId },
	...found('database_properties', `SELECT id FROM database_properties WHERE database_id = ?`, dbId),
	...found('database_views', `SELECT id FROM database_views WHERE database_id = ?`, dbId),
];
export const databasesOn = (pageId: string): Target[] =>
	found('page_databases', `SELECT id FROM page_databases WHERE page_id = ?`, pageId).flatMap((x) => createdTargets(x.id)); // prettier-ignore

/** a column, its values and the views whose settings name it */
export function propTargets(ownerId: string, propId: string): Target[] {
	const p = propOf(ownerId, propId);
	return [
		{ t: 'database_properties', id: propId },
		...found('database_values', `SELECT record_id || ':' || property_id AS id FROM database_values WHERE property_id = ?`, propId), // prettier-ignore
		...found('database_views', `SELECT id FROM database_views WHERE database_id = ? AND instr(config_json, ?) > 0`, p.database_id, propId), // prettier-ignore
	];
}

const titlePropId = (dbId: string) =>
	(db().prepare(`SELECT id FROM database_properties WHERE database_id = ? AND property_type = 'title'`).get(dbId) as { id: string } | undefined)?.id; // prettier-ignore

/** the cells a save names, plus the record page's title when the title cell is one of them */
export function valueTargets(ownerId: string, recordId: string, propIds: string[]): Target[] {
	const r = recordOf(ownerId, recordId);
	const out: Target[] = propIds.map((p) => ({ t: 'database_values', id: `${recordId}:${p}` }));
	const title = titlePropId(r.database_id);
	if (
		r.page_id &&
		title &&
		propIds.includes(title) &&
		db().prepare(`SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL`).get(r.page_id)
	)
		// prettier-ignore
		out.push({ t: 'pages', id: r.page_id, cols: ['title'] });
	return out;
}

/** a page rename also writes the record's title cell: journal it too, if `userId` may edit the database */
export function titleTargets(userId: string, pageId: string): Target[] {
	const r = db().prepare(`SELECT id, database_id FROM database_records WHERE page_id = ?`).get(pageId) as { id: string; database_id: string } | undefined; // prettier-ignore
	if (!r || !['owner', 'edit'].includes(accessOf('page', userId, pageId) ?? '')) return [];
	return [{ t: 'database_values', id: `${r.id}:${titlePropId(r.database_id)}` }];
}

// ---------- create ----------
/** new database on a page I own (an inline block), or on a new page of its own (pageId = null). Title prop + table view. */
export function create(
	ownerId: string,
	o: { pageId: string | null; title: string },
): { id: string; pageId: string } {
	return txImmediate(() => {
		let pageId = o.pageId;
		if (pageId) pages.get(ownerId, pageId, false);
		else pageId = pages.create(ownerId, { parentId: null, title: o.title }).id;
		const id = newId('pdb');
		const t = now();
		db().prepare(`INSERT INTO page_databases (id, owner_id, page_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(id, ownerId, pageId, o.title, t, t); // prettier-ignore
		db().prepare(`INSERT INTO database_properties (id, database_id, name, property_type, position, created_at, updated_at) VALUES (?, ?, 'Name', 'title', 0, ?, ?)`).run(newId('pdp'), id, t, t); // prettier-ignore
		db().prepare(`INSERT INTO database_views (id, database_id, name, view_type, config_json, position) VALUES (?, ?, 'Table', 'table', '{}', 0)`).run(newId('pdv'), id); // prettier-ignore
		if (!o.pageId)
			pages.update(ownerId, pageId, {
				doc: { type: 'doc', content: [{ type: 'database', attrs: { databaseId: id } }] },
			});
		return { id, pageId };
	});
}

/** every old property id used by a view config (sort, filters, hidden, order, later board group) -> the copy's id */
const remapProps = (cfg: unknown, ids: Map<string, string>): unknown =>
	typeof cfg === 'string'
		? (ids.get(cfg) ?? cfg)
		: Array.isArray(cfg)
			? cfg.map((x) => remapProps(x, ids))
			: cfg && typeof cfg === 'object'
				? Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, remapProps(v, ids)]))
				: cfg;

/** card 17 fix: a database record's page is no page to duplicate (the UI hides the row; the API refuses too) */
export const isRecordPage = (pageId: string): boolean =>
	!!db().prepare(`SELECT 1 FROM database_records WHERE page_id = ?`).get(pageId);

/** card 17 (O-3, D-V4-23): copy a database's schema - properties + views, no records - onto a page the viewer
 *  owns; view configs are remapped to the copy's property ids. Returns the new database id. */
export function copySchema(viewerId: string, sourceDbId: string, targetPageId: string): string {
	return txImmediate(() => {
		const src = own(needDb(viewerId, sourceDbId), sourceDbId);
		pages.get(viewerId, targetPageId, false);
		const id = newId('pdb');
		const t = now();
		db()
			.prepare(`INSERT INTO page_databases (id, owner_id, page_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.run(id, viewerId, targetPageId, src.title, t, t); // prettier-ignore
		const ids = new Map<string, string>();
		const srcProps = db()
			.prepare(`SELECT id, name, property_type, config_json, position FROM database_properties WHERE database_id = ? ORDER BY position`)
			.all(sourceDbId) as { id: string; name: string; property_type: PropType; config_json: string; position: number }[]; // prettier-ignore
		for (const p of srcProps) {
			const nid = newId('pdp');
			ids.set(p.id, nid);
			db()
				.prepare(`INSERT INTO database_properties (id, database_id, name, property_type, config_json, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
				.run(nid, id, p.name, p.property_type, p.config_json, p.position, t, t); // prettier-ignore
		}
		const srcViews = db()
			.prepare(`SELECT id, name, view_type, config_json, position FROM database_views WHERE database_id = ? ORDER BY position`)
			.all(sourceDbId) as { name: string; view_type: DbView['type']; config_json: string; position: number }[]; // prettier-ignore
		for (const v of srcViews)
			db()
				.prepare(`INSERT INTO database_views (id, database_id, name, view_type, config_json, position) VALUES (?, ?, ?, ?, ?, ?)`)
				.run(newId('pdv'), id, v.name, v.view_type, JSON.stringify(remapProps(JSON.parse(v.config_json), ids)), v.position); // prettier-ignore
		return id;
	});
}

// ---------- read ----------
/** the database with one view applied (filters + sort run here), paged */
export function get(
	ownerId: string,
	id: string,
	o: { viewId?: string; offset?: number; limit?: number } = {},
): DatabaseDTO {
	const d = own(ownerId, id);
	const ps = props(id);
	const vs = views(id);
	const view = vs.find((v) => v.id === o.viewId) ?? vs[0];
	// card 25: the record page's icon + cover ride along, so a gallery card needs no page fetch of its own
	const recs = db()
		.prepare(`SELECT r.id, r.page_id, r.revision, p.icon, p.cover_attachment_id AS coverId FROM database_records r LEFT JOIN pages p ON p.id = r.page_id AND p.deleted_at IS NULL WHERE r.database_id = ? ORDER BY r.position LIMIT ?`)
		.all(id, MAX_RECORDS) as {
		id: string;
		page_id: string | null;
		revision: number;
		icon: string | null;
		coverId: string | null;
	}[]; // prettier-ignore
	const vals = db().prepare(`SELECT v.record_id, v.property_id, v.value_json FROM database_values v JOIN database_records r ON r.id = v.record_id WHERE r.database_id = ?`).all(id) as { record_id: string; property_id: string; value_json: string }[]; // prettier-ignore
	const byRec = new Map<string, Record<string, unknown>>();
	for (const v of vals)
		(byRec.get(v.record_id) ?? byRec.set(v.record_id, {}).get(v.record_id) ?? {})[v.property_id] = JSON.parse(
			v.value_json,
		);
	let rows: DbRow[] = recs.map((r) => {
		const values = byRec.get(r.id) ?? {};
		// D-19: a value that no longer fits its property's type is kept as is and flagged, never rewritten
		const invalid = ps
			.filter((p) => values[p.id] !== undefined && !checkValue(p.type, values[p.id], p.config).ok)
			.map((p) => p.id);
		return {
			id: r.id,
			pageId: r.page_id,
			revision: r.revision,
			icon: r.icon,
			coverId: r.coverId,
			values,
			...(invalid.length ? { invalid } : {}),
		};
	});
	const cfg = view?.config ?? {};
	const typeOf = (pid: string) => ps.find((p) => p.id === pid);
	const fs = (cfg.filters ?? []).filter((f) => typeOf(f.prop));
	if (fs.length) {
		const ok = (r: DbRow) => fs.map((f) => { const p = typeOf(f.prop) as DbProp; return matches(p.type, f.op, r.values[p.id] ?? null, f.value, p.config); }); // prettier-ignore
		rows = rows.filter((r) => (cfg.conj === 'or' ? ok(r).some(Boolean) : ok(r).every(Boolean)));
	}
	const sp = cfg.sort && typeOf(cfg.sort.prop);
	if (sp && cfg.sort) {
		const dir = cfg.sort.dir === 'desc' ? -1 : 1;
		rows = [...rows].sort((a, b) => {
			const av = a.values[sp.id] ?? null;
			const bv = b.values[sp.id] ?? null;
			const ae = isEmptyValue(av);
			const be = isEmptyValue(bv);
			return ae !== be ? (ae ? 1 : -1) : dir * compare(sp.type, av, bv, sp.config); // empties last both ways
		});
	}
	const rawLimit = o.limit !== undefined && Number.isFinite(o.limit) ? Math.trunc(o.limit) : 100;
	const limit = Math.min(Math.max(1, rawLimit), 500);
	const offset = Math.max(0, o.offset !== undefined && Number.isFinite(o.offset) ? Math.trunc(o.offset) : 0);
	return { id: d.id, title: d.title, pageId: d.page_id, props: ps, views: vs, viewId: view?.id ?? '', rows: rows.slice(offset, offset + limit), total: rows.length }; // prettier-ignore
}

// ---------- schema: properties ----------
const zOption = z
	.object({
		id: z.string().min(1).max(40),
		label: z.string().trim().min(1).max(100),
		color: z.string().regex(/^[a-z0-9-]{1,20}$/, 'bad colour'),
	})
	.strict();
const zOptions = z
	.array(zOption)
	.max(100)
	.refine((opts) => new Set(opts.map((o) => o.id)).size === opts.length, {
		message: 'Option ids must be unique.',
	});
const zPropConfig = z.object({ options: zOptions.optional() }).strict();
export const propCreateSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		type: z.enum(PROP_TYPES),
		config: zPropConfig.default({}),
	})
	.strict();
export const propPatchSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		type: z.enum(PROP_TYPES),
		// no default: zod applies it through .partial(), and a rename would then store {} over the choices
		config: zPropConfig,
		position: z.number().finite(),
		confirm: z.boolean(),
	})
	.partial()
	.strict();

export function addProp(ownerId: string, dbId: string, p: z.infer<typeof propCreateSchema>): DbProp {
	own(ownerId, dbId);
	if (p.type === 'title') bad('A database has one title property already.');
	if (props(dbId).length >= MAX_PROPS) bad(`A database can have ${MAX_PROPS} properties.`);
	const id = newId('pdp');
	const t = now();
	db().prepare(`INSERT INTO database_properties (id, database_id, name, property_type, config_json, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
		.run(id, dbId, p.name, p.type, JSON.stringify(p.config), maxPos(`SELECT max(position) AS m FROM database_properties WHERE database_id = ?`, dbId), t, t); // prettier-ignore
	return { id, name: p.name, type: p.type, config: p.config };
}

const storedValues = (propId: string): unknown[] =>
	(db().prepare(`SELECT value_json FROM database_values WHERE property_id = ?`).all(propId) as { value_json: string }[]).map((v) => JSON.parse(v.value_json)); // prettier-ignore

/** the question to ask when choices some record uses get a new name (#725), or '' */
function renameQuestion(old: PropConfig, next: PropConfig, values: unknown[]): string {
	const usedBy = (v: unknown, id: string) => (Array.isArray(v) ? v.includes(id) : v === id);
	const renamed = uniqueOptions(old.options).flatMap((o) => {
		const to = next.options?.find((x) => x.id === o.id)?.label;
		return to !== undefined && to !== o.label && values.some((v) => usedBy(v, o.id))
			? [{ id: o.id, from: o.label, to }]
			: [];
	});
	if (!renamed.length) return '';
	const n = values.filter((v) => renamed.some((r) => usedBy(v, r.id))).length;
	const pairs = renamed.map((r) => `"${r.from}" to "${r.to}"`).join(' and ');
	return `Rename ${pairs}? ${n} record${n === 1 ? ' uses' : 's use'} ${renamed.length === 1 ? 'it' : 'them'} and will show the new name${renamed.length === 1 ? '' : 's'}.`;
}

/** rename, reorder, edit options, change type. A type change that leaves values not fitting, or a new name for a
 *  choice in use, needs confirm (409 first). */
export function patchProp(ownerId: string, propId: string, p: z.infer<typeof propPatchSchema>): DbProp {
	return txImmediate(() => {
		const cur = propOf(ownerId, propId);
		const type = p.type ?? cur.property_type;
		const config = p.config ?? (JSON.parse(cur.config_json) as PropConfig);
		if (p.type && p.type !== cur.property_type && (cur.property_type === 'title' || p.type === 'title'))
			bad("The title property's type can't change.");
		if ((p.type || p.config) && !p.confirm) {
			const values = storedValues(propId);
			const old = JSON.parse(cur.config_json) as PropConfig;
			const rename = p.config ? renameQuestion(old, config, values) : '';
			const n = values.filter((v) => !checkValue(type, v, config).ok).length;
			const lost = n ? `${n} value${n === 1 ? '' : 's'} won't fit. They stay as they are, marked ⚠, until you edit them.` : ''; // prettier-ignore
			if (rename) {
				// one question: a pure rename says nothing about values that were already stale
				const removed = old.options?.some((o) => !config.options?.some((x) => x.id === o.id));
				throw new ApiFail(409, 'choices_renamed', removed && lost ? `${rename}\n\n${lost}` : rename);
			}
			if (lost) throw new ApiFail(409, 'values_lost', lost);
		}
		db().prepare(`UPDATE database_properties SET name = ?, property_type = ?, config_json = ?, position = ?, updated_at = ? WHERE id = ?`)
			.run(p.name ?? cur.name, type, JSON.stringify(config), p.position ?? cur.position, now(), propId); // prettier-ignore
		return { id: propId, name: p.name ?? cur.name, type, config };
	});
}

export function deleteProp(ownerId: string, propId: string, confirm: boolean): void {
	txImmediate(() => {
		const p = propOf(ownerId, propId);
		if (p.property_type === 'title') bad("The title property can't be deleted.");
		const n = (
			db().prepare(`SELECT count(*) AS n FROM database_values WHERE property_id = ?`).get(propId) as {
				n: number;
			}
		).n;
		if (n && !confirm)
			throw new ApiFail(409, 'values_lost', `Deleting "${p.name}" removes ${n} value${n === 1 ? '' : 's'}.`);
		db().prepare(`DELETE FROM database_properties WHERE id = ?`).run(propId);
	});
}

// ---------- records ----------
export function addRecord(ownerId: string, dbId: string, values: Record<string, unknown> = {}): DbRow {
	return txImmediate(() => {
		own(ownerId, dbId);
		const n = (
			db().prepare(`SELECT count(*) AS n FROM database_records WHERE database_id = ?`).get(dbId) as {
				n: number;
			}
		).n;
		if (n >= MAX_RECORDS) bad(`A database can hold ${MAX_RECORDS} records.`);
		const id = newId('pdr');
		const t = now();
		db().prepare(`INSERT INTO database_records (id, database_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
			.run(id, dbId, maxPos(`SELECT max(position) AS m FROM database_records WHERE database_id = ?`, dbId), t, t); // prettier-ignore
		// #172: what was just stored, not a re-read through the view's filter / 500-row window
		const out = Object.keys(values).length ? setValues(ownerId, id, values) : {};
		return {
			id,
			pageId: null,
			revision: Object.keys(values).length ? 2 : 1,
			icon: null,
			coverId: null,
			values: Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null)),
		};
	});
}

/** set some values; each checked for its property's type (bad = 400 with what + how to fix). Title syncs the record page. */
export function setValues(
	ownerId: string,
	recordId: string,
	values: Record<string, unknown>,
	expectedRevision?: number,
	titleWas?: string | null,
): Record<string, unknown> {
	return txImmediate(() => {
		const r = recordOf(ownerId, recordId);
		const ps = props(r.database_id);
		const checked: [DbProp, unknown][] = [];
		for (const [pid, raw] of Object.entries(values)) {
			const p = ps.find((x) => x.id === pid);
			if (!p) bad('unknown property');
			const c = checkValue((p as DbProp).type, raw, (p as DbProp).config);
			if (!c.ok) bad(`${(p as DbProp).name}: ${c.error}`, 'bad_value');
			checked.push([p as DbProp, (c as { value: unknown }).value]);
		}
		if (expectedRevision !== undefined && r.revision !== expectedRevision) {
			// #620: retry after a lost reply succeeds idempotently when the server already holds every sent value
			const stored = new Map(
				(
					db()
						.prepare(`SELECT property_id, value_json FROM database_values WHERE record_id = ?`)
						.all(recordId) as { property_id: string; value_json: string }[]
				).map((row) => [row.property_id, JSON.parse(row.value_json) as unknown]),
			);
			const same =
				checked.length > 0 &&
				checked.every(([p, v]) => {
					const cur = stored.has(p.id) ? stored.get(p.id) : null;
					return JSON.stringify(cur) === JSON.stringify(v);
				});
			if (same) return Object.fromEntries(checked.map(([p, v]) => [p.id, v]));
			// a rename alone is held to the name its writer saw, not to what happened to the other cells
			const [only, ...rest] = checked;
			const renameOnly =
				titleWas !== undefined &&
				!rest.length &&
				only?.[0].type === 'title' &&
				(stored.get(only[0].id) ?? null) === titleWas;
			if (!renameOnly) throw new ApiFail(409, 'conflict', 'Changed elsewhere');
		}
		const t = now();
		const out: Record<string, unknown> = {};
		for (const [p, v] of checked) {
			if (v === null) db().prepare(`DELETE FROM database_values WHERE record_id = ? AND property_id = ?`).run(recordId, p.id);
			else db().prepare(`INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (record_id, property_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).run(recordId, p.id, JSON.stringify(v), t); // prettier-ignore
			out[p.id] = v;
			if (p.type === 'title' && r.page_id) {
				db().prepare(`UPDATE pages SET title = ?, updated_at = ? WHERE id = ?`).run((v as string | null) ?? '', t, r.page_id); // prettier-ignore
				pages.reindex(ownerId, r.page_id);
			}
		}
		db()
			.prepare(`UPDATE database_records SET updated_at = ?, revision = revision + 1 WHERE id = ?`)
			.run(t, recordId);
		return out;
	});
}

/** the record's page: same identity every time, made on first open (DESIGN §5), under the database's page */
export function recordPage(ownerId: string, recordId: string, mayCreate: () => unknown = () => {}): string {
	return txImmediate(() => {
		const r = recordOf(ownerId, recordId);
		if (r.page_id) {
			const live = db().prepare(`SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL`).get(r.page_id);
			if (live) return r.page_id;
		}
		mayCreate(); // making the page writes to the owner's account: a viewer may open it, not create it
		const d = own(ownerId, r.database_id);
		const title = db().prepare(`SELECT v.value_json FROM database_values v JOIN database_properties p ON p.id = v.property_id WHERE v.record_id = ? AND p.property_type = 'title'`).get(recordId) as { value_json: string } | undefined; // prettier-ignore
		const pg = pages.create(ownerId, {
			parentId: d.page_id,
			title: title ? (JSON.parse(title.value_json) as string) : '',
		});
		db().prepare(`UPDATE database_records SET page_id = ? WHERE id = ?`).run(pg.id, recordId);
		return pg.id;
	});
}

/** #542: rows touched by deleting a record (record + raw stored values + its live page subtree) */
export function deleteTargets(ownerId: string, recordId: string): Target[] {
	const r = recordOf(ownerId, recordId);
	const out: Target[] = [{ t: 'database_records', id: recordId }];
	const vals = db().prepare(`SELECT property_id FROM database_values WHERE record_id = ?`).all(recordId) as {
		property_id: string;
	}[];
	for (const v of vals) out.push({ t: 'database_values', id: `${recordId}:${v.property_id}` });
	if (r.page_id && db().prepare(`SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL`).get(r.page_id)) {
		for (const t of pages.subtreeTargets(ownerId, r.page_id)) out.push(t);
	}
	const rems = db()
		.prepare(
			`SELECT id FROM reminders WHERE owner_id = ? AND source_type = 'database_record' AND source_id = ?`,
		)
		.all(ownerId, recordId) as { id: string }[];
	for (const rem of rems) out.push({ t: 'reminders', id: rem.id });
	return out;
}

/** delete a record (UI confirms); its page goes to Trash with it (restorable 30 d) */
export function deleteRecord(ownerId: string, recordId: string): void {
	txImmediate(() => {
		const r = recordOf(ownerId, recordId);
		if (r.page_id && db().prepare(`SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL`).get(r.page_id))
			pages.trash(ownerId, r.page_id);
		db()
			.prepare(
				`DELETE FROM reminders WHERE owner_id = ? AND source_type = 'database_record' AND source_id = ?`,
			)
			.run(ownerId, recordId);
		db().prepare(`DELETE FROM database_records WHERE id = ?`).run(recordId);
	});
}

/** a record page rename is held to the title its writer saw: the table writes it too, without a new page
 *  revision. false = not a record page, the page's revision is its only check */
export function checkTitleSeen(pageId: string, was: string, next: string): boolean {
	const p = db().prepare(`SELECT p.title FROM pages p JOIN database_records r ON r.page_id = p.id WHERE p.id = ?`).get(pageId) as { title: string } | undefined; // prettier-ignore
	if (!p) return false;
	if (p.title !== was && p.title !== next)
		throw new ApiFail(409, 'conflict', 'This title changed somewhere else. Copy your text, then reload.');
	return true;
}

/** record page title edited on the page itself -> the title value follows */
export function syncTitleFromPage(pageId: string, title: string): void {
	txImmediate(() => {
		const r = db().prepare(`SELECT r.id, r.database_id FROM database_records r WHERE r.page_id = ?`).get(pageId) as { id: string; database_id: string } | undefined; // prettier-ignore
		if (!r) return;
		const tp = db().prepare(`SELECT id FROM database_properties WHERE database_id = ? AND property_type = 'title'`).get(r.database_id) as { id: string } | undefined; // prettier-ignore
		if (!tp) return;
		const was = db().prepare(`SELECT value_json FROM database_values WHERE record_id = ? AND property_id = ?`).get(r.id, tp.id) as { value_json: string } | undefined; // prettier-ignore
		if (was?.value_json === (title.trim() ? JSON.stringify(title.trim()) : undefined)) return;
		// a table that has not seen the new title must not save its old one over it
		db()
			.prepare(`UPDATE database_records SET revision = revision + 1, updated_at = ? WHERE id = ?`)
			.run(now(), r.id);
		if (!title.trim()) db().prepare(`DELETE FROM database_values WHERE record_id = ? AND property_id = ?`).run(r.id, tp.id);
		else db().prepare(`INSERT INTO database_values (record_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (record_id, property_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).run(r.id, tp.id, JSON.stringify(title.trim()), now()); // prettier-ignore
	});
}

/** for a record page: its database + values (record page shows them above the editor) */
export function recordOfPage(
	ownerId: string,
	pageId: string,
): { databaseId: string; recordId: string; dbPageId: string; dbTitle: string } | null {
	const r = db().prepare(`SELECT r.id, r.database_id, d.page_id, d.title FROM database_records r JOIN page_databases d ON d.id = r.database_id WHERE r.page_id = ? AND d.owner_id = ?`).get(pageId, ownerId) as { id: string; database_id: string; page_id: string; title: string } | undefined; // prettier-ignore
	return r ? { databaseId: r.database_id, recordId: r.id, dbPageId: r.page_id, dbTitle: r.title } : null;
}

// ---------- views ----------
const zFilter = z
	.object({ prop: z.string().max(40), op: z.string().max(20), value: z.unknown().optional() })
	.strict();
export const viewConfigSchema = z.object({ sort: z.object({ prop: z.string().max(40), dir: z.enum(['asc', 'desc']) }).strict().nullable().optional(), filters: z.array(zFilter).max(20).optional(), conj: z.enum(['and', 'or']).optional(), hidden: z.array(z.string().max(40)).max(MAX_PROPS).optional(), order: z.array(z.string().max(40)).max(MAX_PROPS).optional(), groupBy: z.string().max(40).optional(), cardProps: z.array(z.string().max(40)).max(2).optional(), dateProp: z.string().max(40).optional(), cardSize: z.enum(['s', 'm', 'l']).optional() }).strict(); // prettier-ignore
export const viewPatchSchema = z
	.object({ name: z.string().trim().min(1).max(60), config: viewConfigSchema })
	.partial()
	.strict();

/** filters must name a real property + an operator valid for its type (no raw columns or SQL from the client) */
function checkConfig(dbId: string, c: ViewConfig, type: DbView['type']) {
	const ps = props(dbId);
	for (const f of c.filters ?? []) {
		const p = ps.find((x) => x.id === f.prop);
		if (!p || !OPS[p.type].includes(f.op)) bad('That filter does not fit the property type.');
		if (!NO_VALUE_OPS.includes(f.op) && p) {
			if (p.type === 'number' && (typeof f.value !== 'number' || !Number.isFinite(f.value)))
				bad('Number filters need a number.');
			if (p.type === 'checkbox' && typeof f.value !== 'boolean') bad('Checkbox filters need true or false.');
			if (
				p.type === 'date' &&
				(typeof f.value !== 'string' || (f.value !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(f.value)))
			)
				bad('Date filters need a YYYY-MM-DD date.');
			if (
				(p.type === 'select' ||
					p.type === 'multi_select' ||
					p.type === 'text' ||
					p.type === 'title' ||
					p.type === 'url') &&
				typeof f.value !== 'string'
			)
				bad('Filter value must be text.');
		}
	}
	if (c.sort && !ps.some((p) => p.id === c.sort?.prop)) bad('unknown sort property');
	if (c.groupBy && ps.find((p) => p.id === c.groupBy)?.type !== 'select')
		bad('Board groups by a select property.');
	if (c.cardProps)
		for (const id of c.cardProps) if (!ps.some((p) => p.id === id)) bad('unknown card property');
	// only the calendar reads dateProp: another view type ignores it (a stale key stays harmless)
	if (type === 'calendar' && c.dateProp) {
		const p = ps.find((x) => x.id === c.dateProp);
		if (!p || p.type !== 'date') bad('Calendar needs a date property.');
	}
}

export function addView(ownerId: string, dbId: string, name: string, type: DbView['type'] = 'table'): DbView {
	own(ownerId, dbId);
	const id = newId('pdv');
	db().prepare(`INSERT INTO database_views (id, database_id, name, view_type, config_json, position) VALUES (?, ?, ?, ?, '{}', ?)`)
		.run(id, dbId, name, type, maxPos(`SELECT max(position) AS m FROM database_views WHERE database_id = ?`, dbId)); // prettier-ignore
	return { id, name, type, config: {} };
}
/** drop stale property references left in a saved view config after columns were deleted or retyped (#633, #752).
 *  Only cleans keys omitted from the incoming patch, so explicitly sent invalid ids still fail checkConfig with 400. */
function pruneStaleViewConfig(merged: Record<string, unknown>, incoming: ViewConfig, ps: DbProp[]): void {
	const has = (id: unknown) => typeof id === 'string' && ps.some((p) => p.id === id);
	if (incoming.dateProp === undefined && typeof merged.dateProp === 'string') {
		const dp = ps.find((x) => x.id === merged.dateProp);
		if (!dp || dp.type !== 'date') delete merged.dateProp;
	}
	if (incoming.groupBy === undefined && typeof merged.groupBy === 'string') {
		const gp = ps.find((x) => x.id === merged.groupBy);
		if (!gp || gp.type !== 'select') delete merged.groupBy;
	}
	if (incoming.sort === undefined && merged.sort && typeof merged.sort === 'object') {
		const sp = (merged.sort as { prop?: unknown }).prop;
		if (!has(sp)) delete merged.sort;
	}
	if (incoming.filters === undefined && Array.isArray(merged.filters)) {
		merged.filters = (merged.filters as { prop: string; op: string; value?: unknown }[]).filter((f) =>
			isValidFilter(f, ps),
		);
	}
	if (incoming.cardProps === undefined && Array.isArray(merged.cardProps)) {
		merged.cardProps = (merged.cardProps as unknown[]).filter(has);
	}
	if (incoming.hidden === undefined && Array.isArray(merged.hidden)) {
		merged.hidden = (merged.hidden as unknown[]).filter(has);
	}
	if (incoming.order === undefined && Array.isArray(merged.order)) {
		merged.order = (merged.order as unknown[]).filter(has);
	}
}

export function patchView(ownerId: string, viewId: string, p: z.infer<typeof viewPatchSchema>): void {
	const v = db().prepare(`SELECT v.* FROM database_views v JOIN page_databases d ON d.id = v.database_id WHERE v.id = ? AND d.owner_id = ?`).get(viewId, ownerId) as { database_id: string; name: string; config_json: string; view_type: DbView['type'] } | undefined; // prettier-ignore
	if (!v) return notFound();
	const prev = JSON.parse(v.config_json || '{}') as Record<string, unknown>;
	const merged = p.config ? { ...prev, ...p.config } : prev;
	if (p.config) {
		pruneStaleViewConfig(merged, p.config, props(v.database_id));
		checkConfig(v.database_id, merged, v.view_type);
	}
	db().prepare(`UPDATE database_views SET name = ?, config_json = ? WHERE id = ?`).run(p.name ?? v.name, p.config ? JSON.stringify(merged) : v.config_json, viewId); // prettier-ignore
}
export function deleteView(ownerId: string, viewId: string): void {
	const v = db().prepare(`SELECT v.database_id FROM database_views v JOIN page_databases d ON d.id = v.database_id WHERE v.id = ? AND d.owner_id = ?`).get(viewId, ownerId) as { database_id: string } | undefined; // prettier-ignore
	if (!v) notFound();
	if (views((v as { database_id: string }).database_id).length < 2)
		bad('A database keeps at least one view.');
	db().prepare(`DELETE FROM database_views WHERE id = ?`).run(viewId);
}

export function rename(ownerId: string, id: string, title: string): void {
	own(ownerId, id);
	db()
		.prepare(`UPDATE page_databases SET title = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`)
		.run(title, now(), id);
}

/** one record with its database's properties (record page shows them above the editor) */
export function getRecord(ownerId: string, recordId: string): { props: DbProp[]; row: DbRow } {
	const r = recordOf(ownerId, recordId);
	const ps = props(r.database_id);
	const values: Record<string, unknown> = {};
	for (const v of db().prepare(`SELECT property_id, value_json FROM database_values WHERE record_id = ?`).all(recordId) as { property_id: string; value_json: string }[]) values[v.property_id] = JSON.parse(v.value_json); // prettier-ignore
	const invalid = ps.filter((p) => values[p.id] !== undefined && !checkValue(p.type, values[p.id], p.config).ok).map((p) => p.id); // prettier-ignore
	const pg = r.page_id
		? (db().prepare(`SELECT icon, cover_attachment_id AS coverId FROM pages WHERE id = ? AND deleted_at IS NULL`).get(r.page_id) as { icon: string | null; coverId: string | null } | undefined) // prettier-ignore
		: undefined;
	return {
		props: ps,
		row: {
			id: r.id,
			pageId: r.page_id,
			revision: r.revision,
			icon: pg?.icon ?? null,
			coverId: pg?.coverId ?? null,
			values,
			...(invalid.length ? { invalid } : {}),
		},
	};
}

/** for someone who has only the record's page: its fields and values, nothing about the database. Choices are
 *  the ones it uses, or all of them for someone who may set them. */
export function recordAlone(
	ownerId: string,
	recordId: string,
	maySet: boolean,
): { props: DbProp[]; row: DbRow } {
	const { props: all, row } = getRecord(ownerId, recordId);
	return {
		row,
		props: all.map(({ id, name, type, config }) => {
			const used = [row.values[id]].flat();
			const options = maySet ? config.options : config.options?.filter((o) => used.includes(o.id));
			return { id, name, type, config: options ? { options } : {} };
		}),
	};
}
