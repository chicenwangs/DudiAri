<!-- Share one page or note (FEATURES §8): names the thing, pick a registered user, Can view / Can edit, change, revoke.
     Only this page/note: subpages, linked pages and other notes are never included (D-01, D-02). No public links (D-04). -->
<script lang="ts">
	import { backCloses } from '$lib/client/layers';
	import { modal } from '$lib/client/modal';
	import { onMount } from 'svelte';
	import { apiFetch, get, isNoReply, post } from '$lib/client/api';
	import { showError } from '$lib/client/toast.svelte';

	type Share = { id: string; username: string; name: string; permission: 'view' | 'edit' };
	let { kind, id, name, onclose }: { kind: 'page' | 'note'; id: string; name: string; onclose: () => void } =
		$props();
	let list = $state<Share[]>([]);
	let people = $state<{ username: string; name: string }[]>([]);
	const offer = $derived(people.filter((p) => !list.some((s) => s.username === p.username)));
	let username = $state('');
	let permission = $state<'view' | 'edit'>('view');
	let err = $state('');
	let adding = $state(false);
	let removing = $state<Record<string, boolean>>({});
	let rowSaving = $state<Record<string, boolean>>({});
	const url = $derived(`/api/shares/${kind}/${id}`);
	onMount(
		() =>
			void get<{ shares: Share[]; people: typeof people }>(url).then(
				(r) => ((list = r.shares), (people = r.people)),
				showError,
			),
	);

	async function refreshShares() {
		const r = await get<{ shares: Share[] }>(url);
		list = r.shares;
		return r.shares;
	}

	async function put(
		u: string,
		p: 'view' | 'edit',
		el?: HTMLSelectElement,
		prev?: 'view' | 'edit',
		shareId?: string,
	) {
		if (shareId && (rowSaving[shareId] || removing[shareId])) return false;
		err = '';
		if (shareId) rowSaving = { ...rowSaving, [shareId]: true };
		try {
			list = (await post<{ shares: Share[] }>(url, { username: u, permission: p })).shares;
			return true;
		} catch (e) {
			if (isNoReply(e)) {
				try {
					const fresh = await refreshShares();
					const match = shareId ? fresh.find((s) => s.id === shareId) : fresh.find((s) => s.username === u);
					if (el && match) el.value = match.permission;
					err =
						match?.permission === p
							? ''
							: e instanceof Error
								? e.message
								: "Couldn't confirm the change. Refreshed.";
					return match?.permission === p;
				} catch {
					err = e instanceof Error ? e.message : 'Not saved';
					return false;
				}
			}
			// #793: revert the DOM select (Svelte 5 skips writing back an unchanged prop value)
			if (el && prev) el.value = prev;
			err = e instanceof Error ? e.message : 'Not shared';
			return false;
		} finally {
			if (shareId) rowSaving = { ...rowSaving, [shareId]: false };
		}
	}
	async function add(ev: SubmitEvent) {
		ev.preventDefault();
		if (adding) return;
		const trimmed = username.trim();
		if (!trimmed) return;
		adding = true;
		try {
			if (await put(trimmed, permission)) username = '';
		} finally {
			adding = false;
		}
	}
	async function revoke(s: Share) {
		if (removing[s.id] || rowSaving[s.id]) return;
		removing = { ...removing, [s.id]: true };
		err = '';
		try {
			list = (await apiFetch<{ shares: Share[] }>('DELETE', url, { shareId: s.id })).shares;
		} catch (e) {
			if (isNoReply(e)) {
				try {
					const fresh = await refreshShares();
					if (fresh.some((x) => x.id === s.id)) showError(e);
				} catch {
					showError(e);
				}
			} else {
				showError(e);
			}
		} finally {
			removing = { ...removing, [s.id]: false };
		}
	}
</script>

<div class="scrim" role="presentation" onclick={onclose}></div>
<div
	use:backCloses={onclose}
	use:modal={onclose}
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
		<input
			aria-label="Username"
			placeholder="Username"
			list="share-people"
			bind:value={username}
			maxlength="64"
			autocomplete="off"
		/>
		<datalist id="share-people">
			{#each offer as p (p.username)}<option value={p.username}>{p.name}</option>{/each}
		</datalist>
		<select aria-label="Permission" bind:value={permission} disabled={adding}>
			<option value="view">Can view</option>
			<option value="edit">Can edit</option>
		</select>
		<button class="btn sm primary" type="submit" disabled={adding || !username.trim()}
			>{adding ? 'Sharing…' : 'Share'}</button
		>
	</form>
	<p class="hint">"Can edit" changes the content, never who has it.</p>
	{#if err}<p class="alert" role="alert">{err}</p>{/if}
	<ul>
		{#each list as s (s.id)}
			<li>
				<span>{s.name} <span class="hint">@{s.username}</span></span>
				<select
					aria-label="Permission for {s.name}"
					value={s.permission}
					disabled={!!rowSaving[s.id] || !!removing[s.id]}
					onchange={(e) =>
						put(s.username, e.currentTarget.value as 'view' | 'edit', e.currentTarget, s.permission, s.id)}
				>
					<option value="view">Can view</option>
					<option value="edit">Can edit</option>
				</select>
				<button
					class="btn sm"
					type="button"
					disabled={!!removing[s.id] || !!rowSaving[s.id]}
					onclick={() => revoke(s)}>{removing[s.id] ? 'Removing…' : 'Remove'}</button
				>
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
		margin: 10px 0;
	}
	.row input {
		flex: 1;
		min-width: 0;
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
		.row input,
		li > span:first-child {
			flex: 1 1 8em;
			min-width: 0;
		}
	}
</style>
