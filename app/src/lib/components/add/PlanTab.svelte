<!-- Plan it: type the title, tap the rest. Every value shown comes from addDraft (form.draft). -->
<script lang="ts">
	import CommandInput from '../CommandInput.svelte';
	import AddFields from './AddFields.svelte';
	import type { AddForm } from './form.svelte';

	let { form, onclose }: { form: AddForm; onclose: () => void } = $props();
	const d = $derived(form.draft);
	const words = $derived(
		[...d.used.map((u) => ({ ...u, kept: false })), ...d.kept.map((k) => ({ ...k, kept: true }))].sort(
			(a, b) => a.from - b.from,
		),
	);
	const problems = $derived(
		[...new Set([form.problem, ...(form.tried ? d.errors : d.live)])].filter(Boolean),
	);
</script>

<CommandInput
	bind:value={() => form.text, (v) => (form.text = v)}
	ctx={form.ctx}
	autofocus
	tabs
	quiet
	marks={words}
	label="What and when"
	placeholder="Title"
	onenter={() => form.send()}
	onescape={onclose}
	oninput={() => (form.problem = '')}
/>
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
<AddFields {form} />
{#if d.warnings.length && d.add.title}<p class="hint" role="status">{d.warnings.join(' ')}</p>{/if}
<div class="row">
	<button class="btn wide" type="button" onclick={onclose}>Close</button>
	{#if form.dirty}<button class="btn ghost" type="button" onclick={() => form.clear()}>Clear</button>{/if}
	<button class="btn primary" type="button" disabled={form.busy || !d.add.title} onclick={() => form.send()}
		>{d.button}</button
	>
</div>

<style>
	.words {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		flex: 0 0 auto;
	}
	.word {
		min-height: 48px;
		min-width: 48px;
		max-width: 100%;
		overflow-wrap: anywhere;
		padding: 4px 12px;
		border-radius: 999px;
		border: 1.5px solid var(--border);
		background: var(--pill-card);
		color: var(--pill-ink);
		font: inherit;
		font-size: 14px;
		cursor: pointer;
	}
	.word[aria-pressed='true'] {
		background: var(--card);
		color: var(--ink);
		border-style: dashed;
	}
	.row {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		flex-wrap: wrap;
		/* main button stays in view when the keyboard shrinks the sheet (#118) */
		position: sticky;
		bottom: 0;
		padding: 8px 0;
		background: var(--card);
		z-index: 1;
	}
	/* the shared sheet's Close is phone-only; wide screens (landscape until #110) need this one */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.wide {
			display: none;
		}
	}
</style>
