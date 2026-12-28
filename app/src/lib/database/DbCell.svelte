<!-- One property value, edited in place. Saves on change; a value the server rejects stays typed, with the reason
     under it (PG-DB). A stored value that no longer fits the type shows as is with ⚠ (D-19). -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { onSignedOut } from '$lib/client/api';
	import { asText, cardText, uniqueOptions } from '$lib/dbvalues';
	import type { DbProp } from '$lib/types';

	let {
		prop,
		value,
		invalid = false,
		readonly = false,
		label,
		onedit,
		onsave,
	}: {
		prop: DbProp;
		value: unknown;
		invalid?: boolean;
		/** a view-only share: show the value, change nothing (D-V4-35) */
		readonly?: boolean;
		label: string;
		/** typing starts: the save that follows is held to what was on screen now */
		onedit?: () => void;
		/** resolves with an error message, or null when saved */
		onsave: (v: unknown) => Promise<string | null>;
	} = $props();

	let input: HTMLInputElement | undefined = $state();
	let err = $state<string | null>(null);
	let draft = $state<string | null>(null); // rejected text stays in the box
	// what the box holds from the first key until its save is answered: a reply or a load never replaces it
	let held = $state<string | null>(null);
	let typing = false;
	let saving = false;
	let lastAttempt = $state<{ v: unknown; typed?: string } | null>(null);
	// #666: keep local multi-select state while PATCHes are in flight so rapid clicks never drop the first pick
	let pendingPicked = $state<string[] | null>(null);
	let pickOpen = $state(false);
	let pickSeq = 0;
	let attemptSeq = 0;
	const shown = $derived(draft ?? (invalid ? String(value ?? '') : value == null ? '' : String(value)));
	const opts = $derived(uniqueOptions(prop.config.options));
	const picked = $derived(Array.isArray(value) ? (value as string[]) : []);
	const shownPicked = $derived(pendingPicked ?? picked);
	const stalePicked = $derived([...new Set(shownPicked.filter((id) => !opts.some((o) => o.id === id)))]);
	const staleSelect = $derived(
		prop.type === 'select' && value != null && !opts.some((o) => o.id === value) ? String(value) : null,
	);
	const REMOVED = 'Removed choice';
	const CHANGED = 'Changed elsewhere';
	// a removed choice leaves its id (the app makes 8 hex, starters o0, o1…); typed text left by a type change stays as is (D-19)
	const staleText = $derived(
		staleSelect && (/^([0-9a-f]{8}|o\d+)$/.test(staleSelect) ? REMOVED : `${staleSelect} (removed)`),
	);

	async function save(v: unknown, typed?: string): Promise<string | null> {
		// a newer value sits under the refused text: typing on must not save over it, only Reload shows it
		if (err === CHANGED && typed !== undefined) {
			draft = typed;
			held = null;
			return err;
		}
		const seq = ++attemptSeq;
		lastAttempt = { v, typed };
		saving = true;
		const msg = await onsave(v);
		if (seq === attemptSeq) {
			err = msg;
			if (!msg) lastAttempt = null;
			draft = msg && typed !== undefined ? typed : null;
			saving = false;
			if (!typing) held = null;
		}
		return msg;
	}
	/** a multi-select save, from a tick or from Retry: the next tick builds on it */
	async function pick(ids: string[]) {
		// #726: drop removed option ids when the user edits the cell so PATCH never resubmits stale ids
		const valid = new Set(opts.map((o) => o.id));
		const next = [...new Set(ids.filter((x) => valid.has(x)))];
		pendingPicked = next;
		const seq = ++pickSeq;
		await save(next);
		if (seq === pickSeq) pendingPicked = null;
	}
	function toggleOption(id: string, checked: boolean) {
		const base = pendingPicked ?? picked;
		void pick(checked ? [...base, id] : base.filter((x) => x !== id));
	}
	function retry() {
		if (!lastAttempt) return;
		if (prop.type === 'multi_select') void pick(lastAttempt.v as string[]);
		else void save(lastAttempt.v, lastAttempt.typed);
	}
	// no offline path for this box: the tab stays rather than lose what was typed
	onMount(() => {
		const keep = () => draft === null && (!input || input.value === shown);
		onSignedOut.add(keep);
		return () => void onSignedOut.delete(keep);
	});
	// colour is a token name; anything else (old rows from before the schema check) falls back, never raw CSS
	const chip = (c: string) => (
		(c = /^[a-z0-9-]{1,20}$/.test(c) ? c : 'none'),
		`background: var(--${c}-bg); color: var(--${c}-ink)`
	);
</script>

