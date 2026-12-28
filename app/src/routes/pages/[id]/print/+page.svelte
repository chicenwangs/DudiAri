<!-- 4.3: Clean printable view for a page (and optional non-trashed readable sub-pages). -->
<script lang="ts">
	import PrintBlocks from '$lib/components/PrintBlocks.svelte';
	import { isApp } from '$lib/client/native';
	import { showToast } from '$lib/client/toast.svelte';

	let { data } = $props();
	const root = $derived(data.pages[0]);
	const paperLabel = $derived(data.opts.paper === 'letter' ? 'Letter' : 'A4');

	async function triggerPrint() {
		try {
			if (typeof window.print === 'function' && !isApp()) {
				window.print();
				return;
			}
			// Android WebView / environments where window.print may be unavailable: try share sheet first, then print.
			if (typeof navigator.share === 'function') {
				await navigator.share({
					title: root?.title || 'Untitled',
					url: location.href,
				});
				return;
			}
			if (typeof window.print === 'function') {
				window.print();
				return;
			}
			showToast('Use your browser menu to save or share as PDF.');
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') return;
			showToast('Use your browser menu to save or share as PDF.');
		}
	}
</script>

<svelte:head>
	<title>{root?.title || 'Untitled'} · Print · Life Tracker</title>
	<svelte:element this={"style"}>{data.pageCss}</svelte:element>
</svelte:head>

<div class="printbar card" role="group" aria-label="Print controls">
	<a class="btn sm" href="/pages/{data.pageId}">Back</a>
	<span class="meta">
		{paperLabel} · {data.pages.length}
		{data.pages.length === 1 ? 'page' : 'pages'}
	</span>
	<span class="grow"></span>
	<button class="btn sm primary" type="button" onclick={triggerPrint}>Save as PDF</button>
</div>

<div class="print-doc" data-paper={data.opts.paper}>
	{#each data.pages as pg, idx (pg.id)}
		<section class="print-page" class:page-break={idx > 0} data-page-id={pg.id}>
			{#if pg.coverAttachmentId}
				<img class="print-cover" src="/api/attachments/{pg.coverAttachmentId}" alt="" />
			{/if}
			{#if data.opts.title || idx > 0}
				<h1 class="print-title">
					{#if pg.icon}<span class="print-icon" aria-hidden="true">{pg.icon}</span>{/if}{pg.title ||
						'Untitled'}
				</h1>
			{/if}
			<PrintBlocks
				nodes={pg.doc.content as {
					type: string;
					text?: string;
					attrs?: Record<string, unknown>;
					marks?: { type: string; attrs?: Record<string, unknown> }[];
					content?: never[];
				}[]}
				page={pg}
				dbs={data.dbs}
				togglesOpen={data.opts.toggles}
			/>
		</section>
	{/each}
</div>

<style>
	.printbar {
		display: flex;
		align-items: center;
		gap: 10px;
		max-width: 820px;
		margin: 12px auto 16px;
		padding: 10px 14px;
	}
	.meta {
		font-size: 13px;
		color: var(--quiet);
	}
	.grow {
		flex: 1;
	}
	.print-doc {
		max-width: 820px;
		margin: 0 auto 32px;
		background: #fff;
		color: #111;
		border-radius: 12px;
		box-shadow: var(--shadow-card);
		padding: 36px 44px;
		overflow-wrap: break-word;
	}
	.print-doc[data-paper='letter'] {
		max-width: 816px;
	}
	.print-cover {
		width: 100%;
		max-height: 180px;
		object-fit: cover;
		border-radius: 8px;
		margin: 0 0 16px;
		display: block;
	}
	.print-title {
		margin: 0 0 16px;
		font-size: 28px;
		line-height: 1.2;
		color: #111;
	}
	.print-icon {
		margin-right: 8px;
	}
	.page-break {
		margin-top: 32px;
		padding-top: 24px;
		border-top: 1px dashed #ccc;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.printbar {
			margin: 8px 10px 12px;
		}
		.printbar .btn {
			min-height: 48px;
			min-width: 48px;
			padding: 0 14px;
		}
		.print-doc {
			margin: 0 10px 24px;
			padding: 20px 18px;
			border-radius: 10px;
		}
		.print-title {
			font-size: 22px;
		}
	}
	@media print {
		.printbar {
			display: none !important;
		}
		.print-doc {
			max-width: none !important;
			margin: 0 !important;
			padding: 0 !important;
			border-radius: 0 !important;
			box-shadow: none !important;
			background: #fff !important;
			color: #111 !important;
		}
		.page-break {
			margin-top: 0;
			padding-top: 0;
			border-top: 0;
			break-before: page;
		}
		.print-doc :global(a) {
			color: #0b57d0 !important;
			text-decoration: underline !important;
		}
	}
</style>
