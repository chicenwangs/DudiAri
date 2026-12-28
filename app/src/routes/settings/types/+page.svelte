<!-- Settings › Item types (FEATURES §3b): order, colour, name, quick-add word, use, flags, delete + move. -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { menu, modal } from '$lib/client/modal';
	import { invalidateAll } from '$lib/client/refresh';
	import { isPhone } from '$lib/client/phone';
	import { del, isNoReply, patch, post } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import { colourName, MAX_TYPES, TYPE_PRESETS, TYPE_SWATCHES } from '$lib/itemtypes';
	import NewTypeForm, { blankType } from '$lib/components/NewTypeForm.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import type { ItemTypeDTO, UndoRef } from '$lib/types';

	let { data } = $props();
	const types = $derived(data.types as ItemTypeDTO[]);

	async function save(
		t: ItemTypeDTO,
		p: Record<string, unknown>,
		el?: HTMLInputElement | HTMLSelectElement,
		prev?: string | boolean,
	) {
		try {
			await patch(`/api/item-types/${t.id}`, p);
			await invalidateAll();
		} catch (e) {
			if (isNoReply(e)) {
				const field = Object.keys(p)[0] as keyof ItemTypeDTO | undefined;
				const asked = field ? p[field] : undefined;
				const plain = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v); // the server trims names and lowers quick words
				await invalidateAll().catch(() => {});
				const fresh = types.find((x) => x.id === t.id);
				if (fresh && field) {
					if (el) {
						if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(fresh[field]);
						else el.value = String(fresh[field] ?? '');
					}
					if (plain(fresh[field]) === plain(asked)) {
						showToast('Saved');
						return;
					}
				}
				showError(e);
				return;
			}
			showError(e);
			if (el && prev !== undefined) {
				if (el instanceof HTMLInputElement && el.type === 'checkbox' && typeof prev === 'boolean')
					el.checked = prev;
				else el.value = String(prev);
			}
			if (navigator.onLine) await invalidateAll().catch(() => {});
		}
	}
	function rename(t: ItemTypeDTO, el: HTMLInputElement) {
		// #857: clearing a required name must show an error and restore the saved name, never stay blank
		if (!el.value.trim()) {
			el.value = t.name;
			showToast('Name needed', { kind: 'error' });
			return;
		}
		void save(t, { name: el.value }, el, t.name);
	}
	async function move(i: number, d: -1 | 1) {
		const ids = types.map((t) => t.id);
		const j = i + d;
		if (j < 0 || j >= ids.length) return;
		[ids[i], ids[j]] = [ids[j] as string, ids[i] as string];
		try {
			await post('/api/item-types/reorder', { ids });
			await invalidateAll();
		} catch (e) {
			showError(e);
		}
	}

	// ---------- new type: the type bar's form (the phone has no type bar) ----------
	let newOpen = $state(false);
	let draft = $state(blankType());

	// ---------- delete + move ----------
	let deleting = $state<ItemTypeDTO | null>(null);
	let moveTo = $state('');
	async function remove() {
		const t = deleting;
		if (!t) return;
		try {
			const r = await del<{ moved: number; undo: UndoRef }>(`/api/item-types/${t.id}`, {
				moveTo: moveTo || null,
			});
			deleting = null;
			await invalidateAll();
			showToast(`Deleted type "${t.name}"${r.moved ? `, moved ${r.moved}` : ''}`, {
				undo: async () => void ((await undoLast(r.undo.id)) && (await invalidateAll())),
			});
		} catch (e) {
			showError(e);
		}
	}

	// ---------- starter presets (card 14, O-1 item 6, D-V4-11, D-V4-21) ----------
	const full = $derived(types.length >= MAX_TYPES);
	let presetOpen = $state(false);
	let adding = $state('');
	const haveIt = (name: string) => types.some((t) => t.name === name);
	async function addPreset(p: (typeof TYPE_PRESETS)[number]) {
		if (adding) return; // two rapid taps = one type
		adding = p.slug;
		try {
			await post('/api/item-types/presets', { slug: p.slug });
			presetOpen = false;
			await invalidateAll();
		} catch (e) {
			showError(e);
			presetOpen = false; // the toast says why; reopening starts clean
			if (navigator.onLine) await invalidateAll(); // offline: the stored list is already on screen
		} finally {
			adding = '';
		}
	}
</script>

<svelte:head><title>Item types · DudiAri</title></svelte:head>

