// The item's Markdown notes as short plain lines for a block (docs/v4.2/ITEM-SHEET.md). The result is drawn as
// text, never as HTML.

const inline = (s: string) =>
	s
		.replace(/!\[[^\]]*\]\([^)]*\)?/g, '')
		.replace(/<!--.*?-->/g, '')
		.replace(/<(script|style)\b.*?<\/\1>/gi, '')
		.replace(/<((https?|mailto):[^>\s]+)>/g, '$1')
		.replace(/<\/?[a-z][^<>]*>/gi, '')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		// the 500-character cut can end inside a link's address
		.replace(/\[([^\]]*)\]\([^)]*\)?/g, '$1')
		.replace(/`([^`]*)`/g, '$1')
		.replace(/(\*\*|__|~~)(?=\S)(.*?\S)\1/g, '$2')
		.replace(/(^|[^\w\\*])([*_])(?=[^\s*_])(.*?[^\s\\])\2(?![\w*])/g, '$1$3')
		.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();

export function noteLines(notes: string | null | undefined): string[] {
	const out: string[] = [];
	let code = false;
	for (const raw of (notes ?? '').split(/\r?\n/)) {
		let s = raw.trim();
		if (/^(```|~~~)/.test(s)) {
			code = !code;
			continue;
		}
		if (code) {
			if (s) out.push(s);
			continue;
		}
		// rules, table lines of dashes
		if (/^([-*_])( *\1){2,}$/.test(s) || /^\|?[\s:|-]*-{3}[\s:|-]*$/.test(s)) continue;
		s = s.replace(/^(> ?)+/, '').replace(/^#{1,6}\s+(.*?)(\s+#+)?$/, '$1');
		let mark = '';
		const item = /^([-*+]|\d+[.)])(\s+|$)(.*)$/.exec(s);
		if (item) {
			s = item[3] as string;
			mark = /\d/.test(item[1] as string) ? `${item[1]} ` : '• ';
			const tick = /^\[([ xX])\](\s+|$)(.*)$/.exec(s);
			if (tick) {
				mark = tick[1] === ' ' ? '☐ ' : '☑ ';
				s = tick[3] as string;
			}
		}
		const text = inline(s);
		if (text) out.push(mark + text);
	}
	return out;
}
