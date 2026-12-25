<!-- The page of a block's item: opens it. A page in Trash is only said. -->
<script lang="ts">
	import type { PageRef } from '$lib/types';

	let { page, big }: { page: PageRef; big: boolean } = $props();
	// it must not drag, lift or tick the block it sits on
	const stop = (e: Event) => e.stopPropagation();
</script>

{#if 'title' in page}
	<a
		class="pagechip"
		href="/pages/{page.id}"
		draggable="false"
		aria-label="Open page {page.title || 'Untitled'}"
		title={page.title || 'Untitled'}
		onpointerdown={stop}
		ontouchstart={stop}
	>
		<span aria-hidden="true">{page.icon ?? '⊟'}</span>
		{#if big}<span class="pt">{page.title || 'Untitled'}</span>{/if}
	</a>
{:else}
	<span class="pagechip gone" title="Page in Trash">
		<span aria-hidden="true">⊟</span>
		<span class={big ? 'pt' : 'sr-only'}>Page in Trash</span>
	</span>
{/if}
