<!-- Phone "+ Add" bottom sheet (FEATURES §10): Plan it (same quick-add grammar + live slots) · Quick note (Keep). -->
<script lang="ts">
	import { page } from '$app/state';
	import { invalidateAll } from '$lib/client/refresh';
	import { ApiError, get, post } from '$lib/client/api';
	import { enqueue, enqueueAction, isOffline } from '$lib/client/offline';
	import { uid } from '$lib/client/uid';
	import { calendarChanged } from '$lib/client/bus.svelte';
	import { qaPrefs } from '$lib/client/itemtypes.svelte';
	import {
		addSheet,
		clearDraft,
		closeAdd,
		NOTE_DRAFT,
		persistAddDrafts,
		PLAN_DRAFT,
		restoreAddDrafts,
	} from '$lib/client/mobile.svelte';
	import { buzz } from '$lib/client/haptics';
	import { showError, showToast } from '$lib/client/toast.svelte';
	import { undoLast } from '$lib/client/undo.svelte';
	import { createFromTemplate, createPage, createStarter } from '$lib/client/newPage';
	import { raiseShield } from '$lib/client/tapShield';
	import { parseQuickAdd } from '$lib/quickadd';
	import { STARTERS, type StarterKind } from '$lib/starters';
	import { nowLocalMinutes, prettyDate, prettyTime, todayLocal } from '$lib/time';
	import type { PageNode } from '$lib/types';
	import BottomSheet from './BottomSheet.svelte';
	import CommandInput from './CommandInput.svelte';
	import QASlots from './QASlots.svelte';
	import { defaultAddTab, resolveFeatures } from '$lib/features';

	const features = $derived(resolveFeatures(page.data.user?.features));
	const tz = $derived(page.data.user?.timezone ?? 'Asia/Kuala_Lumpur');
	const ctx = $derived({
		today: todayLocal(tz),
		day: addSheet.day ?? undefined,
		nowMinutes: nowLocalMinutes(tz),
		...qaPrefs(page.data.user),
	});
	const parsed = $derived(parseQuickAdd(addSheet.text, ctx));
	const templates = $derived(
		(page.data as { templates?: { id: string; title: string; icon: string | null }[] }).templates ?? [],
	);
	let busy = $state(false);
	let starterBusy = $state(false);
	let problem = $state('');
	let note = $state('');
	let syncedOpen = false;
	$effect(() => {
		if (!addSheet.open) {
			syncedOpen = false;
			return;
		}
		const planText = addSheet.text;
		const noteText = note;
		if (!syncedOpen) {
			syncedOpen = true;
			if (!features[addSheet.tab === 'plan' ? 'calendar' : addSheet.tab === 'note' ? 'notes' : 'pages']) {
				addSheet.tab = defaultAddTab(features);
			}
			note = restoreAddDrafts(noteText);
			return;
		}
		persistAddDrafts(planText, noteText);
	});
	// card 22 review: the Page tab places the copy with the same Put under chooser as desktop (default root)
	let treePages = $state<PageNode[]>([]);
	let treeLoaded = $state(false);
	let picked = $state('');

	const close = () => {
		raiseShield(); // #378: a rapid tap after Save would otherwise reach the row under the sheet
		closeAdd();
		problem = '';
		picked = '';
	};
	async function loadPages() {
		if (treeLoaded) return;
		treeLoaded = true;
		try {
			treePages = (await get<{ tree: PageNode[] }>('/api/pages')).tree;
		} catch (e) {
			treeLoaded = false; // the next visit retries
			showError(e);
		}
	}
	$effect(() => {
		if (addSheet.open && addSheet.tab === 'page') void loadPages();
	});
	const flatPages = $derived.by(() => {
		const out: { n: PageNode; d: number }[] = [];
		const walk = (parent: string | null, d: number) => {
			for (const n of treePages.filter((x) => x.parentId === parent)) {
				out.push({ n, d });
				walk(n.id, d + 1);
			}
		};
		walk(null, 0);
		return out;
	});
	async function plan() {
		if (busy) return;
		if (!parsed.ok) return void (problem = (parsed.problems[0] ?? '').replace(/`/g, ''));
		busy = true;
		try {
			const r = await post<{ warnings?: string[]; undo?: { id: string } }>('/api/quickadd', {
				text: addSheet.text,
				day: addSheet.day ?? undefined,
			});
			buzz('success');
			const when = [
				parsed.date ? prettyDate(parsed.date) : '',
				parsed.time && prettyTime(parsed.time, page.data.user?.region === 'us'),
			]
				.filter(Boolean)
				.join(' · ');
			const undoId = r.undo?.id;
			showToast(
				`Added "${parsed.title}"` +
					(when ? ` · ${when}` : '') +
					(r.warnings?.length ? ` · ${r.warnings.join(' · ')}` : ''),
				{
					ms: r.warnings?.length ? 8000 : undefined,
					undo: undoId ? () => void undoLast(undoId) : undefined,
				},
			);
			addSheet.text = ''; // batch add: sheet stays open
			if (!addSheet.prefilled) clearDraft(PLAN_DRAFT);
			problem = '';
			calendarChanged();
		} catch (e) {
			if (
				waitsForSignIn(e) &&
				enqueueAction({
					key: `qa_${Date.now()}_${Math.random().toString(36).slice(2)}`,
					method: 'POST',
					path: '/api/quickadd',
					payload: { text: addSheet.text, day: addSheet.day ?? undefined },
				})
			) {
				buzz('success');
				showToast(`Added "${parsed.title}" · Waiting to sync`);
				addSheet.text = '';
				if (!addSheet.prefilled) clearDraft(PLAN_DRAFT);
				problem = '';
				return;
			}
			showError(e);
		} finally {
			busy = false;
		}
	}
	// offline, or the session ended (401 redirects to sign-in): keep the text in the queue, it is sent after sign-in (#305)
	const waitsForSignIn = (e: unknown) => isOffline(e) || (e instanceof ApiError && e.status === 401);
	async function saveNote() {
		if (busy || !note.trim()) return;
		busy = true;
		try {
			const r = await post<{ undo?: { id: string } }>('/api/keep/notes', { body: note });
			note = '';
			clearDraft(NOTE_DRAFT);
			buzz('success');
			const undoId = r.undo?.id;
			showToast('Note saved', {
				undo: undoId ? async () => void ((await undoLast(undoId)) && (await invalidateAll())) : undefined,
			});
			close();
			await invalidateAll();
		} catch (e) {
			const clientId = `kn_${uid().replaceAll('-', '').slice(0, 26)}`;
			if (
				waitsForSignIn(e) &&
				enqueue({
					key: `new_${Date.now()}_${Math.random().toString(36).slice(2)}`,
					noteId: null,
					payload: { id: clientId, body: note },
				})
			) {
				note = '';
				clearDraft(NOTE_DRAFT);
				buzz('success');
				showToast('Note saved · Waiting to sync');
				close();
				return;
			}
			showError(e); // text stays in the box
		} finally {
			busy = false;
		}
	}
	// card 22 (D-V4-34): the Add sheet's Page tab — Blank page, then my templates under the chosen Put under
	async function blankPage() {
		close();
		await createPage(null);
	}
	async function fromTemplate(id: string) {
		const parent = picked || null;
		close();
		await createFromTemplate(id, parent);
	}
	/** card 26 (D-V4-48): the same three code-defined starters, created at the top level; disabled while running */
	async function starter(kind: StarterKind) {
		if (starterBusy) return;
		starterBusy = true;
		try {
			await createStarter(kind);
		} finally {
			starterBusy = false;
			close();
		}
	}
</script>

{#if addSheet.open}
	<BottomSheet
		label="Add"
		onclose={close}
		intro={addSheet.from ? 'grow' : 'rise'}
		origin={addSheet.from ?? undefined}
	>
		<div class="add">
			<div class="tabs" role="tablist">
				{#if features.calendar}
					<button
						type="button"
						role="tab"
						aria-selected={addSheet.tab === 'plan'}
						onclick={() => (addSheet.tab = 'plan')}>Plan it</button
					>
				{/if}
				{#if features.notes}
					<button
						type="button"
						role="tab"
						aria-selected={addSheet.tab === 'note'}
						onclick={() => (addSheet.tab = 'note')}>Quick note</button
					>
				{/if}
				{#if features.pages}
					<button
						type="button"
						role="tab"
						aria-selected={addSheet.tab === 'page'}
						onclick={() => (addSheet.tab = 'page')}>Page</button
					>
				{/if}
			</div>
			{#if addSheet.tab === 'plan'}
				<CommandInput
					bind:value={addSheet.text}
					{ctx}
					autofocus
					label="What and when"
					onenter={plan}
					onescape={close}
					oninput={() => (problem = '')}
				/>
				<QASlots {parsed} />
				{#if problem}<p class="alert" role="alert">{problem}</p>{/if}
				<div class="row">
					<button class="btn wide" type="button" onclick={close}>Close</button>
					{#if addSheet.text.trim()}<button
							class="btn ghost"
							type="button"
							onclick={() => {
								addSheet.text = '';
								if (!addSheet.prefilled) clearDraft(PLAN_DRAFT);
								problem = '';
							}}>Clear</button
						>{/if}
					<button class="btn primary" type="button" disabled={busy || !addSheet.text.trim()} onclick={plan}
						>Add</button
					>
				</div>
			{:else if addSheet.tab === 'page'}
				{#if templates.length}
					<label class="put">
						Put under
						<select bind:value={picked}>
							<option value="">Top level</option>
							{#each flatPages as f (f.n.id)}
								<option value={f.n.id}>{'\u00a0'.repeat(f.d * 2)}{f.n.title || 'Untitled'}</option>
							{/each}
						</select>
					</label>
				{/if}
				<div class="pagelist">
					<button class="btn" type="button" onclick={blankPage}>Blank page</button>
					{#each templates as t (t.id)}
						<button class="btn" type="button" onclick={() => fromTemplate(t.id)}
							>{t.icon ? `${t.icon} ` : ''}{t.title || 'Untitled'}</button
						>
					{:else}
						<p class="hint">No templates yet. Open a page, then choose ⋯ › Save as template.</p>
					{/each}
				</div>
				<!-- card 26 (D-V4-48): code-defined starters, always listed; each tap makes one normal page -->
				<p class="subhead">Starter templates</p>
				<div class="pagelist">
					{#each STARTERS as s (s.kind)}
						<button class="btn" type="button" disabled={starterBusy} onclick={() => starter(s.kind)}
							>{s.name}<span class="sview">{s.desc}</span></button
						>
					{/each}
				</div>
			{:else}
				<!-- svelte-ignore a11y_autofocus -->
				<textarea bind:value={note} rows="5" placeholder="Note" aria-label="Note" maxlength="20000" autofocus
				></textarea>
				<div class="row">
					<button class="btn wide" type="button" onclick={close}>Close</button>
					{#if note.trim()}<button
							class="btn ghost"
							type="button"
							onclick={() => {
								note = '';
								clearDraft(NOTE_DRAFT);
							}}>Clear</button
						>{/if}
					<button class="btn primary" type="button" disabled={busy || !note.trim()} onclick={saveNote}
						>Save note</button
					>
				</div>
			{/if}
		</div>
	</BottomSheet>
{/if}

<style>
	.add {
		display: flex;
		flex-direction: column;
		gap: 12px;
		/* the shared sheet's body is the scroll container: never squeeze the 48 dp rows into it
		   on a short landscape screen (card 22 CI: a 38 px Page-tab row) */
		flex: 0 0 auto;
	}
	.tabs,
	.pagelist,
	.put {
		flex: 0 0 auto;
		min-width: 0;
	}
	.tabs {
		display: flex;
		gap: 6px;
	}
	.tabs button {
		flex: 1;
		min-height: 48px;
		border-radius: 999px;
		border: 1.5px solid var(--border);
		background: transparent;
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		background: var(--pill);
		color: var(--pill-ink);
		font-weight: 600;
	}
	textarea {
		font: inherit;
		border-radius: 10px;
		border: 1.5px solid var(--border);
		padding: 10px;
		background: var(--card);
		color: var(--ink);
	}
	.row {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		/* main button stays in view when the keyboard shrinks the sheet (#118) */
		position: sticky;
		bottom: 0;
		padding: 8px 0;
		background: var(--card);
	}
	/* card 22: Blank + my templates, 48 dp rows */
	.pagelist {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.pagelist .btn {
		flex: 0 0 auto;
		min-height: 48px;
		justify-content: flex-start;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* card 26: the starters sit under their own label, with the view(s) each one opens (DESIGN line 108) */
	.subhead {
		margin: 2px 0 -6px;
		font-size: 12px;
		font-weight: 600;
		color: var(--quiet);
	}
	.sview {
		margin-left: 8px;
		font-size: 12.5px;
		color: var(--quiet);
	}
	/* the same Put under chooser as desktop, at 48 dp */
	.put {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 14px;
	}
	.put select {
		flex: 0 0 auto;
		min-height: 48px;
		padding: 0 10px;
		border: 1.5px solid var(--input);
		border-radius: 10px;
		background: var(--field);
		color: var(--ink);
		font: inherit;
	}
	/* the shared sheet's Close is phone-only; wide screens (landscape until #110) need this one */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.wide {
			display: none;
		}
	}
	.add :global(.iw.lg) {
		border: 1.5px solid var(--border);
		border-radius: 10px;
		background: var(--card);
	}
	.add :global(.slots) {
		padding: 0;
		border: 0;
	}
</style>
