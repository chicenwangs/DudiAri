// One keyboard contract for dialogs, sheets and menus (#279): focus moves in, Tab wraps inside, Escape closes only
// the topmost one (even when focus is elsewhere), focus returns to the control that opened it or the nearest one
// left. Use `use:modal` with `use:backCloses`; `use:menu` does both and closes on an outside click.
import { backCloses } from './layers';
import { isPhone } from './phone';

const FOCUSABLE =
	'a[href],summary,button,input:not([type=hidden]),select,textarea,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
const TEXT = 'input:not([type=checkbox],[type=radio],[type=button]),textarea,[contenteditable="true"]';

/** what had focus, kept so it (or a stand-in) can get it again after a re-render */
type Memo = {
	el: HTMLElement;
	name: string;
	near: HTMLElement[];
	from: { node: Node; opener: Memo | null } | null;
};

const stack: HTMLElement[] = [];
const openers = new WeakMap<Node, Memo | null>(); // layer root -> what opened it
const seen: HTMLElement[] = []; // last focused elements, newest first
let byKey = false; // last input was the keyboard

if (typeof window !== 'undefined') {
	addEventListener('keydown', () => (byKey = true), true);
	addEventListener('pointerdown', () => (byKey = false), true);
	addEventListener('focusin', (e) => void (seen.unshift(e.target as HTMLElement), seen.splice(8)), true);
}

const usable = (el: HTMLElement) =>
	el.isConnected && !el.matches(':disabled') && el.checkVisibility({ checkVisibilityCSS: true });
const controls = (root: ParentNode) =>
	[...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && usable(el));
const nameOf = (el: HTMLElement) => (el.getAttribute('aria-label') || el.textContent || '').trim();
const lost = () => !document.activeElement || document.activeElement === document.body;
/** focusing a text field on touch raises the keyboard */
const raisesKeyboard = (el: HTMLElement) => !byKey && isPhone() && el.matches(TEXT);

export function remember(el: HTMLElement): Memo {
	const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)];
	const i = all.indexOf(el);
	const near: HTMLElement[] = [];
	for (let d = 1; i >= 0 && d <= 12; d++) for (const n of [all[i + d], all[i - d]]) if (n) near.push(n);
	let from: Memo['from'] = null;
	for (let n: Node | null = el; n && !from; n = n.parentNode)
		if (openers.has(n)) from = { node: n, opener: openers.get(n) ?? null };
	return { el, name: nameOf(el), near, from };
}

/** the control itself, else the trigger of the closed layer it sat in, else its re-render, else a neighbour */
function standIn(m: Memo | null, gone?: Node): HTMLElement | null {
	if (!m) return null;
	// nothing behind an open dialog
	const top = stack[stack.length - 1];
	const ok = (el: HTMLElement) => usable(el) && !gone?.contains(el) && (!top || top.contains(el));
	if (ok(m.el)) return m.el;
	if (m.from && (!m.from.node.isConnected || m.from.node === gone)) {
		const trigger = standIn(m.from.opener, gone);
		if (trigger) return trigger;
	}
	const tag = m.el.tagName.toLowerCase();
	const href = m.el.getAttribute('href');
	const all = [...document.querySelectorAll<HTMLElement>(tag)].filter(ok);
	const named = all.filter((el) => m.name && nameOf(el) === m.name);
	return (
		all.find((el) => (m.el.id && el.id === m.el.id) || (href && el.getAttribute('href') === href)) ??
		(named.length === 1 ? named[0] : undefined) ??
		m.near.find(ok) ??
		null
	);
}

let watcher: MutationObserver | null = null;
/** focus the remembered control, and keep it there through a late re-render (calendar chips redraw after close) */
export function giveBack(m: Memo | null, gone?: Node) {
	let el = standIn(m, gone) ?? stack[stack.length - 1] ?? null;
	if (!el && byKey) {
		el = document.querySelector('main');
		el?.setAttribute('tabindex', '-1');
	}
	// an opener gets focus back even as a text field (the editor's toolbar stays up); a stand-in does not
	let opener = m;
	while (opener && opener.el !== el) opener = opener.from?.opener ?? null;
	if (!el || (!opener && raisesKeyboard(el))) return;
	el.focus({ preventScroll: true });
	const held = el;
	const path = location.pathname;
	watcher?.disconnect();
	const w = new MutationObserver(() => {
		if (held.isConnected) return;
		w.disconnect();
		if (lost() && location.pathname === path) giveBack(m);
	});
	watcher = w;
	w.observe(document.body, { childList: true, subtree: true });
	setTimeout(() => w.disconnect(), 3000);
}

type Options = {
	close: () => void;
	/** Escape and Tab after the content's own handlers: a sheet holds editors and inputs that use them */
	bubble?: boolean;
	/** no other key reaches the page (the tour: global shortcuts do nothing) */
	exclusive?: boolean;
};

