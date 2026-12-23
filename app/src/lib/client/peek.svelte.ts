// Centre peek. Open state lives here (not in page.state: invalidateAll() resets page.state).
// pushState gives the peek its own URL + history entry, so Back closes it and reload = full page.
import { goto, pushState } from '$app/navigation';
import { calendarChanged } from './bus.svelte';
import { isPhone } from './phone';

export const peek = $state<{
	id: string | null;
	block: string | null;
	origin: { x: number; y: number } | null;
}>({
	id: null,
	block: null,
	origin: null,
});

let lastPointer: { x: number; y: number } | null = null;
let pushed = false;
let closing = false; // history.back() sent, popstate not yet seen

if (typeof window !== 'undefined') {
	window.addEventListener(
		'pointerdown',
		(e) => {
			lastPointer = { x: e.clientX, y: e.clientY };
		},
		{ capture: true },
	);
	// phone (#108): any link to an item opens the item sheet, wherever it is (Week, Due today, search, steps)
	window.addEventListener(
		'click',
		(e) => {
			const a = (e.target as Element | null)?.closest?.('a[href^="/item/"]') as HTMLAnchorElement | null;
			const id = a?.pathname.match(/^\/item\/([^/]+)$/)?.[1];
			if (!a || !id || a.hasAttribute('data-sveltekit-reload') || e.defaultPrevented) return;
			// #625: with a sheet already open, an /item/ link swaps the sheet on desktop too (no sheet over sheet)
			if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || (!isPhone() && !peek.id)) return;
			e.preventDefault(); // SvelteKit's router skips prevented clicks
			openItem(id);
		},
		{ capture: true },
	);
	// a link inside the sheet leaving for another screen: the sheet closes first, or the page opens under it
	window.addEventListener(
		'click',
		(e) => {
			const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
			if (!peek.id || !pushed || !a || a.target || a.hasAttribute('download')) return;
			if (a.hasAttribute('data-sveltekit-reload') || e.defaultPrevented) return;
			if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
			const url = new URL(a.href);
			if (url.origin !== location.origin || url.pathname.startsWith('/item/')) return;
			e.preventDefault();
			window.addEventListener('popstate', () => void goto(url.pathname + url.search + url.hash), { once: true }); // prettier-ignore
			closePeek();
		},
		{ capture: true },
	);
	// Back button (or our own history.back) closes the peek
	window.addEventListener('popstate', () => {
		closing = false;
		if (peek.id && location.pathname !== `/item/${peek.id}`) {
			pushed = false;
			peek.id = null;
			// a refresh still in flight while the URL changed can be dropped -> refetch once on close
			calendarChanged();
		}
	});
}

/** `block` = the planner block that was tapped: the sheet shows that time */
export function openItem(id: string, block: string | null = null) {
	if (closing) return;
	peek.origin = lastPointer;
	if (peek.id && pushed) {
		// swap item inside an open peek without stacking history
		history.replaceState(history.state, '', `/item/${id}`);
	} else {
		pushState(`/item/${id}`, { peekId: id });
		pushed = true;
	}
	peek.block = block;
	peek.id = id;
}

export function closePeek() {
	if (!peek.id || closing) return;
	if (pushed) {
		closing = true;
		history.back(); // popstate clears peek.id
	} else {
		peek.id = null;
		calendarChanged();
	}
}

/** Card 09 SHOULD 3: Back already popped the peek's own entry — drop the sheet, do not step history again. */
export function closePeekEntry() {
	if (!peek.id) return;
	pushed = false;
	closing = false;
	peek.id = null;
	calendarChanged();
}
