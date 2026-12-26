<!-- Share one page or note (FEATURES §8): names the thing, pick a registered user, Can view / Can edit, change, revoke.
     Only this page/note: subpages, linked pages and other notes are never included (D-01, D-02). No public links (D-04). -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { onMount } from 'svelte';
	import { apiFetch, get, post } from '$lib/client/api';
	import { showError, showToast } from '$lib/client/toast.svelte';

	type Share = { id: string; username: string; name: string; permission: 'view' | 'edit' };
	type Suggestion = { username: string; name: string };
	let { kind, id, name, onclose }: { kind: 'page' | 'note'; id: string; name: string; onclose: () => void } =
		$props();
	let list = $state<Share[]>([]);
	let suggestions = $state<Suggestion[]>([]);
	let showSuggest = $state(false);
	let selSuggest = $state(0);
	let suggestTimer: ReturnType<typeof setTimeout> | null = null;
	let suggestSeq = 0;
	let listSeq = 0;
	let dead = false;
	let username = $state('');
	let permission = $state<'view' | 'edit'>('view');
	let err = $state('');
	const url = $derived(`/api/shares/${kind}/${id}`);

	async function loadSuggestions(term = username) {
		const seq = ++suggestSeq;
		try {
			const qs = new URLSearchParams({ kind, id, q: term.trim() });
			const r = await get<{ users: Suggestion[] }>(`/api/shares/suggest?${qs.toString()}`);
			if (dead || seq !== suggestSeq) return;
			suggestions = r.users;
			selSuggest = 0;
		} catch {
			if (!dead && seq === suggestSeq) suggestions = [];
		}
	}
	onMount(() => {
		const seq = ++listSeq;
		void get<{ shares: Share[] }>(url).then(
			(r) => {
				if (!dead && seq === listSeq) list = r.shares;
			},
			(e) => {
				if (!dead && seq === listSeq) showError(e);
			},
		);
		void loadSuggestions('');
		return () => {
			dead = true;
			if (suggestTimer) clearTimeout(suggestTimer);
		};
	});
	function onUsernameInput() {
		err = '';
		showSuggest = true;
		if (suggestTimer) clearTimeout(suggestTimer);
		suggestTimer = setTimeout(() => void loadSuggestions(username), 120);
	}
	function pickSuggestion(s: Suggestion) {
		if (suggestTimer) clearTimeout(suggestTimer);
		username = s.username;
		showSuggest = false;
		err = '';
	}
	function onUsernameKey(e: KeyboardEvent) {
		if (!showSuggest) {
			if (e.key === 'ArrowDown' && suggestions.length) {
				e.preventDefault();
				showSuggest = true;
			}
			return;
		}
		if (!suggestions.length) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			showSuggest = false;
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			selSuggest = Math.min(suggestions.length - 1, selSuggest + 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			selSuggest = Math.max(0, selSuggest - 1);
		} else if (e.key === 'Enter' && suggestions[selSuggest]) {
			const picked = suggestions[selSuggest];
			if (picked && username.trim().toLowerCase() !== picked.username.toLowerCase()) {
				e.preventDefault();
				pickSuggestion(picked);
			}
		}
	}

	async function put(u: string, p: 'view' | 'edit', toastKind: 'add' | 'update' = 'add') {
		err = '';
		const prev = list;
		try {
			const next = (await post<{ shares: Share[] }>(url, { username: u, permission: p })).shares;
			++listSeq;
			if (dead) return true;
			list = next;
			const target = next.find((x) => x.username.toLowerCase() === u.toLowerCase());
			const who = target?.name ?? u;
			const existed = prev.some((x) => x.username.toLowerCase() === u.toLowerCase());
			showToast(
				toastKind === 'update' || existed
					? `Updated ${who}'s access (${p === 'edit' ? 'can edit' : 'can view'})`
					: `Shared with ${who}`,
			);
			void loadSuggestions(username);
			return true;
		} catch (e) {
			if (!dead) err = e instanceof Error ? e.message : 'Not shared';
			return false;
		}
	}
	async function add(ev: SubmitEvent) {
		ev.preventDefault();
		showSuggest = false;
		if (username.trim() && (await put(username.trim(), permission, 'add'))) {
			if (dead) return;
			username = '';
			void loadSuggestions('');
		}
	}
	async function revoke(s: Share) {
		try {
			const next = (await apiFetch<{ shares: Share[] }>('DELETE', url, { shareId: s.id })).shares;
			++listSeq;
			if (dead) return;
			list = next;
			showToast(`Removed ${s.name}`);
			void loadSuggestions(username);
		} catch (e) {
			if (!dead) showError(e);
		}
	}
</script>

