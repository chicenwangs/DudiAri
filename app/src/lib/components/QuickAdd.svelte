<!--
  N opens the Add palette over a blurred page: the same title and chips as everywhere (AddDesk). Once there is a
  time, the real day stands beside it with the other blocks and the dashed new one, which can be dragged.
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { fade } from 'svelte/transition';
	import { onSignedOut } from '$lib/client/api';
	import { backCloses } from '$lib/client/layers';
	import { clearDraft, PLAN_DRAFT, PLAN_FIELDS, readDraft, writeDraft } from '$lib/client/mobile.svelte';
	import { finePointer } from '$lib/client/phone';
	import AddDesk from './add/AddDesk.svelte';
	import DayTrack from './add/DayTrack.svelte';
	import { AddForm, deskBox, watchRefused, type QueuedDraft } from './add/form.svelte';

	let open = $state(false);
	let opener: HTMLButtonElement | undefined = $state();
	let desk: AddDesk | undefined = $state();
	let history: string[] = [];
	let stored = true;
	const box = deskBox(
		() => undefined,
		(text, more) => {
			history.push(text);
			if (!more) desk?.focus();
		},
	);
	const form = new AddForm(box);
	const add = $derived(form.draft.add);
	const beside = $derived(add.start !== undefined || form.picker === 'time');
	const length = $derived(
		add.start !== undefined && add.end !== undefined ? add.end - add.start : (form.prefs.blockMin ?? 60),
	);

	// typed and not sent when the session ends: there again after sign-in (a send in flight queues itself)
	onMount(() => {
		const keep = () => !open || form.busy || !form.dirty || form.persist();
		onSignedOut.add(keep);
		return () => void onSignedOut.delete(keep);
	});

	/** the stored draft is the truth: a popup may have changed it since */
	function load() {
		// the palette of 4.1 kept only its text, under its own key: taken over once
		const old = readDraft('lt_qa_draft');
		if (old && !readDraft(PLAN_DRAFT) && !readDraft(PLAN_FIELDS)) {
			if (writeDraft(PLAN_DRAFT, old)) clearDraft('lt_qa_draft');
		}
		// storage that refused the last write keeps the text in memory instead
		if (stored) box.text = '';
		form.restore();
	}

	let prevOverflow = '';
	export async function show() {
		if (open) return;
		load();
		open = true;
		prevOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		await tick();
		desk?.focus();
	}
	export function hide() {
		if (!open) return;
		stored = form.persist();
		open = false;
		document.body.style.overflow = prevOverflow;
		opener?.focus();
	}

	watchRefused(false, {
		// another draft, or a box the user is in
		inTheWay: () =>
			open
				? form.dirty
				: !!(readDraft(PLAN_DRAFT) || readDraft(PLAN_FIELDS)) ||
					!!document.querySelector('[aria-modal="true"], .lt-slotcmd'),
		show: (d: QueuedDraft) => {
			box.text = d.text;
			if (open) form.restore();
			else void show();
		},
		changed: () => void [open, form.dirty],
	});

	function extraKey(e: KeyboardEvent): boolean {
		if (e.key !== 'ArrowUp' || form.text || !history.length) return false;
		e.preventDefault();
		form.text = history[history.length - 1] ?? '';
		return true;
	}

	function onWindowKey(e: KeyboardEvent) {
		// the title and chips keep their keys; this one comes from the palette's own blank space
		if (open) return void (e.key === 'Escape' && desk?.escape());
		if (!$finePointer) return; // no keyboard on a touch screen: N is just a letter
		if (e.key !== 'n' && e.key !== 'N') return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
		// a note, a dialog or an add popup is open: N is just a letter there
		if (document.querySelector('[aria-modal="true"], .lt-slotcmd')) return;
		e.preventDefault();
		show();
	}

	function pop(node: HTMLElement, { duration = 200 }: { duration?: number } = {}) {
		return {
			duration,
			easing: cubicOut,
			css: (t: number) => `opacity:${Math.min(1, t * 1.6)};transform:scale(${0.92 + 0.08 * t})`,
		};
	}
</script>

<svelte:window onkeydown={onWindowKey} />

