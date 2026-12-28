// C8 #7: changing timezone while Theme = Auto recalculates immediately.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setTimezone, themeState } from '../../src/lib/client/prefs.svelte';

describe('prefs.setTimezone', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('updates themeState.tz and recalculates Auto theme immediately', () => {
		vi.useFakeTimers();
		// 10:00 in Asia/Kuala_Lumpur (light) = 02:00 in Europe/London (dark)
		vi.setSystemTime(new Date('2026-11-13T10:00:00+08:00'));
		Object.assign(themeState, {
			value: 'light',
			mode: 'auto',
			light: '07:00',
			dark: '17:00',
			tz: 'Asia/Kuala_Lumpur',
		});
		setTimezone('Europe/London');
		expect(themeState.tz).toBe('Europe/London');
		expect(themeState.value).toBe('dark');
		setTimezone('Asia/Kuala_Lumpur');
		expect(themeState.tz).toBe('Asia/Kuala_Lumpur');
		expect(themeState.value).toBe('light');
	});

	it('keeps fixed Light/Dark mode regardless of timezone', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-13T10:00:00+08:00'));
		Object.assign(themeState, {
			value: 'light',
			mode: 'light',
			light: '07:00',
			dark: '17:00',
			tz: 'Asia/Kuala_Lumpur',
		});
		setTimezone('Europe/London');
		expect(themeState.tz).toBe('Europe/London');
		expect(themeState.value).toBe('light');
	});
});
