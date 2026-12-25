// #630: a form submitted while offline must keep the page and what was typed. SvelteKit's default enhance
// turns the failed fetch into an error result and applies it: the root +error.svelte replaces the page.
import type { SubmitFunction } from '@sveltejs/kit';
import { giveBack, remember } from './modal';
import { showToast } from './toast.svelte';

/** use:enhance for a plain settings form. `busy` (optional) also blocks a double submit. */
export function formEnhance(busy?: (b: boolean) => void): SubmitFunction {
	return ({ submitter }) => {
		busy?.(true);
		const held = submitter && submitter === document.activeElement ? remember(submitter) : null;
		return async ({ result, update }) => {
			busy?.(false);
			if (result.type === 'error') {
				showToast(
					navigator.onLine
						? "Couldn't save: the server had an error. Nothing typed was lost."
						: "Couldn't save: you're offline. Nothing typed was lost.",
					{ kind: 'error' },
				);
				return;
			}
			await update({ reset: false });
			// a success resets focus to <body>: a switch must keep it
			if (held && document.activeElement === document.body && result.type !== 'redirect') giveBack(held);
		};
	};
}
