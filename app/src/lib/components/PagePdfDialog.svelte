<!-- 4.3: Save a page as PDF options dialog (desktop modal / phone bottom sheet, 48 dp targets on phone). -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { backCloses, closeInside, leave } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';

	let {
		pageId,
		onclose,
	}: {
		pageId: string;
		onclose: () => void;
	} = $props();

	let paper = $state<'a4' | 'letter'>('a4');
	let includeTitle = $state(true);
	let openToggles = $state(true);
	let includeSubpages = $state(false);
	let panel: HTMLDivElement | undefined = $state();

	const dismiss = () => (panel ? closeInside(panel, onclose) : onclose());

	async function submit() {
		const qs = new URLSearchParams({
			paper,
			title: includeTitle ? '1' : '0',
			toggles: openToggles ? '1' : '0',
			subpages: includeSubpages ? '1' : '0',
		});
		const target = `/pages/${pageId}/print?${qs.toString()}`;
		leave();
		onclose();
		await goto(target);
	}
</script>

<div class="scrim" role="presentation" onclick={dismiss}></div>
<div
	bind:this={panel}
	class="pdfdlg card"
	role="dialog"
	aria-modal="true"
	aria-labelledby="pdf-dlg-title"
	tabindex="-1"
	use:backCloses={onclose}
	use:modal={dismiss}
>
	<h2 id="pdf-dlg-title">Save as PDF</h2>

	<div class="field">
		<span class="label" id="pdf-paper-lbl">Paper</span>
		<div class="seg" role="group" aria-labelledby="pdf-paper-lbl">
			<button
				type="button"
				class:on={paper === 'a4'}
				aria-pressed={paper === 'a4'}
				onclick={() => (paper = 'a4')}>A4</button
			>
			<button
				type="button"
				class:on={paper === 'letter'}
				aria-pressed={paper === 'letter'}
				onclick={() => (paper = 'letter')}>Letter</button
			>
		</div>
	</div>

	<div class="opts">
		<button
			type="button"
			class="opt"
			role="switch"
			aria-checked={includeTitle}
			onclick={() => (includeTitle = !includeTitle)}
		>
			<span class="opt-lbl">Page title on top</span>
			<span class="sw" class:on={includeTitle} aria-hidden="true"></span>
		</button>
		<button
			type="button"
			class="opt"
			role="switch"
			aria-checked={openToggles}
			onclick={() => (openToggles = !openToggles)}
		>
			<span class="opt-lbl">Open toggles</span>
			<span class="sw" class:on={openToggles} aria-hidden="true"></span>
		</button>
		<button
			type="button"
			class="opt"
			role="switch"
			aria-checked={includeSubpages}
			onclick={() => (includeSubpages = !includeSubpages)}
		>
			<span class="opt-lbl">Sub-pages too</span>
			<span class="sw" class:on={includeSubpages} aria-hidden="true"></span>
		</button>
	</div>

	<div class="actions">
		<button type="button" class="btn" onclick={dismiss}>Cancel</button>
		<button type="button" class="btn primary" onclick={submit}>Save as PDF</button>
	</div>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 140;
		background: var(--scrim);
	}
	.pdfdlg {
		position: fixed;
		z-index: 141;
		left: 50%;
		top: 50%;
		translate: -50% -50%;
		width: min(360px, calc(100vw - 32px));
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	h2 {
		margin: 0;
		font-size: 18px;
		line-height: 1.25;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.label {
		font-size: 13px;
		color: var(--quiet);
		font-weight: 600;
	}
	.seg {
		display: grid;
		grid-template-columns: 1fr 1fr;
		padding: 3px;
		border-radius: 10px;
		background: var(--ground);
		border: 1px solid var(--rule);
		gap: 3px;
	}
	.seg button {
		min-height: 36px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		font-size: 14px;
		cursor: pointer;
	}
	.seg button.on {
		background: var(--seg-on);
		color: var(--seg-on-ink);
	}
	.opts {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.opt {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		width: 100%;
		min-height: 44px;
		padding: 8px 4px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-size: 14.5px;
		text-align: left;
		cursor: pointer;
	}
	.opt:hover {
		background: var(--hover);
	}
	.opt-lbl {
		flex: 1;
	}
	.sw {
		position: relative;
		flex: none;
		width: 40px;
		height: 24px;
		border-radius: 999px;
		background: var(--rule);
		transition: background 120ms ease;
	}
	.sw::after {
		content: '';
		position: absolute;
		top: 3px;
		left: 3px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: var(--card);
		transition: transform 120ms ease;
	}
	.sw.on {
		background: var(--accent, var(--ink));
	}
	.sw.on::after {
		transform: translateX(16px);
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding-top: 4px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.pdfdlg {
			left: 0;
			right: 0;
			top: auto;
			bottom: 0;
			translate: none;
			width: 100%;
			border-radius: 18px 18px 0 0;
			padding: 20px 18px calc(20px + env(safe-area-inset-bottom, 0px));
		}
		.seg button,
		.opt,
		.actions .btn {
			min-height: 48px;
			min-width: 48px;
		}
		.actions {
			display: grid;
			grid-template-columns: 1fr 1fr;
		}
	}
</style>
