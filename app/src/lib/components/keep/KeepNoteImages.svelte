<!-- Attached image gallery and uploading status for KeepNote. -->
<script lang="ts">
	import type { NoteDTO } from '$lib/types';

	let {
		images,
		uploading,
		readonly,
		onremove,
	}: {
		images: NoteDTO['images'];
		uploading: number;
		readonly: boolean;
		onremove: (id: string) => void;
	} = $props();

	let brokenImgs = $state<string[]>([]); // previews that failed to load: filename card (#312)
</script>

{#if images.length || uploading}
	<div class="imgs">
		{#each images as im (im.id)}
			<figure>
				{#if brokenImgs.includes(im.id)}
					<span class="gone" title="Image unavailable">{im.name} · unavailable</span>
				{:else}
					<a href={im.url} target="_blank" rel="noopener"
						><img
							src={im.url}
							alt={im.name}
							loading="lazy"
							onerror={() => (brokenImgs = [...brokenImgs, im.id])}
						/></a
					>
				{/if}
				{#if !readonly}<button
						class="mini"
						type="button"
						aria-label="Remove {im.name}"
						onclick={() => onremove(im.id)}>×</button
					>{/if}
			</figure>
		{/each}
		{#if uploading}<span class="hint">Uploading {uploading}…</span>{/if}
	</div>
{/if}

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
	.imgs {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	figure {
		margin: 0;
		position: relative;
	}
	figure .gone {
		display: block;
		max-width: 180px;
		padding: 12px 36px 12px 12px;
		border: 1.5px dashed var(--rule);
		border-radius: 8px;
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	figure img {
		max-width: 180px;
		max-height: 140px;
		border-radius: 8px;
		display: block;
	}
	figure .mini {
		position: absolute;
		top: 4px;
		right: 4px;
		background: var(--card);
	}
</style>
