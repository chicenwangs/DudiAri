<!-- Database toolbar: view tabs, tool buttons, active filter/sort pills, and collapsible toolbar panels. -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { showError } from '$lib/client/toast.svelte';
	import { NO_VALUE_OPS, OP_LABEL, OPS, PROP_TYPES, uniqueOptions, type Filter, type PropType, type ViewConfig } from '$lib/dbvalues'; // prettier-ignore
	import type { DatabaseDTO, DbProp } from '$lib/types';
	import { formatFilterText, NEW_VIEW_TYPES, TYPE_LABEL, VIEW_ICON, type ViewPanel, type ViewPatch } from './dbHelpers'; // prettier-ignore

	let {
		db,
		view,
		cfg,
		ordered,
		access,
		owner,
		writable,
		online,
		saving,
		panel,
		bset,
		selectProps,
		showProps,
		cardShows,
		cardSize,
		dateCols,
		dateCol,
		staleDate,
		ontogglepanel,
		onclosepanel,
		onselectview,
		oncreateview,
		onrenameview,
		ondeleteview,
		onsaveview,
		onaddfilter,
		onremovefilter,
		onsethidden,
		onshift,
		onopenedit,
		onaddprop,
		onquickadd,
		onsetcard,
		onaddrecord,
	}: {
		db: DatabaseDTO;
		view: DatabaseDTO['views'][number] | undefined;
		cfg: ViewConfig;
		ordered: DbProp[];
		access: 'owner' | 'edit' | 'view';
		owner: boolean;
		writable: boolean;
		online: boolean;
		saving: boolean;
		panel: ViewPanel;
		bset: { groupBy: string; cardProps: string[] };
		selectProps: DbProp[];
		showProps: DbProp[];
		cardShows: string[];
		cardSize: 's' | 'm' | 'l';
		dateCols: DbProp[];
		dateCol: string;
		staleDate: boolean;
		ontogglepanel: (p: ViewPanel) => void;
		onclosepanel: () => void;
		onselectview: (viewId: string) => void;
		oncreateview: (type: 'table' | 'board' | 'calendar' | 'gallery', name: string) => void;
		onrenameview: () => void;
		ondeleteview: () => void;
		onsaveview: (op: ViewPatch) => Promise<void>;
		onaddfilter: (f: Filter) => void;
		onremovefilter: (f: Filter) => void;
		onsethidden: (id: string, hide: boolean) => void;
		onshift: (id: string, dir: -1 | 1) => void;
		onopenedit: (p: DbProp, trigger: HTMLElement) => void;
		onaddprop: (name: string, type: PropType) => void;
		onquickadd: (kind: 'status' | 'date') => void;
		onsetcard: (i: number, v: string) => void;
		onaddrecord: () => void;
	} = $props();

	let nf = $state<{ prop: string; op: string; value: string }>({ prop: '', op: '', value: '' });
	let ns = $state<{ prop: string; dir: 'asc' | 'desc' }>({ prop: '', dir: 'asc' });
	let np = $state('');
	let nv = $state<{ type: 'table' | 'board' | 'calendar' | 'gallery'; name: string }>({
		type: 'table',
		name: '',
	});

	const prop = (id: string) => db.props.find((p) => p.id === id);
	const filterText = (f: Filter) => formatFilterText(f, db.props);

	function toggleViewPanel() {
		nv = { type: 'table', name: '' };
		ontogglepanel('view');
	}
	function submitFilter() {
		const p = prop(nf.prop);
		if (!p || !nf.op) return;
		const noValue = NO_VALUE_OPS.includes(nf.op);
		if (p.type === 'number' && !noValue && (nf.value.trim() === '' || !Number.isFinite(Number(nf.value))))
			return showError(new Error('Number filters need a number, like 40.'));
		const value =
			p.type === 'number' ? Number(nf.value) : p.type === 'checkbox' ? nf.value === 'yes' : nf.value;
		const f: Filter = noValue ? { prop: p.id, op: nf.op } : { prop: p.id, op: nf.op, value };
		onaddfilter(f);
		nf = { prop: '', op: '', value: '' };
	}
	function submitProp(type: PropType) {
		const name = np.trim() || TYPE_LABEL[type].replace(/^\S+ /, '');
		np = '';
		onaddprop(name, type);
	}
