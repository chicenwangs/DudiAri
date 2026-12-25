<!-- One-time non-blocking notice after the 4.4 rebrand from Life Tracker to Dudi Ari. -->
<script lang="ts">
	import { onMount } from 'svelte';

	const KEY = 'lt-rebrand-dudi-ari-seen';
	let show = $state(false);

	onMount(() => {
		if (/^\/(login|setup|signup)/.test(location.pathname)) return;
		try {
			if (!localStorage.getItem(KEY)) show = true;
		} catch {
			show = false;
		}
	});

	function dismiss() {
		show = false;
		try {
			localStorage.setItem(KEY, '1');
		} catch {
			// storage may be unavailable in restricted contexts
		}
	}
</script>

{#if show}
	<aside class="notice card" role="region" aria-label="Life Tracker is now Dudi Ari" aria-live="polite">
		<div class="copy">
			<h2>Life Tracker is now Dudi Ari</h2>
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
			bottom: calc(74px + env(safe-area-inset-bottom, 0px));
			width: auto;
		}
	}
	@media print {
		.notice {
			display: none !important;
		}
	}
</style>
