// What another app sends to Keep (#117 #732 #733 #734): splitting it into a note, and the Android app's inbox.
import { shareInbox } from './native';

const TITLE_MAX = 200;
const BODY_MAX = 20_000; // the server's note body cap

/** at most `max` code units, never inside an emoji */
const head = (s: string, max: number) =>
	s.length <= max ? s : s.slice(0, new Intl.Segmenter().segment(s).containing(max)?.index ?? max);

/** subject or first line = title, the rest = body; a title too long stays whole in the body (#733) */
export function shareSeed(rawTitle: string, rawText: string, rawUrl = '') {
	const t = rawTitle.trim();
	let txt = rawText.trim();
	const link = rawUrl.trim();
	if (link && !txt.includes(link)) txt = txt ? `${txt}\n${link}` : link;
	const lines = txt.split(/\r?\n/);
	let title = t || (lines[0] ?? '').trim();
	let body: string;
	if (title.length > TITLE_MAX) {
		body = t && !txt.startsWith(t) ? `${t}\n${txt}`.trim() : txt;
		const space = title.lastIndexOf(' ', TITLE_MAX);
		title = (space > 0 ? title.slice(0, space) : head(title, TITLE_MAX)).trimEnd();
	} else if (!t) body = lines.slice(1).join('\n').trim();
	else if (txt.startsWith(t))
		body = txt
			.slice(t.length)
			.replace(/^\r?\n/, '')
			.trim();
	else body = txt;
	return { title, body: head(body, BODY_MAX), cut: body.length > BODY_MAX };
}

/** already opened in this run of the page; after a reload an unsaved share is offered again */
const taken = new Set<string>();
let dropping: Promise<unknown> | undefined;
const waiting = async () => {
	await dropping;
	const r = await shareInbox()?.pending().catch(() => undefined); // prettier-ignore
	return r?.shares.filter((s) => !taken.has(s.id)) ?? [];
};
/** another account signed in: what was shared before is not known to be its own. Answers how many went */
export function dropShares(): Promise<number> {
	const run = async () => {
		const all = (await shareInbox()?.pending().catch(() => undefined))?.shares ?? []; // prettier-ignore
		for (const s of all) await shareInbox()?.done({ id: s.id }).catch(() => {}); // prettier-ignore
		return all.length;
	};
	const p = run();
	dropping = p;
	return p;
}
export const hasShare = async () => (await waiting()).length > 0;
export async function takeShare() {
	const s = (await waiting())[0];
	if (!s || taken.has(s.id)) return;
	taken.add(s.id);
	return {
		...shareSeed(s.title, s.text),
		id: s.id,
		/** the note is saved (or queued, or thrown away on purpose): the app may forget the share */
		done: () => void shareInbox()?.done({ id: s.id }).catch(() => {}), // prettier-ignore
	};
}
