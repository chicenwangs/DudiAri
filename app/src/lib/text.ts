// Unicode code-point text helpers (never split UTF-16 surrogate pairs).

/** Truncate `s` to at most `max` Unicode code points. */
export const cutChars = (s: string, max: number): string =>
	max <= 0 ? '' : Array.from(s).slice(0, max).join('');

/** First Unicode code point of the trimmed string, uppercased (or empty string). */
export const firstInitial = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? '';
