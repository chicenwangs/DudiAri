<!-- Card 21 (FEATURES PG-GRAPH, DESIGN §2.10, D-V4-33): the pages around this one, read-only, built server-side from
     my own graph (`/api/graph?around=`). Desktop 900 × 640 dialog, phone full-screen sheet. Back closes it before
     the page. Nothing here writes a row, a journal entry or a toast. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { get } from '$lib/client/api';
	import { backCloses, leave } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import GraphView from './GraphView.svelte';
	import type { GraphDTO } from '$lib/types';

	let { id, title, icon, onclose }: { id: string; title: string; icon: string | null; onclose: () => void } =
		$props();

	let depth = $state<1 | 2>(2); // D-V4-33: default 2, not saved
	let g = $state<GraphDTO | null>(null);
	let mode = $state<'loading' | 'ready' | 'error' | 'offline'>('loading');
	let err = $state('');
	let tries = $state(0);
	let seq = 0;

	async function load() {
		if (typeof navigator !== 'undefined' && !navigator.onLine) {
			mode = 'offline';
			return;
		}
		mode = 'loading';
		err = '';
		const mine = ++seq;
		try {
			const d = await get<GraphDTO>(`/api/graph?around=${encodeURIComponent(id)}&depth=${depth}`);
			if (mine !== seq) return;
			g = d;
			mode = 'ready';
		} catch (e) {
			if (mine !== seq) return;
			if (typeof navigator !== 'undefined' && !navigator.onLine) mode = 'offline';
			else {
				err = e instanceof Error ? e.message : 'Could not load the graph.';
				mode = 'error';
			}
		}
	}
	$effect(() => {
		void depth;
		void tries;
		void load();
	});
	onMount(() => {
		const on = () => void load();
		addEventListener('online', on);
		return () => removeEventListener('online', on);
	});

	const nodes = $derived(g?.nodes ?? []);
	/** how many hops from this page each node is: 0 = this page, 1 and 2 = the two rings */
	const hops = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fresh inside $derived, never mutated after
		const adj = new Map<string, string[]>();
		const add = (a: string, b: string) => adj.set(a, [...(adj.get(a) ?? []), b]);
		for (const e of g?.edges ?? []) {
			add(e.source, e.target);
			add(e.target, e.source);
		}
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain lookup built inside $derived
		const m = new Map<string, number>([[id, 0]]);
		let ring = [id];
		for (let d = 0; d < 2 && ring.length; d++) {
			const next: string[] = [];
			for (const k of ring)
				for (const n of adj.get(k) ?? [])
					if (!m.has(n)) {
						m.set(n, d + 1);
						next.push(n);
					}
			ring = next;
		}
		return m;
	});
	/** this page = the big --ink node, one hop medium, two hops small and faded */
	const look = (n: GraphDTO['nodes'][number], _deg: number, t: { ink: string; quiet: string }) => {
		const h = hops.get(n.id) ?? 2;
		return {
			size: h === 0 ? 16 : h === 1 ? 9 : 5,
			color: h === 2 ? t.quiet : t.ink,
			labelColor: h === 2 ? t.quiet : undefined,
		};
	};

	function open(node: string) {
		if (node === id) return onclose(); // the centre is this page: nothing to navigate to
		leave();
		onclose();
		void goto(`/pages/${node}`);
	}
</script>

<div class="scrim" role="presentation" onclick={onclose}></div>
<div
	class="dlg card"
	role="dialog"
	aria-modal="true"
	aria-labelledby="lg-t"
	tabindex="-1"
	use:backCloses={onclose}
	use:modal={onclose}
