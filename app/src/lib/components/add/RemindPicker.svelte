<script lang="ts">
	import { addOffset, toggleReminder, type AddReminder } from '$lib/add-draft';
	import { OFFSET_HELP, offsetLabel } from '$lib/remind';

	let { value, onpick }: { value: AddReminder[]; onpick: (list: AddReminder[]) => void } = $props();
	const CHIPS: [string, string][] = [
		['0min', 'At start'],
		['15min', '15 min'],
		['1h', '1 h'],
		['1d', '1 day'],
	];
	let number = $state<number | null>(1);
	let unit = $state<'min' | 'h' | 'd' | 'w'>('h');
	let bad = $state(false);
	/** typed or chosen, not added yet; the untouched "1 hour" never is */
	let touched = false;
	function add() {
		const next = addOffset(value, String(number ?? ''), unit);
		bad = !next;
		if (!next) return;
		touched = false;
		onpick(next);
	}
	/** the picker is closing: false = stay, the time is not valid (an emptied number is nothing to add) */
	export function commit(): boolean {
		if (!touched || number === null) return true;
		add();
		return !bad;
	}
	const label = (r: AddReminder) => ('at' in r ? r.at : offsetLabel(r.offset));
</script>

<div class="opts">
	{#each CHIPS as [offset, name] (offset)}
		<button
			class="opt"
			type="button"
			aria-pressed={toggleReminder(value, offset).length < value.length}
			onclick={() => onpick(toggleReminder(value, offset))}>{name}</button
		>
	{/each}
</div>
<div class="opts">
	<input
		class="fld num"
		type="number"
		min="0"
		inputmode="numeric"
		aria-label="Number"
		bind:value={number}
		oninput={() => (touched = true)}
	/>
	<select class="fld" aria-label="Unit" bind:value={unit} onchange={() => (touched = true)}>
		<option value="min">min</option>
		<option value="h">hour</option>
		<option value="d">day</option>
		<option value="w">week</option>
	</select>
	<span>before</span>
	<button class="opt" type="button" onclick={add}>Add reminder</button>
</div>
{#if bad}<p class="alert" role="alert">{OFFSET_HELP}</p>{/if}
<div class="opts col">
	{#each value as r (label(r))}
		<button
			class="opt"
			type="button"
			aria-label="Remove {label(r)}"
			onclick={() => onpick(value.filter((x) => x !== r))}
			>{label(r)} <span aria-hidden="true">×</span></button
		>
	{/each}
</div>
