// A date or time field of the item sheet. It saves when left or on Enter, a picker (nothing typed) at once;
// afterwards it shows what is saved, so a refused, cancelled or emptied value goes back.
import { tick } from 'svelte';

type Field = { value: string; save: (value: string) => unknown };

export function commit(node: HTMLInputElement, field: Field) {
	let f = field;
	let shown = f.value;
	let typing = false;
	let busy = false;
	const put = () => (node.value = shown = f.value);
	put();
	const run = async () => {
		typing = false;
		if (busy || node.value === shown) return;
		busy = true;
		try {
			await f.save(node.value);
			await tick();
		} finally {
			busy = false;
			put();
		}
	};
	const key = (e: KeyboardEvent) => {
		if (e.key === 'Enter') {
			e.preventDefault(); // or the same Enter answers the "which dates" question
			if (!e.repeat) void run();
		} else if (!['Tab', 'Shift', 'Escape'].includes(e.key)) typing = true;
	};
	const change = () => void (typing || run());
	const blur = () => void run();
	node.addEventListener('keydown', key);
	node.addEventListener('change', change);
	node.addEventListener('blur', blur);
	return {
		update(next: Field) {
			f = next;
			if (!busy && node.value === shown) put(); // untouched: follow what was loaded
		},
		destroy() {
			node.removeEventListener('keydown', key);
			node.removeEventListener('change', change);
			node.removeEventListener('blur', blur);
		},
	};
}