<section class="card panel">
	<h1>Item types</h1>
	<p class="muted">
		Colours and names for your items and blocks. Quick add with no /type makes it No type. "Counts down" shows
		days left on the month chip and due list.
	</p>
	<div
		class="meter"
		role="meter"
		aria-label="Item types used"
		aria-valuemin="0"
		aria-valuemax={MAX_TYPES}
		aria-valuenow={types.length}
	>
		<span style:width="{(types.length / MAX_TYPES) * 100}%"></span>
	</div>
	<span class="hint">{types.length} / {MAX_TYPES} types. "No type" is always there and doesn't count.</span>

	<table>
		<colgroup>
			<col class="ord" /><col class="col-colour" /><col class="col-name" /><col class="col-slug" /><col
				class="used"
			/><col class="col-month" /><col class="counts" /><col class="shares" /><col class="col-del" />
		</colgroup>
		<thead>
			<tr
				><th class="ord">Order</th><th class="col-colour">Colour</th><th class="col-name">Name</th><th
					class="col-slug">Quick add</th
				><th class="used">Used</th><th class="col-month">Month calendar</th><th class="counts">Counts down</th
				><th class="shares">Share by default</th><th class="col-del"></th></tr
			>
		</thead>
		<tbody>
			{#each types as t, i (t.id)}
				<tr>
					<td class="ord">
						<button
							class="mini"
							type="button"
							aria-label="Move {t.name} up"
							disabled={i === 0}
							onclick={() => move(i, -1)}>↑</button
						><button
							class="mini"
							type="button"
							aria-label="Move {t.name} down"
							disabled={i === types.length - 1}
							onclick={() => move(i, 1)}>↓</button
						>
					</td>
					<td>
						<select
							class="color"
							aria-label="Colour of {t.name}"
							style:background={t.bg}
							style:color={t.ink}
							value={t.bg}
							onchange={(e) => save(t, { bg: e.currentTarget.value }, e.currentTarget, t.bg)}
						>
							{#each [...new Set([t.bg, ...TYPE_SWATCHES])] as s (s)}<option value={s} style:background={s}
									>{colourName(s)}</option
								>{/each}
						</select>
					</td>
					<td
						><input
							aria-label="Name of {t.name}"
							value={t.name}
							maxlength="30"
							onchange={(e) => rename(t, e.currentTarget)}
						/></td
					>
					<td class="slug"
						>/<input
							aria-label="Quick-add word for {t.name}"
							value={t.slug}
							maxlength="20"
							onchange={(e) => save(t, { slug: e.currentTarget.value }, e.currentTarget, t.slug)}
						/></td
					>
					<td class="num used">{t.used ?? 0}</td>
					<td
						><label class="cb"
							><input
								type="checkbox"
								role="switch"
								aria-label="Month calendar for {t.name}"
								checked={t.onCalendar}
								onchange={(e) =>
									save(t, { onCalendar: e.currentTarget.checked }, e.currentTarget, t.onCalendar)}
							/></label
						></td
					>
					<td class="counts"
						><label class="cb"
							><input
								type="checkbox"
								aria-label="{t.name} counts down"
								checked={t.countsDown}
								onchange={(e) =>
									save(t, { countsDown: e.currentTarget.checked }, e.currentTarget, t.countsDown)}
							/></label
						></td
					>
					<td class="shares"
						><label class="cb"
							><input
								type="checkbox"
								aria-label="Share {t.name} by default"
								checked={t.shareDefault}
								onchange={(e) =>
									save(t, { shareDefault: e.currentTarget.checked }, e.currentTarget, t.shareDefault)}
							/></label
						></td
					>
					<td>
						<button
							class="btn sm del"
							type="button"
							onclick={() => {
								deleting = t;
								moveTo = '';
							}}>Delete</button
						>
					</td>
				</tr>
				<!-- phone only (D-V4-28): the two older flags sit under the name, so every switch keeps its 48 dp tap
				     area without a sideways scroll; desktop shows them as the columns above -->
				<tr class="extra">
					<td colspan="9">
						<div class="flags">
							<label class="cb"
								><input
									type="checkbox"
									aria-label="{t.name} counts down"
									checked={t.countsDown}
									onchange={(e) =>
										save(t, { countsDown: e.currentTarget.checked }, e.currentTarget, t.countsDown)}
								/>Counts down</label
							>
							<label class="cb"
								><input
									type="checkbox"
									aria-label="Share {t.name} by default"
									checked={t.shareDefault}
									onchange={(e) =>
										save(t, { shareDefault: e.currentTarget.checked }, e.currentTarget, t.shareDefault)}
								/>Share by default</label
							>
						</div>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<p class="hint">Off = hidden on Month, still on Week, Today and reminders.</p>
	{#snippet presetRows()}
		{#each TYPE_PRESETS as p (p.slug)}
			{@const have = haveIt(p.name)}
			<button class="preset" type="button" disabled={have || !!adding} onclick={() => addPreset(p)}>
				<span class="dot" style:background={p.bg} aria-hidden="true"></span>{p.name}{#if have}<span
						class="hint">(have it)</span
					>{/if}
			</button>
		{/each}
	{/snippet}
	<div class="addpreset">
		<button
			class="btn sm"
			type="button"
			disabled={full}
			aria-expanded={newOpen}
			onclick={() => (newOpen = !newOpen)}>+ New type</button
		>
		<button
			class="btn sm"
			type="button"
			disabled={full}
			aria-expanded={presetOpen}
			onclick={() => (presetOpen = !presetOpen)}>+ Add a preset ▾</button
		>
		{#if full}<span class="hint">Remove a type to add more</span>{/if}
		{#if newOpen && !full && !isPhone()}
			<div
				class="presets newtype card"
				role="dialog"
				aria-label="New type"
				use:menu={() => (newOpen = false)}
			>
				<NewTypeForm bind:draft ondone={() => (newOpen = false)} />
			</div>
		{/if}
		{#if presetOpen && !full && !isPhone()}
			<!-- inside the relative wrapper: the menu hangs under the button, never at the viewport's corner -->
			<div class="presets card" use:menu={() => (presetOpen = false)}>
				{@render presetRows()}
			</div>
		{/if}
	</div>
	{#if presetOpen && !full && isPhone()}
		<BottomSheet label="Add a preset" onclose={() => (presetOpen = false)}>
			<h2>Add a preset</h2>
			{@render presetRows()}
		</BottomSheet>
	{/if}
	{#if newOpen && !full && isPhone()}
		<BottomSheet label="New type" onclose={() => (newOpen = false)}>
			<h2>New type</h2>
			<NewTypeForm bind:draft ondone={() => (newOpen = false)} />
		</BottomSheet>
	{/if}
</section>

{#if deleting}
	{@const t = deleting}
	<div class="scrim" role="presentation" onclick={() => (deleting = null)}></div>
	<div
		use:backCloses={() => (deleting = null)}
		use:modal={() => (deleting = null)}
		class="dialog card"
		role="dialog"
		aria-modal="true"
		aria-labelledby="del-h"
	>
		{#if t.used}
			<h2 id="del-h">Delete "{t.name}"?</h2>
			<p>{t.used === 1 ? '1 item or block uses it' : `${t.used} items and blocks use it`}. Move them to:</p>
			<select bind:value={moveTo} aria-label="Move them to">
				<option value="">No type</option>
				{#each types.filter((x) => x.id !== t.id) as x (x.id)}<option value={x.key}>{x.name}</option>{/each}
			</select>
		{:else}
			<h2 id="del-h">Delete type {t.name}?</h2>
		{/if}
		<div class="row">
			<button class="btn sm" type="button" onclick={() => (deleting = null)}>Cancel</button>
			<button class="btn sm primary" type="button" onclick={remove}
				>{t.used ? 'Delete and move' : 'Delete'}</button
			>
		</div>
		<span class="hint">You can undo for 5 seconds.</span>
	</div>
{/if}

<style>
	.meter {
		height: 8px;
		border-radius: 4px;
		background: var(--rule);
		overflow: hidden;
		margin-top: 8px;
	}
	.meter span {
		display: block;
		height: 100%;
		background: var(--ink);
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
		margin-top: 12px;
	}
	th {
		text-align: left;
		font-size: max(var(--fs-min), 11px);
		color: var(--muted);
		font-weight: 600;
		padding: 6px 4px;
	}
	td {
		padding: 6px 4px;
		border-top: 1px solid var(--rule);
	}
	td input:not([type]) {
		width: 100%;
		min-width: 80px;
	}
	.slug {
		white-space: nowrap;
	}
	.slug input {
		width: 90px;
	}
	.num {
		text-align: right;
	}
	/* phone-only stacked flags row, see the media query */
	.extra {
		display: none;
	}
	.mini {
		min-width: 24px;
		min-height: 24px;
		cursor: pointer;
	}
	.addpreset {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		margin-top: 10px;
		position: relative;
	}
	.presets {
		position: absolute;
		top: 36px;
		left: 0;
		z-index: 30;
		min-width: 190px;
		padding: 6px;
		display: flex;
		flex-direction: column;
	}
	.newtype {
		min-width: 280px;
		padding: 14px;
	}
	.preset {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 24px;
		padding: 0 8px;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}
	.preset:not(:disabled):hover {
		background: var(--hover);
	}
	.preset:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.dot {
		width: 12px;
		height: 12px;
		border-radius: 2px;
		flex: none;
	}
	/* phone: the label is the 48 dp tap area (#101) */
	.cb {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 48px;
		min-height: 48px;
	}
	.color {
		min-height: 24px;
		width: 90px;
		border-radius: 6px;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.color {
			min-height: 48px;
		}
		/* D-V4-28: phone keeps Colour, Name, Quick add and Month calendar (plus the delete cell) in the main row;
		   Counts down and Share by default move to the stacked row under it, so all seven stay reachable at 48 dp
		   with no sideways scroll */
		.extra {
			display: table-row;
		}
		.extra > td {
			padding: 0 2px 6px;
			border-top: 0;
		}
		.extra .flags {
			display: flex;
			flex-wrap: wrap;
			gap: 0 12px;
		}
		.extra .cb {
			padding-right: 2px;
		}
		table {
			table-layout: fixed;
		}
		/* five columns inside 344 px. Hidden cells stay in the row (visibility, not display:none) so the other
		   cells keep their column, the <col> widths below land on the right columns, and header and body agree. */
		th.used,
		td.used,
		th.counts,
		td.counts,
		th.shares,
		td.shares {
			visibility: hidden;
			width: 0;
			padding: 0;
			border: 0;
			overflow: hidden;
			font-size: 0; /* the header text must not wrap inside a 0-width column and add height */
			line-height: 0;
		}
		/* their controls must not keep the row tall or take focus (the Used cell holds text only) */
		.counts > *,
		.shares > * {
			display: none;
		}
		col.used,
		col.counts,
		col.shares {
			width: 0;
		}
		col.ord {
			width: 15%;
		}
		.col-colour {
			width: 14%;
		}
		.col-name {
			width: 27%;
		}
		.col-slug {
			width: 15%;
		}
		.col-month {
			width: 14%;
		}
		.col-del {
			width: 15%;
		}
		/* the buttons stay, the column head does not (D-V4-28) */
		th.ord {
			visibility: hidden;
			font-size: 0;
		}
		/* up over down, each 48 dp */
		.ord .mini {
			width: 48px;
			height: 48px;
		}
		/* every row has Delete now (built-ins too): keep it inside its 17% cell at 48 dp */
		.del {
			min-width: 48px;
			min-height: 48px;
			padding: 0 2px;
			font-size: 12px;
			overflow-wrap: anywhere; /* big text stays inside the button, off the switch next to it */
		}
		th,
		td {
			padding: 6px 2px;
			overflow-wrap: anywhere;
		}
		.color {
			width: 100%;
			min-width: 0;
		}
		td input:not([type]) {
			min-width: 0;
		}
		.slug input {
			width: 100%;
		}
		/* card 14: the preset menu is the shared sheet here, so its rows are 48 dp like every action row */
		.preset {
			min-height: 48px;
			font-size: 16px;
			padding: 0 4px;
		}
	}
	.scrim {
		position: fixed;
		inset: 0;
		background: rgb(0 0 0 / 0.3);
		z-index: 60;
	}
	.dialog {
		position: fixed;
		top: 30%;
		left: 50%;
		transform: translateX(-50%);
		z-index: 61;
		padding: 20px;
		width: min(380px, 90vw);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.row {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
	}
	/* phones: five columns do not fit with big text, so each type wraps as its own list row */
	@media (max-width: 479px) {
		table,
		tbody,
		.extra,
		.extra > td {
			display: block;
		}
		thead,
		td.used,
		td.counts,
		td.shares {
			display: none;
		}
		tr:not(.extra) {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 0 8px;
			border-top: 1px solid var(--rule);
		}
		tr:not(.extra) > td {
			display: block;
			border: 0;
		}
		tr:not(.extra) > td.ord {
			display: flex;
		}
		.color {
			width: 8.5em; /* the longest colour name */
		}
		td:has(> input:not([type])),
		.slug {
			flex: 1 1 8em;
		}
		.slug {
			display: flex !important;
			align-items: center;
		}
		/* the header is hidden: the switch says what it is */
		td:has(input[role='switch'])::after {
			content: 'Month calendar';
		}
		td:has(input[role='switch']) {
			display: flex !important;
			align-items: center;
			flex: 1 1 auto;
		}
	}
</style>
