<!-- 4.4 Settings › Features: show only the parts you use. Switching one off hides it without deleting data. -->
<script lang="ts">
	import { invalidateAll } from '$lib/client/refresh';
	import { patch } from '$lib/client/api';
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import {
		FEATURE_KEYS,
		FEATURE_META,
		isLastPrimaryOn,
		resolveFeatures,
		type FeatureKey,
		type Features,
	} from '$lib/features';

	let { data } = $props();
	const features = $derived(resolveFeatures(data.user?.features));
	const pageCount = $derived((data.pageCount as number) ?? 0);
	let busy = $state(false);
	let confirmHidePages = $state(false);

	const hidePagesText = $derived(
		pageCount === 0
			? 'Your pages stay safe and come back when you switch it on. Until then Pages and Graph leave the menu, search and + Add. Links to pages in your notes still open.'
			: `Your ${pageCount} ${pageCount === 1 ? 'page stays' : 'pages stay'} safe and come back when you switch it on. Until then Pages and Graph leave the menu, search and + Add. Links to pages in your notes still open.`,
	);

	function disabledReason(key: FeatureKey): string | null {
		if (key === 'graph' && !features.pages) return 'Switch Pages on first to use Graph.';
		if (isLastPrimaryOn(features, key)) {
			return 'At least one of Calendar and Today, Notes, or Pages must stay on.';
		}
		return null;
	}

	async function save(change: Partial<Features>) {
		if (busy) return;
		busy = true;
		try {
			await patch('/api/me/prefs', { features: change });
			await invalidateAll();
			showToast('Saved');
		} catch (e) {
			showError(e);
		} finally {
			busy = false;
		}
	}

	function toggle(key: FeatureKey) {
		if (busy || disabledReason(key)) return;
		const next = !features[key];
		if (key === 'pages' && !next) {
			confirmHidePages = true;
			return;
		}
		void save({ [key]: next });
	}

	async function confirmPagesOff() {
		confirmHidePages = false;
		await save({ pages: false, graph: false });
	}
</script>

<svelte:head><title>Features · Life Tracker</title></svelte:head>

<section class="card panel">
	<h1>Features</h1>
	<p class="muted">Switching one off hides it. Nothing is deleted. Only changes your account.</p>

	<ul class="rows">
		{#each FEATURE_KEYS as key (key)}
			{@const meta = FEATURE_META[key]}
			{@const on = features[key]}
			{@const reason = disabledReason(key)}
			<li class:dim={!!reason}>
				<div class="copy">
					<b id="feat-{key}-label">{meta.label}</b>
					<span id="feat-{key}-desc" class="desc">{meta.desc}</span>
					{#if reason}<span class="why">{reason}</span>{/if}
				</div>
				<button
					type="button"
					role="switch"
					class="sw"
					class:on
					aria-checked={on}
					aria-labelledby="feat-{key}-label"
					aria-describedby="feat-{key}-desc"
					disabled={busy || !!reason}
					onclick={() => toggle(key)}
				>
					<span class="knob" aria-hidden="true"></span>
				</button>
			</li>
		{/each}
	</ul>
</section>

{#if confirmHidePages}
	<div class="scrim" role="presentation" onclick={() => (confirmHidePages = false)}></div>
	<div
		class="dlg card"
		role="alertdialog"
		aria-modal="true"
		aria-labelledby="hide-pages-h"
		use:backCloses={() => (confirmHidePages = false)}
		use:modal={() => (confirmHidePages = false)}
	>
		<h2 id="hide-pages-h">Hide Pages?</h2>
		<p>{hidePagesText}</p>
		<div class="actions">
			<button class="btn" type="button" onclick={() => (confirmHidePages = false)}>Cancel</button>
			<button class="btn primary" type="button" onclick={confirmPagesOff}>Hide Pages</button>
		</div>
	</div>
{/if}

<style>
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 12px 0;
		border-top: 1px solid var(--rule);
	}
	li:first-child {
		border-top: 0;
	}
	.copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.copy b {
		font-size: 15px;
		color: var(--ink);
	}
	.desc {
		font-size: 13px;
		color: var(--quiet);
	}
	.why {
		font-size: 12px;
		color: var(--muted);
		margin-top: 2px;
	}
	li.dim .copy b {
		color: var(--quiet);
	}
	.sw {
		position: relative;
		flex: none;
		width: 48px;
		height: 28px;
		padding: 0;
		border: 1.5px solid var(--border);
		border-radius: 999px;
		background: var(--ground);
		cursor: pointer;
		transition:
			background-color var(--t-fast) var(--ease),
			border-color var(--t-fast) var(--ease),
			opacity var(--t-fast) var(--ease);
	}
	.sw.on {
		background: var(--accent);
	}
	.sw:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.knob {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 21px;
		height: 21px;
		border-radius: 50%;
		background: var(--card);
		border: 1px solid var(--border);
		transition: transform var(--t-fast) var(--ease);
	}
	.sw.on .knob {
		transform: translateX(20px);
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 140;
		background: var(--scrim);
	}
	.dlg {
		position: fixed;
		z-index: 141;
		left: 50%;
		top: 50%;
		translate: -50% -50%;
		width: min(420px, calc(100vw - 32px));
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		animation: lt-pop 160ms var(--ease) both;
	}
	.dlg h2 {
		margin: 0;
		font-size: 18px;
	}
	.dlg p {
		margin: 0;
		font-size: 14px;
		line-height: 1.45;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	/* Phone: >= 48x48 dp tap target on each switch without inflating the pill visually */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.sw {
			min-width: 48px;
			min-height: 48px;
			height: 48px;
			background: transparent;
			border-color: transparent;
			display: grid;
			place-items: center;
		}
		.sw::before {
			content: '';
			width: 48px;
			height: 28px;
			border: 1.5px solid var(--border);
			border-radius: 999px;
			background: var(--ground);
			box-sizing: border-box;
		}
		.sw.on::before {
			background: var(--accent);
		}
		.knob {
			top: 50%;
			margin-top: -10.5px;
		}
		.actions .btn {
			min-height: 48px;
		}
	}
</style>
