<!-- Pages Trash (D-18): restore within 30 days, then gone. -->
<script lang="ts">
	import { page } from '$app/state';
	import { prettyDay } from '$lib/time';
	import { invalidateAll } from '$lib/client/refresh';
	import { post } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import type { UndoRef } from '$lib/types';
	let { data } = $props();
	const daysLeft = (iso: string) =>
		Math.max(0, 30 - Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
	async function restore(batch: string, title: string) {
		try {
			const r = await post<{ undo: UndoRef }>(`/api/pages/trash/${batch}/restore`);
			await invalidateAll();
			showToast(`Restored "${title || 'Untitled'}"`, {
				undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())),
			});
		} catch (e) {
			showError(e);
		}
	}
</script>

<svelte:head><title>Pages trash · Life Tracker</title></svelte:head>

<div class="card panel">
	<h1>Trash</h1>
	<p class="muted">
		Deleted pages stay here for 30 days, then they are gone for good. Archive is the place for old pages you
		want to keep.
	</p>
	{#each data.trashed as t (t.batch)}
		<div class="row">
			<span
				><b>{t.title || 'Untitled'}</b>{#if t.count > 1}
					<span class="hint">+ {t.count - 1} subpages</span>{/if}</span
			>
			<span class="hint"
				>{prettyDay(t.deletedAt, page.data.user?.timezone ?? 'Asia/Kuala_Lumpur')} · {daysLeft(t.deletedAt)} days
				left</span
			>
			<button class="btn sm" type="button" onclick={() => restore(t.batch, t.title)}>Restore</button>
		</div>
	{:else}<p class="hint">Trash is empty. Deleted pages wait here for 30 days.</p>{/each}
</div>

<style>
	.row {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 8px 0;
		border-top: 1px solid var(--rule);
	}
	.row > span:first-child {
		flex: 1;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.row {
			flex-wrap: wrap;
		}
		.row > span:first-child {
			flex: 1 1 10em;
			min-width: 0;
		}
	}
</style>
