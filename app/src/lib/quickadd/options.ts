// Quick add: /type, /planner /calendar /both, /remind. Each matcher returns the last token it took, or null.
import { OFFSET_HELP, canonicalOffset } from '../remind';
import type { QATarget } from './types';
import { TARGET_WORDS, own } from './words';
import { range, type Scan } from './scan';

export function matchOption(s: Scan, i: number): number | null {
	const { tokens, low, problems, reminders, TYPE_WORDS } = s;
	const raw = tokens[i] ?? '';
	// --- /options (raw token, case-insensitive) ---
	if (raw.startsWith('/') && !/^\/\d/.test(raw)) {
		const k = raw
			.slice(1)
			.toLowerCase()
			.replace(/[,.;:!?]+$/, '');
		if (!k) {
			s.use('other', i);
			return i;
		}
		// /remind 2h · /remind 1d 2h · /remind2h (PRD §8: before the item's time; exact words only)
		if (k.startsWith('remind') && !own(TYPE_WORDS, k)) {
			s.use('remind', i);
			const glued = k.slice(6);
			const found: string[] = [];
			if (glued) {
				const o = canonicalOffset(glued);
				if (o) found.push(o);
				else problems.push(`\`${raw}\`: not a reminder time. ${OFFSET_HELP}`);
			}
			for (let j = i + 1; j < tokens.length; j++) {
				const len = low[j] === 'at' && low[j + 1] === 'start' ? 2 : 1;
				const o = canonicalOffset(len === 2 ? 'at start' : (low[j] ?? ''));
				if (!o) break;
				found.push(o);
				s.use('remind', ...range(j, len));
				j += len - 1;
				i = j;
			}
			if (!found.length && !glued) problems.push(`\`/remind\` needs a time after it. ${OFFSET_HELP}`);
			for (const o of found) if (!reminders.includes(o)) reminders.push(o);
			return i;
		}
		if (!k.includes('/')) {
			if (own(TYPE_WORDS, k)) s.type = own(TYPE_WORDS, k) ?? null;
			else if (own(TARGET_WORDS, k)) s.targets.add(own(TARGET_WORDS, k) as QATarget);
			else problems.push(`\`${raw}\` isn't an option. Type \`/\` to see the list.`);
			s.use(own(TYPE_WORDS, k) ? 'type' : own(TARGET_WORDS, k) ? 'on' : 'other', i);
			return i;
		}
	}
	if (raw.startsWith('#') && raw.length > 1) return i; // "#spot" stays in the title
	return null;
}
