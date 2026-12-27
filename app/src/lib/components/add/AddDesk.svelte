<!-- The Add form on the computer: title, one row of chips, the open chip's picker right under them.
     Used by the N palette and by the popup of a drag or a month day. Every value comes from addDraft. -->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { deskChips, type ChipField } from '$lib/add-draft';
	import { backCloses, STAY } from '$lib/client/layers';
	import CommandInput from '../CommandInput.svelte';
	import PickerBody from './PickerBody.svelte';
	import { PICKERS, type AddForm } from './form.svelte';

	let {
		form,
		oncancel,
		onkey,
		slotted = false,
		hint = '',
	}: {
		form: AddForm;
		oncancel: () => void;
		/** extra keys in the title box; true = handled */
		onkey?: (e: KeyboardEvent) => boolean;
		/** a drag or a month day: an empty Enter closes */
		slotted?: boolean | 'day';
		/** said under the Time picker */
		hint?: string;
	} = $props();

	let root: HTMLDivElement;
	let panel: HTMLDivElement | undefined = $state();
	let body: PickerBody | undefined = $state();
	let cmd: CommandInput | undefined = $state();
	const d = $derived(form.draft);
	const chips = $derived(deskChips(d, form.picks, form.prefs.today));
	const words = $derived(
		[...d.used.map((u) => ({ ...u, kept: false })), ...d.kept.map((k) => ({ ...k, kept: true }))].sort(
			(a, b) => a.from - b.from,
		),
	);
	const problems = $derived(
		[...new Set([form.problem, ...(form.tried ? d.errors : d.live)])].filter(Boolean),
	);

	$effect(() => {
		void form.text;
		void JSON.stringify([form.picks, form.keep]);
		untrack(() => form.persist());
	});

	export function focus() {
		cmd?.focus();
	}
	/** the picker first, then the form; also for a host whose own box has the focus */
	export function escape() {
		if (form.picker) close();
		else oncancel();
	}

	const chip = (field: ChipField) => root.querySelector<HTMLElement>(`[data-chip="${field}"]`);
	// a chip, or Add without a time: focus goes into the picker
	$effect(() => {
		const field = form.picker;
		if (!field) return;
		void tick().then(() => {
			const typed = ['time', 'page', 'notes', 'remind'].includes(field);
			const first = panel?.querySelector<HTMLElement>(typed ? 'input, textarea' : '[aria-pressed="true"]');
			(first ?? panel?.querySelector<HTMLElement>('button'))?.focus();
		});
	});
	/** STAY = a reminder time in the picker is not valid */
	function close() {
		const field = form.picker;
		if (!field) return;
		if (body && !body.commit()) return STAY;
		form.picker = null;
		void tick().then(() => chip(field)?.focus());
	}
	function toggle(field: ChipField) {
		if (form.picker === field) return void close();
		if (body && !body.commit()) return;
		form.picker = field;
	}
	/** one choice is the answer; a date being typed is not finished yet */
	function picked() {
		if (form.picker !== 'day' || document.activeElement?.tagName !== 'INPUT') close();
	}
	function submit() {
		if (slotted && !form.text.trim()) return oncancel();
		if (body && !body.commit()) return;
		void form.send();
	}
	function keys(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
		else if (e.key === 'Escape') escape();
		else return;
		e.preventDefault();
		e.stopPropagation();
	}
	function arrows(e: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
		const at = e.target as HTMLElement;
		if (!step || !at.matches('button')) return;
		const all = [...(panel?.querySelectorAll<HTMLElement>('button.opt') ?? [])];
		const i = all.indexOf(at);
		if (i < 0) return;
		e.preventDefault();
		all[(i + step + all.length) % all.length]?.focus();
	}
	function clear() {
		form.clear();
		cmd?.focus();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="desk" bind:this={root} onkeydown={keys}>
	<div class="title">
		<CommandInput
			bind:this={cmd}
			bind:value={() => form.text, (v) => (form.text = v)}
			ctx={form.ctx}
			{slotted}
			autofocus
			tabs
			quiet
			marks={words}
			label="What and when"
			placeholder="Title"
			onenter={submit}
			onescape={escape}
			{onkey}
			oninput={() => (form.problem = '')}
		/>
	</div>
	{#if words.length}
		<div class="words" role="group" aria-label="Understood words: keep one as text">
			{#each words as w (w.from)}
				{@const word = form.text.slice(w.from, w.to)}
				<button
					type="button"
					class="word"
					aria-pressed={w.kept}
					aria-label={`Keep "${word}" as text`}
					onclick={() => form.toggleWord(w.from)}>{word}</button
				>
			{/each}
		</div>
	{/if}
	{#if problems.length}<div class="alert" role="alert">
			{#each problems as p (p)}<div>{p}</div>{/each}
		</div>{/if}
	<div class="chips" role="group" aria-label="Fields">
		{#each chips as c (c.field)}
			<button
				type="button"
				class="chip"
				class:typed={c.typed}
				class:empty={c.empty}
				data-chip={c.field}
				aria-expanded={form.picker === c.field}
				onclick={() => toggle(c.field)}><b>{c.label}</b> <span>{c.value}</span></button
			>
		{/each}
	</div>
	{#if chips.some((c) => c.typed)}<p class="hint">Green = filled from what you typed</p>{/if}
	{#if form.picker}
		{#key form.picker}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				class="panel add-picker"
				role="group"
				aria-label={PICKERS[form.picker].label}
				bind:this={panel}
				use:backCloses={close}
				onkeydown={arrows}
			>
				<PickerBody
					bind:this={body}
					{form}
					field={form.picker}
					onclose={close}
					onpicked={picked}
					track={false}
					{hint}
				/>
			</div>
		{/key}
	{/if}
	{#if d.warnings.length && d.add.title}<p class="hint" role="status">{d.warnings.join(' ')}</p>{/if}
	<div class="row">
		{#if form.dirty}<button class="btn sm ghost" type="button" onclick={clear}>Clear</button>{/if}
		<button class="btn sm" type="button" onclick={oncancel}>Cancel</button>
		<button class="btn sm primary" type="button" disabled={form.busy || !d.add.title} onclick={submit}
			>{d.button}</button
		>
	</div>
</div>

<style>
	.desk {
		--opt-h: 28px;
		--picker-bg: var(--raised);
		--typed: #d3eece;
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		color: var(--ink);
	}
	:global(:root[data-theme='dark']) .desk {
		--typed: #2f5a3c;
	}
	.title {
		border: 1.5px solid var(--border);
		border-radius: 10px;
		background: var(--card);
		min-width: 0;
	}
	.title:focus-within {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.title :global(.lg:focus-within) {
		box-shadow: none;
	}
	.title :global(.lg .ghost),
	.title :global(.lg .in) {
		min-height: 40px;
		padding-block: 6px;
		padding-inline: 12px;
	}
	.words,
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.word,
	.chip {
		min-height: 28px;
		min-width: 28px;
		max-width: 100%;
		padding: 2px 10px;
		border: 1.5px solid var(--border);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.word {
		border-radius: 999px;
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.word[aria-pressed='true'] {
		background: var(--card);
		color: var(--ink);
		border-style: dashed;
	}
	.chip {
		border-radius: 8px;
	}
	.chip b {
		font-weight: 600;
	}
	.chip.typed {
		background: var(--typed);
	}
	.chip.empty {
		border-style: dashed;
		color: var(--quiet);
	}
	.chip[aria-expanded='true'] {
		outline: 3px solid var(--ink);
		outline-offset: -1px;
	}
	.panel {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		font-size: 13px;
		border: 1.5px solid var(--border);
		border-radius: 10px;
		padding: 10px 10px 0;
		max-height: min(300px, 42vh);
		overflow-y: auto;
	}
	.panel > :global(*) {
		flex: 0 0 auto;
	}
	.hint,
	.alert {
		margin: 0;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
	}
	.row .btn,
	.panel :global(.foot .btn) {
		min-height: 32px;
		height: auto;
	}
</style>
