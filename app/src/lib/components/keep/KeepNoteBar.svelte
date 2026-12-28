<!-- Desktop bottom action bar and save status strip for KeepNote (save status also renders on phone). -->
<script lang="ts">
	import type { NoteDTO } from '$lib/types';
	import { OFFLINE_SAVE_MSG, type SaveState } from './keepNoteHelpers';

	let {
		shared,
		start,
		id,
		color,
		colors,
		pinned,
		type,
		saveState,
		queuedFailed,
		unsyncedLabel,
		lastSaveStatus,
		fileInput = $bindable(),
		oncolor,
		onpin,
		ontogglechecklist,
		onaddimages,
		onshare,
		onduplicate,
		onact,
		onsaveasnew,
		onretry,
		onclose,
	}: {
		shared?: 'view' | 'edit';
		start: NoteDTO | null;
		id: string | null;
		color: string | null;
		colors: readonly string[];
		pinned: boolean;
		type: 'text' | 'checklist';
		saveState: SaveState;
		queuedFailed: boolean;
		unsyncedLabel: string;
		lastSaveStatus: number;
		fileInput: HTMLInputElement | undefined;
		oncolor: (c: string | null) => void;
		onpin: () => void;
		ontogglechecklist: () => void;
		onaddimages: (files: FileList | null) => void;
		onshare: () => void;
		onduplicate: () => void;
		onact: (p: { archived?: boolean; trashed?: boolean }, msg: string) => void;
		onsaveasnew: () => void;
		onretry: () => void;
		onclose: () => void;
	} = $props();
</script>

<div class="bar">
	{#if !shared}
		<div class="colors" role="radiogroup" aria-label="Colour">
			<button
				type="button"
				role="radio"
				class="sw"
				aria-checked={color === null}
				aria-label="No colour"
				style:background="var(--card)"
				onclick={() => oncolor(null)}
			></button>
			{#each colors as c (c)}
				<button
					type="button"
					role="radio"
					class="sw"
					aria-checked={color === c}
					aria-label="Colour {c}"
					style:background={c}
					onclick={() => oncolor(c)}
				></button>
			{/each}
		</div>
		<button class="mini wide" type="button" aria-pressed={pinned} onclick={onpin}
			>{pinned ? 'Pinned' : 'Pin'}</button
		>
	{/if}
	{#if shared !== 'view'}<button class="mini wide" type="button" onclick={ontogglechecklist}
			>{type === 'checklist' ? 'Plain text' : 'Checklist'}</button
		>{/if}
	{#if !shared}
		<label class="mini wide file"
			>Image<input
				type="file"
				bind:this={fileInput}
				accept="image/png,image/jpeg,image/gif,image/webp"
				multiple
				onchange={(e) => onaddimages(e.currentTarget.files)}
			/></label
		>
		{#if start}
			<button
				class="mini wide"
				type="button"
				disabled={!id || queuedFailed}
				title={!id || queuedFailed ? unsyncedLabel : undefined}
				onclick={onshare}>Share…</button
			>
			<button
				class="mini wide"
				type="button"
				disabled={!id || queuedFailed}
				title={!id || queuedFailed ? unsyncedLabel : undefined}
				onclick={onduplicate}>Duplicate</button
			>
			<button
				class="mini wide"
				type="button"
				disabled={!id || queuedFailed}
				title={!id || queuedFailed ? unsyncedLabel : undefined}
				onclick={() => onact({ archived: !start.archived }, start.archived ? 'Unarchived' : 'Note archived')}
				>{start.archived ? 'Unarchive' : 'Archive'}</button
			>
			<button class="mini wide" type="button" onclick={() => onact({ trashed: true }, 'Moved to Trash')}
				>Delete</button
			>
		{/if}
	{/if}
	<span class="state" role="status">
		{#if saveState === 'saving'}Saving…{:else if saveState === 'saved'}Saved{:else if saveState === 'offline'}{OFFLINE_SAVE_MSG}{:else if queuedFailed}<span
				>Couldn't sync</span
			>
			<button class="mini wide" type="button" onclick={onsaveasnew}>Save as new note</button
			>{:else if saveState === 'failed'}<button class="mini wide" type="button" onclick={onretry}
				>Save failed · Retry</button
			>
			{#if lastSaveStatus === 409}<button class="mini wide" type="button" onclick={onsaveasnew}
					>Save as new note</button
				>{/if}{/if}
	</span>
	<button class="btn sm" type="button" onclick={onclose} title="Esc">Close</button>
</div>

<style>
	.mini {
		min-width: 24px;
		min-height: 24px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		font: inherit;
		font-size: 12px;
	}
	.mini.wide {
		padding: 0 8px;
	}
	.mini[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
	}
	.mini:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.colors {
		display: flex;
		gap: 4px;
	}
	.sw {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 1.5px solid var(--rule);
		cursor: pointer;
	}
	.sw[aria-checked='true'] {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.file input {
		display: none;
	}
	.file {
		display: inline-flex;
		align-items: center;
	}
	.state {
		margin-left: auto;
		font-size: 12px;
		color: var(--muted);
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		/* desktop tools: on phone they live in the bars and sheets above */
		.bar > :not(.state) {
			display: none;
		}
		.bar:not(:has(.state:not(:empty))) {
			display: none;
		}
		.bar {
			margin-top: auto;
		}
	}
</style>
