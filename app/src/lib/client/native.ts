// Android app shell (mobile/): Capacitor injects window.Capacitor into the server's own pages.
// Plugins are reached through that global, so the web build needs no Capacitor package.
type Updater = {
	check(): Promise<{ current: string; latest?: string; available?: boolean }>;
	install(): Promise<void>;
};
type SystemBars = {
	setStyle(opts: { style: 'DARK' | 'LIGHT' }): Promise<void>;
};
type ThemeBars = {
	setDark(opts: { dark: boolean }): Promise<void>;
};
type Session = { signOut(): Promise<void> };
/** #623: may Android show reminders (mobile/…/NotifyPlugin.java); older apps don't have it */
type Notify = { status(): Promise<{ enabled: boolean }>; openSettings(): Promise<void> };
/** card 13: Android's own speech recognizer, text only (mobile/…/Speech.java) */
type Speech = {
	listen(opts: { preferOffline?: boolean }): Promise<{ text: string }>;
	stop?(): Promise<void>;
};
/** #671: synchronous-commit SharedPreferences mirror for the offline queue on Android */
type OfflineStore = {
	set(opts: { key: string; value: string }): Promise<void>;
	get(opts: { key: string }): Promise<{ value: string | null }>;
	remove(opts: { key: string }): Promise<void>;
	clear(): Promise<void>;
};
/** #734: what other apps sent, kept by the app until the note is saved (mobile/…/ShareInboxPlugin.java) */
type ShareInbox = {
	pending(): Promise<{ shares: { id: string; title: string; text: string }[] }>;
	done(opts: { id: string }): Promise<void>;
};
type Cap = {
	isNativePlatform?: () => boolean;
	Plugins?: {
		Updater?: Updater;
		SystemBars?: SystemBars;
		ThemeBars?: ThemeBars;
		Session?: Session;
		Notify?: Notify;
		Speech?: Speech;
		OfflineStore?: OfflineStore;
		ShareInbox?: ShareInbox;
	};
};
const cap = () => (globalThis as { Capacitor?: Cap }).Capacitor;

export const isApp = () => !!cap()?.isNativePlatform?.();
export const updater = () => cap()?.Plugins?.Updater;
export const notify = () => cap()?.Plugins?.Notify;
export const speech = () => cap()?.Plugins?.Speech;
export const offlineStore = () => cap()?.Plugins?.OfflineStore;
export const shareInbox = () => cap()?.Plugins?.ShareInbox;
/** #201: the Android app drops its alarms, notifications, cached sync and widget data (no-op on the web) */
export const signOutNative = (): Promise<void> =>
	cap()
		?.Plugins?.Session?.signOut()
		.catch(() => {}) ?? Promise.resolve();

/** #114: status + navigation bars follow the chosen theme (dark icons on light, light icons on dark). */
export function setSystemBarsDark(dark: boolean): void {
	const p = cap()?.Plugins;
	p?.SystemBars?.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => {});
	p?.ThemeBars?.setDark({ dark }).catch(() => {});
}
