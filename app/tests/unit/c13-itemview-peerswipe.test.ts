import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { peerSwipe } from '../../src/lib/client/peerSwipe';
import type { View } from '../../src/lib/client/item-view-parts';

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (v: T) => void;
	reject: (e: unknown) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

// ---------- peerSwipe (#11) ----------

function makeFakeDom() {
	const listeners = new Map<string, Set<EventListener>>();
	const appended = new Set<FakeEl>();
	class FakeEl {
		className = '';
		textContent = '';
		isConnected = false;
		clientWidth = 400;
		style: Record<string, string> = {};
		attrs = new Map<string, string>();
		classes = new Set<string>();
		classList = {
			toggle: (name: string, force?: boolean) => {
				if (force === undefined) {
					if (this.classes.has(name)) this.classes.delete(name);
					else this.classes.add(name);
				} else if (force) this.classes.add(name);
				else this.classes.delete(name);
			},
		};
		setAttribute(k: string, v: string) {
			this.attrs.set(k, v);
		}
		append(child: FakeEl) {
			child.isConnected = true;
			appended.add(child);
		}
		remove() {
			this.isConnected = false;
			appended.delete(this);
		}
		addEventListener(type: string, fn: EventListener) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		}
		removeEventListener(type: string, fn: EventListener) {
			listeners.get(type)?.delete(fn);
		}
		emit(type: string, ev: unknown = {}) {
			for (const fn of listeners.get(type) ?? []) fn(ev as Event);
		}
	}
	return {
		node: new FakeEl() as unknown as HTMLElement & {
			emit: (type: string, ev?: unknown) => void;
			style: Record<string, string>;
		},
		document: {
			createElement: () => new FakeEl(),
		},
		getComputedStyle: () => ({ position: 'static' }),
	};
}

function swipeLeft(node: { emit: (type: string, ev?: unknown) => void }, dist = 150) {
	node.emit('touchstart', { touches: [{ clientX: 300, clientY: 100 }] });
	node.emit('touchmove', { touches: [{ clientX: 300 - dist, clientY: 100 }] });
	node.emit('touchend');
}

function swipeRight(node: { emit: (type: string, ev?: unknown) => void }, dist = 150) {
	node.emit('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
	node.emit('touchmove', { touches: [{ clientX: 100 + dist, clientY: 100 }] });
	node.emit('touchend');
}

describe('peerSwipe (#11)', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('destroy() within 160 ms cancels the pending step(n) timer', async () => {
		const dom = makeFakeDom();
		vi.stubGlobal('document', dom.document);
		vi.stubGlobal('getComputedStyle', dom.getComputedStyle);

		const step = vi.fn();
		const action = peerSwipe(dom.node, { step, peek: (n) => (n > 0 ? 'Next' : 'Prev') });

		swipeLeft(dom.node);
		action.destroy();

		await vi.advanceTimersByTimeAsync(500);
		expect(step).not.toHaveBeenCalled();
	});

	it('rapid double-swipe cancels the first timer before arming the second', async () => {
		const dom = makeFakeDom();
		vi.stubGlobal('document', dom.document);
		vi.stubGlobal('getComputedStyle', dom.getComputedStyle);

		const step = vi.fn();
		const action = peerSwipe(dom.node, { step });

		swipeLeft(dom.node); // arms step(1) at t = 160
		await vi.advanceTimersByTimeAsync(100);
		swipeRight(dom.node); // cancels step(1), arms step(-1) at t = 260

		await vi.advanceTimersByTimeAsync(100); // t = 200: first would have fired if not cleared
		expect(step).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(60); // t = 260: second fires
		expect(step).toHaveBeenCalledTimes(1);
		expect(step).toHaveBeenCalledWith(-1);

		action.destroy();
	});

	it('step(n) resolving after destroy() does not call set(0, false)', async () => {
		const dom = makeFakeDom();
		vi.stubGlobal('document', dom.document);
		vi.stubGlobal('getComputedStyle', dom.getComputedStyle);

		const d = deferred<undefined>();
		const step = vi.fn(() => d.promise);
		const action = peerSwipe(dom.node, { step, peek: () => 'Next' });

		swipeLeft(dom.node);
		await vi.advanceTimersByTimeAsync(160);
		expect(step).toHaveBeenCalledTimes(1);
		expect(dom.node.style.transition).toBe('translate 160ms var(--ease)');
		expect(dom.node.style.translate).toBe('-400px 0');

		action.destroy();
		d.resolve(undefined);
		await Promise.resolve();
		await Promise.resolve();

		// set(0, false) would have changed transition to 'none' and translate to ''
		expect(dom.node.style.transition).toBe('translate 160ms var(--ease)');
		expect(dom.node.style.translate).toBe('-400px 0');
	});
});

