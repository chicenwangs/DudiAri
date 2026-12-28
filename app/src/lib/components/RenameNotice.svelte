<!-- One-time non-blocking notice after the 4.4 rebrand from Life Tracker to DudiAri. -->
<script module lang="ts">
	const KEY = 'lt-rebrand-dudi-ari-seen';
	export function renameSeen() {
		try {
			localStorage.setItem(KEY, '1');
		} catch {
			/* storage refused: the note comes back next time */
		}
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';

	const HIDDEN_ON = /^\/(login|setup|signup|print)(\/|$)/;
	let show = $state(false);
	const hidden = $derived(HIDDEN_ON.test(page.url.pathname));

	onMount(() => {
		try {
			if (!localStorage.getItem(KEY)) show = true;
		} catch {
			show = false;
		}
	});

	function dismiss() {
		show = false;
		renameSeen();
	}
</script>

{#if show && !hidden}
	<aside class="notice card" role="region" aria-label="Life Tracker is now DudiAri" aria-live="polite">
		<div class="copy">
			<h2>Life Tracker is now DudiAri</h2>
			<p>Same app, same data, new name. You don't need to do anything.</p>
		</div>
		<button class="btn primary ok" type="button" onclick={dismiss}>OK</button>
	</aside>
{/if}

<style>
	.notice {
		position: fixed;
		z-index: 40;
		right: 20px;
		bottom: 20px;
		width: min(360px, calc(100vw - 24px));
		padding: 16px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 12px;
		border: 1.5px solid var(--border);
		box-shadow: var(--shadow-card);
	}
	.copy {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	h2 {
		margin: 0;
		font-size: 16px;
	}
	p {
		margin: 0;
		font-size: 14px;
		color: var(--muted);
	}
	.ok {
		min-width: 64px;
		min-height: 48px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.notice {
			left: 12px;
			right: 12px;
			bottom: calc(80px + env(safe-area-inset-bottom, 0px));
			width: auto;
		}
	}
	@media print {
		.notice {
			display: none !important;
		}
	}
</style>
