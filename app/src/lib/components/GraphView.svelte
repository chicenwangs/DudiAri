<!-- Sigma 4 + graphology view (ADR-007), shared by /pages/graph and the Local graph dialog (card 21, D-V4-33).
     Read-only: dragging a node only moves it on screen. Sigma is built only once its container has a size, so a
     hidden list view or a dialog that is still laying out never logs "Container has no width". -->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type GraphT from 'graphology';
	import type SigmaT from 'sigma';
	import type { GraphDTO } from '$lib/types';

	type N = GraphDTO['nodes'][number];
	type E = GraphDTO['edges'][number];
	type GraphTokens = { ink: string; quiet: string; card: string; accent: string; edge: string };

	let {
		data,
		ariaLabel = 'Graph',
		visible = () => true,
		hideEdge = () => false,
		selected = null,
		onselect,
		onopen,
		look,
		zoom = false,
		deps = [],
		class: klass = '',
	}: {
		data: GraphDTO;
		ariaLabel?: string;
		visible?: (id: string) => boolean;
		hideEdge?: (relation: E['relation']) => boolean;
		selected?: string | null;
		onselect?: (id: string | null) => void;
		onopen?: (id: string) => void;
		/** node size / colour / label override; the default draws the full graph's nodes */
		look?: (n: N, degree: number, t: GraphTokens) => { size?: number; color?: string; labelColor?: string };
		zoom?: boolean;
		/** values the parent's filter closures read; a change refreshes the view */
		deps?: unknown[];
		class?: string;
	} = $props();

	let el: HTMLDivElement | undefined = $state();
	let sigma: SigmaT | null = null;
	let graph: GraphT | null = null;
	let worker: Worker | null = null;
	let current = $state<string | null>(null);
	let dead = false;
	let initing = false;

	$effect(() => {
		// #589: follow `selected` only; reading `current` here made every arrow-key move snap back
		const s = selected;
		untrack(() => {
			current = s;
		});
	});
	$effect(() => {
		void [data, current, ...deps];
		sigma?.refresh({ skipIndexation: true });
		const p = current ? sigma?.getNodeDisplayData(current) : undefined;
		if (p) sigma?.getCamera().animate({ x: p.x, y: p.y }, { duration: 200 });
	});

	async function init(host: HTMLDivElement) {
		if (initing || sigma) return;
		initing = true;
		const [{ default: Graph }, { default: Sigma, DEFAULT_STYLES }] = await Promise.all([
			import('graphology'),
			import('sigma'),
		]);
		if (dead || sigma || !host.clientWidth || !host.clientHeight) {
			initing = false;
			return;
		}
		const g = new Graph({ type: 'directed', multi: true });
		// theme colours, so nodes and labels show on dark cards too
		const css = getComputedStyle(host);
		const t: GraphTokens = {
			ink: css.getPropertyValue('--ink').trim() || '#00003d',
			quiet: css.getPropertyValue('--quiet').trim() || '#9a98b8',
			card: css.getPropertyValue('--card').trim() || '#ffffff',
			accent: css.getPropertyValue('--accent').trim() || '#f3d053',
			edge: css.getPropertyValue('--exam-edge').trim() || '#b84a44',
		};
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain lookup table, never rendered
		const idx = new Map<string, number>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain lookup table, never rendered
		const degree = new Map<string, number>();
		for (const e of data.edges) {
			degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
			if (e.target !== e.source) degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
		}
		data.nodes.forEach((n, i) => {
			idx.set(n.id, i);
			const deg = degree.get(n.id) ?? 0;
			const style = look?.(n, deg, t);
			g.addNode(n.id, {
				x: Math.cos(i) * Math.sqrt(i + 1),
				y: Math.sin(i) * Math.sqrt(i + 1),
				size: style?.size ?? 4 + Math.min(10, Math.sqrt(deg) * 2),
				label: (n.icon ? `${n.icon} ` : '') + (n.title || 'Untitled') + (n.archived ? ' · archived' : ''),
				color: style?.color ?? (n.archived ? t.quiet : n.kind === 'record' ? '#3d5a80' : t.ink),
				...(style?.labelColor ? { labelColor: style.labelColor } : {}),
			});
		});
		data.edges.forEach((e, i) =>
			g.addEdgeWithKey(`e${i}`, e.source, e.target, {
				relation: e.relation,
				size: e.relation === 'link' ? 1.5 : 1,
				color: e.relation === 'link' ? t.edge : t.quiet,
			}),
		);
		graph = g;
		sigma = new Sigma(g, host, {
			// small nodes stay clickable when zoomed out (ADR-007); sizes in screen px (sigma's default is graph
			// units, which blows nodes up). A hidden container (phone list view) must not throw on a resize either.
			settings: {
				nodePickingPadding: 6,
				labelRenderedSizeThreshold: 0,
				itemSizesReference: 'screen',
				allowInvalidContainer: true,
			},
			styles: { nodes: { ...DEFAULT_STYLES.nodes, labelColor: t.ink, backdropColor: t.card } },
			nodeReducer: (k, a) => {
				if (!visible(k)) return { ...a, hidden: true };
				if (k === current)
					return { ...a, color: t.accent, size: (a.size as number) + 4, forceLabel: true, zIndex: 1 };
				return a;
			},
			edgeReducer: (_k, a, attrs) => (hideEdge(attrs.relation as E['relation']) ? { ...a, hidden: true } : a),
		});
		initing = false;
		sigma.on('clickNode', ({ node }) => {
			current = node;
			if (onselect) onselect(node);
			else onopen?.(node); // the local graph opens the page on one tap
		});
		if (onselect)
			sigma.on('doubleClickNode', ({ node, event }) => {
				event.preventSigmaDefault();
				onopen?.(node);
			});
		sigma.on('clickStage', () => {
			current = null;
			onselect?.(null);
		});
		// drag = layout only, never a data change (PAGE-019)
		let dragging: string | null = null;
		sigma.on('downNode', ({ node }) => (dragging = node));
		sigma.getMouseCaptor().on('mousemovebody', (e) => {
			if (!dragging || !sigma) return;
			const p = sigma.viewportToGraph(e);
			g.mergeNodeAttributes(dragging, { x: p.x, y: p.y });
			e.preventSigmaDefault();
			e.original.preventDefault();
		});
		sigma.getMouseCaptor().on('mouseup', () => (dragging = null));

		// layout in the worker; positions applied a few times a second, then it stops
		worker = new Worker(new URL('$lib/graph-layout.worker.ts', import.meta.url), { type: 'module' });
		worker.onmessage = ({ data: m }: MessageEvent<{ xy: Float32Array }>) =>
			g.updateEachNodeAttributes((k, a) => ({ ...a, x: m.xy[(idx.get(k) ?? 0) * 2], y: m.xy[(idx.get(k) ?? 0) * 2 + 1] }), { attributes: ['x', 'y'] }); // prettier-ignore
		const xy = new Float32Array(data.nodes.length * 2);
		data.nodes.forEach(
			(n, i) => (
				(xy[i * 2] = g.getNodeAttribute(n.id, 'x')),
				(xy[i * 2 + 1] = g.getNodeAttribute(n.id, 'y'))
			),
		);
		const edges = new Uint32Array(
			data.edges.flatMap((e) => [idx.get(e.source) ?? 0, idx.get(e.target) ?? 0]),
		);
		worker.postMessage({ xy, edges, steps: data.nodes.length > 2000 ? 150 : 300 }, [xy.buffer, edges.buffer]);
	}

	function teardown() {
		worker?.terminate();
		worker = null;
		sigma?.kill();
		sigma = null;
		graph = null;
	}
	function start() {
		if (!el || dead || el.clientWidth === 0 || el.clientHeight === 0) return;
		if (sigma) return void sigma.resize(); // hidden (list view) then shown again
		void init(el);
	}
	onMount(() => {
		const ro = new ResizeObserver(start);
		if (el) {
			ro.observe(el);
			start();
		}
		return () => {
			dead = true;
			ro.disconnect();
			teardown();
		};
	});
	// a new node or edge set must be drawn: one graphology build per set (card 21 review). The full graph's data
	// never changes; the local dialog also remounts on a depth change.
	const shape = $derived(
		`${data.nodes.map((n) => `${n.id}:${n.title}:${n.icon ?? ''}:${n.archived ? 1 : 0}:${n.kind}`).join('|')}#${data.edges.map((e) => `${e.source}>${e.target}>${e.relation}`).join('|')}`,
	);
	$effect(() => {
		void shape;
		untrack(() => {
			if (!sigma) return;
			teardown();
			if (current && !data.nodes.some((n) => n.id === current)) current = null;
			start();
		});
	});

	/** arrows walk to the linked page in that direction (keyboard path, ADR-007); Enter opens it */
	function onKey(e: KeyboardEvent) {
		const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
		if (e.key === 'Enter' && current) return onopen?.(current);
		if (!dir || !graph) return;
		e.preventDefault();
		const first = data.nodes.find((n) => visible(n.id));
		if (!current) {
			current = first?.id ?? null;
			if (current) onselect?.(current);
			return;
		}
		const from = graph.getNodeAttributes(current);
		let best: string | null = null;
		let score = 0;
		graph.forEachNeighbor(current, (k, a) => {
			if (!visible(k)) return;
			const dx = (a.x as number) - (from.x as number);
			const dy = (a.y as number) - (from.y as number);
			const s = (dx * (dir[0] as number) + dy * (dir[1] as number)) / (Math.hypot(dx, dy) || 1);
			if (s > score) [best, score] = [k, s];
		});
		if (best) {
			current = best;
			onselect?.(best);
		}
	}
	const cam = (f: 'in' | 'out' | 'fit') => {
		const c = sigma?.getCamera();
		if (!c) return;
		if (f === 'fit') void c.reset({ duration: 200 });
		else void (f === 'in' ? c.zoomIn({ duration: 200 }) : c.zoomOut({ duration: 200 }));
	};
</script>

<div class="gv {klass}">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		class="canvas"
		bind:this={el}
		tabindex="0"
		role="application"
		aria-label={ariaLabel}
		onkeydown={onKey}
	></div>
	{#if zoom}
		<div class="zoom">
			<button class="btn sm" type="button" aria-label="Zoom in" onclick={() => cam('in')}>+</button>
			<button class="btn sm" type="button" aria-label="Zoom out" onclick={() => cam('out')}>−</button>
			<button class="btn sm" type="button" aria-label="Fit graph to view" onclick={() => cam('fit')}
				>Fit</button
			>
		</div>
	{/if}
</div>

<style>
	.gv {
		position: relative;
		width: 100%;
		height: 100%;
	}
	.canvas {
		width: 100%;
		height: 100%;
		border-radius: 12px;
		border: 1.5px solid var(--rule);
		background: var(--card);
	}
	.canvas:focus-visible {
		outline: 3px solid var(--accent);
	}
	.zoom {
		position: absolute;
		top: 10px;
		right: 10px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
</style>
