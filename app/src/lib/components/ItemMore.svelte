<!-- Item view: "More" (last day, steps, Keep secret, Postpone, Duplicate, history), then Delete / Close. -->
<script lang="ts">
	import StatusSquare from './StatusSquare.svelte';
	import { colorsFor } from '$lib/colors';
	import { baseItemId } from '$lib/rrule';
	import { prettyDate, todayLocal, utcToLocal } from '$lib/time';
	import { isOccurrence, PICK_DATE, RESCHEDULE, SKIP_LABEL, targetDate } from '$lib/client/reschedule';
	import { shortDay } from '$lib/item-sheet';
	import { themeState } from '$lib/client/prefs.svelte';
	import { backCloses, closeInside } from '$lib/client/layers';
	import { commit } from '$lib/client/commit';
	import { removeItem } from '$lib/client/remove';
	import { duplicate } from '$lib/client/altdrag';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	// svelte-ignore state_referenced_locally
	const s = iv.schedule;

	async function del() {
		if (!iv.it) return;
		const parent = iv.it.parentId;
		// card 09 SHOULD 2: a from-completion series is one row — delete it whole, no this/following/all
		let first = true;
		const ok = await removeItem(
			iv.it.id,
			iv.it.title,
			// #667: this page's item is gone: reloading it now would show "not found". We leave instead
			() => (first && !iv.props.peek ? void (first = false) : iv.props.onchanged?.()),
			!!iv.it.rrule && !iv.it.repeatFromCompletion,
		);
		if (ok) iv.props.ondeleted?.(parent);
	}

	/** #251: the item equivalent of Alt-drag copy, reachable by click or keyboard. */
	function duplicateItem() {
		if (!iv.it) return;
		// a Planner-only item copies as one: the shown time, never a date of today
		const b = !iv.it.date && iv.block;
		void duplicate(
			'item',
			baseItemId(iv.it.id),
			b
				? { startAt: b.startAt, endAt: b.endAt }
				: { date: iv.it.date ?? todayLocal(iv.v?.tz ?? 'Asia/Kuala_Lumpur') },
		);
	}

	// #608: history stamps are UTC; show the owner-local day, not the UTC one
	const fmtZ = (z: string | null) =>
		z ? prettyDate(utcToLocal(z, iv.v?.tz ?? 'Asia/Kuala_Lumpur').date) : '—';
	// open on a desktop, shut on a phone; after that it is the user's: a saved change must not fold it
	let open = $derived(!iv.phone);
	const stepsDone = $derived(iv.v ? iv.v.steps.filter((x) => x.status === 'done').length : 0);
</script>

{#if iv.v && iv.it}
	{@const v = iv.v}
	{@const it = iv.it}
	<details class="more" data-part="more" bind:open>
		<summary>More</summary>
		<div class="props">
			<label class="prop">
				<span>Last day</span>
				<input
					type="date"
					min={it.date ?? undefined}
					disabled={!it.date}
					use:commit={{
						value: it.endDate ?? '',
						save: (d) => iv.save({ endDate: d || null }),
						last: (d) => iv.last({ endDate: d || null }),
					}}
				/>
			</label>
		</div>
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
		<div class="props">
			<label class="prop check" title="Shows as Busy to anyone you share with">
				<input
					type="checkbox"
					checked={it.private}
					onchange={async (e) => {
						const el = e.currentTarget;
						await iv.save({ private: el.checked });
						el.checked = !!iv.it?.private;
					}}
				/>
				<span>Keep secret</span>
				<span class="hint">Shows as Busy to anyone you share with</span>
			</label>
		</div>
		<div class="acts">
			{#if it.date}
				<button
					class="btn sm"
					type="button"
					aria-haspopup="true"
					aria-expanded={s.postponeOpen}
					onclick={() => (s.postponeOpen = !s.postponeOpen)}>Postpone ▾</button
				>
			{/if}
			<button class="btn sm" type="button" onclick={duplicateItem}>Duplicate</button>
			<a href="/trash" class="hint trash">Trash</a>
		</div>
		{#if s.postponeOpen && it.date}
			<div
				class="card box resched"
				role="group"
				aria-label="Postpone"
				use:backCloses={() => (s.postponeOpen = false)}
			>
				{#each RESCHEDULE as a (a.kind)}
					<button class="ra" type="button" onclick={() => s.postpone(a.kind)}
						>{a.label} · {shortDay(targetDate(a.kind, todayLocal(themeState.tz)))}</button
					>
				{/each}
				<button class="ra" type="button" onclick={s.pickPostpone}>{PICK_DATE}</button>
				{#if isOccurrence(it)}
					<button class="ra" type="button" onclick={s.skipThisOne}>{SKIP_LABEL}</button>
				{/if}
			</div>
		{/if}
		<div class="hist">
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
	</details>
	<div class="end" data-part="end">
		<button class="btn danger" type="button" onclick={del}>Delete</button>
		{#if iv.props.peek}
			<button
				class="btn primary"
				type="button"
				onclick={(e) =>
					closeInside(e.currentTarget.closest('[role="dialog"]') as HTMLElement, () => iv.props.onclose?.())}
				>Close</button
			>
		{/if}
	</div>
{/if}

<style>
	summary {
		min-height: 32px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
		border-bottom: 1px solid var(--rule);
	}
	summary::after {
		content: '▸';
		color: var(--quiet);
	}
	details[open] > summary::after {
		content: '▾';
	}
	details[open] {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	details > :global(* + *) {
		margin-top: 10px;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.end {
		display: flex;
		gap: 8px;
	}
	.end .btn {
		flex: 1;
		justify-content: center;
	}
	/* card 03: the reschedule list (inline panel; phone = one 48 dp row each) */
	.resched {
		padding: 8px;
		display: flex;
		flex-direction: column;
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
		summary,
		.acts .btn,
		.end .btn {
			min-height: 48px;
		}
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
		.trash {
			display: none;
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
