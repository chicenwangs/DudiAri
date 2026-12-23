// Back closes the top layer first (G2, #91). Every open sheet, dialog or menu owns one history entry, so the
// browser Back, the Android Back button (MainActivity: WebView history back) and predictive back all close it.
// Item peek and Keep note keep their own entries (they have URLs / their own popstate).
import { goto, pushState, replaceState } from '$app/navigation';
import { invalidateAll, refreshing } from './refresh';

/** `close` answering STAY = the layer stays (something in it still needs the person). Not `false`:
 *  `() => (open = false)` returns that */
export const STAY = Symbol('stay');
type Layer = { id: number; node: Node; close: () => unknown; gone: boolean };
const stack: Layer[] = [];
let skip = 0; // popstates from our own history.back() after a layer closed in the UI
const waiting: (() => void)[] = []; // layers opened while such a back() still runs: an entry pushed now would be lost
let leaving = false; // a link / goto is replacing the page: its new entry replaces the layer's

if (typeof window !== 'undefined')
	addEventListener('popstate', () => {
		const self = skip > 0;
		const top = self ? (skip--, null) : stack.pop();
		if (top) {
			top.gone = true;
			if (top.close() === STAY) {
				top.gone = false;
				stack.push(top);
				// next task: SvelteKit's own popstate listener has to be done first
				setTimeout(() => stack.includes(top) && pushState('', { layer: top.id }));
			}
		}
		// SvelteKit drops a data refresh in flight on any popstate (e.g. save + close a dialog): refetch once
		// (next task: SvelteKit's own popstate listener resets its load token after ours runs)
		if ((self || top) && refreshing()) setTimeout(() => void invalidateAll());
		// landed on the entry of a layer that is already gone (it closed while a new one opened, e.g. a sheet's
		// outro still running): step over it, one Back = one visible change
		const at = history.state?.['sveltekit:states']?.layer;
		if (at && !stack.some((l) => l.id === at)) {
			skip++;
			history.back();
		}
		// next task: SvelteKit's own popstate listener has to be done first
		if (!skip && waiting.length) setTimeout(() => waiting.splice(0).forEach((enter) => enter()));
	});

/** call right before a goto() that closes a layer (beforeNavigate can fire too late for the layer's Back) */
export function leave() {
	leaving = true;
	setTimeout(() => (leaving = false), 50);
}
/** root layout: beforeNavigate(leavingPage) so a goto() from a closing layer doesn't undo itself */
export function leavingPage(nav: { type: string }) {
	if (nav.type !== 'popstate') leave();
}
// a link inside a menu: the menu closes (and its anchor leaves the DOM) before SvelteKit starts the navigation
if (typeof window !== 'undefined')
	addEventListener(
		'click',
		(e) => {
			const a = (e.target as Element | null)?.closest?.('a[href]');
			if (!a || a.hasAttribute('download') || (a as HTMLAnchorElement).target) return;
			leave();
			// #221: the open layer's entry is the current one. Step back off it first, then follow the link, so one
			// Back from the new page lands on the page under the layer (a replaced entry would keep its navigation
			// index and SvelteKit would treat that Back as a shallow state change: new URL, old page).
			// Item links are the item sheet's (peek.svelte.ts); same-page, modified and other-origin clicks stay as they are.
			const top = stack[stack.length - 1];
			const url = new URL((a as HTMLAnchorElement).href);
			const plain = !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
			if (
				!top ||
				!ours(top.id) ||
				!plain ||
				url.origin !== location.origin ||
				url.pathname.startsWith('/item/')
			)
				return;
			e.preventDefault(); // SvelteKit's router skips it; the layer's own click handler still closes it
			addEventListener('popstate', () => setTimeout(() => void goto(url.pathname + url.search + url.hash)), { once: true }); // prettier-ignore
			// off every layer at once (a menu inside a sheet): one popstate, and Back lands under all of them
			skip++;
			history.go(-stack.length);
			for (const l of stack.splice(0).reverse()) {
				l.gone = true;
				l.close();
			}
		},
		true,
	);

/** how many history entries are open layers (the item sheet's own included) */
export const layerCount = () => stack.length;

// SvelteKit keeps shallow state here; unlike page.state it survives invalidateAll()
const ours = (id: number) => history.state?.['sveltekit:states']?.layer === id;
let ids = 0;
let pending: { id: number; dropped: boolean } | null = null; // a closed layer about to go back

/** Svelte action for a layer's root element: `use:backCloses={() => (open = false)}`. */
export function backCloses(node: HTMLElement, close: () => unknown) {
	const id = ++ids;
	const layer: Layer = { id, node, close: () => close(), gone: false };
	let dead = false;
	// a layer swapped for a new one in the same tick (e.g. a new slot popup, or a menu row opening a sheet) reuses
	// its entry. A microtask: Svelte may mount the new layer before it destroys the old one in the same flush.
	const enter = () => {
		if (dead) return;
		if (skip) return void waiting.push(enter);
		if (pending && ours(pending.id)) {
			pending.dropped = true;
			replaceState('', { layer: id });
		} else pushState('', { layer: id });
		pending = null;
	};
	queueMicrotask(enter);
	stack.push(layer);
	return {
		update(next: () => unknown) {
			close = next;
		},
		destroy() {
			dead = true;
			const i = stack.indexOf(layer);
			if (i >= 0) stack.splice(i, 1);
			if (layer.gone) return; // closed by Back: its entry is already used
			// after this flush (a layer swapped in the same tick reuses the entry), but still in this task: a later
			// timer could fire after a new navigation began. Links and goto() have set leaving by now.
			const mine = { id, dropped: false };
			pending = mine;
			// two microtasks: when Svelte destroys this layer before mounting its replacement in the same flush,
			// the new layer's mount microtask still sees `pending` and reuses the entry instead of pushing a
			// second one (one sheet swapped for another = one Back, one visible change)
			queueMicrotask(() =>
				queueMicrotask(() => {
					if (mine.dropped) return;
					if (pending === mine) pending = null;
					if (leaving || !ours(id)) return;
					skip++;
					history.back();
				}),
			);
		},
	};
}

/**
 * Card 09 SHOULD 3: a layer whose surface already pushed its own URL entry (the item peek's /item/<id>).
 * Back pops that entry and calls `close`; no second entry is added, and closing in the UI steps history
 * through the caller's own close. Register before/above the layers it may host, like `backCloses`.
 */
export function backClosesEntry(node: HTMLElement, close: () => void) {
	const layer: Layer = { id: ++ids, node, close: () => close(), gone: false };
	stack.push(layer);
	return {
		update(next: () => void) {
			close = next;
		},
		destroy() {
			// `gone` = Back already consumed the caller's entry; otherwise the caller's own close steps history
			const i = stack.indexOf(layer);
			if (i >= 0) stack.splice(i, 1);
		},
	};
}

/** A sheet's own X or scrim: close it with everything open inside it, then call `then` (Back stays one layer). */
export function closeInside(node: HTMLElement, then: () => void) {
	const above = stack.filter((l) => l.node !== node && node.contains(l.node));
	for (const l of above) {
		stack.splice(stack.indexOf(l), 1);
		l.gone = true;
		l.close();
	}
	if (!above.length) return then();
	skip++;
	// next task, as above: the step onto the sheet's own entry has to be done first
	addEventListener('popstate', () => setTimeout(then), { once: true });
	history.go(-above.length);
}
