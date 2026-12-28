<!-- Action and bottom sheets rendered as siblings of the KeepNote dialog. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import ActionSheet from '../ActionSheet.svelte';
	import BottomSheet from '../BottomSheet.svelte';
	import Reminders from '../Reminders.svelte';
	import type { NoteDTO } from '$lib/types';
	import type { SheetKind } from './keepNoteHelpers';

	let {
		sheet = $bindable(),
		moving,
		movingTitle,
		movingActions,
		onclosemoving,
		shared,
		start,
		id,
		title,
		type,
		color,
		colors,
		tz,
		queuedFailed,
		unsyncedLabel,
		tags,
		ontogglechecklist,
		onpickimage,
		onshare,
		onduplicate,
		onact,
		oncolor,
		onstartdictation,
	}: {
		sheet: SheetKind;
		moving: string | null;
		movingTitle: string;
		movingActions: { label: string; run: () => void }[];
		onclosemoving: () => void;
		shared?: 'view' | 'edit';
		start: NoteDTO | null;
		id: string | null;
		title: string;
		type: 'text' | 'checklist';
		color: string | null;
		colors: readonly string[];
		tz: string;
		queuedFailed: boolean;
		unsyncedLabel: string;
		tags: Snippet;
		ontogglechecklist: () => void;
		onpickimage: () => void;
		onshare: () => void;
		onduplicate: () => void;
		onact: (p: { archived?: boolean; trashed?: boolean }, msg: string) => void;
		oncolor: (c: string | null) => void;
		onstartdictation: () => void;
	} = $props();
</script>

{#if moving}
	<ActionSheet title={movingTitle} actions={movingActions} onclose={onclosemoving} />
{/if}
{#if sheet === 'add'}
	<ActionSheet
		title="Add"
		actions={[
			{ label: type === 'checklist' ? 'Plain text' : 'Checklist', run: ontogglechecklist },
			...(shared ? [] : [{ label: 'Image', run: onpickimage }]),
		]}
		onclose={() => (sheet = null)}
	/>
{:else if sheet === 'more'}
	<ActionSheet
		title={title || 'Note'}
		actions={[
			{ label: 'Labels and binders', run: () => (sheet = 'labels') },
			...(start
				? [
						{
							label: 'Share…',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: onshare,
						},
						{
							label: 'Duplicate',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: onduplicate,
						},
						{
							label: start.archived ? 'Unarchive' : 'Archive',
							disabled: !id || queuedFailed,
							hint: !id || queuedFailed ? unsyncedLabel : undefined,
							run: () =>
								onact({ archived: !start.archived }, start.archived ? 'Unarchived' : 'Note archived'),
						},
						{ label: 'Delete', danger: true, run: () => onact({ trashed: true }, 'Moved to Trash') },
					]
				: []),
		]}
		onclose={() => sheet === 'more' && (sheet = null)}
	/>
{:else if sheet === 'colour'}
	<BottomSheet label="Colour" onclose={() => (sheet = null)}>
		<h2 class="sh">Colour</h2>
		<div class="colors big" role="radiogroup" aria-label="Colour">
			{#each [null, ...colors] as c (c)}
				<button
					type="button"
					role="radio"
					class="sw"
					aria-checked={color === c}
					aria-label={c ? `Colour ${c}` : 'No colour'}
					style:background={c ?? 'var(--card)'}
					onclick={() => (oncolor(c), (sheet = null))}
				></button>
			{/each}
		</div>
	</BottomSheet>
{:else if sheet === 'labels'}
	<BottomSheet label="Labels and binders" onclose={() => (sheet = null)}>
		<h2 class="sh">Labels and binders</h2>
		{@render tags()}
	</BottomSheet>
{:else if sheet === 'remind' && id}
	<BottomSheet label="Reminders" onclose={() => (sheet = null)}>
		<Reminders source="keep_note" sourceId={id} {tz} relative={false} quick />
	</BottomSheet>
{:else if sheet === 'speak'}
	<BottomSheet label="Use the microphone?" onclose={() => (sheet = null)}>
		<h2 class="sh">Use the microphone?</h2>
		<p class="micnote">Life Tracker only listens while this button is on.</p>
		<p class="micnote">Speech is turned into text by Android's speech service, on your phone when it can.</p>
		<div class="microw">
			<button class="btn ghost" type="button" onclick={() => (sheet = null)}>Not now</button>
			<button class="btn primary" type="button" onclick={onstartdictation}>Continue</button>
		</div>
	</BottomSheet>
{/if}

<style>
	.micnote {
		margin: 0 4px;
		font-size: 14px;
		color: var(--quiet);
	}
	.microw {
		display: flex;
		gap: 10px;
		justify-content: flex-end;
		padding: 4px 4px 0;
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
	.sh {
		margin: 0 4px 8px;
		font-size: 16px;
	}
	.colors.big {
		flex-wrap: wrap;
		gap: 8px;
	}
	.colors.big .sw {
		width: 48px;
		height: 48px;
	}
</style>
