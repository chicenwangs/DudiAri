// What every screen must hold with long words and big text (PR 883): nothing wider than the screen, every
// control on screen, uncovered and 48 dp, no text cut without "…". One walk, all offenders at once.
import type { Page } from '@playwright/test';

/** Android's font setting = WebView text zoom: every font size doubles, the layout does not. Safe to repeat. */
export const bigText = (page: Page) =>
	page.evaluate(() => {
		const all = [...document.querySelectorAll<HTMLElement>('body, body *')].filter((e) => e.style);
		for (const el of all) {
			el.dataset.inline ??= el.style.fontSize;
			el.style.fontSize = el.dataset.inline;
		}
		const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
		all.forEach((el, i) => (el.style.fontSize = `${sizes[i]! * 2}px`));
	});

/** wait for sheet / menu intros: a growing sheet measures small */
export const settled = (page: Page) =>
	page.evaluate(() =>
		new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() =>
			Promise.race([
				Promise.all(
					document.documentElement.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})),
				),
				new Promise((r) => setTimeout(r, 700)),
			]),
		),
	);

export const offenders = (page: Page, only = '', min = 48) =>
	page.evaluate(
		([only, min]) => {
			const vw = document.documentElement.clientWidth;
			const device = window.screen.width;
			const out = new Set<string>();
			const name = (el: Element) => {
				const h = el as HTMLElement;
				const t = (el.getAttribute('aria-label') || h.innerText || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' '); // prettier-ignore
				const cls = [...el.classList].filter((c) => !c.startsWith('svelte-')).join('.');
				return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} "${t.slice(0, 24)}"`;
			};
			const shown = (el: Element) =>
				el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
				!el.closest('[aria-hidden="true"], [inert], .sr-only, #svelte-announcer');
			// the top layer only: what is behind a modal is meant to be covered
			const layers = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]')].filter(shown); // prettier-ignore
			const root = (only && document.querySelector<HTMLElement>(only)) || layers.at(-1) || document.body;

			// 1. the document is not wider than the screen (a phone zooms out instead of scrolling)
			const wide = Math.max(window.innerWidth, document.documentElement.scrollWidth);
			if (wide > device + 1) {
				out.add(`page is ${wide} px wide on a ${device} px screen`);
				let n = 0;
				for (const el of document.body.querySelectorAll('*')) {
					const r = el.getBoundingClientRect();
					const up = el.parentElement!.getBoundingClientRect();
					if (r.right > device + 1 && up.right <= device + 1 && shown(el) && n++ < 4)
						out.add(`  sticks out: ${name(el)} to x=${Math.round(r.right)}`);
				}
			}
			const right = Math.min(vw, device);

			/** a row made to be swiped sideways (chips, tool bar): not a box that only happens to overflow */
			const scroller = (el: Element) => {
				for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
					const cs = getComputedStyle(a);
					if (!/auto|scroll/.test(cs.overflowX) || a.scrollWidth <= a.clientWidth + 1) continue;
					if (
						a.scrollHeight > a.clientHeight + 8 ||
						a.matches('[role="dialog"], .body, main, .panel, section, .tree')
					)
						return null;
					return a;
				}
				return null;
			};
			/** why a box [left, right] of el can't be seen whole: off the screen or clipped by a parent */
			const clippedBy = (el: Element, b: DOMRect) => {
				const sc = scroller(el);
				if (sc) {
					const r = sc.getBoundingClientRect();
					return r.left < -1 || r.right > right + 1 ? `its scroller ${name(sc)} leaves the screen` : '';
				}
				if (b.left < -1 || b.right > right + 1) return `off screen (x ${Math.round(b.left)}..${Math.round(b.right)})`; // prettier-ignore
				for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
					const cs = getComputedStyle(a);
					if (cs.overflowX === 'visible') continue;
					const r = a.getBoundingClientRect();
					if (b.left < r.left - 1 || b.right > r.right + 1) return `clipped by ${name(a)}`;
					if (cs.position === 'fixed') break;
				}
				return '';
			};

			const DAYS = '.strip > button, a.cell, .cells button.sel';

			// 2. every control: inside the screen, not covered, big enough to hit
			const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [role=menuitem], [role=option], [tabindex]:not([tabindex="-1"])'; // prettier-ignore
			const controls = [...root.querySelectorAll<HTMLElement>(sel)].filter((el) => {
				const r = el.getBoundingClientRect();
				if (!shown(el) || r.width <= 1 || r.height <= 1 || getComputedStyle(el).pointerEvents === 'none') return false; // prettier-ignore
				// while typing, the editor's tool bar takes the tab bar's place
				if (el.closest('.mbar') && document.querySelector('.tools.typing')) return false;
				// links in running text are exempt (WCAG 2.5.8)
				return !(el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li'));
			});
			const off = new Set<Element>();
			for (const el of controls) {
				const why = clippedBy(el.parentElement!, el.getBoundingClientRect());
				if (why) {
					off.add(el);
					out.add(`${name(el)}: ${why}`);
				}
			}
			for (const el of controls) {
				if (off.has(el)) continue;
				const target = el.closest('label') ?? el;
				const kept: [Element, number, number][] = [];
				for (let a = el.parentElement; a; a = a.parentElement) kept.push([a, a.scrollLeft, a.scrollTop]);
				target.scrollIntoView({ block: 'center', inline: 'center' });
				const r = target.getBoundingClientRect();
				const x = r.left + r.width / 2;
				const y = r.top + r.height / 2;
				const at = (dx: number, dy: number) => document.elementFromPoint(x + dx, y + dy);
				const mine = (n: Element | null) => !!n && (target.contains(n) || el.contains(n));
				const top = at(0, 0);
				if (!mine(top)) out.add(`${name(el)}: covered by ${top ? name(top) : 'nothing (off screen)'}`);
				else {
					const d = min / 2 - 1; // whole pixels: the probe rounds
					// seven days side by side: 7 x 48 does not fit a phone's page, so a day only has to be 40 px wide
					const day = el.matches(DAYS) && r.width >= 40;
					// database calendar cells carry 48 px pads that overlap (card 24), so a neighbour takes the edge
					const dx = day ? Math.min(d, el.matches('.sel') ? r.width - 25 : r.width / 2 - 1) : d;
					const miss = [[-dx, 0], [dx, 0], [0, -d], [0, d]].filter(([x2, y2]) => !mine(at(x2!, y2!))); // prettier-ignore
					if (miss.length) {
						const [x2, y2] = miss[0]!;
						const n = at(x2!, y2!);
						out.add(`${name(el)}: hit area under ${min} px (box ${Math.round(r.width)}x${Math.round(r.height)}, ${x2},${y2} is ${n ? name(n) : 'off screen'})`); // prettier-ignore
					}
				}
				for (const [a, l, t] of kept) a.scrollTo({ left: l, top: t, behavior: 'instant' });
			}

			// 3. text: whole, or ending in "…"
			const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			for (let n = walk.nextNode(); n; n = walk.nextNode()) {
				const el = n.parentElement!;
				const text = n.textContent!.trim();
				if (!text || !shown(el) || el.closest('option, select')) continue;
				let ell = false;
				for (let a: Element | null = el; a && a !== root && !ell; a = a.parentElement) {
					const cs = getComputedStyle(a);
					ell = cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible';
					if (cs.overflowX !== 'visible') break;
				}
				const range = document.createRange();
				range.selectNodeContents(n);
				const b = range.getBoundingClientRect();
				if (!b.width || b.width <= 1 || el.getBoundingClientRect().width <= 1) continue;
				const box = ell ? el.getBoundingClientRect() : b;
				const why = clippedBy(el, box);
				if (text.length > 20 && b.width < 2 * parseFloat(getComputedStyle(el).fontSize))
					out.add(`text "${text.slice(0, 24)}" in ${name(el)}: squeezed to ${Math.round(b.width)} px`);
				if (why) out.add(`text "${text.slice(0, 24)}" in ${name(el)}: ${why}`);
				// only a word too long for the screen may break in the middle
				for (const m of n.textContent!.matchAll(/[\p{L}\p{N}]+/gu)) {
					if (m[0].length > 13) continue;
					range.setStart(n, m.index);
					range.setEnd(n, m.index + m[0].length);
					const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
					if (lines.size > 1) out.add(`word "${m[0]}" in ${name(el)} is broken over ${lines.size} lines`);
				}
			}
			// a fixed time column must not paint over the title next to it
			for (const tm of root.querySelectorAll<HTMLElement>('.tm')) {
				const range = document.createRange();
				range.selectNodeContents(tm);
				if (shown(tm) && range.getBoundingClientRect().right > tm.getBoundingClientRect().right + 1)
					out.add(`time "${tm.innerText.slice(0, 12)}" runs into the title`);
			}
			window.scrollTo(0, 0);
			return [...out];
		},
		[only, min] as const,
	);
