<!-- Item view: Repeat. The rows, the summary line and the Custom… box. `subject` is the item's date, or the
     planner time when that is what repeats. -->
<script lang="ts">
	import {
		describeFromCompletion,
		describeRRule,
		formatRRule,
		nthWeekdayOfDate,
		parseRRule,
		presetsForDate,
		qualifiesFromCompletion,
		WD_CODES,
		WD_SHORT,
	} from '$lib/rrule';
	import { backCloses } from '$lib/client/layers';
	import { page } from '$app/state';
	import type { ItemViewState } from '$lib/client/item-view.svelte';

	let { iv }: { iv: ItemViewState } = $props();
	// svelte-ignore state_referenced_locally
	const s = iv.schedule;
</script>

{#if iv.it && !iv.it.parentId && s.subject}
	{@const it = s.subject}
	{@const presets = it.date
		? presetsForDate(it.date, page.data.user?.region === 'us')
		: [{ value: '', label: 'Does not repeat' }]}
	{@const curRRule = it.rrule ?? ''}
	{@const isCustom = !!curRRule && !presets.some((p) => p.value === curRRule)}
	{@const curRule = parseRRule(curRRule)}
	<div class="props" data-part="repeat">
		<label class="prop">
			<span>Repeat</span>
			<select
				aria-label="Repeat"
				value={curRRule}
				disabled={!it.date}
				onchange={(e) => {
					const val = e.currentTarget.value;
					if (val === '__custom__') s.openCustomRepeat();
					else {
						s.customRepeat = false;
						// another pattern keeps where the series ends
						const picked = parseRRule(val);
						void s.saveRule((p) =>
							picked ? formatRRule({ ...picked, until: p?.until, count: p?.count }) : null,
						);
					}
				}}
			>
				{#each presets as p (p.value)}
					<option value={p.value}>{p.label}</option>
				{/each}
				{#if isCustom}
					<option value={curRRule}>{describeRRule(curRRule)}</option>
				{/if}
				<option value="__custom__">Custom…</option>
			</select>
		</label>
		{#if curRule}
			{@const endKind = curRule.count ? 'count' : curRule.until ? 'until' : 'never'}
			<label class="prop">
				<span>Repeat ends</span>
				<select
					aria-label="Repeat ends"
					value={endKind}
					onchange={(e) => s.setRepeatEndKind(e.currentTarget.value as 'never' | 'until' | 'count')}
				>
					<option value="never">Never</option>
					<option value="until">On date</option>
					<option value="count">After N times</option>
				</select>
			</label>
			{#if endKind === 'until'}
				<label class="prop">
					<span>End date</span>
					<input
						type="date"
						value={curRule.until ?? ''}
						min={s.seriesStart ?? undefined}
						onchange={(e) => s.setRepeatEnd(e.currentTarget.value || null, e.currentTarget)}
					/>
				</label>
			{:else if endKind === 'count'}
				<label class="prop">
					<span>Occurrences</span>
					<input
						type="number"
						min="1"
						max="999"
						value={curRule.count ?? 5}
						onchange={(e) => s.setRepeatCount(Number(e.currentTarget.value))}
					/>
				</label>
			{/if}
		{/if}
		{#if !it.block && qualifiesFromCompletion(curRRule)}
			<!-- card 09 C1/C2 (O-9, D-V4-10, D-V4-27): shown for a daily/monthly rule with no BYDAY/UNTIL/COUNT -->
			<div class="prop rfc" role="radiogroup" aria-label="Next one counts from">
				<span aria-hidden="true">Next one counts from</span>
				<label class="opt">
					<input
						type="radio"
						name="next-from"
						bind:group={iv.fromCompletion}
						value={false}
						onchange={() => iv.save({ repeatFromCompletion: false })}
					/>
					<span>Scheduled date</span>
				</label>
				<label class="opt">
					<input
						type="radio"
						name="next-from"
						bind:group={iv.fromCompletion}
						value={true}
						onchange={() => iv.save({ repeatFromCompletion: true })}
					/>
					<span>When I finish it</span>
				</label>
			</div>
		{/if}
		{#if iv.it.rrule && iv.it.repeatFromCompletion}
			<p class="rfc-sum">{describeFromCompletion(iv.it.rrule)}</p>
		{/if}
		{#if s.customRepeat && it.date}
			{@const nth = nthWeekdayOfDate(it.date)}
			<div
				class="card box cust-rep"
				role="region"
				aria-label="Custom repeat"
				use:backCloses={() => (s.customRepeat = false)}
			>
				<div class="crow">
					<span>Repeat every</span>
					<input type="number" min="1" max="99" aria-label="Repeat interval" bind:value={s.cInterval} />
					<select aria-label="Repeat frequency" bind:value={s.cFreq}>
						<option value="DAILY">{s.cInterval === 1 ? 'day' : 'days'}</option>
						<option value="WEEKLY">{s.cInterval === 1 ? 'week' : 'weeks'}</option>
						<option value="MONTHLY">{s.cInterval === 1 ? 'month' : 'months'}</option>
						<option value="YEARLY">{s.cInterval === 1 ? 'year' : 'years'}</option>
					</select>
				</div>
				{#if s.cFreq === 'WEEKLY'}
					<div class="crow wds" role="group" aria-label="Repeat on weekdays">
						{#each WD_CODES as w (w)}
							<button
								type="button"
								class="bchip"
								class:on={s.cDays.includes(w)}
								aria-pressed={s.cDays.includes(w)}
								onclick={() => s.toggleWd(w)}>{WD_SHORT[w]}</button
							>
						{/each}
					</div>
				{:else if s.cFreq === 'MONTHLY'}
					<div class="crow">
						<select aria-label="Monthly repeat mode" bind:value={s.cMonthKind}>
							<option value="day">Monthly on day {Number(it.date.slice(8, 10))}</option>
							<option value="nth">Monthly on the {nth.label}</option>
						</select>
					</div>
				{/if}
				<p class="cnote">When it ends is set under “Repeat ends”.</p>
				<div class="crow">
					<button class="btn sm primary" type="button" onclick={s.applyCustomRepeat}>Apply repeat</button>
					<button class="btn sm" type="button" onclick={() => (s.customRepeat = false)}>Cancel</button>
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	/* the rows' own look (.prop) is ItemView's: all parts share it */
	.opt {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		padding: 0 6px;
		cursor: pointer;
		font-size: 13px;
		font-weight: 600;
	}
	.rfc-sum {
		font-size: 13px;
		color: var(--quiet);
		overflow-wrap: anywhere;
	}
	.box {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.bchip {
		border: 0;
		border-radius: 6px;
		padding: 4px 8px;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}
	.bchip.on {
		box-shadow: inset 0 0 0 1.5px currentColor;
	}
	.cust-rep {
		gap: 8px;
	}
	.cnote {
		margin: 0;
		font-size: 12.5px;
		color: var(--quiet);
	}
	.crow {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 13px;
	}
	.crow input {
		min-height: 24px; /* #283 */
	}
	.crow input[type='number'] {
		width: 64px;
	}
	.wds .bchip {
		min-width: 36px;
		min-height: 32px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		/* custom repeat (#692) */
		.crow input {
			min-height: 48px;
		}
		.wds .bchip {
			min-width: 48px;
			min-height: 48px;
		}
		.opt {
			min-height: 48px;
			gap: 12px;
			font-size: 15px;
		}
	}
</style>
