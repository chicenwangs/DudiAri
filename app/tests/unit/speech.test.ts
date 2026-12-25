import { afterEach, describe, expect, it, vi } from 'vitest';
import { dictate, stopDictation } from '../../src/lib/client/speech';
import { closeToast } from '../../src/lib/client/toast.svelte';

const g = globalThis as Record<string, unknown>;

afterEach(() => {
	delete g.Capacitor;
	closeToast();
});

describe('stopDictation', () => {
	it('calls stop() when available and never calls listen()', () => {
		const listen = vi.fn(async () => ({ text: 'ignored' }));
		const stop = vi.fn(async () => {});
		g.Capacitor = { isNativePlatform: () => true, Plugins: { Speech: { listen, stop } } };

		stopDictation();

		expect(stop).toHaveBeenCalledTimes(1);
		expect(listen).not.toHaveBeenCalled();
	});

	it('silently no-ops on older APKs without stop() and never calls listen()', () => {
		const listen = vi.fn(async () => ({ text: 'ignored' }));
		g.Capacitor = { isNativePlatform: () => true, Plugins: { Speech: { listen } } };

		expect(() => stopDictation()).not.toThrow();
		expect(listen).not.toHaveBeenCalled();
	});

	it('silently no-ops when the Speech plugin or Capacitor global is absent', () => {
		expect(() => stopDictation()).not.toThrow();
		g.Capacitor = { isNativePlatform: () => true, Plugins: {} };
		expect(() => stopDictation()).not.toThrow();
	});

	it('swallows rejections from stop()', async () => {
		const listen = vi.fn(async () => ({ text: '' }));
		const stop = vi.fn(() => Promise.reject(new Error('not listening')));
		g.Capacitor = { isNativePlatform: () => true, Plugins: { Speech: { listen, stop } } };

		expect(() => stopDictation()).not.toThrow();
		await Promise.resolve();
		expect(stop).toHaveBeenCalledTimes(1);
		expect(listen).not.toHaveBeenCalled();
	});

	it('does not call listen() to stop after dictate() starts', async () => {
		let finish!: (v: { text: string }) => void;
		const listen = vi.fn(() => new Promise<{ text: string }>((r) => (finish = r)));
		const stop = vi.fn(async () => {});
		g.Capacitor = { isNativePlatform: () => true, Plugins: { Speech: { listen, stop } } };

		const pending = dictate();
		stopDictation();
		finish({ text: '' });
		await expect(pending).resolves.toBe('');
		expect(listen).toHaveBeenCalledTimes(1);
		expect(stop).toHaveBeenCalledTimes(1);
	});
});
