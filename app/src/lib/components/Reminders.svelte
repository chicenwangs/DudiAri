<!-- Reminders on one thing (FEATURES §9): list each (time + rule), add (offset before its time, or an exact time),
     remove one. Errors say what's wrong; nothing is guessed. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { allReminders } from '$lib/item-sheet';
	import { ApiError, del, get, post } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import { OFFSET_LABEL, OFFSETS } from '$lib/remind';
	import { page } from '$app/state';
	import { addDays, prettyInstant } from '$lib/time';
	import type { ReminderDTO, UndoRef } from '$lib/types';

	let {
		source,
		sourceId,
		tz,
		relative = true,
		quick = false,
		repeating = false,
		onchange,
		version = 0,
		also = [],
	}: {
		source: 'planner_item' | 'planner_block' | 'keep_note' | 'database_record' | 'page_todo';
		sourceId: string;
		tz: string;
		relative?: boolean;
		quick?: boolean;
		repeating?: boolean;
		/** card 30: the picker's owner redraws a to-do chip after an add/remove without a page reload */
		onchange?: (list: ReminderDTO[]) => void;
		/** #756: a host that reloads its thing reloads the list with it */
		version?: number;
		/** more things whose reminders are listed here (an item's planner times); adding stays on `source` */
		also?: { source: 'planner_item' | 'planner_block'; id: string; day?: string }[];
	} = $props();
	// svelte-ignore state_referenced_locally
	let picking = $state(!quick); // starts open unless the quick picks show
	let list = $state<(ReminderDTO & { day?: string })[]>([]);
	let offset = $state<string>('1d');
	let at = $state('');
	let err = $state('');
	const load = async () => {
		const own: { source: string; id: string; day?: string } = { source, id: sourceId };
		const all = new Map([own, ...also].map((x) => [`${x.source}&id=${x.id}`, x.day]));
		list = allReminders(
			await Promise.all(
				[...all].map(async ([q, day]) => ({
					day,
					reminders: (await get<{ reminders: ReminderDTO[] }>(`/api/reminders?source=${q}`)).reminders,
				})),
			),
		);
	};
	$effect(() => {
		void version;
		untrack(() => void load().catch(showError));
	});
	const fmt = (z: string | null) =>
		z && !Number.isNaN(Date.parse(z)) ? prettyInstant(z, tz, page.data.user?.region === 'us') : '—';
	async function add(body: Record<string, string>) {
		err = '';
		try {
			const r = await post<{ undo: UndoRef }>('/api/reminders', { source, sourceId, ...body });
			at = '';
			await load();
			onchange?.(list);
			offerUndo('Reminder added', r.undo);
		} catch (e) {
			// offline has no server message: the usual toast; a refused reminder keeps its inline reason
			if (e instanceof ApiError && e.status === 0) showError(e);
			else err = e instanceof Error ? e.message : 'Could not add the reminder.';
		}
	}
	const offerUndo = (msg: string, u: UndoRef) =>
		showToast(msg, {
			undo: async () => {
				if (!(await undoLast(u.id))) return;
				await load();
				onchange?.(list);
			},
		});
	async function remove(id: string) {
		try {
			const r = await del<{ undo: UndoRef }>(`/api/reminders/${id}`);
			await load();
			onchange?.(list);
			offerUndo('Reminder removed', r.undo);
		} catch (e) {
			showError(e);
		}
	}
	/** datetime-local is in the browser's zone; the user's tz may differ, so convert from the user's tz explicitly */
	function exact(when = at) {
		if (!when) return;
		const [d, t] = when.split('T');
		const guess = Date.parse(`${d}T${t}:00Z`);
		const off = (Date.parse(new Date(guess).toLocaleString('en-US', { timeZone: tz })) - Date.parse(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' }))); // prettier-ignore
		void add({ at: new Date(guess - off).toISOString().slice(0, 19) + 'Z' });
	}
	// phone quick picks (#107): in 3 hours (on the minute), tomorrow 09:00 in the user's zone
	const later = () => void add({ at: new Date(Math.ceil((Date.now() + 3 * 3600_000) / 60_000) * 60_000).toISOString().slice(0, 19) + 'Z' }); // prettier-ignore
	const tomorrow = () =>
		exact(`${addDays(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()), 1)}T09:00`);
</script>

<div class="rem">
	<span class="label">Reminders</span>
	{#each list as r (r.id)}
		<div class="row">
			<span
				>⏰ {fmt(r.dueAt)}{#if r.offset}
					· {r.offset.replace(/ (\w+)$/, (_, u) => ` ${u}${r.offset?.startsWith('1 ') ? '' : 's'}`)} before{/if}{r.day
					? ` · ${r.day}`
					: ''}</span
			>
			<span class="hint">{r.status === 'scheduled' ? '' : r.status}</span>
			<button
				class="mini"
				type="button"
				aria-label="Remove reminder {fmt(r.dueAt)}"
				onclick={() => remove(r.id)}>×</button
			>
		</div>
	{:else}<span class="hint">None yet.</span>{/each}
	{#if repeating}<span class="hint">Repeating item: the next reminder appears when this one fires.</span>{/if}
	{#if quick}
		<div class="row quick">
			<button class="btn sm" type="button" onclick={later}>Later today</button>
			<button class="btn sm" type="button" onclick={tomorrow}>Tomorrow morning</button>
			<button class="btn sm" type="button" aria-expanded={picking} onclick={() => (picking = !picking)}
				>Pick date &amp; time</button
			>
		</div>
	{/if}
	{#if picking}<div class="row add">
			{#if relative}
				<select aria-label="When" bind:value={offset}>
					{#each OFFSETS as o (o)}<option value={o}>{OFFSET_LABEL[o]}</option>{/each}
				</select>
				<button class="btn sm" type="button" onclick={() => add({ offset })}>Add</button>
				<span class="hint">or</span>
			{/if}
			<input type="datetime-local" aria-label="Exact reminder time" bind:value={at} />
			<button class="btn sm" type="button" disabled={!at} onclick={() => exact()}>Add at time</button>
		</div>{/if}
	{#if err}<span class="alert" role="alert">{err}</span>{/if}
</div>

<style>
	.rem {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 13px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.row > span:first-child {
		flex: 1;
	}
	.add > span:first-child {
		flex: none;
	}
	.mini {
		min-width: 24px;
		min-height: 24px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	/* card 30 C10: the shared picker's rows are 48 dp on phone */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.mini {
			min-width: 48px;
			min-height: 48px;
		}
		.row .btn,
		.row input {
			min-height: 48px;
		}
	}
</style>
