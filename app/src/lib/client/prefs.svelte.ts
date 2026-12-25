// Client side of user prefs. Server (users.*) = truth; cookie lt_theme only keeps the login page in the same
// theme before anyone is signed in.
import { page } from '$app/state';
import { isNoReply, patch } from './api';
import { invalidateAll } from './refresh';
import { showError } from './toast.svelte';
import { resolveTheme, type Theme, type ThemeMode } from '$lib/theme';
import { setSystemBarsDark } from './native';

export type { Theme, ThemeMode };
export type PlanMode = 'night' | 'morning' | 'off';

export const themeState = $state<{ value: Theme; mode: ThemeMode; light: string; dark: string; tz: string }>({
	value: 'dark',
	mode: 'dark',
	light: '07:00',
	dark: '17:00',
	tz: 'Asia/Kuala_Lumpur',
});

let tick: ReturnType<typeof setInterval> | null = null;

/** Page-base tokens from app.css (#114): browser bar and Android system bars match the active theme. */
const THEME_COLOR = { light: '#e8d9e6', dark: '#0e0d2a' } as const;
const DUCK_COLOR = { light: '#FFD21F', dark: '#221E18' } as const;

/** #265 look, per device (cookie lt_look; hooks sets data-look server side so it never flashes). Default classic. */
export type Look = 'classic' | 'duck';
export const lookState = $state<{ value: Look }>({
	value:
		typeof document !== 'undefined' && document.documentElement.dataset.look === 'duck' ? 'duck' : 'classic',
});
export function setLook(l: Look) {
	lookState.value = l;
	document.cookie = `lt_look=${l}; Path=/; Max-Age=31536000; SameSite=Lax`;
	// UX guide: no transitions while the look flips
	const root = document.documentElement;
	root.classList.add('lt-noanim');
	root.dataset.look = l;
	apply(themeState.value);
	requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('lt-noanim')));
}

function apply(t: Theme) {
	themeState.value = t;
	if (typeof document === 'undefined') return;
	document.documentElement.dataset.theme = t;
	document.cookie = `lt_theme=${t}; Path=/; Max-Age=31536000; SameSite=Lax`;
	for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
		m.removeAttribute('media');
		m.content = (lookState.value === 'duck' ? DUCK_COLOR : THEME_COLOR)[t];
	}
	setSystemBarsDark(t === 'dark');
}
const recalc = () => apply(resolveTheme(themeState.mode, themeState.light, themeState.dark, themeState.tz));

let committedTheme: { value: Theme; mode: ThemeMode; light: string; dark: string; tz: string } | null = null;
let themeSeq = 0;
let themeChain: Promise<void> = Promise.resolve();

export function initTheme(u: Pick<App.SafeUser, 'theme' | 'themeMode' | 'themeLightStart' | 'themeDarkStart' | 'timezone'>) {
	Object.assign(themeState, { value: u.theme, mode: u.themeMode, light: u.themeLightStart, dark: u.themeDarkStart, tz: u.timezone });
	committedTheme = { ...themeState };
	// Auto: re-check every minute so the switch happens without a reload. Never changes view or date.
	if (typeof window !== 'undefined') {
		apply(u.theme);
		if (!tick) tick = setInterval(() => themeState.mode === 'auto' && recalc(), 60_000);
	}
} // prettier-ignore

/** save any theme fields; optimistic, serialized so an earlier failure never rolls back a newer choice (#860) */
export function saveTheme(
	p: Partial<{ themeMode: ThemeMode; themeLightStart: string; themeDarkStart: string }>,
): Promise<void> {
	if (!committedTheme) committedTheme = { ...themeState };
	const mySeq = ++themeSeq;
	if (p.themeMode) themeState.mode = p.themeMode;
	if (p.themeLightStart) themeState.light = p.themeLightStart;
	if (p.themeDarkStart) themeState.dark = p.themeDarkStart;
	recalc();

	const run = async () => {
		try {
			const res = await patch<{ user?: App.SafeUser | null }>('/api/me/prefs', p);
			if (res?.user) {
				committedTheme = {
					value: res.user.theme,
					mode: res.user.themeMode,
					light: res.user.themeLightStart,
					dark: res.user.themeDarkStart,
					tz: res.user.timezone,
				};
			} else {
				const base = committedTheme ?? themeState;
				const mode = p.themeMode ?? base.mode;
				const light = p.themeLightStart ?? base.light;
				const dark = p.themeDarkStart ?? base.dark;
				committedTheme = { value: resolveTheme(mode, light, dark, base.tz), mode, light, dark, tz: base.tz };
			}
			if (mySeq === themeSeq) {
				Object.assign(themeState, committedTheme);
				apply(committedTheme.value);
			}
		} catch (e) {
			if (isNoReply(e)) {
				await invalidateAll().catch(() => {});
				const u = (page.data as { user?: App.SafeUser | null } | undefined)?.user;
				if (u) {
					committedTheme = {
						value: u.theme,
						mode: u.themeMode,
						light: u.themeLightStart,
						dark: u.themeDarkStart,
						tz: u.timezone,
					};
				}
				const matched =
					!!u &&
					(p.themeMode === undefined || u.themeMode === p.themeMode) &&
					(p.themeLightStart === undefined || u.themeLightStart === p.themeLightStart) &&
					(p.themeDarkStart === undefined || u.themeDarkStart === p.themeDarkStart);
				if (mySeq === themeSeq) {
					if (committedTheme) {
						Object.assign(themeState, committedTheme);
						apply(committedTheme.value);
					}
					if (!matched) showError(e);
				}
				if (matched) return;
			} else if (mySeq === themeSeq) {
				if (committedTheme) {
					Object.assign(themeState, committedTheme);
					apply(committedTheme.value);
				}
				showError(e);
			}
			throw e;
		}
	};

	const next = themeChain.then(run, run);
	themeChain = next.catch(() => {});
	return next;
}

/** header sun/moon: a fixed choice (leaves Auto) */
export const setTheme = (t: Theme) => saveTheme({ themeMode: t }).catch(() => {});

export async function setPlanMode(m: PlanMode) {
	await patch('/api/me/prefs', { planMode: m });
}
