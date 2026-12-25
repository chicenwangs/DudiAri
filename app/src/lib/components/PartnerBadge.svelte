<!-- whose row this is (.lt-who, as on desktop) -->
<script lang="ts">
	import type { PartnerTag } from '$lib/types';
	let { owner }: { owner: PartnerTag } = $props();
</script>

<span class="who lt-who" style:background={owner.color} role="img" aria-label="{owner.name}'s"
	>{owner.initial}</span
>