<div class="cell" class:bad={!!err || invalid}>
	{#if readonly}
		{#if prop.type === 'select'}
			{@const o = opts.find((x) => x.id === value)}
			<span class="chip" style={chip(o?.color ?? 'none')}>{o?.label ?? '—'}</span>
		{:else if prop.type === 'multi_select'}
			{#each opts.filter((o) => picked.includes(o.id)) as o (o.id)}<span class="chip" style={chip(o.color)}
					>{o.label}</span
				>{:else}<span class="hint">—</span>{/each}
		{:else}
			<span class="ro"
				>{cardText(prop.type, value, prop.config) || (prop.type === 'title' ? 'Untitled' : '—')}</span
			>
		{/if}
	{:else if prop.type === 'checkbox'}
		<label class="chk">
			<input
				type="checkbox"
				data-undo
				aria-label={label}
				checked={value === true}
				onchange={(e) => save(e.currentTarget.checked)}
			/>
		</label>
	{:else if prop.type === 'select'}
		<select
			aria-label={label}
			style={chip(opts.find((o) => o.id === value)?.color ?? 'none')}
			onchange={(e) => save(e.currentTarget.value || null)}
		>
			<option value="" selected={value == null}>—</option>
			{#if staleSelect}<option value={staleSelect} selected disabled>{staleText}</option>{/if}
			{#each opts as o (o.id)}<option value={o.id} selected={o.id === value}>{o.label}</option>{/each}
		</select>
	{:else if prop.type === 'multi_select'}
		<details ontoggle={(e) => (pickOpen = e.currentTarget.open)}>
			<summary aria-label={label}>
				{#each opts.filter((o) => shownPicked.includes(o.id)) as o (o.id)}<span
						class="chip"
						style={chip(o.color)}>{o.label}</span
					>{:else}<span class="hint">—</span>{/each}
			</summary>
			<div class="pick">
				{#each opts as o (o.id)}
					<label
						><input
							type="checkbox"
							data-undo
							checked={shownPicked.includes(o.id)}
							onchange={(e) => toggleOption(o.id, e.currentTarget.checked)}
						/>
						{o.label}</label
					>
				{:else}<span class="hint"
						><span class="desk">No choices yet. Click the column name to add some.</span><span class="ph"
							>Tap Show/hide columns, then Edit to add choices.</span
						></span
					>{/each}
				{#each stalePicked as sid (sid)}
					<label class="stale"
						><input type="checkbox" data-undo checked={true} onchange={() => toggleOption(sid, false)} />
						{REMOVED}</label
					>
				{/each}
			</div>
		</details>
	{:else}
		<input
			bind:this={input}
			type={prop.type === 'date' && !invalid ? 'date' : 'text'}
			inputmode={prop.type === 'number' ? 'decimal' : undefined}
			aria-label={label}
			aria-invalid={!!err || invalid}
			placeholder={prop.type === 'title' ? 'Untitled' : ''}
			value={held ?? shown}
			data-typing={held === null ? undefined : ''}
			oninput={(e) => {
				if (!typing) onedit?.();
				typing = true;
				held = e.currentTarget.value;
			}}
			onchange={(e) => {
				typing = false;
				void save(e.currentTarget.value, e.currentTarget.value);
			}}
			onblur={() => {
				typing = false;
				if (!saving) held = null;
				if (err && err !== CHANGED && lastAttempt) void save(lastAttempt.v, lastAttempt.typed);
			}}
			onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
		/>
		{#if prop.type === 'url' && value && !invalid}<a
				href={String(value)}
				target="_blank"
				rel="noopener noreferrer nofollow"
				aria-label="Open link">↗</a
			>{/if}
	{/if}
	{#if invalid && !err}<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<span class="warn" tabindex="0" title="This value doesn't fit the column type. Edit it to fix."
			>⚠ <span class="why">Doesn't fit this column</span>
			<span class="sr-only"
				>{prop.type === 'multi_select' && Array.isArray(value)
					? REMOVED
					: (staleText ?? asText('text', value))} doesn't fit the column type</span
			></span
		>{/if}
	{#if err}<div class="err" role="alert" class:above={pickOpen}>
			{#if err === CHANGED}{CHANGED} ·
				<button type="button" class="retry" onclick={() => location.reload()}>Reload</button>{:else}{err}
				{#if lastAttempt}<button type="button" class="retry" onclick={retry}>Retry</button>{/if}{/if}
		</div>{/if}
</div>

<style>
	.cell {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		min-width: 0;
	}
	input:not([type='checkbox']),
	select {
		font: inherit;
		color: var(--ink);
		background: transparent;
		border: 1.5px solid transparent;
		border-radius: 6px;
		min-height: 28px;
		padding: 0 6px;
		min-width: 60px;
		width: 100%;
		flex: 1;
		text-overflow: ellipsis;
	}
	.chk {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		input:not([type='checkbox']),
		select {
			min-height: 48px;
		}
		.chk {
			min-width: 48px;
			min-height: 48px;
		}
		input[type='checkbox'] {
			width: 24px;
			height: 24px;
			margin: 0;
		}
	}
	select {
		width: auto;
		flex: none;
		border-radius: 999px;
	}
	input:not([type='checkbox']):hover,
	input:not([type='checkbox']):focus {
		border-color: var(--rule);
	}
	input[type='checkbox'] {
		width: 18px;
		height: 18px;
		margin: 3px;
		accent-color: var(--ink);
	}
	.bad input:not([type='checkbox']) {
		border-color: var(--danger);
	}
	.err {
		flex-basis: 100%;
		color: var(--danger);
		font-size: 12px;
		white-space: normal;
	}
	.err.above {
		order: -1;
	}
	.warn {
		color: var(--danger);
	}
	.why {
		display: none;
		font-size: 12px;
	}
	.warn:focus .why,
	.warn:hover .why {
		display: inline;
	}
	.ph {
		display: none;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.desk {
			display: none;
		}
		.ph {
			display: inline;
		}
	}
	details {
		position: relative;
	}
	summary {
		list-style: none;
		cursor: pointer;
		min-height: 28px;
		min-width: 40px;
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.chip {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
	}
	.pick {
		position: absolute;
		z-index: 6;
		top: 100%;
		left: 0;
		background: var(--card);
		border: 1.5px solid var(--ink);
		border-radius: 8px;
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 160px;
	}
	.pick label {
		display: flex;
		gap: 6px;
		align-items: center;
		min-height: 24px;
	}
	.pick label.stale {
		color: var(--danger);
	}
	.retry {
		margin-left: 6px;
		padding: 2px 8px;
		min-height: 24px;
		border: 1px solid currentColor;
		border-radius: 6px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		summary {
			min-width: 48px;
			min-height: 48px;
		}
		.cell > a {
			min-width: 48px;
			min-height: 48px;
			display: inline-grid;
			place-items: center;
		}
		.retry {
			min-width: 48px;
			min-height: 48px;
		}
	}
</style>
