<!-- Card 27 (D-V4-43, D-V4-49, DESIGN §2.11, board D-P9): page ⋯ › Import Markdown… — pick a .md file, preview
     the pages it will create and the links it can connect, choose Put under, then import. Desktop dialog, phone
     full-screen BottomSheet. One server call builds the tree; the toast Undo trashes every created page. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { ApiError, del, apiRaw, onSignedOut } from '$lib/client/api';
	import { backCloses, leave, STAY } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { isPhone } from '$lib/client/phone';
	import { invalidateAll } from '$lib/client/refresh';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { copyText } from '$lib/client/clipboard';
	import { revealTree } from '$lib/client/tree.svelte';
	import { uid } from '$lib/client/uid';
	import type { PageNode } from '$lib/types';
	import BottomSheet from './BottomSheet.svelte';

	let {
		tree,
		currentId,
		onclose,
	}: {
		tree: PageNode[];
		/** the page the import started from: the Put under default when it is in my tree */
		currentId: string;
		onclose: () => void;
	} = $props();

	const MAX = 1_000_000;
	const phone = isPhone();
	type Preview = {
		count: number;
		empty: boolean;
		pages: { title: string; depth: number }[];
		links: { connect: number; text: number };
		rootExists: boolean;
	};
	type Imported = { pageIds: string[]; rootId: string; count: number };
	let file = $state<File | null>(null);
	let preview = $state<Preview | null>(null);
	// svelte-ignore state_referenced_locally
	let parentId = $state(tree.some((n) => n.id === currentId) ? currentId : '');
	let reading = $state(false);
	let busy = $state(false);
	let error = $state('');
	/** one per file and Put under: the server answers a repeat with the first import, never a second one */
	let key = '';
	let picked = 0; // only the newest file's preview counts
	let online = $state(true);
	let input: HTMLInputElement | undefined = $state();
	// owner review: paste Markdown (from another app or an AI chat) as well as picking a file
	let pasted = $state('');
	let copied = $state(false);
	const SAMPLE = '# First page\nSome text…\n\n# Second page\n- [ ] a to-do';
	const PROMPT = `Turn my notes into one Markdown document I can import into Life Tracker.
Rules:
- Start with one short paragraph. It becomes the top page.
- Put every note under its own level-1 heading: "# Note title". Each one becomes a page.
- Inside a note use "##" and "###" for sections, "-" for bullets, "1." for numbered steps.
- To-dos: "- [ ] open" and "- [x] done".
- Callouts: "> [!note]", "> [!tip]", "> [!warning]" or "> [!danger]" on the first line, then "> text".
- Tables as Markdown pipe tables. Code in fenced code blocks.
- Link one note to another with [[Exact note title]].
- No HTML and no images. Reply with only the Markdown, in one code block.`;
	async function copyPrompt() {
		if (await copyText(PROMPT)) {
			copied = true;
			showToast('Prompt copied');
			setTimeout(() => (copied = false), 2000);
		} else {
			showToast("Couldn't copy the prompt.", { kind: 'error' });
		}
	}
	function usePasted() {
		const t = pasted.trim();
		if (!t) return;
		// the server reads a file: the pasted text becomes one; its name is the top page's title (rename after)
		void useFile(new File([t], 'Pasted notes.md', { type: 'text/markdown' }));
	}

	onMount(() => {
		const set = () => (online = navigator.onLine);
		set();
		addEventListener('online', set);
		addEventListener('offline', set);
		return () => {
			removeEventListener('online', set);
			removeEventListener('offline', set);
		};
	});

	// Put under lists only my pages (the tree), indented by depth like the Move picker
	const flat = $derived.by(() => {
		const out: { n: PageNode; d: number }[] = [];
		const walk = (parent: string | null, d: number) => {
			for (const n of tree.filter((x) => x.parentId === parent)) {
				out.push({ n, d });
				walk(n.id, d + 1);
			}
		};
		walk(null, 0);
		return out;
	});
	const canImport = $derived(!!file && !!preview && !preview.empty && online && !busy);
	function chooseAnother() {
		picked++;
		file = null;
		preview = null;
		error = '';
		reading = false;
		// a same-named file picked again must fire change: reset the input's value first
		if (input) input.value = '';
		input?.click();
	}
	// no offline path for this box: the tab stays rather than lose what was typed
	onMount(() => {
		const keep = () => !pasted.trim();
		onSignedOut.add(keep);
		return () => void onSignedOut.delete(keep);
	});
	/** the window stays while the import is on its way */
	function close() {
		if (busy) return STAY;
		onclose();
	}
	function noReply(mode: 'preview' | 'import') {
		const next =
			mode === 'preview'
				? 'Pick the file again.'
				: 'The pages may have been imported: check your pages, or try again.';
		return navigator.onLine
			? new ApiError(0, 'no_reply', `No reply from the server. ${next}`)
			: new ApiError(0, 'offline', `You're offline. ${next}`);
	}
	async function send(mode: 'preview' | 'import'): Promise<Record<string, unknown>> {
		const fd = new FormData();
		if (file) fd.set('file', file);
		fd.set('mode', mode);
		if (parentId) fd.set('parentId', parentId);
		let res: Response;
		try {
			const headers: Record<string, string> = mode === 'import' ? { 'x-idempotency-key': key } : {};
			res = await apiRaw('/api/pages/import', {
				method: 'POST',
				headers,
				body: fd,
				credentials: 'same-origin',
			});
		} catch (e) {
			throw e instanceof ApiError ? e : noReply(mode);
		}
		const data = (await res.json().catch(() => null)) as
			({ error?: { code?: string; message?: string } } & Record<string, unknown>) | null;
		// a cut-off answer, or a proxy's error page: the server may have done it all the same
		if (!data || (res.status >= 500 && !data.error)) {
			if (res.ok || res.status >= 500) throw noReply(mode);
			throw new ApiError(res.status, 'error', `Request failed (${res.status})`);
		}
		if (!res.ok)
			throw new ApiError(
				res.status,
				data.error?.code ?? 'error',
				data.error?.message ?? `Request failed (${res.status})`,
			);
		return data;
	}
	async function choose(e: Event) {
		const f = (e.currentTarget as HTMLInputElement).files?.[0] ?? null;
		if (f) await useFile(f);
	}
	async function useFile(f: File) {
		const mine = ++picked;
		error = '';
		preview = null;
		reading = false;
		key = `imp_${uid()}`;
		// the client refuses an over-limit file before any upload (the server re-checks)
		if (f.size > MAX) {
			file = null;
			error = 'The file is over 1 MB.';
			return;
		}
		file = f;
		reading = true;
		try {
			const r = await send('preview');
			if (mine === picked) preview = r.preview as Preview;
		} catch (err) {
			if (mine !== picked) return;
			error = err instanceof Error ? err.message : 'Could not read that file.';
			file = null;
		} finally {
			if (mine === picked) reading = false;
		}
	}
	/** opened from the sidebar it would sit inside a sticky column, under the page editor */
	function toBody(node: HTMLElement) {
		document.body.append(node);
		return { destroy: () => node.remove() };
	}
	async function doImport() {
		if (!canImport) return;
		busy = true;
		error = '';
		try {
			// a lost reply is asked for once more, under the same key
			const r = (await send('import').catch((e) => {
				if (e instanceof ApiError && e.status === 0) return send('import');
				throw e;
			})) as Imported;
			const ids = r.pageIds;
			showToast(`Imported ${r.count} pages`, {
				actions: [{ label: 'Open', run: () => goto(`/pages/${r.rootId}`) }],
				undo: async () => {
					try {
						await del('/api/pages/import', { ids });
						if (ids.some((id) => page.url.pathname === `/pages/${id}`)) await goto('/pages');
						await invalidateAll();
					} catch (e) {
						showError(e);
					}
				},
			});
			const target = parentId || r.rootId;
			onclose();
			// C10: the Put under page (and the new root) show their children in the sidebar
			revealTree(target, r.rootId);
			// the Put under page opens; the tree and Recent come from the layout, which a goto alone does not reload
			if (page.url.pathname !== `/pages/${target}`) {
				leave(); // or the closing dialog's Back undoes the goto
				await goto(`/pages/${target}`);
			}
			await invalidateAll();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Import failed.';
			// show what did arrive
			if (e instanceof ApiError && e.status === 0 && navigator.onLine) void invalidateAll();
		} finally {
			busy = false;
		}
	}
