// Shared types (client + server).
/** v2: an item type key from the owner's item_types (built-ins keep their v1 keys: Work Exam Event Hobby Dating). */
export type ItemType = string;
export type TypeKey = ItemType | 'None';

export interface ItemTypeDTO {
	id: string;
	key: string;
	name: string;
	bg: string;
	ink: string;
	slug: string;
	position: number;
	builtin: boolean;
	shareDefault: boolean;
	countsDown: boolean;
	isDefault: boolean;
	/** card 10: show my items of this type on the Month grids (default true = old behaviour) */
	onCalendar: boolean;
	/** items + blocks using it (Settings only) */
	used?: number;
}
export const STATUSES = ['todo', 'doing', 'done'] as const;
export type Status = (typeof STATUSES)[number];

export function nextStatus(s: Status): Status {
	return s === 'todo' ? 'doing' : s === 'doing' ? 'done' : 'todo';
}

export interface ItemDTO {
	id: string;
	title: string;
	type: ItemType | null;
	status: Status;
	date: string | null;
	time: string | null;
	endDate: string | null;
	parentId: string | null;
	private: boolean;
	stepsDone: number;
	stepsTotal: number;
	editable: boolean;
	/** the page linked to the item (own items only) */
	pageId?: string;
	/** that page, resolved for the asker (item routes only) */
	page?: PageRef;
	/** RFC 5545 repeat rule (#72), e.g. FREQ=WEEKLY;BYDAY=MO,WE */
	rrule?: string | null;
	/** series item id when this is an expanded occurrence (#72) */
	seriesId?: string;
	/** YYYY-MM-DD of this specific occurrence (#72) */
	occurrenceDate?: string;
	/** YYYY-MM-DD start date of the repeating series (#72) */
	seriesDate?: string;
	/** stored excluded local dates of a repeating series (#72); ICS export, card 07 */
	exdates?: string[];
	/** card 09: the next date counts from completion instead of the scheduled date (D-V4-10) */
	repeatFromCompletion?: boolean;
	/** someone else's calendar, shared with me (read-only) */
	theirs?: boolean;
	owner?: PartnerTag;
	/** a hidden type shown only as "Busy" */
	busy?: boolean;
}

export interface PartnerTag {
	id: string;
	name: string;
	initial: string;
	color: string;
}

export type PageRef =
	{ id: string; title: string; icon: string | null } | { id: string; gone: 'trash' | 'unavailable' };

export interface BlockDTO {
	id: string;
	label: string;
	type: ItemType | null;
	startAt: string;
	endAt: string;
	status: Status;
	itemId: string | null;
	/** the linked item has a date of its own; false = only the block says when (set on planner reads) */
	itemDated?: boolean;
	itemType: ItemType | null;
	editable: boolean;
	/** a repeating block (timetable): the series rule; occurrences carry id `blk@date` and seriesId */
	rrule?: string | null;
	seriesId?: string | null;
	theirs?: boolean;
	owner?: PartnerTag;
	busy?: boolean;
	/** own blocks in calendar answers only: start of the item's notes, its page, and which time of several */
	notes?: string;
	/** visible to the user, or their own in Trash */
	page?: PageRef;
	part?: { n: number; of: number };
}

/** what a share code / grant lets the other person see: a type key, 'None' = no type, 'Blocks' = planner blocks */
export type ShareKind = string;

export interface CalendarPayload {
	items: ItemDTO[];
	blocks: BlockDTO[];
}

/** returned by every journaled write (DESIGN §11) */
export interface UndoRef {
	id: string;
	label: string;
}

export interface ApiError {
	error: { code: string; message: string };
}

/** week page month heatmap cell */
export interface HeatDay {
	date: string;
	inMonth: boolean;
	/** planner minutes on this day (midnight-crossing blocks split per day) */
	blockedMin: number;
	/** all-day items on this day that are not done and have no block */
	unblocked: number;
}

/** an uploaded file (DESIGN §12) */
export interface AttachmentDTO {
	id: string;
	name: string;
	mime: string;
	size: number;
	url: string;
}

// ---------- Keep (FEATURES §5) ----------
export interface ChecklistItem {
	id: string;
	text: string;
	checked: boolean;
	parentId: string | null;
}
export interface NoteDTO {
	id: string;
	type: 'text' | 'checklist';
	title: string;
	body: string;
	color: string | null;
	pinned: boolean;
	archived: boolean;
	trashed: boolean;
	labels: string[];
	binders: string[];
	items: ChecklistItem[];
	images: AttachmentDTO[];
	createdAt: string;
	updatedAt: string;
	revision: number;
}
export interface LabelDTO {
	id: string;
	name: string;
	count: number;
}
export interface BinderDTO {
	id: string;
	name: string;
	count: number;
}

// ---------- Pages (FEATURES §6) ----------
export interface PageNode {
	id: string;
	parentId: string | null;
	title: string;
	icon: string | null;
}
export interface PageDTO extends PageNode {
	/** card 31: the page cover's attachment id (an inline image), null = none */
	coverAttachmentId: string | null;
	isTemplate: boolean;
	archived: boolean;
	revision: number;
	updatedAt: string;
	createdAt: string;
	/** Tiptap JSON doc assembled from the page's blocks */
	doc: { type: 'doc'; content: unknown[] };
	crumbs: { id: string; title: string }[];
	/** internal link targets in this page -> current title + icon, or null = unavailable (gone / not mine) */
	links: Record<string, { title: string; icon: string | null; archived: boolean } | null>;
	pinned: boolean;
	/** what the viewer may do: their own page, or a share (D-01: explicit only) */
	access: 'owner' | 'edit' | 'view';
}
/** one source page that links to this page (card 20, D-V4-32); snippet = the linking block's plain text */
export interface BacklinkDTO {
	id: string;
	title: string;
	icon: string | null;
	archived: boolean;
	snippet: string;
}

// ---------- Databases (FEATURES PG-DB, DESIGN §7) ----------
export interface DbProp {
	id: string;
	name: string;
	type: import('./dbvalues').PropType;
	config: import('./dbvalues').PropConfig;
}
export interface DbView {
	id: string;
	name: string;
	type: 'table' | 'board' | 'calendar' | 'list' | 'gallery';
	config: import('./dbvalues').ViewConfig;
}
export interface DbRow {
	id: string;
	pageId: string | null;
	revision?: number;
	/** the record page's emoji and cover attachment (card 25 gallery); null when there is no page or none set */
	icon: string | null;
	coverId: string | null;
	/** propertyId -> stored value */
	values: Record<string, unknown>;
	/** properties whose stored value no longer fits the type (D-19: kept, flagged) */
	invalid?: string[];
}
export interface DatabaseDTO {
	id: string;
	title: string;
	pageId: string;
	props: DbProp[];
	views: DbView[];
	viewId: string;
	rows: DbRow[];
	total: number;
}

// ---------- Graph (DESIGN §10) ----------
export interface GraphDTO {
	nodes: {
		id: string;
		title: string;
		/** card 16: the page's emoji, null when none */
		icon: string | null;
		kind: 'page' | 'record';
		archived: boolean;
		parentId: string | null;
	}[];
	edges: { source: string; target: string; relation: 'parent' | 'link' }[];
	truncated: boolean;
	generatedAt: string;
}

// ---------- Reminders (FEATURES §9) ----------
export interface ReminderDTO {
	id: string;
	kind: 'relative' | 'absolute';
	/** "2 hour" style rule for relative ones */
	offset: string | null;
	dueAt: string | null;
	status: 'scheduled' | 'processing' | 'sent' | 'failed' | 'cancelled' | 'missed';
}
