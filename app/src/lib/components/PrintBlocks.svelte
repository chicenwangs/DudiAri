<!-- 4.3: SSR-safe read-only renderer for TipTap page docs on the print route. Zero @html. -->
<script lang="ts">
	import { asText } from '$lib/dbvalues';
	import { IMAGE_SRC, SAFE_HREF } from '$lib/page-rules';
	import type { DatabaseDTO, PageDTO } from '$lib/types';

	type Mark = { type: string; attrs?: Record<string, unknown> };
	type DocNode = {
		type: string;
		text?: string;
		attrs?: Record<string, unknown>;
		marks?: Mark[];
		content?: DocNode[];
	};

	let {
		nodes = [],
		page,
		dbs,
		togglesOpen = true,
	}: {
		nodes?: DocNode[];
		page: PageDTO;
		dbs: Record<string, DatabaseDTO | null>;
		togglesOpen?: boolean;
	} = $props();

	const safeHref = (raw: unknown) => {
		if (typeof raw !== 'string') return null;
		const s = raw.trim();
		return SAFE_HREF.test(s) ? s : null;
	};
	const safeImg = (raw: unknown) => {
		if (typeof raw !== 'string') return null;
		const s = raw.trim();
		return IMAGE_SRC.test(s) ? s : null;
	};
	const numAttr = (v: unknown) => {
		const n = Number(v);
		return Number.isFinite(n) && n > 1 ? Math.floor(n) : undefined;
	};
	const dbProps = (d: DatabaseDTO) => {
		const title = d.props.find((p) => p.type === 'title');
		return title ? [title, ...d.props.filter((p) => p.id !== title.id)] : d.props;
	};
	const linkOf = (id: unknown) => {
		const key = String(id ?? '');
		return page.links[key] ?? null;
	};
</script>

