<!-- One picker in its own sheet over the Add sheet: Back closes it first. -->
<script lang="ts">
	import { STAY } from '$lib/client/layers';
	import BottomSheet from '../BottomSheet.svelte';
	import PickerBody from './PickerBody.svelte';
	import { PICKERS, type AddForm, type Field } from './form.svelte';

	let { form, field }: { form: AddForm; field: Field } = $props();
	let body: PickerBody | undefined = $state();
	/** Done, Back, X and Escape all come here; STAY = the picker stays open */
	function close() {
		if (body && !body.commit()) return STAY;
		form.picker = null;
	}
</script>

<BottomSheet label={PICKERS[field].label} onclose={close} initialFull={field === 'time'}>
	<div class="add-picker">
		{#if field !== 'time'}<h2>{PICKERS[field].label}</h2>{/if}
		<PickerBody bind:this={body} {form} {field} onclose={close} />
	</div>
</BottomSheet>

<style>
	.add-picker {
		display: flex;
		flex-direction: column;
		gap: 12px;
		flex: 0 0 auto;
		min-width: 0;
	}
	h2 {
		font-size: 17px;
		font-weight: 700;
		margin: 0;
	}
</style>
