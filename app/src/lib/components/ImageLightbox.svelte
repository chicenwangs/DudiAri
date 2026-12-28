<!-- A picture, full screen, inside the app (#776 #686). Escape, Back, Close or a tap beside it closes only this. -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';

	let { src, alt, onclose }: { src: string; alt: string; onclose: () => void } = $props();
</script>

<div
	class="lightbox"
	role="dialog"
	aria-modal="true"
	aria-label={alt}
	tabindex="-1"
	use:modal={onclose}
	use:backCloses={onclose}
>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="backdrop" onclick={onclose}></div>
	<button class="close" type="button" aria-label="Close image" onclick={onclose}>×</button>
	<img {src} {alt} />
</div>

<style>
	.lightbox {
		position: fixed;
		inset: 0;
		z-index: 90;
		display: grid;
		place-items: center;
	}
	.backdrop {
		position: absolute;
		inset: 0;
		background: rgb(0 0 0 / 0.86);
	}
	.close {
		position: absolute;
		top: calc(12px + env(safe-area-inset-top));
		right: calc(12px + env(safe-area-inset-right));
		width: 48px;
		height: 48px;
		border: 1.5px solid rgb(255 255 255 / 0.35);
		border-radius: 50%;
		background: rgb(0 0 0 / 0.6);
		color: #fff;
		font-size: 24px;
		cursor: pointer;
	}
	img {
		position: relative;
		max-width: 94vw;
		max-height: calc(100dvh - 140px);
		object-fit: contain;
	}
</style>