</script>

{#snippet panel()}
	<div class="mdi">
		<h2>Import Markdown</h2>
		{#if !online}<p class="hint" role="status">You're offline</p>{/if}
		<label class="pick">
			<span>{file ? file.name : 'Choose a Markdown file (.md)'}</span>
			<input
				type="file"
				accept=".md,text/markdown"
				aria-label="Markdown file"
				disabled={!online || busy}
				bind:this={input}
				onchange={choose}
			/>
		</label>
		{#if error && !preview}
			<p class="alert" role="alert">{error}</p>
			<button class="btn" type="button" disabled={!online} onclick={chooseAnother}>Choose another file</button
			>
		{:else if reading}
			<p class="hint" role="status">Reading file…</p>
		{:else if preview?.empty}
			<p class="alert" role="alert">No pages found — nothing to import</p>
			<p class="hint">Start each page with a # heading, then pick the file again.</p>
			<div class="row">
				<button class="btn" type="button" disabled={!online} onclick={chooseAnother}
					>Choose another file</button
				>
				<button class="btn primary" type="button" disabled>Import</button>
			</div>
		{:else if preview}
			{#if error}
				<p class="alert" role="alert">{error}</p>
				<button class="btn" type="button" disabled={!online || busy} onclick={chooseAnother}
					>Choose another file</button
				>
			{/if}
			<p class="big">Will create {preview.count} pages</p>
			<div class="tree" aria-label="Pages to create">
				{#each preview.pages as p, i (i)}
					<p class="tline" style:padding-left="{p.depth * 18 + 8}px">📄 {p.title || 'Untitled'}</p>
				{/each}
			</div>
			<label class="put"
				>Put under
				<select bind:value={parentId} disabled={!online || busy} onchange={() => (key = `imp_${uid()}`)}>
					<option value="">Top level</option>
					{#each flat as f (f.n.id)}
						<option value={f.n.id}>{'\u00a0'.repeat(f.d * 2)}{f.n.title || 'Untitled'}</option>
					{/each}
				</select>
			</label>
			<p class="note">
				{preview.links.connect} links will connect to existing pages · {preview.links.text} stay as text
			</p>
			{#if preview.rootExists}
				<p class="note">
					A page called “{preview.pages[0]?.title || 'Untitled'}” exists already — this import makes a second
					tree.
				</p>
			{/if}
			<div class="row">
				<button class="btn" type="button" disabled={busy} onclick={onclose}>Cancel</button>
				<button class="btn primary" type="button" disabled={!canImport} aria-busy={busy} onclick={doImport}
					>{busy ? 'Importing…' : `Import ${preview.count} pages`}</button
				>
			</div>
		{:else}
			<label class="pick">
				<span>Or paste Markdown</span>
				<textarea
					rows="5"
					aria-label="Markdown text"
					placeholder={SAMPLE}
					disabled={!online || busy}
					bind:value={pasted}></textarea>
			</label>
			<div class="row">
				<button class="btn" type="button" disabled={!online || !pasted.trim()} onclick={usePasted}
					>Preview pasted text</button
				>
			</div>
			<details class="guide">
				<summary>How the format works</summary>
				<ul>
					<li>Text before the first <code>#</code> heading is the top page.</li>
					<li>Every <code># Heading</code> becomes its own page under it.</li>
					<li><code>##</code> and <code>###</code> stay headings inside a page.</li>
					<li>
						<code>- [ ]</code> / <code>- [x]</code> become to-dos; <code>&gt; [!tip]</code> becomes a callout.
					</li>
					<li><code>[[Page title]]</code> links to a page with that exact title (new or existing).</li>
					<li>Lists, quotes, tables, code and <code>&lt;details&gt;</code> toggles come across too.</li>
				</ul>
			</details>
			<details class="guide">
				<summary>Bring notes from ChatGPT, Claude or another app</summary>
				<p class="hint">Copy this prompt into your AI app and paste its answer here.</p>
				<ol>
					<li>Copy this prompt.</li>
					<li>Paste it into the other app, then paste or describe your notes.</li>
					<li>Copy its answer into “Or paste Markdown” above.</li>
				</ol>
				<pre class="prompt">{PROMPT}</pre>
				<button class="btn sm" type="button" onclick={copyPrompt}>{copied ? 'Copied' : 'Copy prompt'}</button>
			</details>
			<p class="hint">To save a page in the same format: page ⋯ › Export Markdown.</p>
		{/if}
	</div>
{/snippet}

{#if phone}
	<BottomSheet label="Import Markdown" onclose={close} initialFull>{@render panel()}</BottomSheet>
{:else}
	<div use:toBody>
		<div class="scrim" role="presentation" onclick={close}></div>
		<div
			class="dlg card"
			role="dialog"
			aria-modal="true"
			aria-label="Import Markdown"
			tabindex="-1"
			use:backCloses={close}
			use:modal={close}
		>
			{@render panel()}
		</div>
	</div>
{/if}

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 140;
		background: var(--scrim);
	}
	.dlg {
		position: fixed;
		z-index: 141;
		left: 50%;
		top: 50%;
		translate: -50% -50%;
		width: min(620px, calc(100vw - 32px));
		max-height: 82vh;
		overflow-y: auto;
		padding: 20px 22px;
		animation: lt-pop 160ms var(--ease) both;
	}
	.mdi {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h2 {
		margin: 0;
		font-size: 17px;
		color: var(--ink);
	}
	.hint,
	.note {
		margin: 0;
		font-size: 12.5px;
	}
	.hint {
		color: var(--quiet);
	}
	/* DESIGN §2.11 line 145: the notes are --faint */
	.note {
		color: var(--faint);
	}
	.big {
		margin: 0;
		font-size: 18px;
		font-weight: 700;
		color: var(--ink);
	}
	.pick {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 13px;
		color: var(--quiet);
	}
	.pick input {
		font: inherit;
		min-height: 32px;
		padding: 4px 8px;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
	}
	.pick textarea {
		font: inherit;
		font-family: var(--mono, ui-monospace, monospace);
		font-size: 12.5px;
		padding: 6px 8px;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
		resize: vertical;
	}
	.guide {
		font-size: 13px;
		color: var(--ink);
	}
	.guide summary {
		min-height: 24px;
		cursor: pointer;
		font-weight: 600;
	}
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.guide summary {
			min-height: 48px;
			padding: 12px 0;
			line-height: 24px;
		}
	}
	.guide ul,
	.guide ol {
		margin: 6px 0;
		padding-left: 20px;
		color: var(--quiet);
	}
	.prompt {
		margin: 6px 0;
		padding: 8px 10px;
		max-height: 180px;
		overflow: auto;
		white-space: pre-wrap;
		border-radius: 8px;
		background: var(--ground);
		font-size: 12px;
		color: var(--ink);
	}
	.alert {
		margin: 0;
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--alert-bg);
		color: var(--alert-ink);
		font-size: 13px;
	}
	.tree {
		background: var(--ground);
		border-radius: 8px;
		padding: 6px 4px;
	}
	.tline {
		margin: 0;
		min-height: 28px;
		line-height: 28px;
		font-size: 13px;
		color: var(--ink);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.put {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 13px;
		color: var(--quiet);
	}
	.put select {
		font: inherit;
		min-height: 32px;
		padding: 0 8px;
		border: 1.5px solid var(--input);
		border-radius: 8px;
		background: var(--field);
		color: var(--ink);
		max-width: 100%;
	}
	.row {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
	}
	/* phone (C11): the tree rows, Put under and both buttons are 48 dp; the sheet itself is full screen */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.tline {
			min-height: 48px;
			line-height: 48px;
			font-size: 14px;
		}
		.pick input,
		.put select,
		.row .btn,
		.mdi > .btn {
			min-height: 48px;
		}
		.big {
			font-size: 17px;
		}
	}
</style>
