// 4.3 Keep links: move a Keep note to a top-level Page or a Planner/Calendar Item (atomic + Undo).
// It moves, it is not copied: the note leaves Keep (checklist/labels/binders/shares removed, open keep_note
// reminders cancelled, attachment refs moved to the new page/item, FTS updated). Undo restores the exact
// note (colour, labels, binders, pinned, archived, checklist, images, open reminders) and removes the
// created page/item/block/reminder. Shares are NOT restored on Undo (access never comes back via Ctrl+Z).
import { z } from 'zod';
import { handle } from '../db';
import { ApiFail, bad, notFound } from '../http';
import { zDate, zTime, zType } from '../validate';
import * as attachments from '../attachments';
import * as fts from '../search';
import * as keep from './keep';
import * as pages from './pages';
import * as itemsRepo from './items';
import * as blocksRepo from './blocks';
import * as itemTypesRepo from './itemtypes';
import * as reminders from '../reminders';
import { level, need } from './shares';
import { undoable, type Target, type UndoRef } from '../undo';
import { ALL_DAY_REF } from '$lib/remind';
import { isoPlus, localToUtc, minutesOf, nowUtcIso } from '$lib/time';
import type { BlockDTO, ChecklistItem, ItemDTO, NoteDTO, PageDTO } from '$lib/types';

export const PLAN_REMINDS = ['none', 'at_start', '15min', '2h', '1d', '2d', '3d', '1w'] as const;
export type PlanRemind = (typeof PLAN_REMINDS)[number];

export const planSchema = z
	.object({
		date: zDate,
		startTime: zTime.nullable().default(null),
		endTime: zTime.nullable().default(null),
		showOn: z.enum(['calendar', 'planner', 'both']).default('calendar'),
		type: zType.default(null),
		remind: z.enum(PLAN_REMINDS).default('none'),
	})
	.strict();
export type PlanInput = z.infer<typeof planSchema>;

const db = () => handle().sqlite;

/** Only the owner can move a note out of Keep. Active and archived allowed; trashed refused. */
function ownLive(userId: string, id: string): NoteDTO {
	const a = level('note', userId, id);
	if (a) {
		need('note', userId, id, 'owner');
		return keep.get(userId, id);
	}
	const mine = db()
		.prepare(`SELECT deleted_at FROM keep_notes WHERE id = ? AND owner_id = ?`)
		.get(id, userId) as { deleted_at: string | null } | undefined;
	if (mine?.deleted_at) bad('Trashed notes cannot be moved. Restore it first.', 'trashed');
	return notFound();
}

const cutChars = (s: string, max: number) => Array.from(s).slice(0, max).join('');

function noteTitle(note: NoteDTO, fallback: string): string {
	const t = note.title.trim();
	if (t) return cutChars(t, 300);
	const firstLine = note.body
		.split('\n')
		.map((l) => l.trim())
		.find(Boolean);
	if (firstLine) return cutChars(firstLine, 80);
	const firstItem = note.items.map((i) => i.text.trim()).find(Boolean);
	if (firstItem) return cutChars(firstItem, 80);
	return fallback;
}

function checklistDepths(items: ChecklistItem[]): number[] {
	const byId = new Map(items.map((i) => [i.id, i]));
	return items.map((it) => {
		let d = 0;
		let cur = it.parentId;
		const seen = new Set<string>([it.id]);
		while (cur && !seen.has(cur) && d < keep.MAX_DEPTH) {
			seen.add(cur);
			const parent = byId.get(cur);
			if (!parent) break;
			d++;
			cur = parent.parentId;
		}
		return d;
	});
}

const escLabel = (s: string) => s.replaceAll('[', '\\[').replaceAll(']', '\\]');

/** Convert a Keep note's text, checklist, and images into Markdown for an item's notes. */
export function noteToItemNotes(note: NoteDTO): string | null {
	const parts: string[] = [];
	const body = note.body.trim();
	if (body) parts.push(body);
	if (note.items.length) {
		const depths = checklistDepths(note.items);
		const lines = note.items.map(
			(it, i) => `${'  '.repeat(depths[i] ?? 0)}- [${it.checked ? 'x' : ' '}] ${it.text}`,
		);
		parts.push(lines.join('\n'));
	}
	if (note.images.length) {
		parts.push(note.images.map((im) => `[${escLabel(im.name)}](${im.url})`).join('\n'));
	}
	if (!parts.length) return null;
	const out = parts.join('\n\n');
	if (out.length > 20_000)
		bad(
			"This note is too long for an item's notes (20,000 characters max). Try Make page instead.",
			'too_long',
		);
	return out;
}

