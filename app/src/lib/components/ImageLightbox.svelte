<!-- Full-screen image preview (#776, #686): stays inside the app, Escape / Back / Close / scrim closes only this layer. -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';

	let {
		src,
		alt,
		onclose,
	}: {
		src: string;
		alt: string;
		onclose: () => void;
	} = $props();
</script>

<div
	class="lightbox"
	role="dialog"
	aria-modal="true"
	aria-label={alt || 'Image preview'}
	tabindex="-1"
	use:modal={onclose}
	use:backCloses={onclose}
>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="backdrop" onclick={onclose}></div>
	<button class="close" type="button" aria-label="Close image" onclick={onclose}>
		<svg
			width="22"
			height="22"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg
		>
	</button>
	<figure class="frame">
		<img {src} {alt} />
		{#if alt}<figcaption>{alt}</figcaption>{/if}
	</figure>
</div>

<style>
	.lightbox {
		position: fixed;
		inset: 0;
		z-index: 90;
		display: grid;
		place-items: center;
		padding: calc(16px + env(safe-area-inset-top)) calc(16px + env(safe-area-inset-right))
			calc(16px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left));
	}
	.backdrop {
		position: fixed;
		inset: 0;
		background: rgb(0 0 0 / 0.86);
	}
	.close {
		position: fixed;
		top: calc(12px + env(safe-area-inset-top));
		right: calc(12px + env(safe-area-inset-right));
		z-index: 2;
		min-width: 48px;
		min-height: 48px;
		display: grid;
		place-items: center;
		border: 1.5px solid rgb(255 255 255 / 0.35);
		border-radius: 50%;
		background: rgb(0 0 0 / 0.6);
		color: #fff;
		cursor: pointer;
	}
	.close:hover {
		background: rgb(255 255 255 / 0.16);
	}
	.frame {
		position: relative;
		z-index: 1;
		margin: 0;
		max-width: 100%;
		max-height: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
	}
	img {
		max-width: min(96vw, 1400px);
		max-height: calc(100dvh - 116px);
		object-fit: contain;
		border-radius: 8px;
		background: rgb(255 255 255 / 0.04);
	}
	figcaption {
		max-width: 90vw;
		color: #fff;
		font-size: 13px;
		text-align: center;
		overflow-wrap: anywhere;
	}
</style>
