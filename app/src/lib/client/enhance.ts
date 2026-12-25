// #630: a form submitted while offline must keep the page and what was typed. SvelteKit's default enhance
// turns the failed fetch into an error result and applies it: the root +error.svelte replaces the page.
import type { SubmitFunction } from '@sveltejs/kit';
import { tick } from 'svelte';
import { giveBack, remember } from './modal';
import { invalidateAll } from './refresh';
import { showToast } from './toast.svelte';

export const LOST_REPLY_MSG = 'No reply from the server. It may have saved — check before trying again.';

/** use:enhance for a plain settings form. Blocks double submits synchronously and handles lost replies honestly. */
export function formEnhance(
	busy?: (b: boolean) => void,
	opts?: { before?: () => void; onLostReply?: () => void | Promise<void> },
): SubmitFunction {
	let inFlight = false;
	return ({ cancel, submitter }) => {
		if (inFlight) {
			cancel();
			return;
		}
		inFlight = true;
		const held = submitter && submitter === document.activeElement ? remember(submitter) : null;
		busy?.(true);
		opts?.before?.();
		return async ({ result, update }) => {
			let restoreFocus = false;
			try {
				if (result.type === 'error') {
					const status = (result as { status?: number }).status;
					if (!navigator.onLine) {
						showToast("Couldn't save: you're offline. Nothing typed was lost.", { kind: 'error' });
					} else if (status === undefined) {
						// fetch rejected while online: the server may have already applied the change (#805)
						showToast(LOST_REPLY_MSG, { kind: 'error', ms: 8000 });
						await Promise.resolve(opts?.onLostReply ? opts.onLostReply() : invalidateAll()).catch(() => {});
					} else {
						showToast("Couldn't save: the server had an error. Nothing typed was lost.", {
							kind: 'error',
						});
					}
					return;
				}
				await update({ reset: false });
				restoreFocus = result.type !== 'redirect';
			} finally {
				inFlight = false;
				busy?.(false);
			}
			// a success resets focus to <body>: a switch must keep it (wait for busy=false to re-enable the button)
			if (restoreFocus && held) {
				await tick();
				if (document.activeElement === document.body) giveBack(held);
			}
		};
	};
}