<button bind:this={opener} class="opener" type="button" onclick={show} aria-haspopup="dialog">
	<span aria-hidden="true">+</span> Add {#if $finePointer}<kbd>N</kbd>{/if}
</button>

{#if open}
	<div
		class="scrim"
		role="presentation"
		transition:fade={{ duration: 160 }}
		onmousedown={(e) => e.target === e.currentTarget && hide()}
	>
		<div class="stage" role="presentation" onmousedown={(e) => e.target === e.currentTarget && hide()}>
			<div
				class="pal"
				use:backCloses={hide}
				role="dialog"
				aria-modal="true"
				aria-label="Quick add"
				in:pop
				out:pop={{ duration: 120 }}
			>
				<div class="body">
					<AddDesk
						bind:this={desk}
						{form}
						oncancel={hide}
						onkey={extraKey}
						hint="Or drag the dashed block on the day."
					/>
				</div>

				{#if $finePointer}
					<div class="ft">
						<span><kbd>Enter</kbd> add · <kbd>/</kbd> options · <kbd>↑</kbd> last</span>
						<span><kbd>Esc</kbd> close</span>
					</div>
				{/if}
			</div>

			{#if beside}
				<div class="tlp" transition:pop={{ duration: 160 }}>
					<DayTrack
						date={add.date}
						start={add.start}
						end={add.end}
						planned={add.on !== 'calendar'}
						{length}
						title={add.title}
						type={add.type}
						tz={form.prefs.tz}
						h12={form.prefs.region === 'us'}
						follow
						onpick={(time) => form.pick({ time })}
					/>
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.opener {
		height: 36px;
		padding: 0 12px;
		border-radius: 10px;
		background: var(--card);
		color: var(--ink);
		font-size: 13px;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		cursor: pointer;
		border: 1.5px solid var(--border);
		box-shadow: -3px 3px 0 var(--accent);
		font-weight: 600;
	}
	.opener:hover {
		background: var(--hover);
	}
	kbd {
		font-family: inherit;
		font-size: max(var(--fs-min), 11px);
		border: 1px solid var(--border);
		border-radius: 5px;
		padding: 0 5px;
		color: var(--quiet);
	}
	.scrim {
		position: fixed;
		inset: 0;
		background: var(--scrim);
		/* same blur as the item peek (via a var: the minifier keeps only -webkit- otherwise) */
		--qa-blur: blur(8px);
		backdrop-filter: var(--qa-blur);
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: 24px 16px;
		overflow-y: auto;
		z-index: 100;
	}
	/* palette in the middle; the day beside it, below only where two do not fit */
	.stage {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 16px;
		width: 640px;
		max-width: 100%;
		margin: auto;
	}
	.tlp {
		--hit: 24px;
		--track-h: min(420px, 60vh);
		width: 340px;
		max-width: 100%;
		background: var(--raised);
		color: var(--ink);
		border: 1.5px solid var(--card-edge);
		border-radius: 14px;
		box-shadow: var(--shadow-card);
		overflow: hidden;
	}
	.tlp :global(.scroll) {
		border: 0;
		border-radius: 0;
	}
	@media (min-width: 1000px) and (max-width: 1359px) {
		.stage {
			flex-direction: row;
			align-items: flex-start;
			justify-content: center;
			width: 976px;
		}
		.pal {
			flex: 0 1 640px;
			min-width: 0;
		}
		.tlp {
			flex: 0 0 320px;
		}
	}
	@media (min-width: 1360px) {
		.tlp {
			position: absolute;
			left: calc(100% + 20px);
			top: 0;
		}
	}
	.pal {
		width: 100%;
		background: var(--raised);
		border-radius: 14px;
		color: var(--ink);
		border: 1.5px solid var(--card-edge);
		box-shadow: -8px 8px 0 var(--accent);
	}
	.body {
		padding: 14px 16px;
	}
	.ft {
		display: flex;
		justify-content: space-between;
		padding: 8px 16px;
		font-size: 12px;
		color: var(--quiet);
		border-top: 1px solid var(--rule);
	}

	/* motion */
	.opener {
		transition:
			transform var(--t-fast) var(--ease),
			box-shadow var(--t-fast) var(--ease),
			background-color var(--t) var(--ease);
	}
	.opener:hover {
		transform: translate(1px, -1px);
		box-shadow: -3px 3px 0 var(--accent);
	}
	.opener:active {
		transform: translate(-2px, 2px);
		box-shadow: 0 0 0 var(--accent);
	}

	.scrim {
		animation: lt-fade 160ms var(--ease) both;
	}
	.pal {
		animation: lt-pop 200ms var(--ease) both;
		transform-origin: top center;
	}
</style>
