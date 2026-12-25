<!-- Formatting and block toolbar for PageEditor: sticky on desktop, docked above the keyboard on phone (#98). -->
<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { finePointer } from '$lib/client/phone';

	let {
		marks,
		inTable,
		typing,
		oncmd,
		onsetlink,
		onblockmenu,
	}: {
		marks: Record<string, boolean>;
		inTable: boolean;
		typing: boolean;
		oncmd: (f: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => unknown;
		onsetlink: () => unknown;
		onblockmenu: () => void;
	} = $props();

	let toolsEl: HTMLDivElement | undefined = $state();
	let toolsLeft = $state(false);
	let toolsRight = $state(false);

	function syncToolsScroll() {
		if (!toolsEl) return;
		toolsLeft = toolsEl.scrollLeft > 2;
		toolsRight = toolsEl.scrollLeft + toolsEl.clientWidth < toolsEl.scrollWidth - 2;
	}

	$effect(() => {
		if (!typing || !toolsEl) {
			toolsLeft = false;
			toolsRight = false;
			return;
		}
		syncToolsScroll();
		const ro = new ResizeObserver(syncToolsScroll);
		ro.observe(toolsEl);
		return () => ro.disconnect();
	});
</script>

<!-- mousedown kept off the buttons so the text keeps focus + selection (Ctrl+Z still undoes in the page) -->
<div
	class="tools"
	class:typing
	class:fade-l={toolsLeft}
	class:fade-r={toolsRight}
	bind:this={toolsEl}
	onscroll={syncToolsScroll}
	role="toolbar"
	tabindex="-1"
	aria-label="Formatting and block tools"
	onmousedown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()}
>
	<button
		type="button"
		class="t"
		aria-pressed={marks.bold}
		aria-label="Bold"
		title={$finePointer ? 'Bold (Ctrl+B)' : undefined}
		onclick={() => oncmd((c) => c.toggleBold())}><b>B</b></button
	>
	<button
		type="button"
		class="t"
		aria-pressed={marks.italic}
		aria-label="Italic"
		title={$finePointer ? 'Italic (Ctrl+I)' : undefined}
		onclick={() => oncmd((c) => c.toggleItalic())}><i>I</i></button
	>
	<button
		type="button"
		class="t"
		aria-pressed={marks.underline}
		aria-label="Underline"
		title={$finePointer ? 'Underline (Ctrl+U)' : undefined}
		onclick={() => oncmd((c) => c.toggleUnderline())}><u>U</u></button
	>
	<button
		type="button"
		class="t"
		aria-pressed={marks.strike}
		title="Strikethrough"
		aria-label="Strikethrough"
		onclick={() => oncmd((c) => c.toggleStrike())}><s>S</s></button
	>
	<button
		type="button"
		class="t"
		aria-pressed={marks.code}
		title="Inline code"
		aria-label="Inline code"
		onclick={() => oncmd((c) => c.toggleCode())}>&lt;/&gt;</button
	>
	<button type="button" class="t" aria-pressed={marks.link} title="Link" aria-label="Link" onclick={onsetlink}
		>Link</button
	>
	<span class="sep"></span>
	<!-- card 29: desktop block actions live on the ⋮⋮ handle; the phone keeps its ⋯ sheet -->
	<button type="button" class="t ph" aria-label="Block actions" onclick={onblockmenu}>⋯</button>
	{#if inTable}
		<span class="sep"></span>
		<button type="button" class="t" onclick={() => oncmd((c) => c.addRowAfter())}>+ Row</button>
		<button type="button" class="t" onclick={() => oncmd((c) => c.addColumnAfter())}>+ Col</button>
		<button type="button" class="t" onclick={() => oncmd((c) => c.deleteRow())}>− Row</button>
		<button type="button" class="t" onclick={() => oncmd((c) => c.deleteColumn())}>− Col</button>
	{:else}
		<span class="hint desk">Type / for blocks · [[ to link a page</span>
	{/if}
</div>

<style>
	.tools {
		position: sticky;
		top: 64px;
		z-index: 5;
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		align-items: center;
		margin: 0 -8px 12px;
		padding: 4px;
		border-radius: 10px;
		background: var(--ground);
	}
	.t {
		min-width: 28px;
		min-height: 28px;
		padding: 0 8px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-size: 12.5px;
		cursor: pointer;
	}
	.ph {
		display: none;
	}
	/* phone (#98): 48 dp, one scrolling row docked to the bottom of the (keyboard-shrunk, #118) screen while
	   typing, over the tab bar; gone otherwise */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.t {
			min-width: 48px;
			min-height: 48px;
			padding: 0 6px;
			flex: none;
		}
		.desk {
			display: none !important;
		}
		.ph {
			display: inline-block;
		}
		.tools {
			display: none;
		}
		.tools.typing {
			display: flex;
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			top: auto;
			z-index: 60;
			margin: 0;
			padding: 0 calc(16px + env(safe-area-inset-right)) env(safe-area-inset-bottom)
				calc(4px + env(safe-area-inset-left));
			border-radius: 0;
			flex-wrap: nowrap;
			overflow-x: auto;
			scrollbar-width: none;
			background: var(--card);
			border-top: 1.5px solid var(--rule);
		}
		/* #634: dynamic edge shadows show only when more toolbar buttons exist in that scroll direction */
		.tools.typing.fade-l {
			box-shadow: inset 16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing.fade-r {
			box-shadow: inset -16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing.fade-l.fade-r {
			box-shadow:
				inset 16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent),
				inset -16px 0 12px -12px color-mix(in srgb, var(--ink) 32%, transparent);
		}
		.tools.typing::-webkit-scrollbar {
			display: none;
		}
	}
	.t:hover {
		background: var(--card);
	}
	.t[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
	}
	.sep {
		width: 1px;
		height: 18px;
		background: var(--rule);
		margin: 0 4px;
	}
	.tools .hint {
		margin-left: auto;
		padding-right: 6px;
	}
</style>