>
	<div class="top">
		<h2 id="lg-t">
			Links around {#if icon}<span aria-hidden="true">{icon} </span>{/if}{title || 'Untitled'}
		</h2>
		<div class="depth-row" role="group" aria-label="Depth">
			<span class="lb">Show</span>
			<div class="seg">
				<button type="button" aria-pressed={depth === 1} onclick={() => (depth = 1)}>Nearby</button>
				<button type="button" aria-pressed={depth === 2} onclick={() => (depth = 2)}>Two steps out</button>
			</div>
		</div>
		<a class="btn sm open" href="/pages/graph" onclick={() => onclose()}>Open full graph</a>
		<button class="x" type="button" aria-label="Close" onclick={onclose}>
			<svg
				width="20"
				height="20"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg
			>
		</button>
	</div>
	<div class="stage">
		{#if mode === 'loading'}
			<div class="ph lt-skel" aria-busy="true"><span class="sr-only">Loading links…</span></div>
		{:else if mode === 'offline'}
			<p class="hint" role="status">You're offline</p>
		{:else if mode === 'error'}
			<div class="fail" role="alert">
				<p class="alert">{err}</p>
				<button class="btn sm" type="button" onclick={() => (tries += 1)}>Retry</button>
			</div>
		{:else if nodes.length <= 1}
			<p class="hint empty">No links yet. In another page, type [[ and pick this page to link it here.</p>
		{:else if g}
			<div class="graph">
				<GraphView
					data={g}
					ariaLabel="Pages around {title || 'Untitled'}. Arrow keys move between pages, Enter opens."
					{look}
					onopen={open}
					deps={[depth]}
				/>
			</div>
			<p class="hint legend">
				<span class="sw link" aria-hidden="true"></span>Page links
				<span class="sw par" aria-hidden="true"></span>Parent / child
			</p>
		{/if}
	</div>
	{#if mode === 'ready' && g}
		<!-- the same nodes as text, inside the modal: a WebGL canvas is invisible to a screen reader. Plain text,
		     no links: a 1 × 1 anchor here would only be a focus trap (the canvas + arrows/Enter are the interactive path) -->
		<ul class="sr-only lg-nodes" aria-label="Pages around {title || 'Untitled'}">
			{#each g.nodes as n (n.id)}
				<li>
					{n.icon ? `${n.icon} ` : ''}{n.title || 'Untitled'}{#if n.archived}
						· archived{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 90;
		background: var(--scrim);
	}
	.dlg {
		position: fixed;
		z-index: 91;
		left: 50%;
		top: 50%;
		translate: -50% -50%;
		width: min(900px, calc(100vw - 32px));
		height: min(640px, calc(100dvh - 32px));
		padding: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		padding: 12px 16px;
		border-bottom: 1px solid var(--rule);
	}
	h2 {
		flex: 1 1 220px;
		min-width: 0;
		margin: 0;
		font-size: 16px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.depth-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.depth-row .lb {
		font-size: 12px;
		color: var(--quiet);
	}
	.seg {
		display: flex;
		align-items: center;
		border: 1.5px solid var(--border);
		border-radius: 8px;
		overflow: hidden;
	}
	.seg button {
		padding: 0 10px;
		min-width: 32px;
		padding: 0 10px;
		min-height: 32px;
		border: 0;
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	.seg button[aria-pressed='true'] {
		background: var(--pill-card);
		color: var(--pill-ink);
	}
	.open {
		text-decoration: none;
	}
	.x {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 8px;
		padding: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
	}
	.x:hover {
		background: var(--hover);
	}
	.stage {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 16px 16px;
	}
	.graph {
		flex: 1;
		min-height: 0;
	}
	.graph :global(.gv) {
		height: 100%;
	}
	.ph {
		flex: 1;
		min-height: 0;
		border-radius: 12px;
		background: var(--ground);
	}
	.empty {
		margin: 0;
		font-size: 14px;
	}
	.legend {
		margin: 0;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 12px;
		font-size: 12.5px;
	}
	.sw {
		display: inline-block;
		width: 14px;
		height: 3px;
		vertical-align: middle;
		margin-right: 4px;
	}
	.sw.link {
		background: var(--exam-edge);
	}
	.sw.par {
		background: var(--quiet);
	}
	.fail {
		display: flex;
		gap: 10px;
		align-items: flex-start;
		flex-wrap: wrap;
	}
	.fail .alert {
		margin: 0;
		flex: 1 1 220px;
	}
	/* phone: a full-screen sheet, 48 dp controls */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.dlg {
			left: 0;
			top: 0;
			translate: none;
			width: 100%;
			height: 100dvh;
			max-width: none;
			max-height: none;
			border: 0;
			border-radius: 0;
		}
		.top {
			padding: 8px 12px;
			gap: 8px;
		}
		h2 {
			flex-basis: 100%;
			font-size: 15px;
			line-height: 1.3;
			white-space: normal;
		}
		.seg button {
			min-width: 48px;
			min-height: 48px;
			font-size: 15px;
		}
		.x {
			width: 48px;
			height: 48px;
			margin-left: auto;
		}
		.open {
			min-height: 48px;
			display: inline-flex;
			align-items: center;
		}
		.stage {
			padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
		}
		.empty {
			font-size: 15px;
		}
	}
</style>
