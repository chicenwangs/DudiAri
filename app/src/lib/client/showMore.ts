import { tick } from 'svelte';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex="0"]';

/** An "N more" button removes itself: move its focus to the first row it revealed (a sibling matching `rows`) */
export async function showMore(button: EventTarget & HTMLElement, rows: string, expand: () => void) {
	const list = button.parentElement;
	if (!list) return;
	const shown = list.querySelectorAll(rows).length;
	expand();
	await tick();
	const row = list.querySelectorAll<HTMLElement>(rows)[shown];
	if (!row) return;
	const target = row.matches(FOCUSABLE) ? row : row.querySelector<HTMLElement>(FOCUSABLE);
	if (target) return target.focus();
	row.tabIndex = -1; // a shared, read-only row has nothing to press
	row.focus();
}
