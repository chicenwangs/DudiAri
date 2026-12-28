#!/usr/bin/env node
// Row by row proof of an upgrade: an old database against the same one after migration 0013. Read only.
//   node scripts/compare-db.mjs <old.db> <upgraded.db>
// Run it on copies, before the app has been used. Exit 0 = only what 0013 is allowed to change.
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

const [oldPath, newPath] = process.argv.slice(2);
if (!oldPath || !newPath || !existsSync(oldPath) || !existsSync(newPath)) {
	console.error('usage: node scripts/compare-db.mjs <old.db> <upgraded.db>');
	process.exit(2);
}
const open = (p) => new Database(p, { readonly: true, fileMustExist: true });
const a = open(oldPath);
const b = open(newPath);

const problems = [];
const bad = (m) => problems.push(m);

// ---------- the allow list for 0013 ----------
// 0013, 0014 (users.week_start) and 0015 (users.features_json) in one step
const NEW_COLUMNS = { items: ['page_id'], users: ['week_start', 'features_json'] }; // empty on every row
const MIGRATION_ROWS = 3; // in __drizzle_migrations
// + one item per block that had none, and that block's item_id (checked below)

const objects = (db) =>
	db
		.prepare(
			`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE 'content_search\\_%' ESCAPE '\\'`,
		)
		.all();
const columns = (db, t) => db.prepare(`SELECT name, pk FROM pragma_table_info(?)`).all(t);
const rows = (db, t) => db.prepare(`SELECT * FROM "${t}"`).all();
const show = (v) => {
	const s = JSON.stringify(v);
	return s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

for (const [name, db] of [
	[oldPath, a],
	[newPath, b],
]) {
	const ok = db.pragma('integrity_check', { simple: true });
	if (ok !== 'ok') bad(`${name}: integrity check says ${ok}`);
	const fk = db.pragma('foreign_key_check');
	if (fk.length) bad(`${name}: ${fk.length} broken foreign keys`);
}

const oldObjects = objects(a);
const newObjects = new Map(objects(b).map((o) => [`${o.type} ${o.name}`, o]));
for (const o of oldObjects) {
	const now = newObjects.get(`${o.type} ${o.name}`);
	if (!now) bad(`schema: ${o.type} ${o.name} is missing`);
	// a table that gains a column has another text; its columns and rows are compared below
	else if (now.sql !== o.sql && !(o.type === 'table' && NEW_COLUMNS[o.name])) bad(`schema: ${o.type} ${o.name} changed`); // prettier-ignore
	newObjects.delete(`${o.type} ${o.name}`);
}
for (const k of newObjects.keys()) bad(`schema: ${k} is new`);

/** the items 0013 has to make, from the old blocks: id -> expected values (the id may carry the 'blk' tail) */
const made = new Map();
const link = new Map(); // block id -> item id it must have now
const oldItemIds = new Set(rows(a, 'items').map((r) => r.id));
for (const blk of rows(a, 'blocks')) {
	if (blk.item_id !== null) continue;
	let id = `itm_${blk.id.startsWith('blk_') ? blk.id.slice(4) : blk.id}`;
	if (oldItemIds.has(id)) id += 'blk';
	link.set(blk.id, id);
	made.set(id, {
		calendar_id: blk.calendar_id,
		// SQL counts code points, not UTF-16 units
		title: blk.label === '' ? 'Block' : [...blk.label].slice(0, 300).join(''),
		type: blk.type,
		status: blk.status,
		created_at: blk.created_at,
		updated_at: blk.updated_at,
		created_by: blk.updated_by,
		updated_by: blk.updated_by,
		deleted_at: blk.deleted_at,
		deleted_batch: blk.deleted_batch,
	});
}

let compared = 0;
for (const { type, name } of oldObjects) {
	if (type !== 'table') continue;
	const cols = columns(a, name);
	const now = columns(b, name).map((c) => c.name);
	if (!now.length) continue; // reported as missing above
	for (const c of cols) if (!now.includes(c.name)) bad(`${name}: column ${c.name} is missing`);
	const added = now.filter((n) => !cols.some((c) => c.name === n));
	for (const n of added) if (!NEW_COLUMNS[name]?.includes(n)) bad(`${name}: column ${n} is new`);

	const pk = cols
		.filter((c) => c.pk)
		.sort((x, y) => x.pk - y.pk)
		.map((c) => c.name);
	// no primary key (the search index): the whole row is its own key
	const key = (r) => (pk.length ? pk : cols.map((c) => c.name)).map((c) => String(r[c])).join(' | ');
	const after = new Map();
	for (const r of rows(b, name)) after.set(key(r), [...(after.get(key(r)) ?? []), r]);

	for (const r of rows(a, name)) {
		compared++;
		const cur = after.get(key(r))?.shift();
		if (!cur) {
			bad(`${name}: missing row ${key(r)}`);
			continue;
		}
		for (const c of cols) {
			const want = name === 'blocks' && c.name === 'item_id' && link.has(r.id) ? link.get(r.id) : r[c.name];
			const same = Buffer.isBuffer(want) ? want.equals(cur[c.name]) : Object.is(want, cur[c.name]);
			if (!same) bad(`${name}: ${key(r)}: ${c.name} is ${show(cur[c.name])}, expected ${show(want)}`);
		}
		for (const n of added) if (cur[n] !== null) bad(`${name}: ${key(r)}: ${n} is not empty`);
	}

	const extra = [...after.values()].flat();
	if (name === 'items') {
		for (const r of extra) {
			const want = made.get(r.id);
			if (!want) {
				bad(`items: unexpected new row ${r.id}`);
				continue;
			}
			made.delete(r.id);
			for (const [c, v] of Object.entries(r)) {
				if (c === 'id') continue;
				// every column not copied from the block is empty, "Keep secret" and repeat-from-done are off
				const expected = c in want ? want[c] : c === 'private' || c === 'repeat_from_completion' ? 0 : null;
				if (!Object.is(v, expected))
					bad(`items: new ${r.id}: ${c} is ${show(v)}, expected ${show(expected)}`);
			}
		}
	} else if (name === '__drizzle_migrations') {
		if (extra.length !== MIGRATION_ROWS) bad(`${name}: ${extra.length} new rows, expected ${MIGRATION_ROWS}`);
	} else for (const r of extra) bad(`${name}: unexpected new row ${key(r)}`);
}
for (const id of made.keys()) bad(`items: missing the new item ${id}`);

a.close();
b.close();
if (problems.length) {
	console.log(problems.slice(0, 200).join('\n'));
	console.log(`FAILED: ${problems.length} differences`);
	process.exit(1);
}
console.log(`OK: ${compared} old rows unchanged, ${link.size} blocks got their item`);
