// Quick add: the "/" menu, ghost hint and destination switch (pure, used by the palette).
import { LEGACY_SLUGS, defaultTypes } from '../itemtypes';
import type { QAContext, QAOption, QAParse, QATarget } from './types';
import { TARGET_WORDS, own } from './words';

/** the "/" menu: the user's types (default marked), then destinations (default marked) */
export function slashOptions(ctx: Pick<QAContext, 'types' | 'qaTarget'> = {}): QAOption[] {
	const cal = ctx.qaTarget === 'calendar';
	return [
		...(ctx.types ?? defaultTypes()).map((t) => ({
			group: 'Type' as const,
			token: `/${t.slug}`,
			label: t.name,
			hint: 'type',
			type: t.key,
			aliases: Object.keys(LEGACY_SLUGS).filter((w) => LEGACY_SLUGS[w] === t.key && w !== t.slug),
		})),
		{ group: 'Goes to', token: '/planner', label: 'Planner', hint: cal ? 'time block' : 'default · time block', target: 'planner' },
		{ group: 'Goes to', token: '/calendar', label: 'Calendar', hint: cal ? 'default · item' : 'big event only', target: 'calendar' },
		{ group: 'Goes to', token: '/both', label: 'Both', hint: 'calendar + block', target: 'both' },
		{ group: 'Remind', token: '/remind', label: 'Reminder', hint: 'then 15min 1h 2d 1w or at start' },
	]; // prettier-ignore
}

/** The token being typed at the end of the text, if it is an option prefix (`/x`). */
export function activeOptionToken(text: string): string | null {
	if (!text || /\s$/.test(text)) return null;
	const t = text.split(/\s/).pop() ?? '';
	return t.startsWith('/') && !/^\/\d/.test(t) ? t : null;
}

export function optionsFor(token: string, ctx: Pick<QAContext, 'types' | 'qaTarget'> = {}): QAOption[] {
	const q = token.slice(1).toLowerCase();
	return slashOptions(ctx).filter(
		(o) =>
			o.token.slice(1).startsWith(q) ||
			o.label.toLowerCase().startsWith(q) ||
			!!o.aliases?.some((a) => a.startsWith(q)),
	);
}

/** Grey ghost text after the cursor: rest of an option being typed, else the slots still missing. */
export function ghostHint(
	text: string,
	p: QAParse,
	slotted: boolean | 'day' = false,
	ctx: Pick<QAContext, 'types' | 'qaTarget'> = {},
): string {
	if (!text)
		return slotted === 'day'
			? 'title   optional: time  /type  /both'
			: slotted
				? 'title   optional: /type  /calendar'
				: 'title  day  time   optional: /type  /calendar or /both';
	const tok = activeOptionToken(text);
	if (tok) {
		if (tok.length < 2) return '';
		const first = optionsFor(tok, ctx)[0];
		return first && first.token.startsWith(tok.toLowerCase()) ? first.token.slice(tok.length) : '';
	}
	const missing: string[] = [];
	if (!p.title) missing.push('title');
	if (!p.dateSet && !slotted) missing.push('day');
	if (p.time === null && !slotted) missing.push('time');
	if (!p.typeSet) missing.push('/type');
	if (!p.targetSet) missing.push(slotted === 'day' ? '/both' : '/calendar or /both');
	if (!missing.length) return '';
	return (text.endsWith(' ') ? ' ' : '  ') + missing.join('  ');
}

const TARGET_TOKEN: Record<QATarget, string> = { planner: '', calendar: '/calendar', both: '/both' };
/** Replace any destination option in the text with `target` (planner = no token, it is the default). */
export function withTarget(text: string, target: QATarget): string {
	const kept = text
		.split(/(\s+)/)
		.filter((t) => {
			const k = t.toLowerCase().replace(/[,.;:!?]+$/, '');
			return !(k.startsWith('/') && own(TARGET_WORDS, k.slice(1)));
		})
		.join('')
		.replace(/\s{2,}/g, ' ')
		.trimEnd();
	const tok = TARGET_TOKEN[target];
	return tok ? `${kept}${kept ? ' ' : ''}${tok} ` : kept ? `${kept} ` : '';
}
