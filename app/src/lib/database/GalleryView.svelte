<!-- Gallery view (card 25, D-V4-41, DESIGN §2.7 line 120, board D-DB3): records as cards in a grid at S 180 /
     M 240 / L 320 px, a 16:9 cover (the record page's cover, else --ground + its icon, else a neutral glyph),
     the title on two lines and the two Card shows properties as chips. The whole card is the open control. -->
<script lang="ts">
	import { cardText, CARD_WIDTHS } from '$lib/dbvalues';
	import type { DatabaseDTO, DbProp, DbRow } from '$lib/types';

	let {
		db,
		cardProps,
		size,
		canOpen,
		onopen,
		canWrite = false,
		online = true,
		onadd = () => {},
	}: {
		db: DatabaseDTO;
		/** the view's `Card shows` property ids (card 25 settings) */
		cardProps: string[];
		size: 's' | 'm' | 'l';
		/** a record page exists or this viewer may make one (D-V4-35): a view-only share opens real pages only */
		canOpen: (r: DbRow) => boolean;
		onopen: (r: DbRow) => void;
		canWrite?: boolean;
		online?: boolean;
		/** the dashed "+" tile: same as the toolbar New */
		onadd?: () => unknown;
	} = $props();

	const titleProp = $derived(db.props.find((p) => p.type === 'title'));
	const title = (r: DbRow) => (titleProp && (r.values[titleProp.id] as string)) || 'Untitled';
	const chips = $derived(
		cardProps.map((id) => db.props.find((p) => p.id === id)).filter(Boolean) as DbProp[],
	);
	const text = (p: DbProp, r: DbRow) => cardText(p.type, r.values[p.id] ?? null, p.config);
	// a 404/403 cover hides its image so the --ground + icon/glyph fallback shows (no broken-image glyph)
	let broken = $state<Record<string, true>>({});
</script>

{#if !db.rows.length}
	<p class="hint">No cards yet.{canWrite ? ' Use New (top right) to add one.' : ''}</p>
{/if}
{#if db.rows.length || canWrite}
	<div class="gal" style:--cw="{CARD_WIDTHS[size]}px">
		{#each db.rows as r (r.id)}
			<button
				type="button"
				class="gcard lt-fade"
				aria-label="Open {title(r)}"
				disabled={!canOpen(r)}
				onclick={() => onopen(r)}
			>
				<span class="cover" aria-hidden="true">
					{#if r.coverId && !broken[r.coverId]}
						<img
							src="/api/attachments/{r.coverId}"
							alt=""
							loading="lazy"
							onerror={() => (broken[r.coverId as string] = true)}
						/>
					{:else if r.icon}
						<span class="ico">{r.icon}</span>
					{:else}
						<span class="glyph">▤</span>
					{/if}
				</span>
				<span class="body">
					<span class="ttl">{title(r)}</span>
					{#if chips.some((p) => text(p, r))}
						<span class="chips">
							{#each chips as p (p.id)}
								{@const t = text(p, r)}
								{#if t}<span class="pv"><span class="pn">{p.name}</span> <span class="chip">{t}</span></span
									>{/if}
							{/each}
						</span>
					{/if}
				</span>
			</button>
		{/each}
		{#if canWrite}
			<button type="button" class="gadd" aria-label="Add a card" disabled={!online} onclick={onadd}>+</button>
		{/if}
	</div>
{/if}

<style>
	.pn {
		color: var(--muted);
		font-size: 11px;
	}
	.hint {
		margin: 0 0 8px;
		color: var(--muted);
		font-size: 12.5px;
	}
	.gal {
		display: grid;
		gap: 10px;
		grid-template-columns: repeat(auto-fill, var(--cw));
		align-items: start;
		overflow-x: auto;
		scrollbar-width: none;
	}
	.gal::-webkit-scrollbar {
		display: none;
	}
	.gcard {
		font: inherit;
		text-align: left;
		display: flex;
		flex-direction: column;
		width: var(--cw);
		max-width: 100%;
		padding: 0;
		overflow: hidden;
		color: var(--ink);
		background: var(--card);
		border: 1.5px solid var(--card-edge);
		border-radius: 10px;
		box-shadow: 2px 2px 0 var(--rule);
		cursor: pointer;
	}
	.gadd {
		font: inherit;
		font-size: 28px;
		color: var(--muted);
		background: none;
		border: 1.5px dashed var(--muted);
		border-radius: 10px;
		width: var(--cw);
		max-width: 100%;
		aspect-ratio: 16 / 9;
		min-height: 48px;
		cursor: pointer;
	}
	.gadd:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.gcard:hover:enabled {
		border-color: var(--ink);
	}
	.gcard:disabled {
		opacity: 0.7;
		cursor: default;
	}
	.cover {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		background: var(--ground);
	}
	.cover img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.ico {
		font-size: 34px;
		line-height: 1;
	}
	.glyph {
		font-size: 26px;
		color: var(--muted);
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
		padding: 8px;
	}
	.ttl {
		font-weight: 600;
		display: -webkit-box;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.chip {
		font-size: 12px;
		padding: 1px 8px;
		border-radius: 999px;
		background: var(--pill);
		color: var(--pill-ink);
	}
	/* phone (DESIGN line 120): min(configured, (viewport - padding - gap) / 2) -> always exactly two columns */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.gal {
			grid-template-columns: repeat(2, minmax(0, min(var(--cw), (100% - 10px) / 2)));
		}
	}
</style>