type TiptapNode = {
	type: string;
	attrs?: Record<string, unknown>;
	text?: string;
	marks?: unknown[];
	content?: TiptapNode[];
};

function checklistToTaskList(items: ChecklistItem[]): TiptapNode | null {
	if (!items.length) return null;
	const known = new Set(items.map((i) => i.id));
	const children = new Map<string | null, ChecklistItem[]>();
	for (const it of items) {
		const key = it.parentId && known.has(it.parentId) ? it.parentId : null;
		const list = children.get(key);
		if (list) list.push(it);
		else children.set(key, [it]);
	}
	const build = (parentId: string | null): TiptapNode[] =>
		(children.get(parentId) ?? []).map((it) => {
			const para: TiptapNode = it.text
				? { type: 'paragraph', content: [{ type: 'text', text: it.text }] }
				: { type: 'paragraph' };
			const kids = build(it.id);
			return {
				type: 'taskItem',
				attrs: { checked: it.checked },
				content: kids.length ? [para, { type: 'taskList', content: kids }] : [para],
			};
		});
	const roots = build(null);
	return roots.length ? { type: 'taskList', content: roots } : null;
}

/** Convert a Keep note's text, checklist, and images into a valid Tiptap document. */
export function noteToPageDoc(note: NoteDTO): { type: 'doc'; content: unknown[] } {
	const content: TiptapNode[] = [];
	if (note.body.trim()) {
		for (const line of note.body.trimEnd().split('\n'))
			content.push(
				line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' },
			);
	}
	const list = checklistToTaskList(note.items);
	if (list) content.push(list);
	for (const img of note.images) {
		if (attachments.isInlineName(img.name)) {
			content.push({
				type: 'image',
				attrs: { src: `/api/attachments/${img.id}`, alt: img.name.trim() || 'Image' },
			});
		} else {
			content.push({
				type: 'paragraph',
				content: [{ type: 'text', text: `Attachment: ${img.name} (${img.url})` }],
			});
		}
	}
	return { type: 'doc', content };
}

function noteReminderIds(ownerId: string, noteId: string): string[] {
	return (
		db()
			.prepare(
				`SELECT id FROM reminders WHERE owner_id = ? AND source_type = 'keep_note' AND source_id = ? AND status IN ('scheduled', 'processing')`,
			)
			.all(ownerId, noteId) as { id: string }[]
	).map((r) => r.id);
}

function refTargets(sourceType: string, sourceId: string): Target[] {
	return (
		db()
			.prepare(`SELECT id FROM attachment_refs WHERE source_type = ? AND source_id = ?`)
			.all(sourceType, sourceId) as { id: string }[]
	).map((r) => ({ t: 'attachment_refs' as const, id: r.id }));
}

function removeNoteForMove(ownerId: string, noteId: string, remIds: string[]): void {
	if (remIds.length) {
		const now = nowUtcIso();
		const q = remIds.map(() => '?').join(',');
		db()
			.prepare(
				`UPDATE reminders SET status = 'cancelled', updated_at = ? WHERE owner_id = ? AND id IN (${q})`,
			)
			.run(now, ownerId, ...remIds);
	}
	attachments.dropRefs('keep_note', noteId);
	fts.unindex('note', noteId);
	db().prepare(`DELETE FROM keep_notes WHERE id = ? AND owner_id = ?`).run(noteId, ownerId);
}

export function makePage(
	u: App.SafeUser,
	noteId: string,
): { page: PageDTO; reminderOff: boolean; undo: UndoRef } {
	const note = ownLive(u.id, noteId);
	const title = noteTitle(note, 'Untitled');
	const doc = noteToPageDoc(note);
	pages.checkDoc(doc);
	const remIds = noteReminderIds(u.id, note.id);
	const targets: Target[] = [
		...keep.noteRows(note.id),
		...remIds.map((id) => ({ t: 'reminders' as const, id })),
	];
	const r = undoable(u.id, 'Move note to page', targets, () => {
		const made = pages.create(u.id, { parentId: null, title });
		const page = pages.update(u.id, made.id, { doc });
		removeNoteForMove(u.id, note.id, remIds);
		return {
			result: page,
			created: [{ t: 'pages', id: made.id }, ...refTargets('page_block', made.id)],
		};
	});
	return { page: r.result, reminderOff: remIds.length > 0, undo: r.undo };
}

