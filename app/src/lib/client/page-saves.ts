// One save line per open page: title, text, icon and cover share one revision, so they must go out one at a time.
import { ApiError, get, patch } from './api';
import { keepPageDraft, type PageDraft } from './offline';
import type { PageDTO, UndoRef, ReminderDTO } from '$lib/types';

type Fields = {
	title?: string;
	icon?: string | null;
	coverAttachmentId?: string | null;
	doc?: PageDTO['doc'];
};
type Saved = {
	page: PageDTO;
	undo?: UndoRef;
	todoCancelled?: string[];
	todoReminders?: Record<string, ReminderDTO[]>;
};
type Known = Pick<PageDTO, 'id' | 'revision' | 'title' | 'icon' | 'coverAttachmentId' | 'doc'>;
export type SaveLine = ReturnType<typeof saveLine>;

type Queue = { tail: Promise<unknown>; saved?: Known };
/** per page, shared by all its lines (each visit makes one): the queue and the last page this tab saved */
const shared = new Map<string, Queue>();

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const holds = (page: Known, f: Fields) =>
	(Object.keys(f) as (keyof Fields)[]).every((k) => same(page[k], f[k]));
const content = (p: Known) => [p.title, p.icon, p.coverAttachmentId, p.doc];

export function saveLine(page: Known) {
	const url = `/api/pages/${page.id}`;
	/** what the text and title on this line's screen are based on */
	let known = page;
	/** sent with no answer (same revision each, so the server stored at most one) */
	let lost: Fields[] = [];
	const take = (p: Known) => {
		known = p;
		lost = [];
	};

	/** title and text typed but not stored on the server: kept on this device for after sign-in */
	function keep({ title, doc }: Fields): boolean {
		if (title === undefined && !doc) return true;
		return keepPageDraft(page.id, known.revision, { ...(title === undefined ? {} : { title, titleWas: known.title }), ...(doc ? { doc } : {}) }); // prettier-ignore
	}

	async function send(queue: Queue, fields: Fields, editSession?: string): Promise<Saved> {
		const { saved } = queue;
		// another visit's icon or cover save: same title and text, so only the revision moved for us
		if (
			saved &&
			saved.revision > known.revision &&
			same(saved.title, known.title) &&
			same(saved.doc, known.doc)
		)
			take(saved);
		const seen = known;
		const unanswered = lost;
		try {
			const body = {
				...fields,
				...(fields.doc ? { columns: true } : {}),
				...(fields.title === undefined ? {} : { titleWas: seen.title }),
				revision: seen.revision,
				...(editSession ? { editSession } : {}),
			};
			const r = await patch<Saved>(url, body);
			take((queue.saved = r.page));
			// a rename can pass over text written elsewhere: that text is not on this screen, so the next
			// text save still has to meet "changed elsewhere" (unless it was our own, sent with no answer)
			if (fields.doc === undefined && r.page.revision > seen.revision + 1 && !same(r.page.doc, seen.doc))
				[known, lost] = [{ ...seen, title: r.page.title }, unanswered];
			// a title renamed elsewhere is not in the title box yet: a rename from here still has to meet it
			if (fields.title === undefined) known = { ...known, title: seen.title };
			return r;
		} catch (e) {
			const status = e instanceof ApiError ? e.status : -1;
			if (status === 401) keep(fields);
			if (status === 0 || status >= 500) lost.push(fields);
			// #594: a 409 after a lost reply may be our own write
			if (status !== 409 || !lost.length) throw e;
			const cur = await get<{ page: PageDTO }>(url).catch(() => null);
			// all of it must match: an unchanged field alone does not prove the write was ours
			if (!cur || !lost.some((f) => same(content(cur.page), content({ ...known, ...f })))) throw e;
			take((queue.saved = cur.page));
			return holds(cur.page, fields) ? cur : send(queue, fields, editSession);
		}
	}

	return {
		save(fields: Fields, editSession?: string): Promise<Saved> {
			// made by the first save, not by the line: server rendering makes lines too and never saves
			const queue = shared.get(page.id) ?? { tail: Promise.resolve() };
			shared.set(page.id, queue);
			const next = queue.tail.then(() => send(queue, fields, editSession));
			queue.tail = next.catch(() => {});
			return next;
		},
		keep,
		/** text put back from an older revision: saving it must meet "changed elsewhere", not overwrite */
		rebase({ revision, titleWas: title = known.title, doc }: PageDraft) {
			// the text the draft was based on is unknown here: `doc` must match nothing, so no save takes over newer text
			known = {
				...known,
				revision,
				title,
				...(doc && revision !== known.revision ? { doc: null as never } : {}),
			};
		},
		/** Undo puts fields back without a new revision: a refresh of the same revision is what we now know.
		 *  The title box follows every refresh unless it is being typed in, so what it saw does too */
		sync(fresh: Known, typing = false) {
			if (fresh.id !== page.id) return;
			const title = typing ? known.title : fresh.title;
			known = fresh.revision === known.revision ? { ...fresh, title } : { ...known, title };
		},
		/** resolves when nothing of this page is running or queued */
		async idle() {
			let tail;
			while (tail !== (tail = shared.get(page.id)?.tail)) await tail;
		},
	};
}
