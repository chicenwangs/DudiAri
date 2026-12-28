<!-- Database table view (desktop table, phone cards, empty state, + New row, loading skeleton, Load more footer). -->
<script lang="ts">
	import type { DatabaseDTO, DbProp, DbRow } from '$lib/types';
	import DbCell from './DbCell.svelte';
	import { TYPE_LABEL } from './dbHelpers';

	let {
		db,
		cols,
		title,
		owner,
		writable,
		openProp,
		panelAddOpen,
		loadingMore,
		filtered,
		canOpen,
		onopenmenu,
		onaddpanel,
		onsetvalue,
		onopen,
		ondelete,
		onadd,
		onmore,
	}: {
		db: DatabaseDTO;
		cols: DbProp[];
		title: (r: DbRow) => string;
		owner: boolean;
		writable: boolean;
		openProp: string | null;
		panelAddOpen: boolean;
		loadingMore: boolean;
		filtered: boolean;
		canOpen: (r: DbRow) => boolean;
		onopenmenu: (id: string, anchor: HTMLElement | null) => void;
		onaddpanel: () => void;
		onsetvalue: (r: DbRow, p: DbProp, v: unknown) => Promise<string | null>;
		onopen: (r: DbRow) => void;
		ondelete: (r: DbRow) => void;
		onadd: () => void;
		onmore: () => void;
	} = $props();
</script>

<div class="scroll">
	<table>
		<thead>
			<tr>
				{#each cols as p (p.id)}
					<th>
						{#if owner}
							<button
								type="button"
								class="th"
								aria-expanded={openProp === p.id}
								aria-label="Column {p.name}"
								data-ico={TYPE_LABEL[p.type].split(' ')[0]}
								onclick={(e) => onopenmenu(p.id, e.currentTarget)}>{p.name}</button
							>
						{:else}
							<span class="th" data-ico={TYPE_LABEL[p.type].split(' ')[0]}>{p.name}</span>
						{/if}
					</th>
				{/each}
				<th class="act">
					{#if owner}
						<button
							type="button"
							class="th"
							aria-label="Add property"
							aria-expanded={panelAddOpen}
							onclick={onaddpanel}>+</button
						>
					{/if}
				</th>
			</tr>
		</thead>
		<tbody>
			{#each db.rows as r (r.id)}
				<tr>
					{#each cols as p (p.id)}
						<td data-label={p.name} class:ttl={p.type === 'title'}>
							<DbCell
								prop={p}
								value={r.values[p.id] ?? null}
								invalid={r.invalid?.includes(p.id)}
								label="{p.name} of {title(r)}"
								readonly={!writable}
								onsave={(v) => onsetvalue(r, p, v)}
							/>
						</td>
					{/each}
					<td class="act">
						<button
							type="button"
							class="mini"
							aria-label="Open {title(r)} as page"
							disabled={!canOpen(r)}
							onclick={() => onopen(r)}>Open</button
						>
						{#if writable}
							<button
								type="button"
								class="mini"
								aria-label="Delete {title(r)}"
								title="Delete row"
								onclick={() => ondelete(r)}>✕</button
							>
						{/if}
					</td>
				</tr>
			{/each}
			{#if db.total === 0 && !db.rows.length}
				<tr class="empty"
					><td colspan={cols.length + 1}
						><p>
							{writable
								? 'Nothing here yet. Add your first row to start. Each row is also its own page.'
								: 'This database has no rows yet.'}
						</p>
						{#if writable}<button type="button" class="btn sm primary" onclick={onadd}>Add first row</button
							>{/if}</td
					></tr
				>
			{:else if writable}
				<tr class="new"
					><td colspan={cols.length + 1}><button type="button" class="soft" onclick={onadd}>+ New</button></td
					></tr
				>
			{/if}
			{#if loadingMore}
				{#each [0, 1] as i (i)}
					<tr aria-hidden="true"
						><td colspan={cols.length + 1}><div class="lt-skel" style="height: 24px"></div></td></tr
					>
				{/each}
			{/if}
		</tbody>
	</table>
</div>
<div class="hint foot">
	{#if db.rows.length < db.total}
		Showing {db.rows.length} of {db.total}{filtered ? ' (filtered)' : ''} ·
		<button type="button" class="btn sm" disabled={loadingMore} onclick={onmore}
			>Load {Math.min(100, db.total - db.rows.length)} more</button
		>
	{:else}
		{db.total} row{db.total === 1 ? '' : 's'}{filtered ? ' match the filters' : ''}
	{/if}
</div>

<style>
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
	tr.empty td {
		padding: 24px 12px;
		white-space: normal;
		color: var(--muted);
	}
	tr.empty p {
		margin: 0 0 10px;
	}
	@media (hover: hover) and (pointer: fine) {
		tbody tr td.act .mini {
			opacity: 0;
			transition: opacity 100ms;
		}
		tbody tr:hover td.act .mini,
		tbody tr:focus-within td.act .mini {
			opacity: 1;
		}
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
	.scroll {
		overflow-x: auto;
		scrollbar-width: none;
		border: 1.5px solid var(--ink);
		border-radius: 10px;
		min-height: 120px;
	}
	.scroll::-webkit-scrollbar {
		display: none;
	}
	table {
		border-collapse: collapse;
		width: 100%;
		margin: 0;
	}
	th,
	td {
		border: 0;
		border-bottom: 1px solid var(--rule);
		padding: 4px 8px;
		text-align: left;
		vertical-align: top;
		white-space: nowrap;
		min-width: 90px;
	}
	th {
		position: relative;
		border-bottom: 1.5px solid var(--ink);
	}
	.th::before {
		content: attr(data-ico) ' '; /* icon kept out of the text so "Column X" holds all visible text */
	}
	.th {
		font: inherit;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted);
		background: transparent;
		border: 0;
		min-height: 28px;
		min-width: 24px;
		cursor: pointer;
	}
	span.th {
		cursor: default;
	}
	.act {
		min-width: 0;
		width: 1%;
	}
	.ttl {
		font-weight: 600;
		min-width: 160px;
	}
	.foot {
		margin-top: 6px;
	}
	/* phone: 48 dp hit areas (#285) */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.soft,
		.th,
		.mini {
			min-height: 48px;
		}
		.mini,
		.th,
		.soft {
			min-width: 48px;
		}
	}
	@media (max-width: 699px) {
		/* MDb: one card per record */
		thead {
			display: none;
		}
		.scroll {
			border: 0;
		}
		tr {
			display: block;
			border: 1.5px solid var(--ink);
			border-radius: 12px;
			padding: 8px;
			margin-bottom: 8px;
		}
		tr.new {
			border-style: dashed;
		}
		td {
			display: flex;
			gap: 8px;
			align-items: center;
			border: 0;
			white-space: normal;
			width: auto;
		}
		td[data-label]::before {
			content: attr(data-label);
			flex: 0 0 90px;
			font-size: 12px;
			color: var(--muted);
		}
		td.ttl::before {
			display: none;
		}
		td.act {
			width: auto; /* the table's 1% column width would squeeze "Open" in a card */
		}
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		button.th {
			max-width: 14em;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}
</style>