export function planNote(
	u: App.SafeUser,
	noteId: string,
	p: PlanInput,
): { item: ItemDTO; block?: BlockDTO; reminderSkipped?: boolean; reminderOff: boolean; undo: UndoRef } {
	const note = ownLive(u.id, noteId);
	itemTypesRepo.mustHave(u.id, p.type);
	if (p.endTime && !p.startTime) bad('End time needs a start time.');
	if (p.startTime && p.endTime) {
		const dur = minutesOf(p.endTime) - minutesOf(p.startTime);
		if (dur <= 0) bad('End time must be after start time.');
		if ((p.showOn === 'planner' || p.showOn === 'both') && dur < 15)
			bad('Planner block must be at least 15 minutes.');
	}
	if ((p.showOn === 'planner' || p.showOn === 'both') && !p.startTime) bad('Pick a start time for Planner.');
	let blockRange: { startAt: string; endAt: string } | undefined;
	if (p.showOn === 'planner' || p.showOn === 'both') {
		const startAt = localToUtc(p.date, p.startTime as string, u.timezone);
		const endAt = p.endTime
			? localToUtc(p.date, p.endTime, u.timezone)
			: isoPlus(startAt, Math.max(15, u.blockMin) * 60_000);
		if (Date.parse(endAt) <= Date.parse(startAt))
			bad('That time falls in a daylight-saving clock jump. Pick another time.');
		blockRange = { startAt, endAt };
	}

	const title = noteTitle(note, 'Note');
	const notes = noteToItemNotes(note);
	const remIds = noteReminderIds(u.id, note.id);
	const targets: Target[] = [
		...keep.noteRows(note.id),
		...remIds.map((id) => ({ t: 'reminders' as const, id })),
	];

	const r = undoable(u.id, 'Move note to plan', targets, () => {
		const itemDate = p.showOn === 'planner' ? null : p.date;
		const itemTime = p.showOn === 'planner' ? null : p.startTime;
		const item = itemsRepo.create(
			u.id,
			itemsRepo.itemCreateSchema.parse({
				title,
				type: p.type,
				status: 'todo',
				date: itemDate,
				time: itemTime,
				endDate: null,
				parentId: null,
				notes,
				private: false,
				rrule: null,
				pageId: null,
			}),
		);
		const created: Target[] = [{ t: 'items', id: item.id }];

		let block: blocksRepo.BlockRow | undefined;
		if (blockRange) {
			block = blocksRepo.create(u.id, {
				itemId: item.id,
				label: cutChars(title, 200),
				type: p.type,
				startAt: blockRange.startAt,
				endAt: blockRange.endAt,
			});
			created.push({ t: 'blocks', id: block.id });
		}

		for (const img of note.images) attachments.addRef(u.id, img.id, 'planner_item', item.id);
		created.push(...refTargets('planner_item', item.id));

		let reminderSkipped: boolean | undefined;
		if (p.remind !== 'none') {
			const srcType: reminders.Source = p.showOn === 'planner' && block ? 'planner_block' : 'planner_item';
			const srcId = p.showOn === 'planner' && block ? block.id : item.id;
			try {
				const rem =
					p.remind === 'at_start'
						? reminders.add(u.id, srcType, srcId, {
								at: localToUtc(p.date, p.startTime ?? ALL_DAY_REF, u.timezone),
							})
						: reminders.add(u.id, srcType, srcId, { offset: p.remind });
				created.push({ t: 'reminders', id: rem.id });
			} catch (e) {
				if (e instanceof ApiFail && e.code === 'past') reminderSkipped = true;
				else throw e;
			}
		}

		removeNoteForMove(u.id, note.id, remIds);
		return {
			result: {
				item: itemsRepo.one(u.id, item),
				block: block ? blocksRepo.toDTO(block, item.type, !!item.date) : undefined,
				...(reminderSkipped ? { reminderSkipped } : {}),
			},
			created,
		};
	});
	// the plan's own reminder takes the place of the note's
	return { ...r.result, reminderOff: p.remind === 'none' && remIds.length > 0, undo: r.undo };
}