</script>

{#snippet viewActions()}
	{#if owner}
		<div class="colrow">
			<button type="button" class="btn sm" onclick={onrenameview}>Rename view</button>
			{#if db.views.length > 1}
				<button type="button" class="btn sm danger" onclick={ondeleteview}>Delete view</button>
			{/if}
		</div>
	{/if}
{/snippet}

<!-- owner review (Notion-like): one toolbar — views on the left, tools on the right, New on the end;
     filters/sorts in use show as pills under it; view rename/delete live in ⚙ -->
<div class="tabs">
	<span class="vlab">View:</span>
	<div class="tl" role="tablist" aria-label="Views">
		{#each db.views as v (v.id)}
			<button type="button" role="tab" aria-selected={v.id === db.viewId} onclick={() => onselectview(v.id)}
				>{VIEW_ICON[v.type] ?? '▤'} {v.name}</button
			>
		{/each}
	</div>
	{#if owner}
		<button
			type="button"
			class="soft"
			title="Add a view: table, board, calendar or gallery"
			aria-expanded={panel === 'view'}
			onclick={toggleViewPanel}>+ Add view</button
		>
	{/if}
	<span class="grow"></span>
	<div class="tools">
		{#if owner}
			<button
				type="button"
				class="tool"
				aria-expanded={panel === 'filter'}
				onclick={() => ontogglepanel('filter')}>+ Filter</button
			>
			<button
				type="button"
				class="tool"
				aria-expanded={panel === 'sort'}
				onclick={() => ontogglepanel('sort')}>+ Sort</button
			>
			<button type="button" class="tool" aria-expanded={panel === 'add'} onclick={() => ontogglepanel('add')}
				>+ Column</button
			>
			<button
				type="button"
				class="tool"
				aria-expanded={panel === 'cols'}
				onclick={() => ontogglepanel('cols')}>Show/hide columns</button
			>
		{/if}
		{#if access !== 'edit'}
			<button
				type="button"
				class="tool"
				aria-label="View settings"
				title="View settings"
				aria-expanded={panel === 'settings'}
				onclick={() => ontogglepanel('settings')}>⚙</button
			>
		{/if}
		{#if writable}
			<button
				type="button"
				class="btn sm primary"
				disabled={view?.type === 'gallery' && !online}
				aria-label="New record"
				onclick={onaddrecord}>New</button
			>
		{/if}
	</div>
</div>

{#if (cfg.filters ?? []).length || (cfg.sort && prop(cfg.sort.prop))}
	<div class="bar">
		{#each cfg.filters ?? [] as f, i (i)}
			{#if owner}
				<button
					type="button"
					class="pill on"
					aria-label="Remove filter: {filterText(f)}"
					onclick={() => onremovefilter(f)}>{filterText(f)} ✕</button
				>
			{:else}
				<span class="pill on">{filterText(f)}</span>
			{/if}
		{/each}
		{#if cfg.sort && prop(cfg.sort.prop)}
			{#if owner}
				<button
					type="button"
					class="pill on"
					aria-label="Remove sort: {prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'}"
					onclick={() => onsaveview({ sort: null })}
					>{prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'} ✕</button
				>
			{:else}
				<span class="pill on">{prop(cfg.sort.prop)?.name} {cfg.sort.dir === 'asc' ? '↑' : '↓'}</span>
			{/if}
		{/if}
		{#if owner && (cfg.filters ?? []).length > 1}
			<button type="button" class="pill" onclick={() => onsaveview({ filters: [] })}>Clear all</button>
			<button
				type="button"
				class="pill"
				title="Switch how filters combine"
				onclick={() => onsaveview({ conj: cfg.conj === 'or' ? 'and' : 'or' })}
				>{cfg.conj === 'or' ? 'Any filter can match' : 'All filters must match'}</button
			>
		{/if}
	</div>
{/if}
{#if view?.type === 'gallery' && !online}
	<p class="hint" role="status">You're offline</p>
{/if}

{#if panel === 'filter'}
	{@const fp = prop(nf.prop)}
	<form
		class="panel"
		use:backCloses={onclosepanel}
		onsubmit={(e) => {
			e.preventDefault();
			submitFilter();
		}}
	>
		<select
			aria-label="Filter column"
			bind:value={nf.prop}
			onchange={() => {
				nf.op = OPS[prop(nf.prop)?.type ?? 'text'][0] ?? '';
				const t = prop(nf.prop);
				nf.value =
					t?.type === 'select' || t?.type === 'multi_select' ? (t.config.options?.[0]?.id ?? '') : '';
			}}
		>
			<option value="" disabled>Choose a column</option>
			{#each db.props as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
		</select>
		{#if fp}
			<select aria-label="Filter rule" bind:value={nf.op}>
				{#each OPS[fp.type] as o (o)}<option value={o}>{OP_LABEL[o]}</option>{/each}
			</select>
			{#if !NO_VALUE_OPS.includes(nf.op)}
				{#if fp.type === 'checkbox'}
					<select aria-label="Filter value" bind:value={nf.value}>
						<option value="yes">checked</option>
						<option value="">unchecked</option>
					</select>
				{:else if fp.type === 'select' || fp.type === 'multi_select'}
					<select aria-label="Filter value" bind:value={nf.value}>
						{#each uniqueOptions(fp.config.options) as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
					</select>
				{:else}
					<input
						aria-label="Filter value"
						type={fp.type === 'date' ? 'date' : 'text'}
						inputmode={fp.type === 'number' ? 'decimal' : undefined}
						bind:value={nf.value}
					/>
				{/if}
			{/if}
			<button class="btn sm" type="submit">Add filter</button>
		{/if}
	</form>
{:else if panel === 'sort'}
	<form
		class="panel"
		use:backCloses={onclosepanel}
		onsubmit={(e) => {
			e.preventDefault();
			if (ns.prop) void onsaveview({ sort: { ...ns } });
			onclosepanel();
		}}
	>
		<select aria-label="Sort column" bind:value={ns.prop}>
			<option value="" disabled>Choose a column</option>
			{#each db.props as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
		</select>
		<select aria-label="Sort direction" bind:value={ns.dir}>
			<option value="asc">Ascending ↑</option>
			<option value="desc">Descending ↓</option>
		</select>
		<button class="btn sm" type="submit">Sort</button>
	</form>
{:else if panel === 'cols'}
	<div class="panel col" role="group" aria-label="Columns" use:backCloses={onclosepanel}>
		{#each ordered as p, i (p.id)}
			<div class="colrow">
				<label
					><input
						type="checkbox"
						data-undo
						checked={!(cfg.hidden ?? []).includes(p.id)}
						disabled={p.type === 'title'}
						onchange={(e) => onsethidden(p.id, !e.currentTarget.checked)}
					/>
					{p.name}</label
				>
				<button
					type="button"
					class="mini editbtn"
					aria-label="Edit {p.name}"
					onclick={(e) => onopenedit(p, e.currentTarget)}>Edit</button
				>
				<button
					type="button"
					class="mini"
					aria-label="Move {p.name} left"
					disabled={i === 0}
					onclick={() => onshift(p.id, -1)}>←</button
				>
				<button
					type="button"
					class="mini"
					aria-label="Move {p.name} right"
					disabled={i === ordered.length - 1}
					onclick={() => onshift(p.id, 1)}>→</button
				>
			</div>
		{/each}
	</div>
{:else if panel === 'add'}
	<div class="panel col" role="group" aria-label="Add property" use:backCloses={onclosepanel}>
		<p class="hint">Name it, then pick a type to add it.</p>
		<input aria-label="Property name" placeholder="Column name (optional)" maxlength="100" bind:value={np} />
		<div class="types">
			{#each PROP_TYPES.filter((t) => t !== 'title') as t (t)}
				<button type="button" onclick={() => submitProp(t)}>{TYPE_LABEL[t]}</button>
			{/each}
		</div>
	</div>
{:else if panel === 'view'}
	<form
		class="panel col"
		role="group"
		aria-label="New view"
		use:backCloses={onclosepanel}
		onsubmit={(e) => {
			e.preventDefault();
			oncreateview(nv.type, nv.name);
		}}
	>
		<p class="hint">Show this data as…</p>
		<div class="types">
			{#each NEW_VIEW_TYPES as t (t.type)}
				<div class="vt">
					<button type="button" aria-pressed={nv.type === t.type} onclick={() => (nv.type = t.type)}
						>{t.label}</button
					>
					<small>{t.cap}</small>
				</div>
			{/each}
		</div>
		<input
			aria-label="View name"
			placeholder={nv.type === 'board'
				? 'Board'
				: nv.type === 'calendar'
					? 'Calendar'
					: nv.type === 'gallery'
						? 'Gallery'
						: 'Table'}
			maxlength="60"
			bind:value={nv.name}
		/>
		<button class="btn sm primary" type="submit">Add view</button>
	</form>
{:else if panel === 'settings' && (!view || view.type === 'table')}
	<div class="panel col vset" role="group" aria-label="View settings" use:backCloses={onclosepanel}>
		{@render viewActions()}
		{#if !owner}<p class="hint">Only the page owner changes views.</p>{/if}
	</div>
{:else if panel === 'settings' && view?.type === 'board'}
	<div class="panel col vset" role="group" aria-label="View settings" use:backCloses={onclosepanel}>
		{@render viewActions()}
		<label
			>Group by
			<select
				aria-label="Group by"
				disabled={!owner || saving}
				value={bset.groupBy}
				onchange={(e) => onsaveview({ groupBy: e.currentTarget.value })}
			>
				{#each selectProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		</label>
		<label
			>Card shows
			<select
				aria-label="Card shows 1"
				disabled={!owner || saving}
				value={bset.cardProps[0] ?? ''}
				onchange={(e) => onsetcard(0, e.currentTarget.value)}
			>
				{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
			<select
				aria-label="Card shows 2"
				disabled={!owner || saving}
				value={bset.cardProps[1] ?? ''}
				onchange={(e) => onsetcard(1, e.currentTarget.value)}
			>
				<option value="">None</option>
				{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		</label>
	</div>
{:else if panel === 'settings' && view?.type === 'calendar'}
	<div class="panel col vset" role="group" aria-label="View settings" use:backCloses={onclosepanel}>
		{@render viewActions()}
		{#if dateCols.length}
			<label
				>Date property
				<select
					aria-label="Date property"
					disabled={!owner || saving}
					value={dateCol}
					onchange={(e) => onsaveview({ dateProp: e.currentTarget.value })}
				>
					{#if staleDate}<option value={cfg.dateProp} disabled>(gone)</option>{/if}
					{#each dateCols as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
			</label>
		{:else}
			<p class="hint">A calendar needs a column with dates.</p>
			{#if owner}
				<button type="button" class="btn sm" onclick={() => onquickadd('date')}>Add a Date column</button>
			{/if}
		{/if}
	</div>
{:else if panel === 'settings' && view?.type === 'gallery'}
	<div class="panel col vset" role="group" aria-label="View settings" use:backCloses={onclosepanel}>
		{@render viewActions()}
		<label
			>Card size
			<select
				aria-label="Card size"
				disabled={!owner || saving}
				value={cardSize}
				onchange={(e) =>
					onsaveview({
						// a deleted Card shows pick must not 400 the size save: write the sanitised pair too
						cardProps: cardShows,
						cardSize: e.currentTarget.value as 's' | 'm' | 'l',
					})}
			>
				<option value="s">S</option>
				<option value="m">M</option>
				<option value="l">L</option>
			</select>
		</label>
		<label
			>Card shows
			<select
				aria-label="Card shows 1"
				disabled={!owner || saving}
				value={cardShows[0] ?? ''}
				onchange={(e) => onsetcard(0, e.currentTarget.value)}
			>
				{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
			<select
				aria-label="Card shows 2"
				disabled={!owner || saving}
				value={cardShows[1] ?? ''}
				onchange={(e) => onsetcard(1, e.currentTarget.value)}
			>
				<option value="">None</option>
				{#each showProps as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		</label>
	</div>
{/if}

<style>
	.tabs,
	.bar,
	.panel,
	.colrow {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}
	.tabs {
		border-bottom: 1.5px solid var(--rule);
		margin-bottom: 10px;
		gap: 2px;
	}
	.tl {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
	}
	.tabs button {
		font: inherit;
		font-weight: 600;
		color: var(--ink);
		background: transparent;
		border: 0;
		border-bottom: 2.5px solid transparent;
		padding: 6px 10px;
		min-height: 32px;
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		border-bottom-color: var(--ink);
	}
	.tabs .soft,
	.soft {
		font: inherit;
		font-weight: 500;
		color: var(--muted);
		background: transparent;
		border: 0;
		min-height: 28px;
		padding: 0 8px;
		cursor: pointer;
	}
	.grow {
		flex: 1;
	}
	.vlab {
		font-size: 12px;
		color: var(--quiet);
		padding: 0 4px;
	}
	.vt {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.vt small {
		color: var(--muted);
		font-size: 11.5px;
	}
	.bar {
		margin-bottom: 10px;
	}
	.pill {
		font: inherit;
		font-size: 12.5px;
		color: var(--ink);
		background: var(--card);
		border: 1.5px dashed var(--muted);
		border-radius: 999px;
		min-height: 28px;
		padding: 0 10px;
		cursor: pointer;
	}
	.pill.on {
		animation: lt-fade 140ms var(--ease) both; /* opacity only: no scale, so 48 dp checks never catch it small */
		border-style: solid;
		border-color: var(--ink);
		background: var(--pill);
		color: var(--pill-ink);
	}
	.panel {
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		padding: 10px;
		margin-bottom: 10px;
	}
	.panel.col {
		flex-direction: column;
		align-items: stretch;
	}
	.panel input:not([type='checkbox']),
	.panel select {
		font: inherit;
		min-height: 30px;
		padding: 0 8px;
		border: 1.5px solid var(--border);
		border-radius: 8px;
		background: var(--card);
		color: var(--ink);
	}
	.colrow label {
		flex: 1;
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.types {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
		gap: 6px;
	}
	.types button {
		font: inherit;
		text-align: left;
		background: var(--pill);
		color: var(--pill-ink);
		border: 1px solid var(--rule);
		border-radius: 8px;
		min-height: 32px;
		padding: 0 8px;
		cursor: pointer;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
	}
	.tool {
		font: inherit;
		font-size: 13px;
		color: var(--quiet);
		background: transparent;
		border: 0;
		border-radius: 6px;
		min-height: 28px;
		padding: 0 8px;
		cursor: pointer;
	}
	.tool:hover,
	.tool[aria-expanded='true'] {
		background: var(--hover);
		color: var(--ink);
	}
	.mini {
		font: inherit;
		font-size: 12px;
		min-width: 24px;
		min-height: 24px;
		color: var(--ink);
		background: transparent;
		border: 1px solid var(--rule);
		border-radius: 6px;
		cursor: pointer;
	}
	.editbtn {
		padding: 0 8px;
	}
	.vset label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 12px;
		color: var(--muted);
	}
	.types button[aria-pressed='true'] {
		border-color: var(--ink);
		background: var(--pill);
		color: var(--pill-ink);
		font-weight: 600;
	}
	/* phone: 48 dp hit areas (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.tabs button,
		.tabs .soft,
		.soft,
		.pill,
		.types button,
		.mini,
		.colrow label,
		.panel input:not([type='checkbox']),
		.panel select {
			min-height: 48px;
		}
		.tool {
			min-height: 48px;
		}
		.mini,
		.soft,
		.tool {
			min-width: 48px;
		}
		.panel.col .colrow {
			min-width: 0;
			max-width: 100%;
			box-sizing: border-box;
		}
		.panel.col .colrow label {
			flex: 1 0 100%;
			min-width: 0;
			overflow-wrap: anywhere;
		}
	}
	@media (max-width: 699px) {
		.vlab {
			display: none;
		}
	}
</style>
