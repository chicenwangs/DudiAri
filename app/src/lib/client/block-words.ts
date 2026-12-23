// The words on a Week block, built by hand for FullCalendar: the same rules as BlockBody.svelte.
import { goto } from '$app/navigation';
import { fitLines } from './fit-lines';
import { noteLines } from '$lib/block-notes';
import type { BlockDTO, PageRef } from '$lib/types';

function el(tag: string, cls: string, text = '') {
	const n = document.createElement(tag);
	n.className = cls;
	n.textContent = text;
	return n;
}

function pageChip(page: PageRef) {
	const found = 'title' in page ? page : null;
	const name = found ? found.title || 'Untitled' : 'Page in Trash';
	const chip = el(found ? 'a' : 'span', found ? 'pagechip' : 'pagechip gone');
	const icon = el('span', '', found?.icon ?? '⊟');
	icon.ariaHidden = 'true';
	chip.append(icon, el('span', 'pt', name));
	chip.title = name;
	// it must not drag the block or open the item under it
	for (const type of ['mousedown', 'pointerdown', 'touchstart'])
		chip.addEventListener(type, (e) => e.stopPropagation());
	chip.addEventListener('click', (e) => {
		e.stopPropagation();
		if (!found || e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		void goto(`/pages/${found.id}`);
	});
	if (found) {
		(chip as HTMLAnchorElement).href = `/pages/${found.id}`;
		chip.setAttribute('aria-label', `Open page ${name}`);
		chip.draggable = false;
	}
	return chip;
}

export function blockWords(b: BlockDTO, time: string, hover: string): HTMLElement[] {
	const lines = noteLines(b.notes);
	const short = Date.parse(b.endAt) - Date.parse(b.startAt) < 45 * 60_000;
	const title = el('span', 'lt-title', b.rrule ? `↻ ${b.label}` : b.label); // a repeating (timetable) block
	title.title = hover;
	if (short && lines[0]) title.append(el('span', 'bnline', ` · ${lines[0]}`));
	const times = [el('span', 'lt-time', time)];
	if (b.part) times.push(el('span', 'lt-time', `${b.part.n} of ${b.part.of}`));
	const col = el('div', 'lt-col bnbody');
	const chip = b.page && pageChip(b.page);
	if (!short && (lines.length || chip)) {
		const head = el('div', 'bnhead');
		head.append(title, ...times);
		const row = el('div', 'bnrow');
		const box = el('div', 'bnbox');
		if (lines.length) box.append(el('div', 'bn', lines.join('\n')));
		fitLines(box);
		row.append(box, ...(chip ? [chip] : []));
		col.append(head, row);
		return [col];
	}
	const when = el('div', 'bnhead');
	when.append(...times);
	col.append(title, when);
	return short && chip ? [col, chip] : [col];
}
