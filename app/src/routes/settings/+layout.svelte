<script lang="ts">
	import { page } from '$app/state';
	import { SECTIONS } from '$lib/settings-sections';
	let { children } = $props();
</script>

<main class="wrap">
	<nav class="side card" aria-label="Settings">
		<h2>Settings</h2>
		{#each SECTIONS.filter((l) => !l.admin || page.data.user?.role === 'admin') as l (l.href)}
			<a
				href={l.href}
				class:on={page.url.pathname === l.href}
				aria-current={page.url.pathname === l.href ? 'page' : undefined}>{l.label}</a
			>
		{/each}
	</nav>
	<section class="body">{@render children()}</section>
</main>

<style>
	.wrap {
		padding: 20px 24px;
		display: flex;
		gap: 20px;
		align-items: flex-start;
		max-width: 1100px;
		margin: 0 auto;
		flex-wrap: wrap;
	}
	.side {
		flex: 0 0 200px;
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.side h2 {
		font-size: 13px;
		color: var(--quiet);
		padding: 4px 10px 8px;
	}
	.side a {
		padding: 8px 10px;
		border-radius: 8px;
		color: var(--ink);
		font-size: 14px;
	}
	.side a.on {
		background: var(--pill-card);
		color: #00003d;
		font-weight: 600;
		box-shadow: inset 0 0 0 1.5px var(--border);
	}
	.side a:hover {
		text-decoration: none;
		background: var(--ground);
	}
	.body {
		flex: 1 1 560px;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.body :global(.panel) {
		padding: 18px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.body :global(h1) {
		font-size: 20px;
	}
	.body :global(h2) {
		font-size: 15px;
	}
	.body :global(.row) {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}

	.side a {
		transition: background-color var(--t) var(--ease);
	}
	/* phone: page scrolls under the bottom bar */
	@media (max-width: 699px), (pointer: coarse) and (max-height: 500px) {
		.wrap {
			padding: 4px 16px 24px;
			gap: 12px;
		}
		/* phone (#100): sections are a list screen of their own (/settings); each section has Back */
		.side {
			display: none;
		}
		.body {
			flex-basis: 100%;
		}
		/* wide tables (types, devices, users) scroll inside their card, never the whole page */
		.body :global(.panel) {
			overflow-x: auto;
		}
	}
	/* the narrowest phones, big text: "Notifications" must fit on one line */
	@media (max-width: 359px) {
		.body :global(.panel h1) {
			font-size: 18px;
		}
	}
</style>