{#snippet renderMarks(text: string, marks: Mark[], idx: number)}
	{#if idx >= marks.length}
		{text}
	{:else}
		{@const m = marks[idx]}
		{#if !m}
			{@render renderMarks(text, marks, idx + 1)}
		{:else if m.type === 'bold'}
			<strong>{@render renderMarks(text, marks, idx + 1)}</strong>
		{:else if m.type === 'italic'}
			<em>{@render renderMarks(text, marks, idx + 1)}</em>
		{:else if m.type === 'underline'}
			<u>{@render renderMarks(text, marks, idx + 1)}</u>
		{:else if m.type === 'strike'}
			<s>{@render renderMarks(text, marks, idx + 1)}</s>
		{:else if m.type === 'code'}
			<code>{@render renderMarks(text, marks, idx + 1)}</code>
		{:else if m.type === 'link'}
			{@const href = safeHref(m.attrs?.href)}
			{#if href}
				<a {href}>{@render renderMarks(text, marks, idx + 1)}</a>
			{:else}
				{@render renderMarks(text, marks, idx + 1)}
			{/if}
		{:else}
			{@render renderMarks(text, marks, idx + 1)}
		{/if}
	{/if}
{/snippet}

{#snippet renderInline(inlines: DocNode[] | undefined)}
	{#each inlines ?? [] as n, i (i)}
		{#if n.type === 'text'}
			{@render renderMarks(n.text ?? '', n.marks ?? [], 0)}
		{:else if n.type === 'hardBreak'}
			<br />
		{:else if n.type === 'pageLink'}
			{@const target = linkOf(n.attrs?.pageId)}
			{#if target}
				<a class="pt-pl" href="/pages/{String(n.attrs?.pageId ?? '')}"
					>{target.icon ? `${target.icon} ` : '↗ '}{target.title || 'Untitled'}</a
				>
			{:else}
				<span class="pt-pl gone">Unavailable page</span>
			{/if}
		{:else if n.type === 'image'}
			{@const src = safeImg(n.attrs?.src)}
			{#if src}
				<img class="pt-img" {src} alt={String(n.attrs?.alt ?? '')} />
			{/if}
		{:else if n.content}
			{@render renderInline(n.content)}
		{/if}
	{/each}
{/snippet}

{#snippet renderBlocks(list: DocNode[] | undefined)}
	{#each list ?? [] as n, i (i)}
		{#if n.type === 'paragraph'}
			<p>{@render renderInline(n.content)}</p>
		{:else if n.type === 'heading'}
			{@const lvl = Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 3)}
			{#if lvl === 1}
				<h1>{@render renderInline(n.content)}</h1>
			{:else if lvl === 2}
				<h2>{@render renderInline(n.content)}</h2>
			{:else}
				<h3>{@render renderInline(n.content)}</h3>
			{/if}
		{:else if n.type === 'bulletList'}
			<ul>
				{#each n.content ?? [] as item, j (j)}
					<li>{@render renderBlocks(item.content)}</li>
				{/each}
			</ul>
		{:else if n.type === 'orderedList'}
			<ol start={typeof n.attrs?.start === 'number' ? n.attrs.start : undefined}>
				{#each n.content ?? [] as item, j (j)}
					<li>{@render renderBlocks(item.content)}</li>
				{/each}
			</ol>
		{:else if n.type === 'taskList'}
			<ul class="pt-tasks">
				{#each n.content ?? [] as item, j (j)}
					{@const checked = item.attrs?.checked === true}
					<li class="pt-task" class:checked>
						<input type="checkbox" {checked} disabled />
						<div class="pt-task-body">{@render renderBlocks(item.content)}</div>
					</li>
				{/each}
			</ul>
		{:else if n.type === 'blockquote'}
			<blockquote>{@render renderBlocks(n.content)}</blockquote>
		{:else if n.type === 'codeBlock'}
			<pre><code>{(n.content ?? []).map((c) => c.text ?? '').join('')}</code></pre>
		{:else if n.type === 'horizontalRule'}
			<hr />
		{:else if n.type === 'image'}
			{@const src = safeImg(n.attrs?.src)}
			{#if src}
				<figure class="pt-fig">
					<img class="pt-img" {src} alt={String(n.attrs?.alt ?? '')} />
				</figure>
			{/if}
		{:else if n.type === 'table'}
			<table class="pt-table">
				<tbody>
					{#each n.content ?? [] as row, rIdx (rIdx)}
						{#if row.type === 'tableRow'}
							<tr>
								{#each row.content ?? [] as cell, cIdx (cIdx)}
									{@const colspan = numAttr(cell.attrs?.colspan)}
									{@const rowspan = numAttr(cell.attrs?.rowspan)}
									{#if cell.type === 'tableHeader'}
										<th {colspan} {rowspan}>{@render renderBlocks(cell.content)}</th>
									{:else}
										<td {colspan} {rowspan}>{@render renderBlocks(cell.content)}</td>
									{/if}
								{/each}
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		{:else if n.type === 'callout'}
			{@const tone = String(n.attrs?.tone ?? 'yellow')}
			<aside class="pt-callout" data-tone={tone}>
				<span class="pt-emoji" aria-hidden="true">{String(n.attrs?.emoji ?? '💡')}</span>
				<div class="pt-callout-body">{@render renderBlocks(n.content)}</div>
			</aside>
		{:else if n.type === 'toggle'}
			{@const summary = n.content?.[0]}
			{@const body = n.content?.slice(1) ?? []}
			{@const isOpen = togglesOpen || n.attrs?.open === true}
			<details class="pt-toggle" open={isOpen ? true : undefined}>
				<summary>{@render renderInline(summary?.content)}</summary>
				<div class="pt-toggle-body">{@render renderBlocks(body)}</div>
			</details>
		{:else if n.type === 'database'}
			{@const dbId = String(n.attrs?.databaseId ?? '')}
			{@const dbData = dbs[dbId] ?? null}
			{#if dbData}
				{@const props = dbProps(dbData)}
				<div class="pt-db">
					<h3 class="pt-db-title">{dbData.title || 'Untitled database'}</h3>
					<table class="pt-table">
						<thead>
							<tr>
								{#each props as pr (pr.id)}
									<th>{pr.name}</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each dbData.rows as row (row.id)}
								<tr>
									{#each props as pr (pr.id)}
										<td>{asText(pr.type, row.values[pr.id] ?? null, pr.config)}</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
					{#if dbData.rows.length < dbData.total}
						<p class="pt-db-note">Showing {dbData.rows.length} of {dbData.total}</p>
					{/if}
				</div>
			{:else}
				<p class="pt-muted">Database unavailable.</p>
			{/if}
		{:else if n.type === 'columns'}
			<div class="pt-cols">
				{#each n.content ?? [] as c, k (k)}<div>{@render renderBlocks(c.content)}</div>{/each}
			</div>
		{:else if n.type === 'toc'}
			<!-- table of contents omitted in print view -->
		{:else if n.content}
			<div>{@render renderBlocks(n.content)}</div>
		{:else if n.text}
			<p>{n.text}</p>
		{/if}
	{/each}
{/snippet}

{@render renderBlocks(nodes)}

<style>
	p {
		margin: 0 0 10px;
		line-height: 1.55;
	}
	h1 {
		font-size: 22px;
		margin: 18px 0 8px;
		line-height: 1.25;
		break-after: avoid;
	}
	h2 {
		font-size: 18px;
		margin: 16px 0 6px;
		line-height: 1.3;
		break-after: avoid;
	}
	h3 {
		font-size: 15px;
		margin: 14px 0 6px;
		line-height: 1.35;
		break-after: avoid;
	}
	ul,
	ol {
		margin: 0 0 10px;
		padding-left: 22px;
	}
	li {
		margin: 3px 0;
	}
	li :global(p) {
		margin: 0 0 4px;
	}
	.pt-tasks {
		list-style: none;
		padding-left: 2px;
	}
	.pt-task {
		display: flex;
		align-items: flex-start;
		gap: 8px;
	}
	.pt-task input[type='checkbox'] {
		margin-top: 4px;
		width: 14px;
		height: 14px;
		flex: none;
		accent-color: #111;
	}
	.pt-task.checked .pt-task-body {
		text-decoration: line-through;
		opacity: 0.7;
	}
	.pt-task-body {
		flex: 1;
		min-width: 0;
	}
	blockquote {
		margin: 10px 0;
		padding: 4px 0 4px 12px;
		border-left: 3px solid #999;
		color: #333;
	}
	pre {
		margin: 10px 0;
		padding: 10px 12px;
		background: #f5f5f7;
		border: 1px solid #ddd;
		border-radius: 6px;
		overflow-x: auto;
		font-size: 12.5px;
		line-height: 1.45;
		break-inside: avoid;
	}
	code {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 0.92em;
	}
	hr {
		border: 0;
		border-top: 1px solid #ccc;
		margin: 14px 0;
	}
	.pt-fig {
		margin: 12px 0;
		break-inside: avoid;
	}
	.pt-img {
		max-width: 100%;
		height: auto;
		border-radius: 6px;
		display: block;
	}
	.pt-table {
		width: 100%;
		border-collapse: collapse;
		margin: 10px 0 14px;
		font-size: 13px;
	}
	.pt-table tr {
		break-inside: avoid;
	}
	.pt-table th,
	.pt-table td {
		border: 1px solid #bbb;
		padding: 6px 8px;
		text-align: left;
		vertical-align: top;
	}
	.pt-table th {
		background: #f2f2f5;
		font-weight: 700;
		print-color-adjust: exact;
		-webkit-print-color-adjust: exact;
	}
	.pt-table :global(p) {
		margin: 0;
	}
	.pt-callout {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		margin: 10px 0;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid #d4d4dc;
		border-left: 4px solid #888;
		background: #f7f7f9;
		break-inside: avoid;
		print-color-adjust: exact;
		-webkit-print-color-adjust: exact;
	}
	.pt-callout[data-tone='blue'] {
		background: #eff6ff;
		border-left-color: #2563eb;
	}
	.pt-callout[data-tone='yellow'] {
		background: #fefce8;
		border-left-color: #ca8a04;
	}
	.pt-callout[data-tone='red'] {
		background: #fef2f2;
		border-left-color: #dc2626;
	}
	.pt-emoji {
		flex: none;
		line-height: 1.4;
	}
	.pt-callout-body {
		flex: 1;
		min-width: 0;
	}
	.pt-callout-body :global(p:last-child) {
		margin-bottom: 0;
	}
	.pt-toggle {
		margin: 8px 0;
		padding: 6px 10px;
		border: 1px solid #ddd;
		border-radius: 6px;
	}
	.pt-toggle > summary {
		font-weight: 600;
		cursor: pointer;
	}
	.pt-toggle-body {
		padding-top: 6px;
	}
	.pt-cols {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		gap: 18px;
		margin: 8px 0;
		overflow-wrap: anywhere;
	}
	.pt-db {
		margin: 12px 0;
	}
	.pt-db-title {
		margin: 0 0 6px;
		font-size: 14px;
	}
	.pt-db-note,
	.pt-muted {
		font-size: 12px;
		color: #555;
		margin: 4px 0 0;
	}
	a {
		color: #0b57d0;
		text-decoration: underline;
	}
	.pt-pl.gone {
		color: #666;
		font-style: italic;
	}
</style>
