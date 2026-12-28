<!-- Text note body composer with optional Android voice dictation (card 13). -->
<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import {
		canDictate,
		dictate,
		isPermissionError,
		markRationale,
		needsRationale,
		stopDictation,
	} from '$lib/client/speech';
	import { BODY_MAX } from '$lib/keep-rows';

	let {
		body = $bindable(),
		readonly,
		onchange,
		onrationale,
		oncanspeak,
	}: {
		body: string;
		readonly: boolean;
		onchange: () => void;
		onrationale: () => void;
		oncanspeak?: (can: boolean) => void;
	} = $props();

	let canSpeak = $state(false);
	let listening = $state(false);
	let denied = $state(false);
	let bodyEl: HTMLTextAreaElement | undefined = $state();
	let gone = false; // closed while the phone was still finishing
	let seq = 0; // taps can overlap: only the newest sets the button state back to idle

	onMount(() => {
		canSpeak = canDictate(); // C4: a browser has no plugin, so no mic
		oncanspeak?.(canSpeak);
	});
	onDestroy(() => {
		gone = true;
		if (listening) stopDictation(); // C5: closing the note takes the microphone with it
	});

	async function dictateTap() {
		if (needsRationale()) {
			markRationale(); // C6/C7: first tap of a session, before Android's own dialog, never again after a denial
			onrationale();
			return;
		}
		const mine = ++seq;
		listening = !listening; // a second tap stops: the plugin resolves with whatever arrived
		try {
			const text = await dictate();
			if (!text.trim()) return; // nothing heard: the note stays as it was (C8)
			insertSpeech(text);
			denied = false;
		} catch (e) {
			if (isPermissionError(e)) denied = true; // C7: greyed, never disabled — the next tap still calls listen()
		} finally {
			if (mine === seq) listening = false;
		}
	}
	export function startDictation() {
		void dictateTap();
	}
	/** the words go in at the caret; nothing around them changes (C8) */
	function insertSpeech(text: string) {
		if (gone) return;
		const el = bodyEl;
		const at = el?.selectionStart ?? body.length;
		const words = text.slice(0, Math.max(0, BODY_MAX - body.length));
		if (!words) return;
		el?.focus();
		el?.setSelectionRange(at, at); // collapse: dictation never replaces the selected text
		// C11: execCommand inserts as a real edit, so the textarea's own Ctrl+Z removes the dictated words
		if (!el || !document.execCommand('insertText', false, words)) {
			body = body.slice(0, at) + words + body.slice(at); // fallback: no editing command (old WebView)
			onchange();
			void tick().then(() => el?.setSelectionRange(at + words.length, at + words.length));
		}
	}
</script>

<div class="composer">
	<textarea
		class="body"
		placeholder={listening ? 'Listening…' : 'Note'}
		bind:value={body}
		bind:this={bodyEl}
		oninput={onchange}
		maxlength={BODY_MAX}
		rows="6"></textarea>
	{#if canSpeak && !readonly}
		<button
			class="mic"
			class:listening
			class:denied
			type="button"
			aria-label="Speak note"
			aria-pressed={listening}
			onclick={dictateTap}
			><svg
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill={listening ? 'currentColor' : 'none'}
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
				><rect x="9" y="3" width="6" height="11" rx="3" /><path
					d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"
				/></svg
			></button
		>
	{/if}
</div>

<style>
	.body {
		font: inherit;
		border: 0;
		background: transparent;
		color: inherit;
		outline-offset: 2px;
		resize: vertical;
		overscroll-behavior: contain;
		min-height: 120px;
		font-size: 14px;
		line-height: 1.5;
	}
	/* card 13: the body keeps the full width whether or not the app shows a mic beside it */
	.composer {
		display: flex;
		gap: 8px;
		align-items: flex-end;
	}
	.composer .body {
		flex: 1;
		min-width: 0;
	}
	.mic {
		flex: none;
		width: 48px;
		height: 48px;
		border-radius: 50%;
		border: 1.5px solid var(--rule);
		background: var(--card);
		color: inherit;
		display: grid;
		place-items: center;
		cursor: pointer;
	}
	.mic.listening {
		background: var(--ink);
		border-color: var(--ink);
		color: var(--card);
		animation: mic-listen 1.2s ease-out infinite;
	}
	.mic.denied {
		opacity: 0.45;
	}
	@keyframes mic-listen {
		from {
			box-shadow: 0 0 0 0 color-mix(in srgb, var(--ink) 50%, transparent);
		}
		to {
			box-shadow: 0 0 0 12px transparent;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.mic.listening {
			animation: none;
		}
	}
	/* desktop: a big writing area (owner 2026-11-16: was small in the middle) */
	@media (min-width: 700px) and (not (pointer: coarse)), (min-width: 700px) and (min-height: 501px) {
		.body {
			min-height: 45vh;
			font-size: 17px;
		}
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		/* phone: the text fills the screen and the tools sit at the bottom, under the thumb (was all packed at the top) */
		.body {
			flex: 1 1 auto;
			resize: none;
		}
		.composer {
			flex: 1 1 auto;
			min-height: 0;
		}
		.composer .body {
			align-self: stretch;
		}
	}
</style>
