// A date or time field of the item sheet. It saves when left or on Enter, a picker (nothing typed) at once;
// afterwards it shows what is saved, so a refused, cancelled or emptied value goes back.
import { tick } from 'svelte';

type Field = {
	value: string;
	save: (value: string) => unknown;
	/** the page is going away with this value still being typed */
	last: (value: string) => void;
};

export function commit(node: HTMLInputElement, field: Field) {
	let f = field;
	let shown = f.value;
	let typing = false;
	let busy = false;
	let again = false;
	// `data-shown`: what is saved, so that others can tell a field that holds something typed
	const keep = (value: string) => (node.dataset.shown = shown = value);
	const put = () => (node.value = keep(f.value));
	put();
	const run = async () => {
		typing = false;
		if (busy) return void (again = true);
		if (node.value === shown) return;
		busy = true;
		const sent = node.value;
		try {
			await f.save(sent);
			await tick();
		} finally {
			busy = false;
			// changed while it was saving: that value is the newer one
			if (node.value === sent) put();
			else keep(f.value);
			if (again) void run();
			again = false;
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
	const leave = () => node.value !== shown && f.last(node.value);
	node.addEventListener('keydown', key);
	node.addEventListener('change', change);
	node.addEventListener('blur', blur);
	addEventListener('beforeunload', leave);
	return {
		update(next: Field) {
			f = next;
			if (!busy && node.value === shown) put(); // untouched: follow what was loaded
		},
		destroy() {
			node.removeEventListener('keydown', key);
			node.removeEventListener('change', change);
			node.removeEventListener('blur', blur);
			removeEventListener('beforeunload', leave);
		},
	};
}
