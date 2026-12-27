<!-- Behind the title input: the understood words are marked, a kept one is only underlined. -->
<script lang="ts">
	let { value, marks }: { value: string; marks: { from: number; to: number; kept: boolean }[] } = $props();
	const parts = $derived.by(() => {
		const out: { text: string; mark?: { kept: boolean } }[] = [];
		let at = 0;
		for (const m of marks) {
			out.push({ text: value.slice(at, m.from) }, { text: value.slice(m.from, m.to), mark: m });
			at = m.to;
		}
		out.push({ text: value.slice(at) });
		return out;
	});
</script>

<!-- prettier-ignore -->
{#each parts as p, i (i)}{#if p.mark}<mark class:kept={p.mark.kept}>{p.text}</mark>{:else}{p.text}{/if}{/each}

<style>
	mark {
		color: transparent;
		border-radius: 3px;
		background: color-mix(in srgb, var(--ink) 22%, transparent);
	}
	mark.kept {
		background: none;
		text-decoration: underline dashed var(--ink);
	}
</style>
