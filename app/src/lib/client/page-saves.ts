// One save line per open page: title, text, icon and cover share one revision, so they must go out one at a time.
import { ApiError, get, patch } from './api';
import type { PageDTO, UndoRef } from '$lib/types';

type Fields = {
	title?: string;
	icon?: string | null;
	coverAttachmentId?: string | null;
	doc?: PageDTO['doc'];
};
type Saved = { page: PageDTO; undo?: UndoRef; todoCancelled?: string[] };
export type SaveLine = ReturnType<typeof saveLine>;

const holds = (page: PageDTO, f: Fields) =>
	(Object.keys(f) as (keyof Fields)[]).every((k) => JSON.stringify(page[k]) === JSON.stringify(f[k]));

export function saveLine(id: string, revision: number) {
	const url = `/api/pages/${id}`;
	let tail: Promise<unknown> = Promise.resolve();
	/** sent with no answer (same revision each, so the server stored at most one) */
	let lost: Fields[] = [];

	async function send(fields: Fields, editSession?: string): Promise<Saved> {
		try {
			const r = await patch<Saved>(url, { ...fields, revision, ...(editSession ? { editSession } : {}) });
			revision = r.page.revision;
			lost = [];
			return r;
		} catch (e) {
			const status = e instanceof ApiError ? e.status : -1;
			if (status === 0 || status >= 500) lost.push(fields);
			// #594: a 409 after a lost reply may be our own write
			if (status !== 409 || !lost.length) throw e;
			const cur = await get<{ page: PageDTO }>(url).catch(() => null);
			if (cur?.page.revision !== revision + 1 || !lost.some((f) => holds(cur.page, f))) throw e;
			revision = cur.page.revision;
			lost = [];
			return holds(cur.page, fields) ? cur : send(fields, editSession);
		}
	}

	return {
		save(fields: Fields, editSession?: string): Promise<Saved> {
			const next = tail.then(() => send(fields, editSession));
			tail = next.catch(() => {});
			return next;
		},
	};
}
