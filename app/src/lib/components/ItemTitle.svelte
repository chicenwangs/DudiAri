<!-- Item view: the tick, the title (edits in place) and the type, on one line. -->
<script lang="ts">
	import StatusSquare from './StatusSquare.svelte';
	import { typesState } from '$lib/client/itemtypes.svelte';
	import { grow, type ItemViewState } from '$lib/client/item-view.svelte';
	import { clampTitle } from '$lib/page-rules';
	import type { ItemType } from '$lib/types';

	let { iv }: { iv: ItemViewState } = $props();

	function onTitleInput(e?: Event) {
		const el = iv.titleEl;
		if (el && !(e as InputEvent | undefined)?.isComposing) {
			const [fit, caret] = clampTitle(el.value, el.selectionStart ?? el.value.length);
			if (fit !== el.value) {
				iv.titleDraft = el.value = fit;
				el.setSelectionRange(caret, caret);
			}
		}
		grow(el);
	}
</script>

{#if iv.it}
	{@const it = iv.it}
	<div class="head" data-part="head">
		<div class="kick">
			<StatusSquare
				status={it.status}
				size={22}
				ink={iv.c.edge}
				oncycle={() => iv.cycle(it.id, it.status, it.title, it.date)}
			/>
		</div>

		<h1 class="title" class:done={it.status === 'done'}>
			{#if iv.editingTitle}
				<label class="sr-only" for="iv-title">Title</label>
				<textarea
					id="iv-title"
					class="title-in"
					rows="1"
					bind:this={iv.titleEl}
					bind:value={iv.titleDraft}
					oninput={onTitleInput}
					oncompositionend={onTitleInput}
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

		<label class="type">
			<span class="sr-only">Type</span>
			<select
				value={it.type ?? ''}
				style:background-color={it.type ? iv.c.bg : null}
				style:color={it.type ? iv.c.ink : null}
				onchange={async (e) => {
					const el = e.currentTarget;
					await iv.save({ type: (el.value || null) as ItemType | null });
					el.value = iv.it?.type ?? ''; // cancelled or refused: back to what is saved
				}}
			>
				<option value="">No type</option>
				{#each typesState.list as t (t.key)}<option value={t.key}>{t.name}</option>{/each}
			</select>
		</label>
	</div>
	{#if iv.cd}
		<span class="count" class:soon={iv.cd.days <= 3}>{iv.cd.long}</span>
	{/if}
{/if}

<style>
	.head {
		display: flex;
		flex-wrap: wrap; /* big text: the type drops under the title */
		align-items: center;
		gap: 10px;
		padding-bottom: 10px;
		border-bottom: 1px solid var(--rule);
	}
	.kick {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		min-height: 24px;
	}
	.type {
		display: flex;
		max-width: 100%;
	}
	.type select {
		max-width: 100%;
		min-height: 28px;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0 6px;
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}
	.count {
		align-self: flex-start;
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
		flex: 1 1 9ch;
		min-width: 0;
		overflow-wrap: anywhere;
		margin: 0;
		font-size: 24px;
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
			margin-left: 14px;
		}
		.title {
			font-size: 20px;
		}
		.type select {
			min-height: 48px;
			font-size: 13px;
		}
		.pen {
			display: none;
		}
	}
</style>
