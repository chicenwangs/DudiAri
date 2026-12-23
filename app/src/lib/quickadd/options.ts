// Quick add: /type, /planner /calendar /both, /remind. Each matcher returns the last token it took, or null.
import { parseOffset } from '../remind';
import type { QATarget } from './types';
import { TARGET_WORDS, own } from './words';
import type { Scan } from './scan';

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
				if (parseOffset(glued)) found.push(glued);
				else problems.push(`\`${raw}\`: reminder times are 1w, 3d, 2d, 1d, 2h or 15min.`);
			}
			for (let j = i + 1; j < tokens.length && parseOffset(low[j] ?? ''); j++) {
				found.push(low[j] as string);
				s.use('remind', j);
				i = j;
			}
			if (!found.length && !glued)
				problems.push('`/remind` needs a time after it: 1w, 3d, 2d, 1d, 2h or 15min.');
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