<div class="scrim" role="presentation" onclick={onclose}></div>
<div
	use:backCloses={onclose}
	use:modal={{ close: onclose, bubble: true }}
	class="dlg card"
	role="dialog"
	aria-modal="true"
	aria-label="Share {name}"
>
	<h2>Share "{name || 'Untitled'}"</h2>
	<p class="hint">
		Only this {kind}.{kind === 'page'
			? ' Subpages and linked pages stay private unless you share them too.'
			: ''}
	</p>
	<form class="row" onsubmit={add}>
		<div class="combo">
			<input
				class="input sm"
				aria-label="Username"
				placeholder="Type a name or username"
				bind:value={username}
				onclick={() => {
					showSuggest = true;
					void loadSuggestions(username);
				}}
				oninput={onUsernameInput}
				onkeydown={onUsernameKey}
				onblur={() => setTimeout(() => (showSuggest = false), 150)}
				maxlength="64"
				autocomplete="off"
				role="combobox"
				aria-expanded={showSuggest && suggestions.length > 0}
				aria-controls="share-suggest-list"
				aria-autocomplete="list"
				aria-activedescendant={showSuggest && suggestions[selSuggest]
					? `share-suggest-${selSuggest}`
					: undefined}
			/>
			{#if showSuggest && suggestions.length > 0}
				<ul id="share-suggest-list" class="suggest card" role="listbox" aria-label="Suggested people">
					{#each suggestions as s, i (s.username)}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<li
							id="share-suggest-{i}"
							role="option"
							tabindex="-1"
							aria-selected={i === selSuggest}
							onmouseenter={() => (selSuggest = i)}
							onmousedown={(e) => {
								e.preventDefault();
								pickSuggestion(s);
							}}
							onclick={() => pickSuggestion(s)}
						>
							<b>{s.name}</b> <span class="hint">@{s.username}</span>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
		<select class="input sm perm" aria-label="Permission" bind:value={permission}>
			<option value="view">Can view</option>
			<option value="edit">Can edit</option>
		</select>
		<button class="btn sm primary" type="submit" disabled={!username.trim()}>Share</button>
	</form>
	<p class="hint helper">Pick someone or type a username. Editors can change content, not share or delete.</p>
	{#if err}<p class="alert" role="alert">{err}</p>{/if}
	<ul>
		{#each list as s (s.id)}
			<li>
				<span>{s.name} <span class="hint">@{s.username}</span></span>
				<select
					class="input sm perm"
					aria-label="Permission for {s.name}"
					value={s.permission}
					onchange={(e) => put(s.username, e.currentTarget.value as 'view' | 'edit', 'update')}
				>
					<option value="view">Can view</option>
					<option value="edit">Can edit</option>
				</select>
				<button class="btn sm" type="button" onclick={() => revoke(s)}>Remove</button>
			</li>
		{:else}<li class="hint">Private. Only you can open it.</li>{/each}
	</ul>
	<div class="row end"><button class="btn sm" type="button" onclick={onclose}>Done</button></div>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 80;
		background: rgb(0 0 0 / 0.3);
	}
	.dlg {
		position: fixed;
		z-index: 81;
		left: 50%;
		top: 15vh;
		transform: translateX(-50%);
		width: min(440px, calc(100vw - 32px));
		padding: 18px;
	}
	h2 {
		margin: 0 0 4px;
		font-size: 17px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		margin: 10px 0 4px;
	}
	.combo {
		position: relative;
		flex: 1;
		min-width: 0;
	}
	.perm {
		width: auto;
		flex: none;
	}
	.suggest {
		position: absolute;
		left: 0;
		right: 0;
		top: calc(100% + 4px);
		z-index: 85;
		padding: 4px;
		margin: 0;
		max-height: 220px;
		overflow-y: auto;
	}
	.suggest li {
		display: flex;
		gap: 6px;
		align-items: center;
		padding: 6px 8px;
		min-height: 32px;
		border-radius: 6px;
		cursor: pointer;
	}
	.suggest li[aria-selected='true'] {
		background: var(--hover);
	}
	.helper {
		margin: 0 0 8px;
	}
	.end {
		justify-content: flex-end;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 0;
		font-size: 14px;
	}
	li {
		display: flex;
		gap: 8px;
		align-items: center;
		min-height: 36px;
	}
	li > span:first-child {
		flex: 1;
	}
	/* narrow screen or big text: the dialog scrolls and its rows wrap, nothing is cut */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.dlg {
			top: 8px;
			max-height: calc(100dvh - 16px);
			overflow-y: auto;
		}
		.row,
		li {
			flex-wrap: wrap;
		}
		.combo,
		li > span:first-child {
			flex: 1 1 8em;
			min-width: 0;
		}
		.suggest li {
			min-height: 48px;
		}
	}
</style>
