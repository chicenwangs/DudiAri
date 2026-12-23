<!-- Item view: the notes, the item's page body in Markdown. -->
<script lang="ts">
	import Markdown from './Markdown.svelte';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
</script>

<div class="doc">
	{#if iv.editingNotes}
		<label class="sr-only" for="iv-notes">Notes (Markdown)</label>
		<textarea
			id="iv-notes"
			class="notes-in"
			bind:this={iv.notesEl}
			bind:value={iv.notesDraft}
			oninput={iv.onNotesInput}
			onblur={iv.endNotes}
			onkeydown={(e) => {
				if (e.key === 'Escape') {
					e.stopPropagation();
					iv.endNotes();
				}
			}}
			placeholder={iv.phone ? 'Add notes' : 'Write anything. Use - for a list, # for a heading.'}></textarea>
		<div class="savestate" aria-live="polite">
			{iv.saveState === 'saving' ? 'Saving…' : iv.saveState === 'saved' ? 'Saved' : ''} · {iv.phone
				? 'Tap outside to finish'
				: 'Esc or click away to finish'}
		</div>
	{:else if iv.notes}
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="rendered" onclick={iv.startNotes}>
			<Markdown source={iv.notes} />
		</div>
		<button class="btn sm ghost editbtn" type="button" onclick={() => iv.startNotes()}>Edit</button>
	{:else}
		<button class="empty" type="button" onclick={() => iv.startNotes()}>
			{iv.phone ? 'Tap to write notes' : 'Click to write. Use - for a list, # for a heading.'}
		</button>
	{/if}
</div>

<style>
	.doc {
		position: relative;
		min-height: 52vh;
		font-size: 15px;
		line-height: 1.6;
	}
	.rendered {
		cursor: text;
		min-height: 52vh;
		padding: 4px 0 40px;
	}
	.editbtn {
		position: absolute;
		top: -4px;
		right: 0;
		opacity: 0;
	}
	.doc:hover .editbtn,
	.editbtn:focus-visible {
		opacity: 1;
	}
	.notes-in {
		width: 100%;
		min-height: 52vh;
		border: 0;
		outline: none;
		resize: none;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
		font-size: 14px;
		line-height: 1.6;
		padding: 4px 0;
		overflow: hidden;
	}
	.savestate {
		font-size: 12px;
		color: var(--quiet);
		position: sticky;
		bottom: 0;
		padding: 6px 0;
		background: linear-gradient(transparent, var(--card) 40%);
	}
	.empty {
		all: unset;
		display: flex;
		align-items: flex-start;
		width: 100%;
		min-height: 52vh;
		color: var(--quiet);
		cursor: text;
		padding: 4px 0;
	}
	.empty:focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 2px;
	}
</style>