// ---------- ItemViewState (#6) ----------

const hooks = vi.hoisted(() => ({
	mounts: [] as Array<() => unknown>,
	destroys: [] as Array<() => void>,
	getMock: vi.fn(),
	showErrorMock: vi.fn(),
}));

vi.mock('svelte', async (orig) => {
	const actual = await orig<typeof import('svelte')>();
	return {
		...actual,
		onMount: (fn: () => unknown) => {
			hooks.mounts.push(fn);
		},
		onDestroy: (fn: () => void) => {
			hooks.destroys.push(fn);
		},
		tick: async () => {},
		untrack: <T>(fn: () => T) => fn(),
	};
});

vi.mock('svelte/internal/client', async (orig) => {
	const actual = await orig<Record<string, unknown>>();
	return {
		...actual,
		user_effect: () => {},
	};
});

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$lib/client/api', () => ({
	get: hooks.getMock,
	patch: vi.fn(),
	post: vi.fn(),
	ApiError: class ApiError extends Error {
		status: number;
		constructor(status: number, message = 'err') {
			super(message);
			this.status = status;
		}
	},
	onSignedOut: new Set(),
	sendLast: vi.fn(),
}));
vi.mock('$lib/client/toast.svelte', () => ({
	showError: hooks.showErrorMock,
	showToast: vi.fn(),
}));
vi.mock('$lib/client/bus.svelte', () => ({ calendarBus: { version: 0 } }));
vi.mock('$lib/client/phone', () => ({ isPhone: () => false }));
vi.mock('$lib/client/itemtypes.svelte', () => ({ typeOf: () => undefined }));
vi.mock('$lib/client/dialog.svelte', () => ({ askScope: vi.fn(), askDate: vi.fn(), askConfirm: vi.fn() }));
vi.mock('$lib/client/offline', () => ({ enqueueAction: vi.fn(), isOffline: () => false }));
vi.mock('$lib/client/undo.svelte', () => ({ undoLast: vi.fn() }));
vi.mock('$lib/client/rowOps', () => ({ cycleRow: vi.fn(), change: vi.fn() }));
vi.mock('$lib/client/reschedule', () => ({
	isOccurrence: () => false,
	reschedule: vi.fn(),
	rescheduleTo: vi.fn(),
	skipRow: vi.fn(),
}));
vi.mock('$lib/client/remove', () => ({ blockScope: vi.fn(), removeBlock: vi.fn() }));

const sampleView: View = {
	item: {
		id: 'itm_1',
		title: 'Read',
		type: null,
		date: '2031-06-04',
		status: 'todo',
		notes: null,
		rrule: null,
		repeatFromCompletion: false,
		parentId: null,
	},
	blocks: [],
	reminders: [],
	tz: 'UTC',
	today: '2031-06-04',
	weekStart: 1,
} as unknown as View;

