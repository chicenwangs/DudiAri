import type { ItemType, ItemTypeDTO } from '../types';

export interface QAContext {
	today: string; // local YYYY-MM-DD
	nowMinutes: number; // local minutes since 00:00
	/** drag-created range on a timeline: used when the text has no day / no time of its own (typed ones win) */
	slot?: QASlot;
	/** the day on screen (phone +, #93): used when the text has no day of its own; relative words still count from today */
	day?: string;
	/** the user's item types (default: the 5 built-ins) */
	types?: Pick<ItemTypeDTO, 'key' | 'slug' | 'name' | 'isDefault'>[];
	/** no destination typed: 'planner' (default) or 'calendar' */
	qaTarget?: 'planner' | 'calendar';
	/** single time = this many minutes (default 60) */
	blockMin?: number;
	/** 'us' reads 11/16 as M/D first (default 'my' = D/M) */
	region?: 'my' | 'us';
	/** start positions (in the typed text) of words that stay text: they fill nothing */
	keep?: number[];
}
export interface QASlot {
	date: string; // local YYYY-MM-DD
	start: number; // minutes from 00:00
	end: number; // minutes from the start day's 00:00 (> 1440 = next day)
	/** day only (month cell double-click): no time from the slot, defaults to the calendar */
	day?: boolean;
}
export type QATarget = 'planner' | 'calendar' | 'both';
export interface QAParse {
	ok: boolean; // = problems.length === 0
	title: string;
	/** `title` before the 300 character cap */
	fullTitle: string;
	/** null = No type (owner 2026-11-16: never a default type) */
	type: ItemType | null;
	typeSet: boolean;
	target: QATarget;
	targetSet: boolean;
	date: string;
	dateSet: boolean;
	/** start HH:MM (snapped when a block is made) or null = all day */
	time: string | null;
	startMinutes: number | null;
	/** block only (planner/both): end minutes from the start day's 00:00 (> 1440 = next day) */
	endMinutes: number | null;
	endTime: string | null;
	endNextDay: boolean;
	/** time came from the dragged slot (no time typed) */
	fromSlot: boolean;
	notes: string[]; // informational, e.g. "rounded to 15 min"
	warnings: string[]; // shown with the result, never block
	/** /remind offsets in their canonical spelling (15min, 1h, 0min), set on what gets created */
	reminders: string[];
	/** RFC 5545 repeat rule when "every …" is typed (#72) */
	rrule?: string | null;
	problems: string[]; // shown on Enter; `code` in backticks
	/** the typed characters that are not title, one entry per word, in order */
	used: QASpan[];
	/** "all day" was typed */
	allDay?: true;
}
export type QAField = 'day' | 'time' | 'type' | 'on' | 'remind' | 'repeat' | 'other';
/** text.slice(from, to) is one understood word */
export interface QASpan {
	from: number;
	to: number;
	field: QAField;
}

export interface QAOption {
	group: 'Type' | 'Goes to' | 'Remind';
	token: string; // inserted text incl. prefix, e.g. "/hobby"
	label: string;
	hint: string;
	type?: ItemType;
	target?: QATarget;
	/** old words that still pick this option (/exam -> Deadline) */
	aliases?: string[];
}
