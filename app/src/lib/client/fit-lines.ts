// As many whole lines of the block's notes as its box holds, never half a line.
export function fitLines(box: HTMLElement) {
	const seen = new ResizeObserver(() => {
		const el = box.firstElementChild as HTMLElement | null;
		if (!el) return;
		const line = parseFloat(getComputedStyle(el).lineHeight);
		const n = Math.floor((box.clientHeight + 0.5) / line);
		el.style.webkitLineClamp = String(Math.max(1, n));
		el.style.maxHeight = `${n * line}px`;
		el.style.visibility = n ? '' : 'hidden';
	});
	seen.observe(box);
	return { destroy: () => seen.disconnect() };
}
