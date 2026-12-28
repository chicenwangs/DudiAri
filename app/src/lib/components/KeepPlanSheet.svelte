<!-- 4.3 Keep links: "Plan this" sheet/dialog. Moves a Keep note into a Calendar / Planner item with Undo. -->
<script lang="ts">
	import { post } from '$lib/client/api';
	import { typesState } from '$lib/client/itemtypes.svelte';
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { isPhone } from '$lib/client/phone';
	import { showError } from '$lib/client/toast.svelte';
	import { addDays, prettyDate, todayLocal } from '$lib/time';
	import BottomSheet from './BottomSheet.svelte';
	import type { BlockDTO, ItemDTO, UndoRef } from '$lib/types';

	let {
		noteId,
		title,
		tz,
		onclose,
		onmoved,
	}: {
		noteId: string;
		title: string;
		tz: string;
		onclose: () => void;
		onmoved: (r: {
			item: ItemDTO;
			block?: BlockDTO;
			reminderSkipped?: boolean;
			reminderOff: boolean;
			undo: UndoRef;
		}) => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	const today = todayLocal(tz);
	const tomorrow = addDays(today, 1);

	let dayMode = $state<'today' | 'tomorrow' | 'pick'>('tomorrow');
	let date = $state(tomorrow);
	let startTime = $state('10:00');
	let endTime = $state('10:30');
	let showOn = $state<'calendar' | 'planner' | 'both'>('calendar');
	let type = $state<string>(typesState.list.find((t) => t.isDefault)?.key ?? '');
	let remind = $state<'none' | 'at_start' | '15min' | '2h' | '1d' | '2d' | '3d' | '1w'>('at_start');
	let busy = $state(false);

	const shortLabel = $derived.by(() => {
		const full = prettyDate(date);
		return date.slice(0, 4) === today.slice(0, 4) ? full.replace(/ \d{4}$/, '') : full;
	});

	function pickDay(mode: 'today' | 'tomorrow' | 'pick') {
		dayMode = mode;
		if (mode === 'today') date = today;
		else if (mode === 'tomorrow') date = tomorrow;
	}

	async function submit() {
		if (busy) return;
		busy = true;
		try {
			const r = await post<{
				item: ItemDTO;
				block?: BlockDTO;
				reminderSkipped?: boolean;
				reminderOff: boolean;
				undo: UndoRef;
			}>(`/api/keep/notes/${noteId}/plan`, {
				date,
				startTime: startTime || null,
				endTime: startTime && endTime ? endTime : null,
				showOn,
				type: type || null,
				remind,
			});
			onmoved(r);
		} catch (e) {
			showError(e);
		} finally {
			busy = false;
		}
	}
</script>

{#snippet panel()}
	<div class="head">
		<div>
			<h2>{title || 'Note'}</h2>
			<p class="sub">The note's text becomes the item's notes.</p>
		</div>
		<button class="x" type="button" aria-label="Close" onclick={onclose}>×</button>
	</div>

	<form
		onsubmit={(e) => {
			e.preventDefault();
			void submit();
		}}
	>
		<div class="chips" role="group" aria-label="Day">
			<button class="chip" type="button" aria-pressed={dayMode === 'today'} onclick={() => pickDay('today')}
				>Today</button
			>
			<button
				class="chip"
				type="button"
				aria-pressed={dayMode === 'tomorrow'}
				onclick={() => pickDay('tomorrow')}>Tomorrow</button
			>
			<button class="chip" type="button" aria-pressed={dayMode === 'pick'} onclick={() => pickDay('pick')}
				>Pick</button
			>
		</div>

		{#if dayMode === 'pick'}
			<label class="row">
				<span>Date</span>
				<input class="ctl" type="date" bind:value={date} required aria-label="Date" />
			</label>
		{/if}

		<div class="row">
			<span>Time</span>
			<div class="times">
				<input class="ctl" type="time" bind:value={startTime} aria-label="Start time" />
				<span class="dash" aria-hidden="true">–</span>
				<input class="ctl" type="time" bind:value={endTime} aria-label="End time" />
			</div>
		</div>

		<fieldset class="row plain">
			<legend class="lbl">Show on</legend>
			<div class="seg" role="radiogroup" aria-label="Show on">
				{#each [['calendar', 'Calendar'], ['planner', 'Planner'], ['both', 'Both']] as const as [val, label] (val)}
					<label class="sopt">
						<input class="sr-only" type="radio" name="kp-show" value={val} bind:group={showOn} />
						<span>{label}</span>
					</label>
				{/each}
			</div>
		</fieldset>

		<label class="row">
			<span>Type</span>
			<select class="ctl" bind:value={type} aria-label="Type">
				<option value="">No type</option>
				{#each typesState.list as t (t.key)}
					<option value={t.key}>{t.name}</option>
				{/each}
			</select>
		</label>

		<label class="row">
			<span>Remind</span>
			<select class="ctl" bind:value={remind} aria-label="Remind">
				<option value="none">None</option>
				<option value="at_start">At start</option>
				<option value="15min">15 min before</option>
				<option value="2h">2 hours before</option>
				<option value="1d">1 day before</option>
				<option value="2d">2 days before</option>
				<option value="3d">3 days before</option>
				<option value="1w">1 week before</option>
			</select>
		</label>

		<button class="btn primary submit" type="submit" disabled={busy || !date}>
			{busy ? 'Moving…' : `Move to ${shortLabel}`}
		</button>
	</form>
{/snippet}

{#if isPhone()}
	<BottomSheet label="Plan {title || 'note'}" {onclose} initialFull
		><div class="panel">{@render panel()}</div></BottomSheet
	>
{:else}
	<div class="scrim" role="presentation" onclick={onclose}></div>
	<div
		class="sheet card"
		role="dialog"
		aria-modal="true"
		aria-label="Plan {title || 'note'}"
		tabindex="-1"
		use:backCloses={onclose}
		use:modal={onclose}
	>
		{@render panel()}
	</div>
{/if}

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 81;
		background: rgb(0 0 0 / 0.35);
	}
	.sheet {
		position: fixed;
		z-index: 82;
		left: 50%;
		top: 50%;
		translate: -50% -50%;
		width: min(440px, calc(100vw - 24px));
		max-height: 90dvh;
		overflow: auto;
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		background: var(--card);
		color: var(--ink);
	}
	.panel {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.head {
		display: flex;
		align-items: flex-start;
		gap: 12px;
	}
	.head h2 {
		margin: 0;
		font-size: 20px;
		overflow-wrap: anywhere;
	}
	.sub {
		margin: 4px 0 0;
		font-size: 13px;
		color: var(--quiet);
	}
	.x {
		margin-left: auto;
		flex: none;
		width: 40px;
		height: 40px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: inherit;
		font-size: 22px;
		cursor: pointer;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		min-height: 36px;
		padding: 0 14px;
		border-radius: 999px;
		border: 1.5px solid var(--border);
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: var(--ink);
		color: var(--card);
		border-color: var(--ink);
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		font-size: 14px;
	}
	.plain {
		border: 0;
		padding: 0;
		margin: 0;
	}
	.lbl {
		float: left;
		padding: 0;
		margin-right: auto;
	}
	.times {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.dash {
		color: var(--quiet);
	}
	.ctl {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 8px;
		border: 1.5px solid var(--border);
		background: var(--field, var(--card));
		color: var(--ink);
		font: inherit;
		font-size: 14px;
	}
	.seg {
		display: flex;
		gap: 1px;
		background: var(--border);
		border: 1px solid var(--border);
		border-radius: 10px;
		overflow: hidden;
	}
	.sopt {
		background: var(--card);
		cursor: pointer;
	}
	.sopt span {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 36px;
		padding: 0 12px;
		font-size: 13px;
		font-weight: 600;
		white-space: nowrap;
	}
	.sopt input:checked + span {
		background: var(--ink);
		color: var(--card);
	}
	.sopt input:focus-visible + span {
		outline: 2px solid var(--accent);
		outline-offset: -3px;
	}
	.submit {
		width: 100%;
		min-height: 44px;
		font-size: 15px;
		font-weight: 600;
		margin-top: 4px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.x {
			width: 48px;
			height: 48px;
		}
		.chip,
		.ctl,
		.sopt span,
		.submit {
			min-height: 48px;
		}
		.row {
			flex-wrap: wrap;
		}
		.times {
			width: 100%;
		}
		.times .ctl {
			flex: 1;
			min-width: 0;
		}
		.seg {
			width: 100%;
		}
		.sopt {
			flex: 1;
		}
		.sopt span {
			padding: 0 6px;
		}
	}
</style>