export function modal(node: HTMLElement, options: (() => void) | Options) {
	const read = (o: typeof options) => (typeof o === 'function' ? { close: o } : o);
	let opts: Options = read(options);
	const bubble = !!opts.bubble;

	// an autofocus inside may have run already, and a menu row may be gone already
	const active = document.activeElement as HTMLElement | null;
	const outside = active && active !== document.body && !node.contains(active) ? active : null;
	const last = seen.find((el) => !node.contains(el));
	const from = outside ?? (last && (node.contains(active) || !last.isConnected) ? last : null);
	const opener = from ? remember(from) : null;
	openers.set(node, opener);
	if (!node.hasAttribute('tabindex')) node.tabIndex = -1;

	const onKey = (e: KeyboardEvent) => {
		if (stack[stack.length - 1] !== node) return;
		if (opts.exclusive) {
			e.stopPropagation();
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') e.preventDefault();
		}
		if (bubble && e.defaultPrevented) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			return opts.close();
		}
		if (e.key !== 'Tab') return;
		const f = controls(node);
		const a = document.activeElement;
		const first = f[0];
		const end = f[f.length - 1];
		const other = a?.closest('[aria-modal="true"]');
		if (other && other !== node && !node.contains(other)) return; // a dialog outside this stack owns the focus
		if (!first) return e.preventDefault();
		if (!a || !node.contains(a) || (e.shiftKey && a === first) || (!e.shiftKey && a === end)) {
			e.preventDefault();
			(e.shiftKey ? end : first)?.focus();
		}
	};

	// the focused control was removed or disabled: the next one inside, else the previous
	let held: HTMLElement | null = null;
	let at = 0;
	const onFocus = (e: FocusEvent) => {
		const t = e.target as HTMLElement;
		const inner = t.closest('[aria-modal="true"]');
		if (inner && inner !== node && node.contains(inner)) return; // a dialog inside looks after its own
		held = t;
		at = Math.max(0, controls(node).indexOf(held));
	};
	const watch = new MutationObserver(() => {
		if (stack[stack.length - 1] !== node || !held) return;
		if (held.isConnected && !held.matches(':disabled')) return;
		if (!lost() && document.activeElement !== held) return;
		held = null;
		const f = controls(node);
		const next = f[Math.min(at, f.length - 1)];
		// never a text field: keys still being typed would land in other text
		(next && !next.matches(TEXT) ? next : node).focus({ preventScroll: true });
	});

	stack.push(node);
	addEventListener('keydown', onKey, !bubble);
	node.addEventListener('focusin', onFocus);
	watch.observe(node, { childList: true, subtree: true, attributeFilter: ['disabled'] });
	// after the dialog's own autofocus (mount order): only if nothing inside took focus
	queueMicrotask(() => {
		if (stack[stack.length - 1] !== node || node.contains(document.activeElement)) return;
		// touch: the dialog itself, so no keyboard pops up
		((isPhone() && !byKey ? null : controls(node)[0]) ?? node).focus({ preventScroll: true });
	});
	return {
		update(next: typeof options) {
			opts = read(next);
		},
		destroy() {
			removeEventListener('keydown', onKey, !bubble);
			node.removeEventListener('focusin', onFocus);
			watch.disconnect();
			const i = stack.indexOf(node);
			const top = i === stack.length - 1;
			stack.splice(i, 1);
			if (!top) return; // the layer above keeps the focus
			const rest = new Set(stack);
			queueMicrotask(() => {
				if (stack.some((n) => !rest.has(n))) return; // a new layer took over
				if (lost() || node.contains(document.activeElement)) giveBack(opener, node);
			});
		},
	};
}

/** a popover menu: a layer that Escape, Back and an outside click close */
export function menu(node: HTMLElement, close: () => void) {
	const keys = modal(node, () => close());
	const layer = backCloses(node, () => close());
	const trigger = openers.get(node)?.el;
	const onClick = (e: MouseEvent) => {
		const t = e.target as Element;
		// the trigger toggles the menu itself
		if (node.contains(t) || trigger?.contains(t) || t.closest?.('[aria-haspopup][aria-expanded="true"]'))
			return;
		close();
	};
	addEventListener('click', onClick, true);
	return {
		update(next: () => void) {
			close = next;
		},
		destroy() {
			removeEventListener('click', onClick, true);
			layer.destroy();
			keys.destroy();
		},
	};
}

/** a list whose focused row can go (delete, pin): focus stays in the same place, else on the heading */
export function keepFocus(root: HTMLElement, rows: string) {
	let held: HTMLElement | null = null;
	let row = 0;
	let col = 0;
	const onFocus = (e: FocusEvent) => {
		const t = e.target as HTMLElement;
		const r = t.closest(rows);
		held = r ? t : null;
		if (!r) return;
		row = [...root.querySelectorAll(rows)].indexOf(r);
		col = controls(r).indexOf(t);
	};
	const watch = new MutationObserver(() => {
		if (!held || held.isConnected || !byKey || !lost()) return;
		held = null;
		const list = root.querySelectorAll(rows);
		const r = list[Math.min(row, list.length - 1)];
		const c = r ? controls(r) : [];
		let next = c[col] ?? c[0];
		if (!next) {
			next = (root.querySelector('h1, h2') ?? document.querySelector('h1')) as HTMLElement;
			next?.setAttribute('tabindex', '-1');
		}
		next?.focus();
	});
	root.addEventListener('focusin', onFocus);
	watch.observe(root, { childList: true, subtree: true });
	return {
		destroy() {
			root.removeEventListener('focusin', onFocus);
			watch.disconnect();
		},
	};
}
