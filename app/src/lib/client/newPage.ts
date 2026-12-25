// Create a page and open it. One in-flight latch for every "New page" button: a fast second tap while the first
// is still creating must not make a second (orphan) page (#307).
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { STARTERS, type StarterKind } from '$lib/starters';
import { del, post, apiFetch, NO_UNDO } from './api';
import { invalidateAll } from './refresh';
import { showError, showToast } from './toast.svelte';

let creating = false;

/** card 26 C7: the one-time hint marker survives the client-side navigation into the new page but never a
 *  reload or a later visit: the page component consumes it on first show. */
const HINT = 'lt:starter-hint:';
function forgetStarterHint(id: string) {
	try {
		sessionStorage.removeItem(`${HINT}${id}`);
	} catch {
		/* nothing stored */
	}
}
export function takeStarterHint(id: string): boolean {
	try {
		const key = `${HINT}${id}`;
		if (!sessionStorage.getItem(key)) return false;
		sessionStorage.removeItem(key);
		return true;
	} catch {
		return false; // a private-mode session: the page is fine, only the hint is skipped
	}
}

/** #545: a new page opens with the title focused; the marker survives the client-side navigation only */
const FOCUS = 'lt:focus-title:';
export function markFocusTitle(id: string) {
	try {
		sessionStorage.setItem(`${FOCUS}${id}`, '1');
	} catch {
		/* private mode */
	}
}
export function takeFocusTitle(id: string): boolean {
	try {
		const key = `${FOCUS}${id}`;
		if (!sessionStorage.getItem(key)) return false;
		sessionStorage.removeItem(key);
		return true;
	} catch {
		return false;
	}
}

/** returns the new page id, or null when another create is in flight or it failed */
export async function createPage(parentId: string | null): Promise<string | null> {
	if (creating) return null;
	creating = true;
	try {
		const r = await post<{ page: { id: string } }>('/api/pages', { parentId });
		await invalidateAll();
		markFocusTitle(r.page.id); // #545: the new page opens with its title focused
		await goto(`/pages/${r.page.id}`);
		return r.page.id;
	} catch (e) {
		showError(e);
		return null;
	} finally {
		creating = false;
	}
}

/** card 22 (D-V4-34): a copy of one of my templates. Undo trashes the copy through DELETE (no journal row,
 *  D-V4-23) and the toast exists even when the refresh fails. */
export async function createFromTemplate(
	templateId: string,
	parentId: string | null,
): Promise<string | null> {
	if (creating) return null;
	creating = true;
	try {
		const r = await post<{ page: { id: string } }>(`/api/pages/${templateId}/from-template`, { parentId });
		markFocusTitle(r.page.id);
		showToast('Created from template', {
			undo: async () => {
				try {
					await apiFetch('DELETE', `/api/pages/${r.page.id}`, undefined, NO_UNDO);
					// the copy is in Trash now: leave its own route before the refresh or the load 404s
					// ("Page not found" where the toast Undo was clicked, card 22 review; same rule as trash())
					if (page.url.pathname === `/pages/${r.page.id}`) await goto('/pages');
					await invalidateAll();
				} catch (e) {
					showError(e);
				}
			},
		});
		await invalidateAll().catch(() => {});
		await goto(`/pages/${r.page.id}`);
		return r.page.id;
	} catch (e) {
		showError(e);
		return null;
	} finally {
		creating = false;
	}
}

/** card 26 (D-V4-48): a starter is code, not a page — one call creates one normal page with its ready database.
 *  The toast Undo trashes every page root the tap created in one batch (restorable from Trash, no journal row). */
export async function createStarter(kind: StarterKind): Promise<string | null> {
	if (creating) return null;
	creating = true;
	let created: string | null = null;
	try {
		const r = await post<{ page: { id: string }; pageIds: string[] }>('/api/pages/starter', { kind });
		created = r.page.id;
		markFocusTitle(r.page.id);
		const ids = r.pageIds.length ? r.pageIds : [r.page.id];
		try {
			sessionStorage.setItem(`${HINT}${r.page.id}`, '1');
		} catch {
			/* private mode: the page is still created */
		}
		const name = STARTERS.find((s) => s.kind === kind)?.name ?? 'page';
		showToast(`Created ${name}`, {
			undo: async () => {
				try {
					await del('/api/pages/starter', { ids });
					// the pages are in Trash now: leave a route the refresh would 404 (card 22)
					if (ids.some((id) => page.url.pathname === `/pages/${id}`)) await goto('/pages');
					await invalidateAll();
				} catch (e) {
					showError(e);
				}
			},
		});
		// the toast/Undo must exist even when the refresh fails: the page is already on the server
		await invalidateAll().catch(() => {});
		await goto(`/pages/${r.page.id}`);
		return r.page.id;
	} catch (e) {
		// a failed POST is the only error: once the page exists, a cancelled/refused navigation must keep the
		// Created/Undo toast, and the hint marker must go so a later visit never shows it (C7)
		if (created) forgetStarterHint(created);
		else showError(e);
		return created;
	} finally {
		creating = false;
	}
}
