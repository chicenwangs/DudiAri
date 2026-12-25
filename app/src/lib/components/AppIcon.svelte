<!-- Dudi Ari brand mark. Below 32 px uses brand/favicon.svg; 32 px and up uses brand/logo.svg. -->
<script lang="ts">
	let { size = 24, label = 'Dudi Ari' }: { size?: number; label?: string } = $props();
	const gradId = $props.id();
</script>

{#if size < 32}
	<svg
		class="icon"
		width={size}
		height={size}
		viewBox="0 0 16 16"
		fill="none"
		role={label ? 'img' : undefined}
		aria-label={label || undefined}
		aria-hidden={label ? undefined : 'true'}
	>
		<rect width="16" height="16" rx="4" fill="#00003D" />
		<path fill="#F3D053" d="M2 9a6 6 0 0 1 .34-2h11.32A6 6 0 0 1 14 9zM3.53 5a6 6 0 0 1 8.94 0z" />
		<path fill="#B6B1D9" d="M2 11h12v2H2z" />
	</svg>
{:else}
	<svg
		class="icon logo"
		width={size}
		height={size}
		viewBox="0 0 96 96"
		fill="none"
		role={label ? 'img' : undefined}
		aria-label={label || undefined}
		aria-hidden={label ? undefined : 'true'}
	>
		<defs>
			<linearGradient id={gradId} x2="0" y2="1">
				<stop stop-color="#F3D053" />
				<stop offset="1" stop-color="#F3A2BD" />
			</linearGradient>
		</defs>
		<path fill="#00003D" d="M0 0h96v96H0z" />
		<path
			fill="url(#{gradId})"
			d="M21.75 32A33 33 0 0 1 74.25 32zM16.55 42A33 33 0 0 1 18.61 37H77.39A33 33 0 0 1 79.45 42zM15.0 52A33 33 0 0 1 15.380000000000003 47H80.62A33 33 0 0 1 81.0 52z"
		/>
		<path stroke="#B6B1D9" stroke-width="6" stroke-linecap="round" d="M18 61.5h60M29 74.5h38" />
	</svg>
{/if}

<style>
	.icon {
		display: block;
		flex: none;
	}
	.logo {
		border-radius: 22%;
	}
</style>
