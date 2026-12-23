<!-- Item view: the tick and type line, the title (edits in place) and the Type row. -->
<script lang="ts">
	import StatusSquare from './StatusSquare.svelte';
	import { typeOf, typesState } from '$lib/client/itemtypes.svelte';
	import { grow, type ItemViewState } from '$lib/client/item-view.svelte';
	import type { ItemType } from '$lib/types';

	let { iv, part }: { iv: ItemViewState; part: 'head' | 'type' } = $props();

	const STATUS_WORD = { todo: 'Not started', doing: 'In progress', done: 'Done' } as const;
</script>

{#if iv.it}
	{@const it = iv.it}
	{#if part === 'head'}
		<div class="kick" style:color={iv.c.edge}>
			<StatusSquare
				status={it.status}
				size={22}
				ink={iv.c.edge}
				oncycle={() => iv.cycle(it.id, it.status, it.title, it.date)}
			/>
			<span
				>{(typeOf(it.type)?.name ?? 'No type').toUpperCase()} · {STATUS_WORD[it.status].toUpperCase()}</span
			>
			{#if iv.cd}
				<span class="count" class:soon={iv.cd.days <= 3}>{iv.cd.long}</span>
			{/if}
		</div>

		<h1 class="title" class:done={it.status === 'done'}>
			{#if iv.editingTitle}
				<label class="sr-only" for="iv-title">Title</label>
				<textarea
					id="iv-title"
					class="title-in"
					rows="1"
					maxlength="300"
					bind:this={iv.titleEl}
					bind:value={iv.titleDraft}
					oninput={() => grow(iv.titleEl)}
					onblur={() => iv.endTitle(true)}
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							iv.endTitle(true);
						}
						if (e.key === 'Escape') {
							e.stopPropagation();
							iv.endTitle(false);
						}
					}}></textarea>
			{:else}
				<button class="title-btn" type="button" title="Rename" onclick={iv.startTitle}>
					<span class="tt">{it.title}</span>
					<svg
						class="pen"
						width="18"
						height="18"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M14 6l4 4" /></svg
					>
				</button>
			{/if}
		</h1>
	{:else}
		<label class="prop">
			<span>Type</span>
			<select
				value={it.type ?? ''}
				onchange={(e) => iv.save({ type: (e.currentTarget.value || null) as ItemType | null })}
			>
				<option value="">None</option>
				{#each typesState.list as t (t.key)}<option value={t.key}>{t.name}</option>{/each}
			</select>
		</label>
	{/if}
{/if}

<style>
	.kick {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: max(var(--fs-min), 11px);
		font-weight: 700;
		letter-spacing: 0.06em;
		min-height: 24px;
	}
	.count {
		letter-spacing: 0;
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid currentColor;
	}
	.count.soon {
		background: var(--exam-bg);
		color: var(--exam-ink);
		border-color: var(--exam-bg);
	}

	/* ---- title: hover = dotted underline + pencil ---- */
	.title {
		font-size: 30px;
		font-weight: 700;
		line-height: 1.2;
	}
	.title-btn {
		all: unset;
		cursor: text;
		display: inline;
		border-radius: 6px;
	}
	.title-btn:focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 4px;
	}
	.title-btn .tt {
		text-decoration-line: none;
		text-underline-offset: 6px;
		text-decoration-thickness: 2px;
	}
	.title.done .tt {
		text-decoration-line: line-through;
	}
	.title-btn:hover .tt,
	.title-btn:focus-visible .tt {
		text-decoration-line: underline;
		text-decoration-style: dotted;
		text-decoration-color: var(--quiet);
	}
	.pen {
		display: inline-block;
		vertical-align: middle;
		margin-left: 8px;
		color: var(--quiet);
		opacity: 0;
		transition: opacity 0.12s;
	}
	.title-btn:hover .pen,
	.title-btn:focus-visible .pen {
		opacity: 1;
	}
	.title-in {
		font: inherit;
		color: inherit;
		width: 100%;
		border: 0;
		border-bottom: 2px dotted var(--quiet);
		background: transparent;
		padding: 0;
		resize: none;
		overflow: hidden;
		outline: none;
		display: block;
	}
	.done {
		text-decoration: line-through;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.title-btn {
			min-height: 48px;
			max-width: 100%;
		}
		/* the status square's 48 dp reaches 13 px past its box: room, or the sheet cuts it (#731) */
		.kick {
			padding-left: 16px;
		}
	}
</style>
