// Card 30 (D-V4-46): compact block identity for page to-do reminders. `source_id` is `<pageId>:<nodeId>`
// and the reminders API caps sourceId at 40 chars; a page id is 19 chars, so a node id is 8.
import { clock, prettyDate, utcToLocal } from './time';

export const NODE_ID = /^[a-z0-9]{8}$/;
export const todoSourceId = (pageId: string, nodeId: string) => `${pageId}:${nodeId}`;

/** a fresh 8-char base36 id (same shape the server accepts) */
export function newNodeId(): string {
	const bytes = new Uint8Array(6);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
		.join('')
		.slice(0, 8);
}

/** the chip's label in the owner's zone and Region: `🔔 Fri 09:00` (DESIGN §2.9) */
export function chipLabel(dueAt: string, tz: string, h12 = false): string {
	const l = utcToLocal(dueAt, tz);
	return `🔔 ${prettyDate(l.date).slice(0, 3)} ${clock(l.minutes, h12)}`;
}
