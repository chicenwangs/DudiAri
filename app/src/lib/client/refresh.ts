// invalidateAll that knows when a refresh is running. Any popstate (Back closing a layer, layers.ts #91) makes
// SvelteKit drop the refresh in flight, so layers.ts refetches once, but only when one was running.
import { invalidateAll as kitInvalidateAll } from '$app/navigation';
import { navigating, page } from '$app/state';
import { untrack } from 'svelte';

let running = 0;
export const refreshing = () => running > 0;

// SvelteKit answers a failed data request by loading the whole page again, which loses what is being typed.
// A refresh nobody navigated for is answered "nothing changed" instead: the next one brings the news.
let guarded = false;
function guard() {
	if (guarded || typeof window === 'undefined') return;
	guarded = true;
	const send = window.fetch;
	window.fetch = async (input, init) => {
		// first: reading `page` below inside a component's $effect would re-run that effect on every address change
		if (!running) return send(input, init);
		const url = new URL(input instanceof Request ? input.url : input, location.href);
		const asked = url.searchParams.get('x-sveltekit-invalidated');
		if (!asked) return send(input, init);
		url.searchParams.delete('x-sveltekit-invalidated');
		url.searchParams.delete('x-sveltekit-trailing-slash');
		// only the shown page's own data (the address bar may say /item/ for the sheet over it)
		const own =
			url.pathname === `${page.url.pathname.replace(/\/$/, '')}/__data.json` &&
			url.search === page.url.search;
		if (!own) return send(input, init);
		try {
			const res = await send(input, init);
			return new Response(await res.arrayBuffer(), res);
		} catch {
			const nodes = [...asked].map(() => ({ type: 'skip' }));
			return new Response(`${JSON.stringify({ type: 'data', nodes })}\n`);
		}
	};
}

export async function invalidateAll() {
	guard();
	running++;
	try {
		// SvelteKit gives a refresh the token of a navigation on its way: the clicked link would do nothing
		// (each click starts a new one; the same promise twice = that navigation is over)
		let last: Promise<void> | null = null;
		for (;;) {
			const now = untrack(() => navigating.complete);
			if (!now || now === last) break;
			// looks again every 100 ms: a link that never answers must not hold up the one that replaced it
			const over = now.then(
				() => true,
				() => true,
			);
			if (await Promise.race([over, new Promise((ok) => setTimeout(ok, 100))])) last = now;
		}
		await kitInvalidateAll();
	} finally {
		running--;
	}
}
