<!-- Shown when opening a direct link to a hidden feature. The page still works; one click switches it back on. -->
<script lang="ts">
	import { page } from '$app/state';
	import { invalidateAll } from '$lib/client/refresh';
	import { patch } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { FEATURE_META, resolveFeatures, type FeatureKey } from '$lib/features';

	let { feature }: { feature: FeatureKey } = $props();
	const features = $derived(resolveFeatures(page.data.user?.features));
	const hidden = $derived(!features[feature]);
	const meta = $derived(FEATURE_META[feature]);
	let busy = $state(false);

	async function turnOn() {
		if (busy) return;
		busy = true;
		try {
			const update =
				feature === 'graph' && !features.pages ? { pages: true, graph: true } : { [feature]: true };
			await patch('/api/me/prefs', { features: update });
			await invalidateAll();
			showToast(`${meta.shortLabel} switched on`);
		} catch (e) {
			showError(e);
		} finally {
			busy = false;
		}
	}
</script>

{#if hidden}
	<aside class="card feat-off" role="status">
		<span><b>{meta.label}</b> is hidden. Nothing was deleted.</span>
		<button class="btn sm primary" type="button" disabled={busy} onclick={turnOn}>{meta.switchOn}</button>
	</aside>
{/if}

<style>
	.feat-off {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin: 8px 16px 0;
		padding: 10px 14px;
		font-size: 14px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.feat-off {
			margin: 8px 12px 0;
		}
		.feat-off .btn {
			min-height: 48px;
		}
	}
</style>
