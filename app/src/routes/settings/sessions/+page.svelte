<!-- FR-A4/A5. Devices. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { formEnhance } from '$lib/client/enhance';
	import { prettyDate, prettyTime, utcToLocal } from '$lib/time';
	let { data, form } = $props();
	let signingOut = $state(false);
	let revoking = $state<Record<string, boolean>>({});
	const setBusy = (map: Record<string, boolean>, key: string, b: boolean) => ({ ...map, [key]: b });
	const othersEnhance = formEnhance((b) => (signingOut = b));
	const when = (z: string) => {
		const l = utcToLocal(z, data.user?.timezone ?? 'Asia/Kuala_Lumpur');
		return `${prettyDate(l.date)} ${prettyTime(l.time, data.user?.region === 'us')}`;
	};
</script>

<svelte:head><title>Devices · Life Tracker</title></svelte:head>

<div class="card panel">
	<div class="row" style="justify-content: space-between">
		<h1>Devices</h1>
		<form method="post" action="?/others" use:enhance={othersEnhance}>
			<button class="btn" type="submit" disabled={signingOut || data.sessions.length < 2}
				>{signingOut ? 'Signing out…' : 'Sign out everywhere else'}</button
			>
		</form>
	</div>
	{#if form?.removed !== undefined}<span class="ok-note" role="status"
			>Signed out {form.removed} other device{form.removed === 1 ? '' : 's'}.</span
		>{/if}
	{#if form?.message}<span class="alert" role="alert">{form.message}</span>{/if}
	<table class="plain">
		<thead><tr><th>Device</th><th>Signed in</th><th>Last seen</th><th>Remember</th><th></th></tr></thead>
		<tbody>
			{#each data.sessions as s (s.key)}
				<tr>
					<td
						><b>{s.device}</b>{#if s.current}
							<span class="muted">· this device</span>{/if}<br /><span class="hint">{s.ip ?? ''}</span></td
					>
					<td>{when(s.createdAt)}</td>
					<td>{when(s.lastSeenAt)}</td>
					<td>{s.remember ? '30 days' : 'Browser session'}</td>
					<td>
						{#if !s.current}
							<form
								method="post"
								action="?/revoke"
								use:enhance={formEnhance((b) => (revoking = setBusy(revoking, s.key, b)))}
							>
								<input type="hidden" name="key" value={s.key} />
								<button class="btn sm danger" type="submit" disabled={!!revoking[s.key]}
									>{revoking[s.key] ? 'Revoking…' : 'Revoke'}</button
								>
							</form>
						{/if}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	/* phone: the rows are lists (app.css), so each date says what it is */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		td:nth-child(2)::before {
			content: 'Signed in ';
		}
		td:nth-child(3)::before {
			content: 'Last seen ';
		}
		td:nth-child(4)::before {
			content: 'Remember: ';
		}
	}
</style>