describe('ItemViewState (#6)', () => {
	beforeEach(() => {
		hooks.mounts = [];
		hooks.destroys = [];
		hooks.getMock.mockReset();
		hooks.showErrorMock.mockReset();
	});

	async function createView(initial: View | null = sampleView, onchanged = vi.fn(), peek = true) {
		const { ItemViewState } = await import('../../src/lib/client/item-view.svelte');
		const iv = new ItemViewState({
			id: 'itm_1',
			initial,
			peek,
			onchanged,
		});
		const destroy = () => {
			for (const fn of hooks.destroys) fn();
		};
		const mount = async () => {
			await Promise.all(hooks.mounts.map((fn) => fn()));
		};
		return { iv, mount, destroy, onchanged };
	}

	it('destroy during initial load() in onMount prevents loadDay()', async () => {
		const loadDef = deferred<View>();
		hooks.getMock.mockImplementation((path: string) => {
			if (path.includes('/view')) return loadDef.promise;
			throw new Error(`unexpected GET ${path}`);
		});

		const { mount, destroy } = await createView(null);
		const mountPromise = mount();
		destroy();
		loadDef.resolve(sampleView);
		await mountPromise;

		expect(hooks.getMock).toHaveBeenCalledTimes(1);
		expect(hooks.getMock).toHaveBeenCalledWith('/api/items/itm_1/view');
	});

	it('destroy while loadDay() is in flight suppresses state updates and showError()', async () => {
		const dayDef = deferred<{ blocks: unknown[] }>();
		hooks.getMock.mockReturnValueOnce(dayDef.promise);

		const { iv, destroy } = await createView();
		iv.planDate = '2031-06-04';
		const p = iv.loadDay();
		destroy();
		dayDef.reject(new Error('network boom'));
		await p;

		expect(hooks.showErrorMock).not.toHaveBeenCalled();

		// A fresh loadDay() call after destroy does not even fetch
		await iv.loadDay();
		expect(hooks.getMock).toHaveBeenCalledTimes(1);
	});

	it('destroy while loadDay() succeeds does not overwrite dayBlocks', async () => {
		const dayDef = deferred<{ blocks: Array<{ id: string }> }>();
		hooks.getMock.mockReturnValueOnce(dayDef.promise);

		const { iv, destroy } = await createView();
		iv.planDate = '2031-06-04';
		const p = iv.loadDay();
		destroy();
		dayDef.resolve({ blocks: [{ id: 'blk_late' }] });
		await p;

		expect(iv.dayBlocks).toEqual([]);
	});

	it('overlapping loadDay() calls keep only the latest response', async () => {
		const first = deferred<{ blocks: Array<{ id: string }> }>();
		const second = deferred<{ blocks: Array<{ id: string }> }>();
		hooks.getMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

		const { iv } = await createView();
		iv.planDate = '2031-06-04';
		const p1 = iv.loadDay();
		const p2 = iv.loadDay();

		second.resolve({ blocks: [{ id: 'blk_new' }] });
		await p2;
		first.resolve({ blocks: [{ id: 'blk_old' }] });
		await p1;

		expect(iv.dayBlocks).toEqual([{ id: 'blk_new' }]);
	});

	it('destroy before or during changed() on a full page prevents load(), loadDay(), and onchanged()', async () => {
		const loadDef = deferred<View>();
		const dayDef = deferred<{ blocks: unknown[] }>();
		hooks.getMock.mockImplementation((path: string) =>
			path.includes('/view') ? loadDef.promise : dayDef.promise,
		);

		const { iv, destroy, onchanged } = await createView(sampleView, vi.fn(), false);
		iv.planDate = '2031-06-04';
		const p = iv.changed();
		await Promise.resolve();
		destroy();
		loadDef.resolve(sampleView);
		dayDef.resolve({ blocks: [] });
		await p;

		expect(onchanged).not.toHaveBeenCalled();

		// Calling changed() after destroy does nothing
		hooks.getMock.mockClear();
		await iv.changed();
		expect(hooks.getMock).not.toHaveBeenCalled();
		expect(onchanged).not.toHaveBeenCalled();
	});

	it('destroy before or during changed() on a peek sheet skips refetching but still notifies host onchanged()', async () => {
		const loadDef = deferred<View>();
		const dayDef = deferred<{ blocks: unknown[] }>();
		hooks.getMock.mockImplementation((path: string) =>
			path.includes('/view') ? loadDef.promise : dayDef.promise,
		);

		const { iv, destroy, onchanged } = await createView(sampleView, vi.fn(), true);
		iv.planDate = '2031-06-04';
		const p = iv.changed();
		await Promise.resolve();
		destroy();
		loadDef.resolve(sampleView);
		dayDef.resolve({ blocks: [] });
		await p;

		expect(onchanged).toHaveBeenCalledTimes(1);

		// Calling changed() after destroy does not refetch the closed sheet, but still notifies host calendar
		hooks.getMock.mockClear();
		onchanged.mockClear();
		await iv.changed();
		expect(hooks.getMock).not.toHaveBeenCalled();
		expect(onchanged).toHaveBeenCalledTimes(1);
	});
});
