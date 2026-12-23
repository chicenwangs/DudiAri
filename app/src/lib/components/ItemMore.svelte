<!-- Item view: the rest. Postpone (button and list), steps, Keep secret, Duplicate and Delete, history. -->
<script lang="ts">
	import StatusSquare from './StatusSquare.svelte';
	import { colorsFor } from '$lib/colors';
	import { baseItemId } from '$lib/rrule';
	import { prettyDate, todayLocal, utcToLocal } from '$lib/time';
	import { isOccurrence, PICK_DATE, RESCHEDULE, SKIP_LABEL } from '$lib/client/reschedule';
	import { backCloses } from '$lib/client/layers';
	import { removeItem } from '$lib/client/remove';
	import { duplicate } from '$lib/client/altdrag';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let {
		iv,
		part,
	}: {
		iv: ItemViewState;
		part: 'postpone' | 'secret' | 'postpone-list' | 'steps' | 'actions' | 'history';
	} = $props();
	// svelte-ignore state_referenced_locally
	const s = iv.schedule;

	async function del() {
		if (!iv.it) return;
		const parent = iv.it.parentId;
		// card 09 SHOULD 2: a from-completion series is one row — delete it whole, no this/following/all
		const ok = await removeItem(
			iv.it.id,
			iv.it.title,
			() => iv.props.onchanged?.(),
			!!iv.it.rrule && !iv.it.repeatFromCompletion,
		);
		if (ok) iv.props.ondeleted?.(parent);
	}

	/** #251: the item equivalent of Alt-drag copy, reachable by click or keyboard. */
	function duplicateItem() {
		if (!iv.it) return;
		void duplicate('item', baseItemId(iv.it.id), {
			date: iv.it.date ?? todayLocal(iv.v?.tz ?? 'Asia/Kuala_Lumpur'),
		});
	}

	// #608: history stamps are UTC; show the owner-local day, not the UTC one
	const fmtZ = (z: string | null) =>
		z ? prettyDate(utcToLocal(z, iv.v?.tz ?? 'Asia/Kuala_Lumpur').date) : '—';
	const stepsDone = $derived(iv.v ? iv.v.steps.filter((x) => x.status === 'done').length : 0);
</script>

{#if iv.v && iv.it}
	{@const v = iv.v}
	{@const it = iv.it}
	{#if part === 'postpone'}
		{#if it.date}
			<div class="prop pmenu">
				<button
					class="postp"
					type="button"
					aria-haspopup="true"
					aria-expanded={s.postponeOpen}
					onclick={() => (s.postponeOpen = !s.postponeOpen)}>Postpone ▾</button
				>
			</div>
		{/if}
	{:else if part === 'secret'}
		<label class="prop check" title="Shows as Busy to anyone you share with">
			<input
				type="checkbox"
				checked={it.private}
				onchange={(e) => iv.save({ private: e.currentTarget.checked })}
			/>
			<span>Keep secret</span>
			<span class="hint">Shows as Busy to anyone you share with</span>
		</label>
	{:else if part === 'postpone-list'}
		{#if s.postponeOpen && it.date}
			<div
				class="card box resched"
				role="group"
				aria-label="Postpone"
				use:backCloses={() => (s.postponeOpen = false)}
			>
				{#each RESCHEDULE as a (a.kind)}
					<button class="ra" type="button" onclick={() => s.postpone(a.kind)}>{a.label}</button>
				{/each}
				<button class="ra" type="button" onclick={s.pickPostpone}>{PICK_DATE}</button>
				{#if isOccurrence(it)}
					<button class="ra" type="button" onclick={s.skipThisOne}>{SKIP_LABEL}</button>
				{/if}
			</div>
		{/if}
	{:else if part === 'steps'}
		{#if v.steps.length}
			<div class="steps">
				<h2>Steps <span class="muted">{stepsDone}/{v.steps.length}</span></h2>
				{#each v.steps as step (step.id)}
					{@const sc = colorsFor(step.type)}
					<div class="step">
						<StatusSquare
							status={step.status}
							ink={sc.edge}
							oncycle={() => iv.cycle(step.id, step.status, step.title, step.date)}
						/>
						<a href="/item/{step.id}" class:done={step.status === 'done'}>{step.title}</a>
						<span class="muted">{step.date ? prettyDate(step.date) : ''}</span>
					</div>
				{/each}
			</div>
		{/if}
	{:else if part === 'actions'}
		<div class="card box delbox">
			<button class="btn sm" type="button" onclick={duplicateItem}>Duplicate</button>
			<button class="btn danger sm" type="button" onclick={del}>Delete item</button>
			<a href="/trash" class="hint">Trash</a>
		</div>
	{:else}
		<div class="card box hist">
			<h2>History</h2>
			<dl>
				<dt>Created</dt>
				<dd>{fmtZ(v.history.createdAt)}{v.history.source === 'notion' ? ' (Notion)' : ''}</dd>
				<dt>Started</dt>
				<dd>{fmtZ(v.history.startedAt)}</dd>
				<dt>Completed</dt>
				<dd>{fmtZ(v.history.completedAt)}</dd>
				<dt>Edited</dt>
				<dd>{fmtZ(v.history.updatedAt)}{v.history.updatedBy ? ` by ${v.history.updatedBy}` : ''}</dd>
			</dl>
		</div>
	{/if}
{/if}

<style>
	.postp {
		height: 30px;
		padding: 0 12px;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.postp:hover {
		background: var(--hover);
	}
	/* card 03: the reschedule list (inline panel; phone = one 48 dp row each) */
	.resched {
		padding: 8px;
		gap: 2px;
	}
	.ra {
		min-height: 32px;
		padding: 0 10px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.ra:hover {
		background: var(--hover);
	}
	.steps {
		display: flex;
		flex-direction: column;
		gap: 8px;
		border-top: 1px solid var(--rule);
		padding-top: 12px;
	}
	h2 {
		font-size: 14px;
		font-weight: 700;
	}
	.step {
		display: flex;
		gap: 10px;
		align-items: center;
		font-size: 14px;
	}
	.step a {
		flex: 1;
		min-width: 0;
		color: var(--ink);
	}
	.done {
		text-decoration: line-through;
	}
	/* after .resched on purpose: the box's padding and gap win over the list's */
	.box {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.delbox {
		flex-direction: row;
		align-items: center;
		justify-content: flex-start;
		flex-wrap: wrap;
	}
	dl {
		margin: 0;
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 4px 12px;
		font-size: 13px;
	}
	dt {
		color: var(--quiet);
	}
	dd {
		margin: 0;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.step {
			padding-left: 16px; /* room for the square's 48 dp (#731) */
		}
		.step a {
			min-height: 48px;
			display: flex;
			align-items: center;
		}
		dl {
			grid-template-columns: fit-content(40%) minmax(0, 1fr);
		}
		/* Trash: account sheet */
		.delbox .hint {
			display: none;
		}
		.postp {
			height: 48px;
			font-size: 15px;
		}
		.ra {
			min-height: 48px;
			font-size: 16px;
		}
	}
	/* the narrowest phones: a date goes under its label */
	@media (max-width: 359px) {
		dl {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
