<!-- Card 30 reminder picker (desktop popover / phone BottomSheet) and phone Block / Colour ActionSheets. -->
<script lang="ts">
	import ActionSheet from '$lib/components/ActionSheet.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import Reminders from '$lib/components/Reminders.svelte';
	import { finePointer } from '$lib/client/phone';
	import { backCloses } from '$lib/client/layers';
	import { todoSourceId } from '$lib/block-ids';
	import { CALLOUT_TONES } from './extensions.svelte';
	import type { ReminderDTO } from '$lib/types';
	import type { PickerState, TodoRef } from './pageEditorHelpers';

	let {
		pageId,
		isOwner,
		tz,
		picker,
		blockMenuOpen,
		colourMenuOpen,
		isEditable,
		inCallout,
		sheetTodo,
		onclosepicker,
		oncloseblockmenu,
		onclosecolourmenu,
		onopencolourmenu,
		onopentodo,
		ontodolist,
		onmoveblock,
		onduplicateblock,
		ondeleteblock,
		onsettone,
		onfocuseditor,
	}: {
		pageId: string;
		isOwner: boolean;
		tz: string;
		picker: PickerState | null;
		blockMenuOpen: boolean;
		colourMenuOpen: boolean;
		isEditable: boolean;
		inCallout: boolean;
		sheetTodo: TodoRef | null;
		onclosepicker: () => void;
		oncloseblockmenu: () => void;
		onclosecolourmenu: () => void;
		onopencolourmenu: () => void;
		onopentodo: (nodeId: string, rect?: { left: number; bottom: number }) => void;
		ontodolist: (nodeId: string, list: ReminderDTO[]) => void;
		onmoveblock: (dir: -1 | 1) => void;
		onduplicateblock: () => void;
		ondeleteblock: () => void;
		onsettone: (tone: string) => void;
		onfocuseditor: () => void;
	} = $props();

	let pickerEl: HTMLDivElement | undefined = $state();
	$effect(() => {
		if (picker && pickerEl) pickerEl.focus({ preventScroll: true });
	});

	const run = (f: () => unknown) => () => (f(), onfocuseditor());
</script>

{#if picker && isOwner}
	{@const p = picker}
	{#if $finePointer}
		<div
			class="rempop card"
			role="dialog"
			aria-label="Reminders"
			tabindex="-1"
			bind:this={pickerEl}
			style:left="{p.x}px"
			style:top="{p.y}px"
			use:backCloses={onclosepicker}
			onkeydown={(e) => {
				if (e.key !== 'Escape') return;
				e.preventDefault();
				e.stopPropagation();
				onclosepicker();
			}}
		>
			<button class="remclose" type="button" aria-label="Close reminders" onclick={onclosepicker}>×</button>
			<Reminders
				source="page_todo"
				sourceId={todoSourceId(pageId, p.nodeId)}
				{tz}
				relative={false}
				onchange={(list) => ontodolist(p.nodeId, list)}
			/>
		</div>
	{:else}
		<BottomSheet label="Reminders" onclose={onclosepicker}>
			<Reminders
				source="page_todo"
				sourceId={todoSourceId(pageId, p.nodeId)}
				{tz}
				relative={false}
				onchange={(list) => ontodolist(p.nodeId, list)}
			/>
		</BottomSheet>
	{/if}
{/if}

{#if blockMenuOpen}
	<ActionSheet
		title="Block"
		actions={[
			// card 30: reminders are owner-only, on a to-do block with the caret in one of its items
			...(sheetTodo
				? [
						{
							label: 'Remind me…',
							run: () => {
								const t = sheetTodo;
								if (t) onopentodo(t.id, { left: innerWidth / 2, bottom: innerHeight / 2 });
							},
						},
					]
				: []),
			// card 18: the phone path for a callout's tone, only while it can be written
			...(inCallout && isEditable ? [{ label: 'Colour', run: onopencolourmenu }] : []),
			{ label: 'Move up', run: run(() => onmoveblock(-1)) },
			{ label: 'Move down', run: run(() => onmoveblock(1)) },
			{ label: 'Duplicate', run: run(onduplicateblock) },
			{ label: 'Delete block', danger: true, run: run(ondeleteblock) },
		]}
		onclose={oncloseblockmenu}
	/>
{/if}
{#if colourMenuOpen}
	<ActionSheet
		title="Colour"
		actions={CALLOUT_TONES.map((t) => ({ label: t.label, run: run(() => onsettone(t.value)) }))}
		onclose={onclosecolourmenu}
	/>
{/if}

<style>
	.rempop {
		position: fixed;
		z-index: 95;
		width: 320px;
		max-width: calc(100vw - 16px);
		max-height: calc(100vh - 16px);
		overflow: auto;
		padding: 10px 12px 12px;
	}
	.remclose {
		position: absolute;
		top: 4px;
		right: 4px;
		min-width: 24px;
		min-height: 24px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 18px;
		line-height: 1;
		cursor: pointer;
	}
</style>
