// Notes on a block: the item's Markdown as short plain lines (docs/v4.2/ITEM-SHEET.md, step 4).
import { describe, expect, it } from 'vitest';
import { noteLines } from '../../src/lib/block-notes';

describe('noteLines', () => {
	it.each([
		['bullets keep their dot', '- a\n* b\n  + c', ['• a', '• b', '• c']],
		['numbers keep their number', '1. one\n2) two', ['1. one', '2) two']],
		['ticks keep their box', '- [ ] open\n- [x] done\n* [X] also', ['☐ open', '☑ done', '☑ also']],
		['headings and quotes are plain lines', '## Head ##\n> said', ['Head', 'said']],
		[
			'bold, italic, code and struck text',
			'**bold** __b__ *it* _it_ `co*de` ~~gone~~',
			['bold b it it co*de gone'],
		],
		[
			'links become their text',
			'[the plan](https://x.test/a_b) <https://y.test> [[Recipes]]',
			['the plan https://y.test Recipes'],
		],
		['images drop out', '![cat](/a.png)\nsee ![cat](/a.png) here', ['see here']],
		['a link cut off at 500 characters', 'read [the plan](https://x.test/very-lo', ['read the plan']],
		[
			'code blocks keep their text, fences and rules drop',
			'```js\nlet a_b = 1;\n```\n---\n***',
			['let a_b = 1;'],
		],
		['blank lines and empty bullets drop', '\n\n- \n   \nx\n', ['x']],
		[
			'ordinary signs stay',
			'snake_case_name, 2 * 3 * 4, a < b > c',
			['snake_case_name, 2 * 3 * 4, a < b > c'],
		],
		[
			'no HTML from the notes',
			'<img src=x onerror="alert(1)">hi <b>there</b><!-- c --><script>bad()</script>',
			['hi there'],
		],
		['escaped signs', '\\*not italic\\*', ['*not italic*']],
	])('%s', (_name, md, want) => {
		expect(noteLines(md)).toEqual(want);
	});

	it('nothing from nothing', () => {
		expect(noteLines(undefined)).toEqual([]);
		expect(noteLines('   ')).toEqual([]);
	});
});
