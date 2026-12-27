<!-- The "new type" form: the type bar's popover and Settings > Item types share it. The draft is the caller's, so
     closing and reopening keeps what was typed. -->
<script module lang="ts">
	import { TYPE_SWATCHES } from '$lib/itemtypes';
	export const blankType = () => ({
		name: '',
		bg: TYPE_SWATCHES[6] ?? '#E5D4F5',
		slug: '',
		slugTouched: false,
		countsDown: false,
	});
</script>

<script lang="ts">
	import { invalidateAll } from '$lib/client/refresh';
	import { post } from '$lib/client/api';
	import { typesState } from '$lib/client/itemtypes.svelte';
	import { showToast } from '$lib/client/toast.svelte';
	import { colourName, contrast, inkFor, MAX_TYPES, RESERVED_SLUGS, slugify } from '$lib/itemtypes';

	let {
		draft = $bindable(),
		manage = false,
		ondone,
	}: { draft: ReturnType<typeof blankType>; manage?: boolean; ondone: () => void } = $props();

	let busy = $state(false);
	let err = $state('');
	const autoSlug = $derived(draft.slugTouched ? draft.slug : slugify(draft.name));
	const ink = $derived(inkFor(draft.bg));
	const ratio = $derived(contrast(draft.bg, ink));
	const slugProblem = $derived(
		!autoSlug
			? ''
			: RESERVED_SLUGS.includes(autoSlug)
				? `/${autoSlug} is a quick-add option`
				: typesState.list.some((t) => t.slug === autoSlug)
					? `/${autoSlug} is taken`
					: '',
	);

	async function add(e: SubmitEvent) {
		e.preventDefault();
		if (busy) return;
		busy = true;
		err = '';
		const { name, bg, countsDown } = draft;
		try {
			await post('/api/item-types', { name, bg, slug: autoSlug || undefined, countsDown });
			await invalidateAll();
			showToast(`Added type "${name.trim()}"`);
			draft = blankType();
			ondone();
		} catch (x) {
			err = x instanceof Error ? x.message : 'Could not add the type.';
		} finally {
			busy = false;
		}
	}
</script>

<form onsubmit={add}>
	<label class="field"
		><span class="label">Name</span>
		<input bind:value={draft.name} maxlength="30" required /></label
	>
	<div class="field">
		<span class="label">Colour</span>
		<div class="swatches" role="radiogroup" aria-label="Colour">
			{#each TYPE_SWATCHES as s (s)}
				<button
					type="button"
					role="radio"
					aria-checked={draft.bg === s}
					aria-label={colourName(s)}
					class="pick"
					class:on={draft.bg === s}
					style:background={s}
					onclick={() => (draft.bg = s)}
				></button>
			{/each}
		</div>
	</div>
	<label class="field"
		><span class="label">Quick-add word</span>
		<span class="slug"
			>/<input
				value={autoSlug}
				maxlength="20"
				oninput={(e) => {
					draft.slugTouched = true;
					draft.slug = e.currentTarget.value.toLowerCase().replace(/[^a-z0-9]/g, '');
				}}
			/></span
		>
		{#if slugProblem}<span class="hint bad">{slugProblem}</span>{/if}
	</label>
	<label class="opt"><input type="checkbox" bind:checked={draft.countsDown} /> Counts down to the date</label>
	<div class="preview">
		<span class="chip" style:--bg={draft.bg} style:--fg={ink}
			><span class="sw"></span>{draft.name || 'New type'}</span
		>
		<span class="hint">Text contrast {ratio.toFixed(1)}:1 {ratio >= 4.5 ? '✓' : '(low)'}</span>
	</div>
	{#if err}<span class="alert" role="alert">{err}</span>{/if}
	<div class="row">
		<span class="hint">{MAX_TYPES - typesState.list.length} slots left</span>
		<button class="btn sm primary" type="submit" disabled={busy || !draft.name.trim() || !!slugProblem}
			>Add type</button
		>
	</div>
	{#if manage}<a class="hint" href="/settings/types">Manage all types in Settings</a>{/if}
</form>

<style>
	form {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		padding: 0 8px;
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		font-size: max(var(--fs-min), 11px);
		font-weight: 600;
	}
	.sw {
		width: 8px;
		height: 8px;
		border-radius: 2px;
		background: var(--fg);
		opacity: 0.6;
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pick {
		width: 24px;
		height: 24px;
		border-radius: 6px;
		border: 1.5px solid var(--rule);
		cursor: pointer;
	}
	.pick.on {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.slug {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.slug input {
		flex: 1;
	}
	.bad {
		color: var(--exam-edge);
	}
	.preview,
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.opt {
		display: flex;
		gap: 8px;
		align-items: center;
		font-size: 13px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		input:not([type='checkbox']),
		.row .btn,
		.opt {
			min-height: 48px;
		}
		.pick {
			width: 48px;
			height: 48px;
		}
		.opt input {
			width: 22px;
			height: 22px;
		}
	}
</style>
